# Kernel patch: RapidAPI proxy channel, bigger DocIntel bodies, longer DocIntel timeout

**Status:** proposed, not applied. Target repo: the CallMeter kernel (`business-factory`), base commit `6300410`.
**Validated:** applied to a scratch copy of the kernel at `6300410`; `tsc -p tsconfig.build.json` clean; full `vitest run` 38 files / 261 tests pass, including 8 new tests in `tests/rapidapi-proxy.test.ts`. `git apply --check` passes on the kernel's HEAD.
**Needs:** the owner's yes to merge and deploy (it touches the paid path's front door).

## Why

1. **RapidAPI traffic is not verified today.** Nothing in the kernel reads `X-RapidAPI-Proxy-Secret`. RapidAPI's Runtime adds that header to every forwarded call and tells providers to check it ([RapidAPI: Additional request headers](https://docs.rapidapi.com/docs/additional-request-headers); [Gateway tab: firewall settings](https://docs.rapidapi.com/docs/hub-listing-gateway-tab)).
2. **One shared key needs per-subscriber idempotency.** The paid path replays any settled response whose request id matches `X-Request-Id` / `Idempotency-Key`, and it does so **before** it looks at the caller's key (`src/modules/paid.ts`, `getUsageByRequestId` before `resolveCaller`). Behind RapidAPI every subscriber shares the house key, so two subscribers who both send `Idempotency-Key: 1` would get each other's parsed documents. The patch namespaces the id by `X-RapidAPI-User`.
3. **Phone photos do not fit.** Fastify's default body limit is 1 MiB and the kernel never raises it, so a base64 image over about 740 KB is refused with 413 before it reaches DocIntel. Most phone photos of receipts are 1 to 4 MB.
4. **DocIntel gets 10 seconds.** `product-gateway.ts` gives 30 s only to `/extract`, `/screenshot`, `/pdf/extract`; `/extract/receipt` and `/extract/invoice` fall to 10 s, so a slow image parse fails (credits are refunded, but the customer gets an error).

## What it changes

