import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigError,
  FatalServiceError,
  InputError,
  buildRequestBody,
  classifyResponse,
  decodeBase64,
  extractDocument,
  idempotencyKey,
  isUsableExtraction,
  normalizeInput,
  processDocument,
  readConfig,
  resolveMime,
  runPool,
  sniffMime,
  toDatasetRow,
} from '../src/lib.js';

const RECEIPT = {
  doc_type: 'receipt',
  merchant: { name: 'MAMA CHIKA PROVISIONS', tax_id: '01234567-0001', country: 'NG' },
  issued_at: '2026-09-12',
  currency: 'NGN',
  subtotal: 57500,
  tax: { vat_rate: 7.5, vat_amount: 4312.5 },
  total: 61812.5,
  line_items: [
    { description: 'Rice 50kg', amount: 48000 },
    { description: 'Palm oil 5L', amount: 9500 },
  ],
  confidence: { overall: 0.95 },
  warnings: [],
};
const envelope = (doc) => ({
  ok: true,
  skill: 'docintel.parse_receipt',
  requestId: 'apify_x',
  payment: { rail: 'credits', amount: 10, currency: 'credits' },
  data: { upstream: 'http://docintel/extract/receipt', status: 200, result: doc },
});
const CONFIG = readConfig({ CALLMETER_API_KEY: 'bf_live_test' });
const SETTINGS = normalizeInput({ documentType: 'receipt', texts: ['x'] });

// ---------- input validation ----------
test('normalizeInput: defaults to receipt and accepts legacy "kind"', () => {
  assert.equal(normalizeInput({ texts: ['a'] }).documentType, 'receipt');
  const s = normalizeInput({ kind: 'invoice', texts: ['a'] });
  assert.equal(s.documentType, 'invoice');
  assert.equal(s.eventName, 'invoice-parsed');
});

test('normalizeInput: rejects unknown document type, bad hints, bad URLs', () => {
  assert.throws(() => normalizeInput({ documentType: 'payslip', texts: ['a'] }), InputError);
  assert.throws(() => normalizeInput({ countryHint: 'US', texts: ['a'] }), InputError);
  assert.throws(() => normalizeInput({ currencyHint: 'XYZ', texts: ['a'] }), InputError);
  assert.throws(() => normalizeInput({ fileUrls: ['ftp://x/y.pdf'] }), InputError);
  assert.throws(() => normalizeInput({ fileUrls: 'https://x/y.pdf' }), InputError);
});

test('normalizeInput: needs at least one document; blank entries are ignored', () => {
  assert.throws(() => normalizeInput({}), /at least one document/);
  assert.throws(() => normalizeInput({ texts: ['  '], fileUrls: [''] }), /at least one document/);
});

test('normalizeInput: builds jobs from every source and caps at maxDocuments', () => {
  const s = normalizeInput({
    fileUrls: ['https://e.com/a.jpg', { url: 'https://e.com/b.pdf' }],
    uploadedFiles: ['https://api.apify.com/v2/key-value-stores/k/records/f'],
    base64Files: [{ data: 'JVBERi0x', filename: 'inv.pdf' }],
    texts: ['TOTAL 100'],
    maxDocuments: 4,
    countryHint: 'ng',
    currencyHint: 'ngn',
  });
  assert.deepEqual(s.jobs.map((j) => j.sourceType), ['url', 'url', 'upload', 'base64']);
  assert.equal(s.skipped, 1);
  assert.equal(s.countryHint, 'NG');
  assert.equal(s.currencyHint, 'NGN');
});

test('normalizeInput: base64 entries need a data string; limits are enforced', () => {
  assert.throws(() => normalizeInput({ base64Files: [{ filename: 'x' }] }), InputError);
  assert.throws(() => normalizeInput({ texts: ['a'], maxDocuments: 0 }), InputError);
  assert.throws(() => normalizeInput({ texts: ['a'], maxConcurrency: 9 }), InputError);
});

// ---------- config ----------
test('readConfig: missing key is a clear ConfigError; https enforced; file limit derived', () => {
  assert.throws(() => readConfig({}), ConfigError);
  assert.throws(() => readConfig({ CALLMETER_API_KEY: 'k', CALLMETER_BASE_URL: 'http://evil.example' }), ConfigError);
  const c = readConfig({ CALLMETER_API_KEY: ' k ' });
  assert.equal(c.apiKey, 'k');
  assert.equal(c.baseUrl, 'https://api.callmeter.dev');
  assert.ok(c.maxFileBytes > 700_000 && c.maxFileBytes < 750_000, String(c.maxFileBytes));
});

