'use strict';

// Enforce Hostinger CloudLinux 2-thread libuv ceiling before any async I/O
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '2';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const config = require('./config/env');
const licenseKeys = require('./config/licenseKeys');
const { initSchema } = require('./config/schema');
const { createApp } = require('./app');

function claimSocketPath(socketPath) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  let stat;
  try {
    stat = fs.lstatSync(socketPath);
  } catch (err) {
    if (err.code === 'ENOENT') return Promise.resolve();
    throw err;
  }
  if (!stat.isSocket()) {
    return Promise.reject(new Error(`[server] LISTEN_SOCKET ${socketPath} exists and is not a socket`));
  }
  return new Promise((resolve, reject) => {
    const probe = net.connect(socketPath);
    probe.once('connect', () => {
      probe.destroy();
      reject(new Error(`[server] LISTEN_SOCKET ${socketPath} is already served by another process`));
    });
    probe.once('error', (err) => {
      if (err.code !== 'ECONNREFUSED') return reject(err);
      fs.unlinkSync(socketPath);
      resolve();
    });
  });
}

async function startServer() {
  await initSchema();
  const app = createApp();
  const bindHost = process.env.BIND_HOST || '127.0.0.1';
  const socketPath = config.LISTEN_SOCKET;

  if (socketPath) await claimSocketPath(socketPath);
  const listenArgs = socketPath ? [socketPath] : [config.PORT, bindHost];
  const where = socketPath ? `unix:${socketPath}` : `${bindHost}:${config.PORT}`;

  return new Promise((resolve) => {
    const server = app.listen(...listenArgs, () => {
      if (socketPath) fs.chmodSync(socketPath, 0o600);
      // eslint-disable-next-line no-console
      console.log(
        `[nexaspeech-control-api] listening on ${where} `
          + `(driver=${config.DB_DRIVER}, pool<=${config.MYSQL_POOL_LIMIT}, UV_THREADPOOL_SIZE=${process.env.UV_THREADPOOL_SIZE}, billing=${config.stripeMode})`
      );
      if (!config.isHardened && licenseKeys.holdsShippedKey()) {
        // eslint-disable-next-line no-console
        console.warn('[nexaspeech-control-api] WARNING: local environment holds the shipped production Ed25519 signing key');
      }
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[fatal] failed to boot NexaSpeech Control API:', err);
    process.exit(1);
  });
}

module.exports = { startServer };
