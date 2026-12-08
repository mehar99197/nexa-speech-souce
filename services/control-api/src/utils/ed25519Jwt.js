'use strict';

const crypto = require('node:crypto');

const ALG = 'EdDSA';
const ED25519_SIGNATURE_BYTES = 64;

function b64u(buf) {
  return Buffer.from(buf).toString('base64url');
}

function encodeJson(val) {
  return b64u(JSON.stringify(val));
}

function sign(claims, privateKey, ttlSeconds) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = { alg: ALG, typ: 'JWT' };
  const payload = { ...claims, iat: issuedAt, exp: issuedAt + ttlSeconds };
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
  const signature = crypto.sign(null, Buffer.from(signingInput, 'ascii'), privateKey);
  return `${signingInput}.${b64u(signature)}`;
}

function verify(token, publicKey, { clockToleranceSeconds = 60 } = {}) {
  if (typeof token !== 'string') throw new Error('token must be a string');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error('malformed token');
  }

  let header;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    throw new Error('malformed header');
  }
  if (!header || header.alg !== ALG) {
    throw new Error(`unexpected algorithm ${header && header.alg}`);
  }

  const signature = Buffer.from(parts[2], 'base64url');
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    throw new Error('bad signature length');
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
  if (!crypto.verify(null, signingInput, publicKey, signature)) {
    throw new Error('signature does not verify');
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('malformed payload');
  }
  if (!payload || typeof payload !== 'object') throw new Error('malformed payload');
  if (typeof payload.exp !== 'number') throw new Error('missing exp');

  const now = Math.floor(Date.now() / 1000);
  if (now > payload.exp + clockToleranceSeconds) {
    throw new Error('token expired');
  }
  return payload;
}

module.exports = { sign, verify, ALG };
