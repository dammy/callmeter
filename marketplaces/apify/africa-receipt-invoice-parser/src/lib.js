// Pure logic for the Africa Receipt & Invoice Parser Actor.
// No Apify SDK import here, so every function can be unit tested with node:test.

import { createHash } from 'node:crypto';

export const DOCUMENT_TYPES = ['receipt', 'invoice'];
export const EVENT_FOR_TYPE = { receipt: 'receipt-parsed', invoice: 'invoice-parsed' };
export const COUNTRY_HINTS = ['NG', 'KE', 'GH', 'ZA'];
export const CURRENCY_HINTS = ['NGN', 'KES', 'GHS', 'ZAR', 'USD', 'EUR', 'GBP'];
export const DEFAULT_BASE_URL = 'https://api.callmeter.dev';
// The CallMeter server accepts JSON bodies up to 1 MiB today (Fastify default). Base64 adds a third,
// so the largest file that fits is about 740 KB. Raise CALLMETER_MAX_BODY_BYTES once the server's
// limit for /v1/docintel/* is raised.
export const DEFAULT_MAX_BODY_BYTES = 1_000_000;
export const HARD_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_CHARS = 500_000;
export const MAX_DOCUMENTS_CAP = 1000;
export const ACQUISITION_TAG = 'apify_store';

const SUPPORTED_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export class InputError extends Error {
  constructor(message, code = 'INVALID_DOCUMENT') {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Reads the operator configuration from environment variables (set as Actor secrets). */
export function readConfig(env) {
  const apiKey = (env.CALLMETER_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new ConfigError(
      'This Actor is not configured yet: the CALLMETER_API_KEY secret environment variable is missing. ' +
        'Nothing was charged.',
    );
  }
  const baseUrl = (env.CALLMETER_BASE_URL ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ConfigError(`CALLMETER_BASE_URL is not a valid URL: ${baseUrl}`);
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new ConfigError('CALLMETER_BASE_URL must use https.');
  }
  const maxBodyBytes = Number(env.CALLMETER_MAX_BODY_BYTES ?? DEFAULT_MAX_BODY_BYTES);
  if (!Number.isFinite(maxBodyBytes) || maxBodyBytes < 10_000) {
    throw new ConfigError('CALLMETER_MAX_BODY_BYTES must be a number of at least 10000.');
  }
  return {
    apiKey,
    baseUrl,
    maxBodyBytes,
    // Largest raw file that still fits once base64-encoded inside the JSON body.
    maxFileBytes: Math.min(HARD_MAX_FILE_BYTES, Math.floor(((maxBodyBytes - 2_000) * 3) / 4)),
  };
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function asList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InputError(`"${field}" must be a list.`);
  return value;
}

/**
 * Validates the Actor input and turns it into a flat list of jobs.
 * Throws InputError with a message the user can act on.
 */
export function normalizeInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const documentType = String(input.documentType ?? input.kind ?? 'receipt').toLowerCase();
  if (!DOCUMENT_TYPES.includes(documentType)) {
    throw new InputError(`"documentType" must be "receipt" or "invoice", got "${documentType}".`);
  }

  let countryHint = input.countryHint ? String(input.countryHint).toUpperCase() : null;
  if (countryHint === 'AUTO' || countryHint === '') countryHint = null;
  if (countryHint && !COUNTRY_HINTS.includes(countryHint)) {
    throw new InputError(`"countryHint" must be one of ${COUNTRY_HINTS.join(', ')} or empty.`);
  }
  let currencyHint = input.currencyHint ? String(input.currencyHint).toUpperCase() : null;
  if (currencyHint === 'AUTO' || currencyHint === '') currencyHint = null;
  if (currencyHint && !CURRENCY_HINTS.includes(currencyHint)) {
    throw new InputError(`"currencyHint" must be one of ${CURRENCY_HINTS.join(', ')} or empty.`);
  }

  const jobs = [];
  for (const [i, u] of asList(input.fileUrls, 'fileUrls').entries()) {
    const url = typeof u === 'object' && u !== null ? String(u.url ?? '') : String(u ?? '');
    if (!url.trim()) continue;
    if (!isHttpUrl(url.trim())) throw new InputError(`fileUrls[${i}] is not an http(s) link: ${url}`);
    jobs.push({ source: url.trim(), sourceType: 'url', url: url.trim() });
  }
  for (const [i, u] of asList(input.uploadedFiles, 'uploadedFiles').entries()) {
    const url = String(u ?? '').trim();
    if (!url) continue;
    if (!isHttpUrl(url)) throw new InputError(`uploadedFiles[${i}] is not a link to an uploaded file.`);
    jobs.push({ source: `upload[${i}]`, sourceType: 'upload', url });
  }
  for (const [i, f] of asList(input.base64Files, 'base64Files').entries()) {
    if (!f || typeof f !== 'object' || typeof f.data !== 'string' || !f.data.trim()) {
      throw new InputError(`base64Files[${i}] must be an object with a non-empty "data" string.`);
    }
    jobs.push({
      source: f.filename ? String(f.filename) : `base64[${i}]`,
      sourceType: 'base64',
      base64: f.data,
      filename: f.filename ? String(f.filename) : undefined,
      contentType: f.contentType ? String(f.contentType).toLowerCase() : undefined,
    });
  }
  for (const [i, t] of asList(input.texts, 'texts').entries()) {
    const text = String(t ?? '');
    if (!text.trim()) continue;
    if (text.length > MAX_TEXT_CHARS) throw new InputError(`texts[${i}] is longer than ${MAX_TEXT_CHARS} characters.`);
    jobs.push({ source: `text[${i}]`, sourceType: 'text', text });
  }

  if (jobs.length === 0) {
    throw new InputError('Give at least one document: a file URL, an uploaded file, a base64 file or a text.');
  }
  const maxDocuments = input.maxDocuments === undefined ? 100 : Number(input.maxDocuments);
  if (!Number.isInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > MAX_DOCUMENTS_CAP) {
    throw new InputError(`"maxDocuments" must be a whole number from 1 to ${MAX_DOCUMENTS_CAP}.`);
  }
  const maxConcurrency = input.maxConcurrency === undefined ? 2 : Number(input.maxConcurrency);
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 5) {
    throw new InputError('"maxConcurrency" must be a whole number from 1 to 5.');
  }
  return {
    documentType,
    eventName: EVENT_FOR_TYPE[documentType],
    countryHint,
    currencyHint,
    includeFullDocument: input.includeFullDocument !== false,
    maxConcurrency,
    jobs: jobs.slice(0, maxDocuments),
    skipped: Math.max(0, jobs.length - maxDocuments),
  };
}

