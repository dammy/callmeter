# RapidAPI listing pack: Africa Receipt & Invoice Parser API

**Status:** ready to paste once the kernel patch in `KERNEL_PATCH.md` is deployed and the house key is funded. Without the patch, RapidAPI traffic would reach the kernel unauthenticated and get HTTP 402 (x402 challenge) on every call.

## Key model (decided)

**One CallMeter house key, held by the kernel, behind RapidAPI's proxy secret.**

- RapidAPI authenticates subscribers (`X-RapidAPI-Key`), meters their plan and bills them.
- RapidAPI adds `X-RapidAPI-Proxy-Secret` to every forwarded call. The patched kernel checks it, then bills the call to the `house-rapidapi` key, tags it `rapidapi`, and only lets the two extract paths and `/health` through.
- The house key never leaves CallMeter: nothing secret is entered in RapidAPI except what RapidAPI itself generates.
- Each subscriber's `Idempotency-Key` is namespaced by `X-RapidAPI-User`, so subscribers cannot read each other's results through the shared key.

Rejected: **per-subscriber CallMeter keys.** RapidAPI has no hook to mint a key when someone subscribes, its secret headers are one value per API (not per subscriber), and a subscriber holding a real `bf_live_` key could bypass RapidAPI billing by calling api.callmeter.dev directly.

Rejected: **house key as a RapidAPI secret header.** Works without a kernel change, but then the key sits in a third-party dashboard, any leak bypasses RapidAPI billing, and subscribers still share one idempotency namespace.

## Basics (Studio > Add API > General)

- **Name:** Africa Receipt & Invoice Parser
- **Short description (≤ 100 chars):** Receipts, POS slips, mobile-money and tax invoices from Nigeria, Kenya, Ghana, South Africa to JSON.
- **Category:** Data (secondary tags: OCR, Finance, Invoice, Receipt, Nigeria, Africa)
- **Base URL:** `https://api.callmeter.dev`
- **Definition:** import `openapi.rapidapi.json` from this folder (3 endpoints: parse receipt, parse invoice, health).
- **Website:** `https://api.callmeter.dev/receipt-to-json-api`
- **Terms of use:** `https://api.callmeter.dev/` (or a dedicated terms page if one exists)
- **Logo:** `../../icon.png`

## Long description

Parse receipts and tax invoices from Nigeria, Kenya, Ghana and South Africa into structured JSON in one call. Built for local formats: naira totals with kobo, POS (Verve) slips, OPay, PalmPay and Paystack confirmations, M-Pesa and mobile-money receipts, bank-transfer slips, and tax invoices with TIN or KRA PIN and a VAT line.

Each answer has merchant or seller, tax ID, document number, date (YYYY-MM-DD, ambiguous dates read day-first), currency, subtotal, VAT rate and amount, total, line items, payment details, a confidence score and warnings (for example VAT that does not match the printed rate).

Fail-closed: unreadable documents come back with null totals or an error rather than a guessed amount.

Send `text` (OCR output) or `file_base64` (JPEG, PNG, WEBP or PDF). This API reads documents; it is not an accredited e-invoicing system and does not submit anything to a tax authority.

## Gateway (Studio > your API > Gateway)

- **Firewall settings:** click **Copy** next to `X-RapidAPI-Proxy-Secret`. This value goes to the kernel as `RAPIDAPI_PROXY_SECRET` (`fly secrets set`, see `KERNEL_PATCH.md`).
- **Secret headers:** none needed.
- **Request size limit:** leave at default (50 MB); the kernel enforces its own `PRODUCT_BODY_LIMIT_BYTES`.
- **Proxy timeout:** 60 s.
- **Health check:** `GET /health`.

## Plans (Studio > your API > Monetize)

Freemium. Every call to either extract endpoint counts 1 against the default **Requests** object (RapidAPI requires that object on every plan). Receipts and invoices are priced the same here to keep plans simple.

| Plan | Price / month | Requests included | Over quota | Rate limit |
|---|---:|---:|---|---|
| Basic | $0 | 25 | hard limit | 1 / second |
| Pro | $19 | 500 | $0.05 per request | 5 / second |
| Ultra | $79 | 3,000 | $0.035 per request | 10 / second |
| Mega | $249 | 12,000 | $0.025 per request | 20 / second |

Notes:
- RapidAPI counts every response below 500 toward quota, including 4xx. Tell subscribers in the description that unreadable images still count, and that sending text is cheapest.
- The house key's daily ceiling is $50 of metering by default (500 receipts or 333 invoices a day across all RapidAPI subscribers). Raise it with `PRINCIPAL_ADMIN_TOKEN` before Mega subscribers arrive, or launch with Mega disabled.
- Net to CallMeter after RapidAPI's 25% fee: Pro about $0.029 per included request, Mega about $0.016. CallMeter's own price for the same call is $0.10, so RapidAPI is a volume channel, not a margin channel.

## Endpoints

| Name | Method | Path | Billed |
|---|---|---|---|
| Parse receipt | POST | `/v1/docintel/extract/receipt` | 1 request |
| Parse invoice | POST | `/v1/docintel/extract/invoice` | 1 request |
| Health | GET | `/health` | not part of plans |

The same OpenAPI file also imports into API.market and Zyla API Hub; each of those needs its own proxy-secret check before listing.

## Platform terms (checked 2026-12-16)

- Fee: flat 25% of payments made through the Hub, from 15 Nov 2025; PayPal fees come on top. Payout by **PayPal only**, for a month's charges at the end of the following month, after the card payments have settled. ([Payouts and Finance](https://docs.rapidapi.com/docs/payouts-and-finance))
- Every plan must include a Requests object; Freemium needs a card on file even for the free plan; non-free plans above 500K requests have a minimum price. ([Monetizing your API](https://docs.rapidapi.com/docs/monetizing-your-api-on-rapidapicom))
- Up to four public plans; soft limits need a non-zero overage; 500+ responses are not counted. ([Monetize tab](https://docs.rapidapi.com/docs/hub-listing-monetize-tab))
- Proxy secret, request size (50 MB default) and timeout (180 s default) are on the Gateway tab. ([Gateway tab](https://docs.rapidapi.com/docs/hub-listing-gateway-tab))
