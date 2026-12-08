'use strict';

const crypto = require('node:crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
const pubHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');

// eslint-disable-next-line no-console
console.log('# Server .env (NEVER commit):\nLICENSE_JWT_PRIVATE_KEY="' + pem.trim().replace(/\n/g, '\\n') + '"\n');
// eslint-disable-next-line no-console
console.log('# packaging/license-public-key.txt (compile into Tauri Rust):\n' + pubHex);
