'use strict';

// Hostinger CloudLinux (~100 OS thread ceiling): pin libuv threadpool to 2 threads.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '2';
}

require('dotenv').config({ quiet: true });

const NODE_ENV = process.env.NODE_ENV || 'development';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

function isPrivateHost(url) {
  let host;
  try {
    host = new URL(String(url)).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || host === '127.0.0.1') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  return false;
}

const isProd = NODE_ENV === 'production';
const isLocalDeployment = isPrivateHost(FRONTEND_URL);
const isHardened = isProd || !isLocalDeployment;

module.exports = {
  NODE_ENV,
  FRONTEND_URL,
  isProd,
  isLocalDeployment,
  isHardened,
  isPrivateHost,
};