// ---------- files ----------
test('sniffMime / resolveMime: magic bytes win, HEIC is refused with advice', () => {
  assert.equal(sniffMime(Buffer.from('%PDF-1.4')), 'application/pdf');
  assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0])), 'image/png');
  assert.equal(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(resolveMime(Buffer.from('%PDF-1.4'), 'image/jpeg'), 'application/pdf');
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]);
  assert.throws(() => resolveMime(heic, 'image/heic'), /HEIC/);
  assert.throws(() => resolveMime(Buffer.from('hello'), 'text/html'), /Unsupported/);
});

test('decodeBase64 strips data URIs and rejects junk', () => {
  assert.equal(decodeBase64('data:application/pdf;base64,JVBERi0x').toString(), '%PDF-1');
  assert.throws(() => decodeBase64('not base64!!'), InputError);
});

test('buildRequestBody: text and file bodies; oversize files refused before any call', () => {
  assert.deepEqual(JSON.parse(buildRequestBody({ text: 'Total 5' }, CONFIG)), { text: 'Total 5', tier: 'auto' });
  const b = JSON.parse(buildRequestBody({ bytes: Buffer.from('%PDF-1.4'), filename: 'a.pdf', contentType: 'application/pdf' }, CONFIG));
  assert.equal(b.content_type, 'application/pdf');
  assert.equal(Buffer.from(b.file_base64, 'base64').toString(), '%PDF-1.4');
  assert.throws(() => buildRequestBody({ bytes: Buffer.alloc(CONFIG.maxFileBytes + 1, 1), contentType: 'image/png' }, CONFIG), (e) => e.code === 'FILE_TOO_LARGE' && /limit is/.test(e.message));
  assert.throws(() => buildRequestBody({ bytes: Buffer.alloc(0) }, CONFIG), /empty/);
});

test('idempotencyKey is stable per run+document and differs across runs', () => {
  assert.equal(idempotencyKey('r1', 0, 's'), idempotencyKey('r1', 0, 's'));
  assert.notEqual(idempotencyKey('r1', 0, 's'), idempotencyKey('r2', 0, 's'));
  assert.match(idempotencyKey('r1', 0, 's'), /^apify_[0-9a-f]{32}$/);
});

// ---------- response mapping ----------
test('extractDocument unwraps the gateway envelope (data.result) and one extra level', () => {
  assert.equal(extractDocument(envelope(RECEIPT)).total, 61812.5);
  assert.equal(extractDocument(envelope({ data: RECEIPT })).total, 61812.5);
  assert.equal(extractDocument({ ok: true, data: { upstream: 'x', status: 200, result: 'oops' } }), null);
});

test('isUsableExtraction: positive total or priced line items only', () => {
  assert.equal(isUsableExtraction(RECEIPT), true);
  assert.equal(isUsableExtraction({ ...RECEIPT, total: null }), true);
  assert.equal(isUsableExtraction({ total: 0, line_items: [] }), false);
  assert.equal(isUsableExtraction({ total: null, line_items: [{ description: 'x' }] }), false);
});

test('classifyResponse covers success, empty, retry, fatal and document errors', () => {
  assert.equal(classifyResponse(200, envelope(RECEIPT)).kind, 'success');
  assert.equal(classifyResponse(200, envelope({ doc_type: 'unknown', total: 0, line_items: [] })).kind, 'empty');
  assert.equal(classifyResponse(200, { ok: false, error: 'X' }).kind, 'document_error');
  assert.equal(classifyResponse(401, { error: 'unknown api key' }).kind, 'fatal');
  assert.equal(classifyResponse(402, { error: 'SPEND_CEILING' }).code, 'SERVICE_DAILY_LIMIT');
  assert.equal(classifyResponse(402, { error: 'PAYMENT_REQUIRED' }).code, 'SERVICE_CAPACITY');
  const r = classifyResponse(503, { error: 'PAID_TRAFFIC_DRAINING' }, { 'retry-after': '5' });
  assert.equal(r.kind, 'retry');
  assert.equal(r.retryAfterMs, 5000);
  assert.equal(classifyResponse(429, {}).kind, 'retry');
  assert.equal(classifyResponse(413, {}).code, 'FILE_TOO_LARGE');
  assert.equal(classifyResponse(422, { error: 'EMPTY_INPUT' }).code, 'EMPTY_INPUT');
});

