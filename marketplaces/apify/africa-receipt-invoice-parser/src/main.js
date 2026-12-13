// Africa Receipt & Invoice Parser — Apify pay-per-event actor.
// Each successful parse is charged once (receipt-parsed / invoice-parsed).
// Work is done by CallMeter (api.callmeter.dev) with a house API key held as
// the CALLMETER_API_KEY secret. Failed documents are pushed with ok:false and
// are not charged.
import { Actor, log } from 'apify';

const ENDPOINTS = {
  receipt: 'https://api.callmeter.dev/v1/docintel/extract/receipt',
  invoice: 'https://api.callmeter.dev/v1/docintel/extract/invoice',
};
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

await Actor.init();
const input = (await Actor.getInput()) ?? {};
const kind = input.kind === 'invoice' ? 'invoice' : 'receipt';
const eventName = `${kind}-parsed`;
const apiKey = process.env.CALLMETER_API_KEY;
if (!apiKey) await Actor.fail('CALLMETER_API_KEY secret is not set on this actor.');

const jobs = [
  ...(input.fileUrls ?? []).map((u) => ({ source: String(u), url: String(u) })),
  ...(input.texts ?? []).map((t, i) => ({ source: `text[${i}]`, text: String(t) })),
];
if (jobs.length === 0) await Actor.fail('Give at least one file URL or text.');

function contentTypeFor(url, header) {
  const h = (header || '').split(';')[0].trim().toLowerCase();
  if (Object.values(TYPES).includes(h)) return h;
  const ext = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? '';
  return TYPES[ext] ?? 'image/jpeg';
}

async function buildBody(job) {
  if (job.text) return { text: job.text, tier: 'auto' };
  const res = await fetch(job.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`could not download file (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('file is larger than 10 MB');
  return {
    file_base64: buf.toString('base64'),
    filename: new URL(job.url).pathname.split('/').pop() || `${kind}.jpg`,
    content_type: contentTypeFor(job.url, res.headers.get('content-type')),
    tier: 'auto',
  };
}

for (const job of jobs) {
  try {
    const body = await buildBody(job);
    const res = await fetch(ENDPOINTS[kind], {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'x-bizkernel-acquisition': 'apify_store',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false || data?.error) {
      throw new Error(data?.error?.message ?? data?.error ?? `parse failed (HTTP ${res.status})`);
    }
    const doc = data.data ?? data.result ?? data;
    await Actor.pushData({
      source: job.source,
      kind,
      ok: true,
      merchant: doc?.merchant?.name ?? doc?.seller?.name ?? doc?.merchant ?? null,
      currency: doc?.currency ?? null,
      total: doc?.total ?? doc?.totals?.total ?? null,
      document: doc,
    });
    await Actor.charge({ eventName });
  } catch (err) {
    log.warning(`${job.source}: ${err.message}`);
    await Actor.pushData({ source: job.source, kind, ok: false, error: err.message });
  }
}
await Actor.exit();