| File | Change |
|---|---|
| `src/modules/rapidapi-proxy.ts` (new) | `onRequest` hook. No proxy header: untouched. Header present: must equal `RAPIDAPI_PROXY_SECRET` (timing-safe) or **401**; path must be in `RAPIDAPI_ALLOWED_PATHS` (default: the two DocIntel extract paths and `/health`) or **404**; caller `Authorization`, `X-Api-Key`, `PAYMENT-SIGNATURE`, admin and service headers are dropped; `X-Api-Key` is set to `RAPIDAPI_HOUSE_KEY`; acquisition forced to `rapidapi`; a caller idempotency id becomes `rapid_<sha256(user + id)>`. Half-configured (one of the two secrets empty) answers **503** so it fails closed. |
| `src/app.ts` | Registers the hook; redacts `x-rapidapi-proxy-secret` from logs. |
| `src/config.ts` | `RAPIDAPI_PROXY_SECRET`, `RAPIDAPI_HOUSE_KEY`, `RAPIDAPI_ALLOWED_PATHS` (all default empty = channel off), `PRODUCT_BODY_LIMIT_BYTES` (default 1 MiB = today's behaviour, capped at 16 MiB). |
| `src/routes/products.ts` | `bodyLimit: PRODUCT_BODY_LIMIT_BYTES` on the two product routes only (`/v1/p/*`, `/v1/{product}/*`). Admin, credits, MCP and x402 routes keep 1 MiB. |
| `src/modules/product-gateway.ts` | 30 s upstream timeout for `/extract/receipt`, `/extract/invoice`, `/extract/table`. |
| `tests/rapidapi-proxy.test.ts` (new) | Untouched without header; wrong secret 401; verified call billed to house key and tagged `rapidapi` even when the caller sends someone else's key; two users with the same idempotency key get their own answers; path allow-list; half-config 503; 2 MB body 413 by default and accepted when raised. |

Defaults change nothing in production until the new secrets/env are set. `TREE_MANIFEST.sha256` will need regenerating if the deploy checks it.

## Deploy settings after merge (owner / kernel operator)

```bash
# 1. House key for RapidAPI (plaintext shown once). rpm/burst raised because every subscriber shares it.
curl -sS https://api.callmeter.dev/v1/keys -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"house-rapidapi","rpmLimit":600,"burstLimit":60}'
# 2. Fund it (see "Funding a house key" below), then:
fly secrets set -a callmeter-api \
  RAPIDAPI_PROXY_SECRET='<copy from RapidAPI Studio > your API > Gateway > Firewall settings>' \
  RAPIDAPI_HOUSE_KEY='<bf_live_ plaintext from step 1>' \
  PRODUCT_BODY_LIMIT_BYTES=12000000
```

Also confirm the DocIntel service itself (`callmeter-docintel`, not in this repo) accepts bodies of that size and answers within 30 s for a 3 MB photo. After that, set the Apify Actor's `CALLMETER_MAX_BODY_BYTES=12000000` and change "about 730 KB per file" in its README to "up to 8 MB per file".

## Funding a house key (no code change)

Production refuses `/v1/sandbox/topup` (`SANDBOX=false`, `BIZKERNEL_ENV=prod`) and fiat top-ups are locked, so no HTTP route can credit a house key. House credits are internal metering only: the money comes from the marketplace payout, not from the key. The operator can grant them inside the running machine with the kernel's own `topUpCredits` (audited, idempotent on `providerRef`, provider `admin`):

```bash
fly ssh console -a callmeter-api
# then, inside the machine (DATABASE_URL is relative, so run from /app):
cd /app
cat > /tmp/grant.mjs <<'EOF2'
const { loadConfig } = await import('/app/dist/config.js');
const { openDb } = await import('/app/dist/db/client.js');
const { topUpCredits } = await import('/app/dist/modules/credits.js');
const db = await openDb(loadConfig());
const keyId = process.env.KEY_ID, credits = Number(process.env.CREDITS);
console.log(JSON.stringify(await topUpCredits(db, {
  apiKeyId: keyId, amount: credits, provider: 'admin',
  providerRef: `house_${keyId}_${process.env.REF}`, actor: 'owner',
  note: 'marketplace house key; internal metering, no external money',
})));
EOF2
KEY_ID=key_xxx CREDITS=50000 REF=2026-12 node /tmp/grant.mjs && rm /tmp/grant.mjs
```

`amount` is in credits ($0.01 each): 50,000 credits = $500 of metering = 5,000 receipts. The key's daily ceiling stays at the $50 default (500 receipts or 333 invoices a day per channel) unless raised with `PRINCIPAL_ADMIN_TOKEN`; the DocIntel product's own daily ceiling is also $50 per key.

**Accounting caution:** house-key debits are metering, not income. Today `commercial-snapshot.ts` books every credit debit as `revenue_usd_untagged` (never external), so they will not inflate external revenue, but they will inflate the untagged total, and the per-skill breakdown will show them with the `apify_store` / `rapidapi` tag. Report marketplace income from the Apify and RapidAPI payout statements only, or exclude the two house key ids from the snapshot.

## Separate finding (not fixed here)

The pre-auth replay in `paid.ts` is global, not per key: anyone who presents a request id that some other caller already settled gets that caller's stored response, with no key and no payment. Ids the kernel generates are random, but client-chosen `Idempotency-Key` values often are not (`1`, `test`, order numbers). Scoping the replay lookup to the same API key (or the same x402 payer) is the proper fix; it is a paid-path change and needs its own review.

## The patch

Apply from the kernel repo root with `git apply KERNEL_PATCH.diff` (the same diff is below).

```diff
diff --git a/src/app.ts b/src/app.ts
index 43e58b5..e40d51f 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -14,6 +14,7 @@ import { registerCreditRoutes } from "./routes/credits.js";
 import { registerWebhookRoutes } from "./routes/webhooks.js";
 import { registerAdminPage } from "./routes/admin.js";
 import { registerProductRoutes } from "./routes/products.js";
+import { rapidApiOnRequest } from "./modules/rapidapi-proxy.js";
 import { registerAgentutilsRoutes } from "./routes/agentutils.js";
 import { registerMcpRoutes } from "./routes/mcp.js";
 import { registerWellKnownRoutes } from "./routes/well-known.js";
@@ -43,6 +44,7 @@ export async function buildApp(opts: { config: AppConfig; db: DbClient }): Promi
         "req.headers.x-paystack-signature",
         "req.headers.x-bizkernel-service-token",
         "req.headers.verif-hash",
+        "req.headers.x-rapidapi-proxy-secret",
       ],
     },
   });
@@ -99,6 +101,9 @@ export async function buildApp(opts: { config: AppConfig; db: DbClient }): Promi
     },
   });
 
+  // RapidAPI channel: verify X-RapidAPI-Proxy-Secret and map proxied calls to the house key.
+  app.addHook("onRequest", rapidApiOnRequest(opts.config));
+
   app.addHook("onRequest", async (request) => {
     const route = request.url.split("?")[0] ?? request.url;
     metrics.inc("requests_total", { method: request.method, route });
diff --git a/src/config.ts b/src/config.ts
index 3cbb9b2..23b9726 100644
--- a/src/config.ts
+++ b/src/config.ts
@@ -126,6 +126,13 @@ const schema = z.object({
   CDP_SETTLE_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000).transform((v) => Math.min(v, 30_000)),
   /** Set by Fly on every Machine. Fly-Client-IP is honoured only when this is set (src/modules/client-ip.ts). */
   FLY_APP_NAME: z.string().optional().default(""),
+  // RapidAPI channel (src/modules/rapidapi-proxy.ts). Both empty = channel off. Secrets: set with `fly secrets`.
+  RAPIDAPI_PROXY_SECRET: z.string().optional().default(""),
+  RAPIDAPI_HOUSE_KEY: z.string().optional().default(""),
+  /** Comma-separated exact paths reachable through RapidAPI. Empty = the two DocIntel extract paths + /health. */
+  RAPIDAPI_ALLOWED_PATHS: z.string().optional().default(""),
+  /** JSON body limit for product routes (/v1/p/*, /v1/{product}/*). Base64 images need more than Fastify's 1 MiB default. */
+  PRODUCT_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1_048_576).transform((v) => Math.min(v, 16 * 1024 * 1024)),
 });
 
 export type AppConfig = z.infer<typeof schema>;
diff --git a/src/modules/product-gateway.ts b/src/modules/product-gateway.ts
index 0ecfc30..ccd9cc3 100644
--- a/src/modules/product-gateway.ts
+++ b/src/modules/product-gateway.ts
@@ -88,7 +88,7 @@ export async function handleProductSkill(
     pathRewrite: product.spec.path_rewrite,
     endpointPath: rest,
   });
-  const timeoutMs = ["/extract", "/screenshot", "/pdf/extract"].includes(normalizePath(endpoint.path)) ? 30_000 : 10_000;
+  const timeoutMs = ["/extract", "/screenshot", "/pdf/extract", "/extract/receipt", "/extract/invoice", "/extract/table"].includes(normalizePath(endpoint.path)) ? 30_000 : 10_000;
 
   const runUpstream = async (req: FastifyRequest) => {
     const up = await executeUpstream({
diff --git a/src/modules/rapidapi-proxy.ts b/src/modules/rapidapi-proxy.ts
new file mode 100644
index 0000000..7122c54
--- /dev/null
+++ b/src/modules/rapidapi-proxy.ts
@@ -0,0 +1,85 @@
+import type { FastifyReply, FastifyRequest } from "fastify";
+import type { AppConfig } from "../config.js";
+import { sha256, timingSafeSha256Equal } from "../lib/crypto.js";
+
+/**
+ * RapidAPI channel (marketplaces/rapidapi). RapidAPI's Runtime adds X-RapidAPI-Proxy-Secret to
+ * every request it forwards. When that header is present:
+ * - it must match RAPIDAPI_PROXY_SECRET, or the request is refused (401), so nobody can pose as
+ *   RapidAPI traffic;
+ * - only the paths in RAPIDAPI_ALLOWED_PATHS are reachable (404 otherwise);
+ * - caller-supplied credentials and payment headers are dropped and the call is billed to the
+ *   RapidAPI house key (RAPIDAPI_HOUSE_KEY), tagged acquisition "rapidapi". RapidAPI bills the
+ *   subscriber; CallMeter credits on the house key are internal metering only;
+ * - a caller's Idempotency-Key / X-Request-Id is namespaced by the RapidAPI user, so one
+ *   subscriber can never replay another subscriber's stored response through the shared key.
+ * Requests without the header are untouched. With either setting empty the channel is off and the
+ * header is refused, so a half-configured deploy fails closed.
+ */
+export const RAPIDAPI_ACQUISITION = "rapidapi";
+const DEFAULT_ALLOWED = ["/v1/docintel/extract/receipt", "/v1/docintel/extract/invoice", "/health"];
+
+function one(v: string | string[] | undefined): string | undefined {
+  const s = Array.isArray(v) ? v[0] : v;
+  return s === undefined || s === "" ? undefined : s;
+}
+
+export function rapidApiAllowedPaths(config: Pick<AppConfig, "RAPIDAPI_ALLOWED_PATHS">): string[] {
+  const raw = (config.RAPIDAPI_ALLOWED_PATHS ?? "").trim();
+  if (!raw) return DEFAULT_ALLOWED;
+  return raw
+    .split(",")
+    .map((p) => p.trim().replace(/\/+$/, ""))
+    .filter(Boolean);
+}
+
+export type RapidApiDecision =
+  | { action: "pass" }
+  | { action: "reject"; status: 401 | 404 | 503; error: string };
+
+export function applyRapidApiProxy(
+  config: Pick<AppConfig, "RAPIDAPI_PROXY_SECRET" | "RAPIDAPI_HOUSE_KEY" | "RAPIDAPI_ALLOWED_PATHS">,
+  url: string,
+  headers: Record<string, string | string[] | undefined>,
+): RapidApiDecision {
+  const presented = one(headers["x-rapidapi-proxy-secret"]);
+  if (presented === undefined) return { action: "pass" };
+  const secret = config.RAPIDAPI_PROXY_SECRET ?? "";
+  const houseKey = config.RAPIDAPI_HOUSE_KEY ?? "";
+  if (!secret || !houseKey) return { action: "reject", status: 503, error: "RAPIDAPI_CHANNEL_DISABLED" };
+  if (!timingSafeSha256Equal(sha256(presented), sha256(secret))) {
+    return { action: "reject", status: 401, error: "RAPIDAPI_PROXY_SECRET_INVALID" };
+  }
+  const path = (url.split("?")[0] ?? url).replace(/\/+$/, "") || "/";
+  if (!rapidApiAllowedPaths(config).includes(path)) {
+    return { action: "reject", status: 404, error: "NOT_AVAILABLE_ON_RAPIDAPI" };
+  }
+  delete headers.authorization;
+  delete headers["payment-signature"];
+  delete headers["x-payment"];
+  delete headers["x-admin-token"];
+  delete headers["x-bizkernel-service-token"];
+  headers["x-api-key"] = houseKey;
+  headers["x-bizkernel-acquisition"] = RAPIDAPI_ACQUISITION;
+  const clientId = one(headers["x-request-id"]) ?? one(headers["idempotency-key"]);
+  delete headers["idempotency-key"];
+  delete headers["x-request-id"];
+  if (clientId !== undefined) {
+    const user = one(headers["x-rapidapi-user"]) ?? "";
+    headers["x-request-id"] = `rapid_${sha256(`${user}\u0000${clientId}`).slice(0, 40)}`;
+  }
+  return { action: "pass" };
+}
+
+export function rapidApiOnRequest(config: AppConfig) {
+  return async (request: FastifyRequest, reply: FastifyReply) => {
+    const decision = applyRapidApiProxy(
+      config,
+      request.url,
+      request.headers as Record<string, string | string[] | undefined>,
+    );
+    if (decision.action === "reject") {
+      return reply.code(decision.status).send({ error: decision.error, failClosed: true });
+    }
+  };
+}
diff --git a/src/routes/products.ts b/src/routes/products.ts
index 2199a1d..5756c20 100644
--- a/src/routes/products.ts
+++ b/src/routes/products.ts
@@ -178,6 +178,7 @@ export async function registerProductRoutes(app: FastifyInstance): Promise<void>
   app.route({
     method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
     url: "/v1/p/:productId/*",
+    bodyLimit: app.kernel.config.PRODUCT_BODY_LIMIT_BYTES,
     schema: {
       tags: ["products"],
       summary: "Call a registered product skill (x402 or API key). Path after product id matches the spec.",
@@ -213,6 +214,7 @@ export async function registerProductRoutes(app: FastifyInstance): Promise<void>
   app.route({
     method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
     url: "/v1/:productKey/*",
+    bodyLimit: app.kernel.config.PRODUCT_BODY_LIMIT_BYTES,
     schema: {
       tags: ["products"],
       summary: "Call a product by base_path mount (/v1/{product_id}/*). Honors metered:false.",
diff --git a/tests/rapidapi-proxy.test.ts b/tests/rapidapi-proxy.test.ts
new file mode 100644
index 0000000..3685b56
--- /dev/null
+++ b/tests/rapidapi-proxy.test.ts
@@ -0,0 +1,118 @@
+import { afterEach, describe, expect, it } from "vitest";
+import type { FastifyInstance } from "fastify";
+import { createFundedKey, keyHeaders, makeTestApp } from "./helpers.js";
+import { applyRapidApiProxy } from "../src/modules/rapidapi-proxy.js";
+
+const SECRET = "rapid-proxy-secret-test-123";
+const ECHO = "/v1/p/agentutils/echo";
+const apps: FastifyInstance[] = [];
+afterEach(async () => {
+  while (apps.length) await apps.pop()!.close();
+});
+
+async function rapidApp() {
+  const ctx = await makeTestApp({ RAPIDAPI_PROXY_SECRET: SECRET, RAPIDAPI_ALLOWED_PATHS: `${ECHO},/health` });
+  apps.push(ctx.app);
+  const house = await createFundedKey(ctx.db, ctx.config, { name: "house-rapidapi", amount: 1_000 });
+  ctx.config.RAPIDAPI_HOUSE_KEY = house.plaintext;
+  return { ...ctx, house };
+}
+
+describe("RapidAPI proxy channel", () => {
+  it("leaves requests without the proxy header untouched", async () => {
+    const ctx = await rapidApp();
+    const res = await ctx.app.inject({ method: "POST", url: ECHO, payload: { message: "x" } });
+    expect(res.statusCode).toBe(402); // ordinary unauthenticated call: x402 challenge
+  });
+
+  it("refuses a wrong proxy secret", async () => {
+    const ctx = await rapidApp();
+    const res = await ctx.app.inject({
+      method: "POST",
+      url: ECHO,
+      headers: { "x-rapidapi-proxy-secret": "nope" },
+      payload: { message: "x" },
+    });
+    expect(res.statusCode).toBe(401);
+    expect(res.json().error).toBe("RAPIDAPI_PROXY_SECRET_INVALID");
+  });
+
+  it("bills a verified call to the house key, tagged rapidapi, ignoring caller credentials", async () => {
+    const ctx = await rapidApp();
+    const other = await createFundedKey(ctx.db, ctx.config, { name: "someone-else", amount: 1_000 });
+    const res = await ctx.app.inject({
+      method: "POST",
+      url: ECHO,
+      headers: keyHeaders(other.plaintext, {
+        "x-rapidapi-proxy-secret": SECRET,
+        "x-rapidapi-user": "alice",
+        "x-bizkernel-acquisition": "spoofed",
+      }),
+      payload: { message: "via-rapid" },
+    });
+    expect(res.statusCode).toBe(200);
+    expect(res.json().data.result.echo).toBe("via-rapid");
+    expect(res.json().acquisition).toBe("rapidapi");
+    const usage = await ctx.db.queryOne(`SELECT api_key_id FROM usage_events WHERE request_id = ?`, [res.json().requestId]);
+    expect(usage?.api_key_id).toBe(ctx.house.key.id);
+  });
+
+  it("namespaces idempotency keys per RapidAPI user so subscribers cannot replay each other", async () => {
+    const ctx = await rapidApp();
+    const call = (user: string, message: string) =>
+      ctx.app.inject({
+        method: "POST",
+        url: ECHO,
+        headers: { "x-rapidapi-proxy-secret": SECRET, "x-rapidapi-user": user, "idempotency-key": "1" },
+        payload: { message },
+      });
+    const a = await call("alice", "alice-secret");
+    const b = await call("bob", "bob-data");
+    expect(a.json().data.result.echo).toBe("alice-secret");
+    expect(b.json().data.result.echo).toBe("bob-data");
+    expect(a.json().requestId).not.toBe(b.json().requestId);
+    const a2 = await call("alice", "changed");
+    expect(a2.json().data.result.echo).toBe("alice-secret"); // same user, same key: replay
+  });
+
+  it("only exposes the allowed paths through RapidAPI", async () => {
+    const ctx = await rapidApp();
+    const res = await ctx.app.inject({
+      method: "GET",
+      url: "/v1/credits/balance",
+      headers: { "x-rapidapi-proxy-secret": SECRET },
+    });
+    expect(res.statusCode).toBe(404);
+    expect(res.json().error).toBe("NOT_AVAILABLE_ON_RAPIDAPI");
+  });
+
+  it("fails closed when the channel is half configured", () => {
+    const headers: Record<string, string> = { "x-rapidapi-proxy-secret": SECRET };
+    const d = applyRapidApiProxy({ RAPIDAPI_PROXY_SECRET: SECRET, RAPIDAPI_HOUSE_KEY: "", RAPIDAPI_ALLOWED_PATHS: "" }, ECHO, headers);
+    expect(d).toEqual({ action: "reject", status: 503, error: "RAPIDAPI_CHANNEL_DISABLED" });
+  });
+
+  it("defaults to the two DocIntel extract paths and /health", () => {
+    const cfg = { RAPIDAPI_PROXY_SECRET: SECRET, RAPIDAPI_HOUSE_KEY: "bf_live_x", RAPIDAPI_ALLOWED_PATHS: "" };
+    for (const p of ["/v1/docintel/extract/receipt", "/v1/docintel/extract/invoice", "/health"]) {
+      expect(applyRapidApiProxy(cfg, p, { "x-rapidapi-proxy-secret": SECRET }).action).toBe("pass");
+    }
+    expect(applyRapidApiProxy(cfg, "/v1/docintel/extract/table", { "x-rapidapi-proxy-secret": SECRET }).action).toBe("reject");
+  });
+});
+
+describe("product body limit", () => {
+  it("accepts a ~2 MB JSON body when PRODUCT_BODY_LIMIT_BYTES allows it, and refuses it by default", async () => {
+    const big = { message: "x".repeat(2_000_000) };
+    const small = await makeTestApp();
+    apps.push(small.app);
+    const k1 = await createFundedKey(small.db, small.config, { amount: 1_000 });
+    const r1 = await small.app.inject({ method: "POST", url: ECHO, headers: keyHeaders(k1.plaintext), payload: big });
+    expect(r1.statusCode).toBe(413);
+    const large = await makeTestApp({ PRODUCT_BODY_LIMIT_BYTES: 12_000_000 });
+    apps.push(large.app);
+    const k2 = await createFundedKey(large.db, large.config, { amount: 1_000 });
+    const r2 = await large.app.inject({ method: "POST", url: ECHO, headers: keyHeaders(k2.plaintext), payload: big });
+    expect(r2.statusCode).not.toBe(413);
+  });
+});
```