/** Detects a supported MIME type from the first bytes of a file. */
export function sniffMime(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return 'application/pdf';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp' && /hei|mif|avif/.test(buf.toString('ascii', 8, 12))) return 'image/heic';
  return null;
}

export function resolveMime(buf, declared) {
  const sniffed = sniffMime(buf);
  if (sniffed === 'image/heic') {
    throw new InputError('HEIC/AVIF images are not supported. Convert the photo to JPEG or PNG first.');
  }
  if (sniffed) return sniffed;
  const d = (declared ?? '').split(';')[0].trim().toLowerCase();
  if (SUPPORTED_MIME.includes(d)) return d;
  throw new InputError('Unsupported file type. Send a JPEG, PNG, WEBP or PDF file, or the document text.');
}

export function decodeBase64(data) {
  const cleaned = String(data).replace(/^data:[^;,]+;base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(cleaned)) throw new InputError('base64 data is not valid base64.');
  return Buffer.from(cleaned, 'base64');
}

export function filenameFromUrl(url, fallback) {
  try {
    const last = new URL(url).pathname.split('/').pop();
    return last ? decodeURIComponent(last).slice(0, 200) : fallback;
  } catch {
    return fallback;
  }
}

/** Builds the CallMeter request body for a file or text and checks it fits the size limit. */
export function buildRequestBody({ text, bytes, filename, contentType }, config) {
  if (text !== undefined) {
    const body = JSON.stringify({ text, tier: 'auto' });
    if (Buffer.byteLength(body) > config.maxBodyBytes) {
      throw new InputError(`Text is too long for one request (limit about ${Math.floor(config.maxBodyBytes / 1000)} KB).`);
    }
    return body;
  }
  if (!bytes || bytes.length === 0) throw new InputError('The file is empty.');
  if (bytes.length > config.maxFileBytes) {
    throw new InputError(
      `File is ${Math.ceil(bytes.length / 1024)} KB; the current limit is ${Math.floor(config.maxFileBytes / 1024)} KB per file. ` +
        'Resize or compress the image (1200-1600 px on the long side is plenty), or send the document text.',
      'FILE_TOO_LARGE',
    );
  }
  const body = JSON.stringify({
    file_base64: bytes.toString('base64'),
    filename: filename || 'document',
    content_type: contentType,
    tier: 'auto',
  });
  if (Buffer.byteLength(body) > config.maxBodyBytes) {
    throw new InputError(`File is too large for one request (limit ${Math.floor(config.maxFileBytes / 1024)} KB).`, 'FILE_TOO_LARGE');
  }
  return body;
}

/** A stable, unguessable idempotency key for one document in one run. */
export function idempotencyKey(runId, index, source) {
  const h = createHash('sha256').update(`${runId}\u0000${index}\u0000${source}`).digest('hex').slice(0, 32);
  return `apify_${h}`;
}

function looksLikeDocument(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && ('doc_type' in v || 'total' in v || 'line_items' in v));
}

