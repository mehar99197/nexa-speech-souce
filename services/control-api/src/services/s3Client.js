'use strict';

/**
 * Minimal S3-compatible client with real AWS Signature Version 4 signing
 * (overnight backend, Phase 2). Pure `node:crypto` + `fetch` — no AWS SDK.
 *
 * Used for:
 * - Query-string presigned URLs (UploadPart / PutObject / GetObject)
 * - Header-signed API calls (CreateMultipartUpload, CompleteMultipartUpload,
 *   AbortMultipartUpload, PutObject)
 *
 * When R2 credentials are unset (`R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`
 * / `R2_ENDPOINT`), `isConfigured()` is false and media routes honestly
 * refuse with `R2_NOT_CONFIGURED` instead of issuing stub signatures.
 *
 * SigV4 correctness is regression-tested against the published AWS test
 * vector (`get-vanilla`): see test/overnightBackend.test.js. This code has
 * NOT been verified against live R2 — only against mocked S3-compatible
 * endpoints — and that is labelled on every response that depends on it
 * until a live check lands.
 */

const crypto = require('node:crypto');
const config = require('../config/env');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function amzDate(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `T${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`
  );
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds the SigV4 canonical request + signature for one request.
 * Returns { authorization, canonicalRequest, stringToSign, signature } for
 * header auth, or { url, signature } for query-string presigning.
 */
