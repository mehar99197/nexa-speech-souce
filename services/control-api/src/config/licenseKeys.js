'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const deployment = require('./deployment');

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX_LEN = 12;

function privateKeyFromSeed(seed) {
  return crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

function rawPublicKeyHex(publicKey) {
  return publicKey
    .export({ format: 'der', type: 'spki' })
    .subarray(SPKI_ED25519_PREFIX_LEN)
    .toString('hex');
}

function loadPrivateKey() {
  const pem = process.env.LICENSE_JWT_PRIVATE_KEY;
  if (pem) {
    const normalized = pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem;
    const key = crypto.createPrivateKey(normalized);
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error(`[config] LICENSE_JWT_PRIVATE_KEY must be Ed25519, got ${key.asymmetricKeyType}`);
    }
    return key;
  }
  if (deployment.isHardened) {
    throw new Error('[config] LICENSE_JWT_PRIVATE_KEY is required in hardened/public deployments');
  }
  // Deterministic local/test seed matching DEV_PUBLIC_KEY_HEX in desktop-tauri/src-tauri/src/license_guard.rs
  return privateKeyFromSeed(Buffer.alloc(32, 0x4e /* 'N' */));
}

const privateKey = loadPrivateKey();
const publicKey = crypto.createPublicKey(privateKey);
const publicKeyHex = rawPublicKeyHex(publicKey);

const SHIPPED_PUBLIC_KEY_FILE = path.join(__dirname, '..', '..', '..', '..', 'packaging', 'license-public-key.txt');

function holdsShippedKey() {
  try {
    const shipped = fs.readFileSync(SHIPPED_PUBLIC_KEY_FILE, 'utf8').trim().toLowerCase();
    return Boolean(shipped) && shipped === publicKeyHex;
  } catch {
    return false;
  }
}

module.exports = {
  privateKey,
  publicKey,
  publicKeyHex,
  rawPublicKeyHex,
  privateKeyFromSeed,
  holdsShippedKey,
};