test('toDatasetRow flattens the document and applies hints honestly', () => {
  const row = toDatasetRow({ job: { source: 's', sourceType: 'text' }, documentType: 'receipt', document: RECEIPT, requestId: 'r', countryHint: null, currencyHint: 'KES', includeFullDocument: false });
  assert.equal(row.merchantName, 'MAMA CHIKA PROVISIONS');
  assert.equal(row.currency, 'NGN');
  assert.equal(row.currencySource, 'document');
  assert.equal(row.vatRate, 7.5);
  assert.equal(row.vatAmount, 4312.5);
  assert.equal(row.lineItemCount, 2);
  assert.equal(row.country, 'NG');
  assert.ok(row.warnings.some((w) => w.includes('differs from currencyHint')));
  assert.equal('document' in row, false);
  const noCur = toDatasetRow({ job: { source: 's', sourceType: 'text' }, documentType: 'receipt', document: { ...RECEIPT, currency: 'UNKNOWN', merchant: {} }, countryHint: 'GH', currencyHint: 'GHS', includeFullDocument: true });
  assert.equal(noCur.currency, 'GHS');
  assert.equal(noCur.currencySource, 'hint');
  assert.equal(noCur.country, 'GH');
  assert.equal(noCur.countrySource, 'hint');
  assert.ok(noCur.document);
});

// ---------- charging only on success ----------
function fakeDeps(responses) {
  const pushes = [];
  const posts = [];
  let i = 0;
  return {
    pushes,
    posts,
    deps: {
      loadBytes: async () => ({ bytes: Buffer.from('%PDF-1.4'), contentType: 'application/pdf', filename: 'a.pdf' }),
      post: async (body, key) => {
        posts.push({ body, key });
        const r = responses[Math.min(i, responses.length - 1)];
        i += 1;
        if (r instanceof Error) throw r;
        return r;
      },
      push: async (row, eventName) => {
        pushes.push({ row, eventName });
        return eventName ? { chargedCount: 1 } : undefined;
      },
      sleep: async () => {},
    },
  };
}
const run = (job, deps, settings = SETTINGS) => processDocument({ job, index: 0, runId: 'run1', settings, config: CONFIG, deps });
const textJob = { source: 'text[0]', sourceType: 'text', text: 'Total 5' };

test('success: pushes one row with the billable event (charge happens with the save)', async () => {
  const f = fakeDeps([{ status: 200, body: envelope(RECEIPT), headers: {} }]);
  const r = await run(textJob, f.deps);
  assert.equal(r.status, 'charged');
  assert.equal(f.pushes.length, 1);
  assert.equal(f.pushes[0].eventName, 'receipt-parsed');
  assert.equal(f.pushes[0].row.ok, true);
  assert.equal(f.pushes[0].row.billedEvent, 'receipt-parsed');
});

test('invoice run charges the invoice event', async () => {
  const s = normalizeInput({ documentType: 'invoice', texts: ['x'] });
  const f = fakeDeps([{ status: 200, body: envelope({ ...RECEIPT, doc_type: 'tax_invoice' }), headers: {} }]);
  await run(textJob, f.deps, s);
  assert.equal(f.pushes[0].eventName, 'invoice-parsed');
});

test('empty extraction, 4xx, unreadable file and download failure are never charged', async () => {
  for (const resp of [
    { status: 200, body: envelope({ doc_type: 'unknown', total: 0, line_items: [] }), headers: {} },
    { status: 422, body: { error: 'EMPTY_INPUT' }, headers: {} },
    { status: 200, body: { ok: false, error: 'X' }, headers: {} },
  ]) {
    const f = fakeDeps([resp]);
    const r = await run(textJob, f.deps);
    assert.equal(r.status, 'failed');
    assert.equal(f.pushes.length, 1);
    assert.equal(f.pushes[0].eventName, undefined);
    assert.equal(f.pushes[0].row.ok, false);
  }
  const f = fakeDeps([{ status: 200, body: envelope(RECEIPT), headers: {} }]);
  f.deps.loadBytes = async () => {
    throw new Error('Could not download the file (HTTP 404).');
  };
  const r = await run({ source: 'u', sourceType: 'url', url: 'https://e.com/a.jpg' }, f.deps);
  assert.equal(r.status, 'failed');
  assert.equal(f.posts.length, 0, 'no paid call when the file cannot be loaded');
  assert.equal(f.pushes[0].row.errorCode, 'DOWNLOAD_FAILED');
  assert.equal(f.pushes[0].eventName, undefined);
});