function signRequest({
  method,
  url,
  headers = {},
  body = Buffer.alloc(0),
  accessKey,
  secretKey,
  region,
  service = 's3',
  date = new Date(),
  expiresSec = null, // set => query-string presigning (UNSIGNED-PAYLOAD)
}) {
  const parsed = new URL(url);
  const datetime = amzDate(date);
  const dateStamp = datetime.slice(0, 8);
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;

  const sortedHeaderNames = Object.keys(headers)
    .map((h) => h.toLowerCase())
    .sort();
  const canonicalHeaders = sortedHeaderNames
    .map((h) => {
      const original = Object.keys(headers).find((k) => k.toLowerCase() === h);
      return `${h}:${String(headers[original]).trim().replace(/\s+/g, ' ')}\n`;
    })
    .join('');
  const signedHeaders = sortedHeaderNames.join(';');

  const queryParams = new Map();
  for (const [k, v] of parsed.searchParams) queryParams.set(k, v);
  if (expiresSec !== null) {
    queryParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256');
    queryParams.set('X-Amz-Credential', `${accessKey}/${scope}`);
    queryParams.set('X-Amz-Date', datetime);
    queryParams.set('X-Amz-Expires', String(expiresSec));
    queryParams.set('X-Amz-SignedHeaders', signedHeaders);
  }
  const canonicalQuery = [...queryParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalUri = parsed.pathname
    .split('/')
    .map((seg) => encodeRfc3986(decodeURIComponent(seg)))
    .join('/') || '/';

  const payloadHash = expiresSec !== null ? 'UNSIGNED-PAYLOAD' : sha256Hex(body);
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = ['AWS4-HMAC-SHA256', datetime, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  if (expiresSec !== null) {
    queryParams.set('X-Amz-Signature', signature);
    const signedQuery = [...queryParams.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');
    return {
      url: `${parsed.origin}${parsed.pathname}?${signedQuery}`,
      signature,
      canonicalRequest,
      stringToSign,
    };
  }

  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signature,
    canonicalRequest,
    stringToSign,
  };
}

function r2Config(cfg = config) {
  return {
    endpoint: cfg.R2_ENDPOINT,
    bucket: cfg.R2_BUCKET,
    accessKey: cfg.R2_ACCESS_KEY_ID,
    secretKey: cfg.R2_SECRET_ACCESS_KEY,
    region: cfg.R2_REGION || 'auto',
  };
}

function isConfigured(cfg = config) {
  const c = r2Config(cfg);
  return Boolean(c.endpoint && c.accessKey && c.secretKey && c.bucket);
}

function objectUrl(cfg, key) {
  const c = r2Config(cfg);
  return `${c.endpoint.replace(/\/+$/, '')}/${c.bucket}/${key.split('/').map(encodeRfc3986).join('/')}`;
}

// Injectable fetch (tests substitute a mocked S3-compatible endpoint).
let fetchImpl = (...args) => fetch(...args);
function setFetchImpl(fn) {
  fetchImpl = fn;
}

async function s3Call({ method, url, body = null, contentType = null, cfg = config }) {
  const c = r2Config(cfg);
  const bodyBuf = body === null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = { host: new URL(url).host, 'x-amz-date': amzDate() };
  if (contentType) headers['content-type'] = contentType;
  if (bodyBuf.length > 0) headers['content-length'] = String(bodyBuf.length);
  const { authorization } = signRequest({
    method,
    url,
    headers,
    body: bodyBuf,
    accessKey: c.accessKey,
    secretKey: c.secretKey,
    region: c.region,
    service: 's3',
  });
  const resp = await fetchImpl(url, {
    method,
    headers: { ...headers, authorization },
    body: bodyBuf.length > 0 ? bodyBuf : undefined,
  });
  const text = await resp.text();
  if (!resp.ok) {
    const err = new Error(`S3 upstream HTTP ${resp.status}: ${text.slice(0, 300)}`);
    err.status = resp.status;
    err.upstreamBody = text;
    throw err;
  }
  return text;
}

function extractXmlTag(xml, tag) {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml || '');
  return m ? m[1] : null;
}

const s3Client = {
  signRequest,
  r2Config,
  isConfigured,
  objectUrl,
  setFetchImpl,

  /** Query-presigned PUT (single-part upload, e.g. ephemeral refs). */
  presignPutObject({ key, expiresSec = 600, cfg = config }) {
    const c = r2Config(cfg);
    const url = objectUrl(cfg, key);
    const { url: signed } = signRequest({
      method: 'PUT',
      url,
      headers: { host: new URL(url).host },
      accessKey: c.accessKey,
      secretKey: c.secretKey,
      region: c.region,
      service: 's3',
      expiresSec,
    });
    return signed;
  },

  /** Query-presigned GET (worker source-media download). */
  presignGetObject({ key, expiresSec = 900, cfg = config }) {
    const c = r2Config(cfg);
    const url = objectUrl(cfg, key);
    const { url: signed } = signRequest({
      method: 'GET',
      url,
      headers: { host: new URL(url).host },
      accessKey: c.accessKey,
      secretKey: c.secretKey,
      region: c.region,
      service: 's3',
      expiresSec,
    });
    return signed;
  },

  /** Query-presigned UploadPart URL for one multipart part. */
  presignUploadPart({ key, uploadId, partNumber, expiresSec = 900, cfg = config }) {
    const c = r2Config(cfg);
    const base = `${objectUrl(cfg, key)}?partNumber=${partNumber}&uploadId=${encodeRfc3986(uploadId)}`;
    const { url: signed } = signRequest({
      method: 'PUT',
      url: base,
      headers: { host: new URL(base).host },
      accessKey: c.accessKey,
      secretKey: c.secretKey,
      region: c.region,
      service: 's3',
      expiresSec,
    });
    return signed;
  },

  async createMultipartUpload({ key, contentType = 'application/octet-stream', cfg = config }) {
    const url = `${objectUrl(cfg, key)}?uploads`;
    const xml = await s3Call({ method: 'POST', url, cfg });
    const uploadId = extractXmlTag(xml, 'UploadId');
    if (!uploadId) throw new Error('S3 CreateMultipartUpload returned no UploadId');
    return uploadId;
  },

  async completeMultipartUpload({ key, uploadId, parts, cfg = config }) {
    const url = `${objectUrl(cfg, key)}?uploadId=${encodeRfc3986(uploadId)}`;
    const body =
      `<CompleteMultipartUpload>` +
      parts
        .map((p) => `<Part><PartNumber>${Number(p.partNumber)}</PartNumber><ETag>${String(p.etag)}</ETag></Part>`)
        .join('') +
      `</CompleteMultipartUpload>`;
    const xml = await s3Call({ method: 'POST', url, body, contentType: 'application/xml', cfg });
    return { etag: extractXmlTag(xml, 'ETag'), location: extractXmlTag(xml, 'Location') };
  },

  async abortMultipartUpload({ key, uploadId, cfg = config }) {
    const url = `${objectUrl(cfg, key)}?uploadId=${encodeRfc3986(uploadId)}`;
    try {
      await s3Call({ method: 'DELETE', url, cfg });
    } catch (err) {
      // NoSuchUpload (404) means R2 already dropped it — abort is idempotent.
      if (err.status !== 404) throw err;
    }
    return true;
  },

  async putObject({ key, body, contentType = 'application/octet-stream', cfg = config }) {
    const url = objectUrl(cfg, key);
    await s3Call({ method: 'PUT', url, body, contentType, cfg });
    return true;
  },
};

module.exports = { ...s3Client, _internals: { amzDate, encodeRfc3986, sha256Hex } };
