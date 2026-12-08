'use strict';

const crypto = require('node:crypto');
const config = require('../config/env');
const { fail } = require('../utils/respond');

function computeWorkerSignature({ workerId, timestampSec, method, path, rawBodyBuf, secret }) {
  const bodySha256 = crypto.createHash('sha256').update(rawBodyBuf || Buffer.alloc(0)).digest('hex');
  const canonical = `${workerId}\n${timestampSec}\n${String(method).toUpperCase()}\n${path}\n${bodySha256}`;
  return crypto.createHmac('sha256', String(secret)).update(canonical, 'utf8').digest('hex');
}

function requireWorkerHmac(req, res, next) {
  const workerId = String(req.headers['x-nexa-worker-id'] || '').trim();
  const tsRaw = String(req.headers['x-nexa-worker-ts'] || '').trim();
  const sig = String(req.headers['x-nexa-worker-sig'] || '').trim();

  if (!workerId || !tsRaw || !sig) {
    return fail(res, 'WORKER_AUTH_MISSING', 'Missing X-Nexa-Worker-* HMAC headers', 401);
  }

  const ts = Number(tsRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
    return fail(res, 'WORKER_CLOCK_SKEW', 'Worker timestamp outside 300s replay window', 401);
  }

  const rawBodyBuf = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  const fullPath = req.originalUrl.split('?')[0];
  const secret = process.env.WORKER_HMAC_SECRET || config.WORKER_HMAC_SECRET;
  const expected = computeWorkerSignature({
    workerId,
    timestampSec: ts,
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

  req.workerId = workerId;
  return next();
}

module.exports = { computeWorkerSignature, requireWorkerHmac };