test('retries busy answers with the same idempotency key, then charges once on success', async () => {
  const f = fakeDeps([
    { status: 503, body: { error: 'PAID_TRAFFIC_DRAINING' }, headers: { 'retry-after': '1' } },
    new Error('socket hang up'),
    { status: 200, body: envelope(RECEIPT), headers: {} },
  ]);
  const r = await run(textJob, f.deps);
  assert.equal(r.status, 'charged');
  assert.equal(f.posts.length, 3);
  assert.equal(new Set(f.posts.map((p) => p.key)).size, 1);
  assert.equal(f.pushes.filter((p) => p.eventName).length, 1);
});

test('gives up after 3 busy answers without charging', async () => {
  const f = fakeDeps([{ status: 429, body: {}, headers: {} }]);
  const r = await run(textJob, f.deps);
  assert.equal(r.status, 'failed');
  assert.equal(f.posts.length, 3);
  assert.equal(f.pushes[0].row.errorCode, 'SERVICE_UNAVAILABLE');
  assert.equal(f.pushes[0].eventName, undefined);
});

test('auth or capacity failure stops the run, uncharged', async () => {
  for (const status of [401, 402]) {
    const f = fakeDeps([{ status, body: { error: 'x' }, headers: {} }]);
    await assert.rejects(run(textJob, f.deps), FatalServiceError);
    assert.equal(f.pushes.length, 1);
    assert.equal(f.pushes[0].eventName, undefined);
  }
});

// ---------- pool ----------
test('runPool stops on budget and on fatal errors', async () => {
  let budget = 2;
  const p = await runPool([1, 2, 3, 4], 1, async (j) => j, () => budget-- > 0);
  assert.equal(p.stoppedForBudget, true);
  assert.equal(p.notStarted, 2);
  const q = await runPool([1, 2, 3], 1, async (j) => {
    if (j === 2) throw new FatalServiceError('SERVICE_AUTH', 'x');
    return j;
  });
  assert.ok(q.fatal);
  assert.equal(q.notStarted, 1);
});

// ---------- schemas stay in step with the code ----------
import { readFileSync } from 'node:fs';
const readJson = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('every dataset row field is described in .actor/dataset_schema.json', () => {
  const props = Object.keys(readJson('../.actor/dataset_schema.json').fields.properties);
  const ok = toDatasetRow({ job: { source: 's', sourceType: 'text' }, documentType: 'receipt', document: RECEIPT, includeFullDocument: true });
  ok.billedEvent = 'receipt-parsed';
  for (const k of [...Object.keys(ok), 'error', 'errorCode']) assert.ok(props.includes(k), `missing ${k}`);
  for (const view of Object.values(readJson('../.actor/dataset_schema.json').views)) {
    for (const f of view.transformation.fields) assert.ok(props.includes(f), `view field ${f}`);
  }
});

test('input schema fields are the ones normalizeInput reads, and the example input is valid', () => {
  const schema = readJson('../.actor/input_schema.json');
  assert.deepEqual(Object.keys(schema.properties).sort(), [
    'base64Files', 'countryHint', 'currencyHint', 'documentType', 'fileUrls', 'includeFullDocument', 'maxConcurrency', 'maxDocuments', 'texts', 'uploadedFiles',
  ]);
  const defaults = Object.fromEntries(Object.entries(schema.properties).filter(([, v]) => 'default' in v).map(([k, v]) => [k, v.default]));
  assert.equal(normalizeInput({ ...defaults, texts: ['Total 1'] }).countryHint, null);
  assert.equal(normalizeInput(readJson('../examples/input.example.json')).jobs.length, 1);
  assert.equal(normalizeInput(readJson('../examples/input.invoice.example.json')).eventName, 'invoice-parsed');
});

test('pricing reference names match the events the code charges', () => {
  const ppe = readJson('../.actor/pay_per_event.json');
  assert.ok(ppe['receipt-parsed'] && ppe['invoice-parsed']);
  assert.equal(ppe['receipt-parsed'].eventPriceUsd, 0.12);
  assert.equal(ppe['invoice-parsed'].eventPriceUsd, 0.18);
});