/**
 * Pulls the extracted document out of the CallMeter gateway envelope:
 * { ok: true, skill, requestId, payment, data: { upstream, status, result: <document> } }.
 * Tolerates one extra wrapper level from the upstream service.
 */
export function extractDocument(body) {
  const result = body?.data?.result ?? body?.result ?? body?.data;
  if (looksLikeDocument(result)) return result;
  for (const k of ['data', 'result', 'document']) {
    if (looksLikeDocument(result?.[k])) return result[k];
  }
  return null;
}

function num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/**
 * True when the service actually found something billable: a positive total, or at least one line
 * item with an amount. The service answers garbage input with null/0 totals rather than guessing,
 * and those answers are not charged to the user.
 */
export function isUsableExtraction(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const total = num(doc.total);
  if (total !== null && total > 0) return true;
  const items = Array.isArray(doc.line_items) ? doc.line_items : [];
  return items.some((it) => {
    const a = num(it?.amount ?? it?.total ?? it?.line_total);
    return a !== null && a > 0;
  });
}

/**
 * Classifies a CallMeter HTTP answer.
 * kind: 'success' | 'empty' | 'retry' | 'fatal' | 'document_error'
 */
export function classifyResponse(status, body, headers = {}) {
  const errCode = typeof body?.error === 'string' ? body.error : body?.code ?? null;
  if (status >= 200 && status < 300) {
    if (body?.ok === false) {
      return { kind: 'document_error', code: errCode ?? 'NOT_OK', message: body?.message ?? 'The service could not parse this document.' };
    }
    const doc = extractDocument(body);
    if (!doc) return { kind: 'document_error', code: 'UNEXPECTED_RESPONSE', message: 'The service answered without a document.' };
    if (!isUsableExtraction(doc)) {
      return {
        kind: 'empty',
        code: 'NOTHING_EXTRACTED',
        message: 'No total or priced line items could be read from this document. It was not charged.',
        document: doc,
        requestId: body?.requestId ?? null,
      };
    }
    return { kind: 'success', document: doc, requestId: body?.requestId ?? null };
  }
  if (status === 401 || status === 403) {
    return { kind: 'fatal', code: 'SERVICE_AUTH', message: 'The parsing service rejected this Actor\'s credentials. The operator has been alerted by this failed run; you were not charged.' };
  }
  if (status === 402) {
    return {
      kind: 'fatal',
      code: errCode === 'SPEND_CEILING' ? 'SERVICE_DAILY_LIMIT' : 'SERVICE_CAPACITY',
      message: 'The parsing service has reached this channel\'s capacity for now. You were not charged for unprocessed documents. Please try again later.',
    };
  }
  if (status === 429 || status === 502 || status === 503 || status === 504) {
    const ra = Number(headers['retry-after'] ?? headers['Retry-After']);
    return { kind: 'retry', code: errCode ?? `HTTP_${status}`, retryAfterMs: Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : null, message: 'The parsing service is busy or could not complete the request.' };
  }
  if (status === 413) return { kind: 'document_error', code: 'FILE_TOO_LARGE', message: 'The file is too large for the service. Resize or compress it and try again.' };
  return {
    kind: 'document_error',
    code: errCode ?? `HTTP_${status}`,
    message: typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : `The service could not parse this document (HTTP ${status}).`,
  };
}

/** Flattens the extracted document into one dataset row. */
export function toDatasetRow({ job, documentType, document, requestId, countryHint, currencyHint, includeFullDocument }) {
  const doc = document ?? {};
  const tax = doc.tax && typeof doc.tax === 'object' ? doc.tax : {};
  const merchant = doc.merchant && typeof doc.merchant === 'object' ? doc.merchant : {};
  const docCurrency = typeof doc.currency === 'string' && /^[A-Z]{3}$/.test(doc.currency) ? doc.currency : null;
  const warnings = Array.isArray(doc.warnings) ? doc.warnings.map(String) : [];
  let currency = docCurrency;
  let currencySource = docCurrency ? 'document' : null;
  if (!docCurrency && currencyHint) {
    currency = currencyHint;
    currencySource = 'hint';
  } else if (docCurrency && currencyHint && docCurrency !== currencyHint) {
    warnings.push(`currency on document (${docCurrency}) differs from currencyHint (${currencyHint})`);
  }
  const docCountry = merchant.country ?? doc.locale_hints?.country ?? null;
  const items = Array.isArray(doc.line_items) ? doc.line_items : [];
  const row = {
    source: job.source,
    sourceType: job.sourceType,
    documentType,
    ok: true,
    detectedDocType: doc.doc_type ?? null,
    merchantName: merchant.name ?? (typeof doc.merchant === 'string' ? doc.merchant : null),
    merchantTaxId: merchant.tax_id ?? null,
    documentNumber: doc.document_id ?? null,
    issuedAt: doc.issued_at ?? null,
    country: docCountry ?? countryHint ?? null,
    countrySource: docCountry ? 'document' : countryHint ? 'hint' : null,
    currency,
    currencySource,
    subtotal: num(doc.subtotal),
    vatRate: num(tax.vat_rate ?? tax.rate),
    vatAmount: num(tax.vat_amount ?? tax.amount),
    total: num(doc.total),
    lineItemCount: items.length,
    confidence: num(doc.confidence?.overall),
    warnings,
    requestId: requestId ?? null,
    error: null,
    errorCode: null,
    processedAt: new Date().toISOString(),
  };
  if (includeFullDocument) row.document = doc;
  return row;
}

