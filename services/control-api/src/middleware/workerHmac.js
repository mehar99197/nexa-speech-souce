'use strict';

const crypto = require('node:crypto');
const config = require('../config/env');
const { fail } = require('../utils/respond');

// SECURITY (round 2, N-12): replay protection + per-worker secrets.
//
// Old behaviour: timestamp ±300 s, no nonce — any intercepted signed request
// (claim, checkpoint, fail, complete) could be replayed verbatim for 5
// minutes, and one shared WORKER_HMAC_SECRET authenticated the whole fleet
// under any self-asserted worker_id.
//
// New behaviour (merged 2026-12-09 — security + backend agree on the
// mechanism, backend order kept so server and production client agree):
// 1. Every request must carry `X-Nexa-Worker-Nonce` (32 hex chars, unique
//    per request). The nonce is part of the signed canonical string, so a
//    signature cannot be transplanted onto a different nonce.
// 2. The server keeps a bounded in-process replay cache of seen
//    (workerId, nonce) hashes for the 300 s window; a repeat is rejected
//    401 WORKER_REPLAYED. (Single-process deployment only — see ADR-02.)
// 3. Per-worker secrets: `WORKER_HMAC_SECRETS='{"gpu-node-01": "…"}'`.
//    A listed worker must sign with its own secret; unlisted workers fall
//    back to the shared WORKER_HMAC_SECRET.

const REPLAY_WINDOW_SECONDS = 300;
const REPLAY_CACHE_MAX = 20000;
const seenNonces = new Map(); // replayKey -> expiresAtMs (insertion-ordered for FIFO prune)

function resolveWorkerSecret(workerId) {
  const perWorker = config.WORKER_HMAC_SECRETS || {};
  if (workerId && Object.prototype.hasOwnProperty.call(perWorker, workerId)) {
    return String(perWorker[workerId]);
  }
  return process.env.WORKER_HMAC_SECRET || config.WORKER_HMAC_SECRET;
}

function computeWorkerSignature({ workerId, timestampSec, nonce, method, path, rawBodyBuf, secret }) {
  const bodySha256 = crypto.createHash('sha256').update(rawBodyBuf || Buffer.alloc(0)).digest('hex');
  // The nonce is part of the signed canonical string: a captured request
  // cannot be replayed even inside the timestamp window, and two identical
  // requests in the same second have different signatures (the old
  // signature-only scheme rejected a legitimate same-second re-claim).
  // Canonical field order is (workerId, timestampSec, nonce) — this matches
  // the GPU worker client (workers/gpu-media-worker/app/worker.py).
  const canonical = `${workerId}\n${timestampSec}\n${nonce || ''}\n${String(method).toUpperCase()}\n${path}\n${bodySha256}`;
  return crypto.createHmac('sha256', String(secret)).update(canonical, 'utf8').digest('hex');
}

function replayKey(workerId, nonce) {
  // Keyed on (workerId, nonce) only — a nonce is single-use per worker, so
  // reusing it for a different body is a replay too, not just a re-send.
  return crypto.createHash('sha256').update(`${workerId}\n${nonce}`).digest('hex');
}

function pruneReplayCache(nowMs) {
  for (const [key, expiresAt] of seenNonces) {
    if (expiresAt <= nowMs) seenNonces.delete(key);
    else break; // insertion-ordered: later entries expire later (same TTL)
  }
  while (seenNonces.size > REPLAY_CACHE_MAX) {
    seenNonces.delete(seenNonces.keys().next().value);
  }
}

function requireWorkerHmac(req, res, next) {
  const workerId = String(req.headers['x-nexa-worker-id'] || '').trim();
  const tsRaw = String(req.headers['x-nexa-worker-ts'] || '').trim();
  const nonce = String(req.headers['x-nexa-worker-nonce'] || '').trim();
  const sig = String(req.headers['x-nexa-worker-sig'] || '').trim();

  if (!workerId || !tsRaw || !sig) {
    return fail(res, 'WORKER_AUTH_MISSING', 'Missing X-Nexa-Worker-* HMAC headers', 401);
  }
  if (!/^[0-9a-f]{32}$/i.test(nonce)) {
    return fail(res, 'WORKER_NONCE_MISSING', 'Missing or malformed X-Nexa-Worker-Nonce (32 hex chars)', 401);
  }

  const ts = Number(tsRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > REPLAY_WINDOW_SECONDS) {
    return fail(res, 'WORKER_CLOCK_SKEW', 'Worker timestamp outside 300s replay window', 401);
  }

  const rawBodyBuf = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  const fullPath = req.originalUrl.split('?')[0];
  const secret = resolveWorkerSecret(workerId);
  const expected = computeWorkerSignature({
    workerId,
    timestampSec: ts,
    nonce,
    method: req.method,
    path: fullPath,
    rawBodyBuf,
    secret,
  });

  const sigBuf = Buffer.from(sig, 'hex');
  const expBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return fail(res, 'WORKER_BAD_SIGNATURE', 'Worker HMAC-SHA256 signature verification failed', 401);
  }

  // Replay check AFTER signature verification (an attacker who cannot sign
  // cannot pollute the cache with a victim's nonce).
  const nowMs = Date.now();
  pruneReplayCache(nowMs);
  const key = replayKey(workerId, nonce);
  if (seenNonces.has(key)) {
    return fail(res, 'WORKER_REPLAYED', 'Worker request nonce already seen in this window', 401);
  }
  seenNonces.set(key, nowMs + REPLAY_WINDOW_SECONDS * 1000);

  req.workerId = workerId;
  return next();
}

module.exports = { computeWorkerSignature, requireWorkerHmac, resolveWorkerSecret, REPLAY_WINDOW_SECONDS };
