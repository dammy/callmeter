// Africa Receipt & Invoice Parser: Apify pay-per-event Actor.
//
// Engine: each document is sent to the CallMeter document-extraction API
// (POST /v1/docintel/extract/{receipt|invoice}) with the operator's prepaid API key, held as the
// CALLMETER_API_KEY secret environment variable. The user pays through Apify pay-per-event:
// one "receipt-parsed" or "invoice-parsed" event per successfully parsed document, charged in the
// same call that saves the result to the dataset. Failed, rejected or empty documents are saved
// with ok:false and are never charged.
import { Actor, log } from 'apify';
import { randomUUID } from 'node:crypto';
import {
  ACQUISITION_TAG,
  ConfigError,
  FatalServiceError,
  InputError,
  decodeBase64,
  filenameFromUrl,
  normalizeInput,
  processDocument,
  readConfig,
  resolveMime,
  runPool,
} from './lib.js';

const DOWNLOAD_TIMEOUT_MS = 30_000;
const SERVICE_TIMEOUT_MS = 60_000;

await Actor.init();

let settings;
let config;
try {
  settings = normalizeInput((await Actor.getInput()) ?? {});
  config = readConfig(process.env);
} catch (err) {
  if (err instanceof InputError || err instanceof ConfigError) {
    await Actor.fail(err.message);
  }
  throw err;
}

const runId = process.env.ACTOR_RUN_ID || process.env.APIFY_ACTOR_RUN_ID || randomUUID();
const apifyToken = process.env.APIFY_TOKEN;

async function fetchWithTimeout(url, init, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res, cap) {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) {
    throw new InputError(`File is ${Math.ceil(declared / 1024)} KB; the current limit is ${Math.floor((cap - 1) / 1024)} KB per file. Resize or compress it, or send the document text.`, 'FILE_TOO_LARGE');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > cap) {
      throw new InputError(`File is larger than the current limit of ${Math.floor((cap - 1) / 1024)} KB per file. Resize or compress it, or send the document text.`, 'FILE_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function loadBytes(job, cfg) {
  if (job.sourceType === 'base64') {
    const bytes = decodeBase64(job.base64);
    return { bytes, contentType: resolveMime(bytes, job.contentType), filename: job.filename || 'document' };
  }
  const headers = {};
  const u = new URL(job.url);
  // Files uploaded through the input form live in the user's own Apify storage. Send the run's
  // token only to Apify's own API host, never anywhere else.
  if (apifyToken && u.protocol === 'https:' && u.hostname === 'api.apify.com') {
    headers.authorization = `Bearer ${apifyToken}`;
  }
  let res;
  try {
    res = await fetchWithTimeout(job.url, { redirect: 'follow', headers }, DOWNLOAD_TIMEOUT_MS);
  } catch (err) {
    throw new Error(`Could not download the file: ${err.name === 'AbortError' ? 'timed out' : err.message}`);
  }
  if (!res.ok) throw new Error(`Could not download the file (HTTP ${res.status}).`);
  // Allow one byte over the per-file limit so the size check can report it.
  const bytes = await readCapped(res, cfg.maxFileBytes + 1);
  return {
    bytes,
    contentType: resolveMime(bytes, res.headers.get('content-type')),
    filename: filenameFromUrl(job.url, settings.documentType),
  };
}

const endpoint = `${config.baseUrl}/v1/docintel/extract/${settings.documentType}`;

async function post(body, idempotencyKey) {
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': config.apiKey,
        'idempotency-key': idempotencyKey,
        'x-bizkernel-acquisition': ACQUISITION_TAG,
        'user-agent': 'apify-africa-receipt-invoice-parser/0.2',
      },
      body,
    },
    SERVICE_TIMEOUT_MS,
  );
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: 'NON_JSON_RESPONSE' };
  }
  return { status: res.status, body: json, headers: { 'retry-after': res.headers.get('retry-after') } };
}

const deps = {
  loadBytes,
  post,
  push: (row, eventName) => (eventName ? Actor.pushData(row, eventName) : Actor.pushData(row)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

// Budget guard: never start paid work that the user's "max cost per run" cannot cover.
const charging = Actor.getChargingManager();
let inFlight = 0;
function canStart() {
  let remaining = Infinity;
  try {
    remaining = charging.calculateMaxEventChargeCountWithinLimit(settings.eventName);
  } catch {
    remaining = Infinity; // not a pay-per-event run (e.g. a local test): no budget to enforce
  }
  if (remaining - inFlight < 1) return false;
  inFlight += 1;
  return true;
}

const total = settings.jobs.length;
let done = 0;
let charged = 0;
let failed = 0;
log.info(`Parsing ${total} ${settings.documentType}(s) with concurrency ${settings.maxConcurrency}.`);
if (settings.skipped) log.warning(`${settings.skipped} document(s) beyond maxDocuments were skipped.`);

const outcome = await runPool(
  settings.jobs,
  settings.maxConcurrency,
  async (job, index) => {
    try {
      const r = await processDocument({ job, index, runId, settings, config, deps });
      if (r.status === 'charged') charged += 1;
      else failed += 1;
      return r;
    } catch (err) {
      failed += 1;
      throw err;
    } finally {
      inFlight -= 1;
      done += 1;
      await Actor.setStatusMessage(`${done}/${total} done: ${charged} parsed, ${failed} not parsed (not charged)`).catch(() => undefined);
    }
  },
  canStart,
);

const summary =
  `${charged} parsed and charged, ${failed} not parsed (not charged)` +
  (outcome.notStarted ? `, ${outcome.notStarted} not started` : '');

if (outcome.fatal instanceof FatalServiceError) {
  log.error(`Stopped: ${outcome.fatal.code}`);
  await Actor.fail(`${outcome.fatal.message} (${summary})`);
} else if (outcome.stoppedForBudget) {
  await Actor.exit(`Stopped at your maximum cost per run. ${summary}.`);
} else {
  await Actor.exit(`Done. ${summary}.`);
}