export function errorRow({ job, documentType, code, message, requestId = null }) {
  return {
    source: job.source,
    sourceType: job.sourceType,
    documentType,
    ok: false,
    total: null,
    currency: null,
    merchantName: null,
    warnings: [],
    requestId,
    error: message,
    errorCode: code,
    processedAt: new Date().toISOString(),
  };
}

export class FatalServiceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FatalServiceError';
    this.code = code;
  }
}

/**
 * Processes one document end to end.
 * deps:
 *   loadBytes(job) -> { bytes, contentType, filename }   (download or decode; throws InputError)
 *   post(body, idempotencyKey) -> { status, body, headers } (calls CallMeter)
 *   push(row, eventName?) -> Promise                      (Actor.pushData; with eventName it charges)
 *   sleep(ms)
 * The billable event name is passed to push() only for a usable extraction, so a user is charged
 * exactly once per successfully parsed document and never for failures.
 * Throws FatalServiceError for errors that should stop the whole run (after pushing an error row).
 */
export async function processDocument({ job, index, runId, settings, config, deps, maxAttempts = 3 }) {
  const { documentType, eventName } = settings;
  let body;
  try {
    if (job.sourceType === 'text') {
      body = buildRequestBody({ text: job.text }, config);
    } else {
      const loaded = await deps.loadBytes(job, config);
      body = buildRequestBody(loaded, config);
    }
  } catch (err) {
    const row = errorRow({ job, documentType, code: err instanceof InputError ? err.code : 'DOWNLOAD_FAILED', message: err.message });
    await deps.push(row);
    return { status: 'failed', row };
  }

  const key = idempotencyKey(runId, index, job.source);
  let verdict;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let res;
    try {
      res = await deps.post(body, key);
      verdict = classifyResponse(res.status, res.body, res.headers);
    } catch (err) {
      verdict = { kind: 'retry', code: 'NETWORK_ERROR', retryAfterMs: null, message: `Could not reach the parsing service: ${err.message}` };
    }
    if (verdict.kind !== 'retry') break;
    if (attempt < maxAttempts) await deps.sleep(verdict.retryAfterMs ?? 1000 * 3 ** (attempt - 1));
  }

  if (verdict.kind === 'success') {
    const row = toDatasetRow({ job, documentType, document: verdict.document, requestId: verdict.requestId, ...settings });
    row.billedEvent = eventName;
    const charge = await deps.push(row, eventName);
    return { status: 'charged', row, charge };
  }
  if (verdict.kind === 'retry') {
    const row = errorRow({ job, documentType, code: 'SERVICE_UNAVAILABLE', message: `${verdict.message} Gave up after ${maxAttempts} attempts. Not charged.` });
    await deps.push(row);
    return { status: 'failed', row };
  }
  const row = errorRow({ job, documentType, code: verdict.code, message: verdict.message, requestId: verdict.requestId ?? null });
  if (verdict.kind === 'empty' && settings.includeFullDocument) row.document = verdict.document;
  await deps.push(row);
  if (verdict.kind === 'fatal') throw new FatalServiceError(verdict.code, verdict.message);
  return { status: 'failed', row };
}

/**
 * Runs jobs with bounded concurrency. canStart() is checked before each job, so a run stops
 * starting new paid work once the user's max charge would be exceeded. A FatalServiceError
 * stops new work and is rethrown after in-flight jobs settle.
 */
export async function runPool(jobs, concurrency, worker, canStart = () => true) {
  let next = 0;
  let fatal = null;
  let stoppedForBudget = false;
  const results = new Array(jobs.length);
  async function lane() {
    while (!fatal && !stoppedForBudget && next < jobs.length) {
      if (!canStart()) {
        stoppedForBudget = true;
        break;
      }
      const i = next;
      next += 1;
      try {
        results[i] = await worker(jobs[i], i);
      } catch (err) {
        if (err instanceof FatalServiceError) fatal = err;
        else results[i] = { status: 'failed', error: err };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, lane));
  return { results, fatal, stoppedForBudget, notStarted: jobs.length - next };
}
