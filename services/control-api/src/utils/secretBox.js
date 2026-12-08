'use strict';

const crypto = require('node:crypto');
const config = require('../config/env');

const HKDF_INFO = 'nexaspeech-ai-providers-v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveKey(override) {
  if (override !== undefined) {
    return crypto.createHash('sha256').update(String(override)).digest();
  }
  const direct =
    process.env.AI_PROVIDER_ENCRYPTION_KEY ||
    process.env.SECRET_BOX_KEY ||
    config.AI_PROVIDER_ENCRYPTION_KEY ||
    config.SECRET_BOX_KEY;
  if (direct) {
    return crypto.createHash('sha256').update(String(direct)).digest();
  }
  // SECURITY: never silently derive the provider-key encryption key from
  // JWT_ADMIN_SECRET in a hardened deployment — that would let a leaked
  // admin JWT secret decrypt every stored upstream provider key. env.js
  // already refuses to boot hardened without SECRET_BOX_KEY; this is the
  // second line of defence if config is bypassed. In non-hardened local /
  // test runs the HKDF fallback keeps zero-config development working.
  if (config.isHardened) {
    throw new Error('[secretBox] AI_PROVIDER_ENCRYPTION_KEY / SECRET_BOX_KEY is required in hardened deployments');
  }
  const adminSecret = process.env.JWT_ADMIN_SECRET || config.JWT_ADMIN_SECRET;
  const ikm = Buffer.from(String(adminSecret || ''), 'utf8');
  return Buffer.from(
    crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(HKDF_INFO, 'utf8'), 32)
  );
}

function encryptSecret(plaintext, keyOverride) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(keyOverride), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64url')).join('.');
}

function decryptSecret(stored, keyOverride) {
  if (typeof stored !== 'string' || !stored) return null;
  const parts = stored.split('.');
  if (parts.length !== 3) return null;
  try {
    const [iv, tag, enc] = parts.map((p) => Buffer.from(p, 'base64url'));
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(keyOverride), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

module.exports = {
  HKDF_INFO,
  deriveKey,
  encryptSecret,
  decryptSecret,
};
