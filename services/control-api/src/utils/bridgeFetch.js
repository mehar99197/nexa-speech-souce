'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const config = require('../config/env');

function socketDirectory() {
  const override = String(process.env.BRIDGE_SOCKET_DIR || '').trim();
  if (override) return path.resolve(override);
  if (config.LISTEN_SOCKET) return path.dirname(path.resolve(config.LISTEN_SOCKET));
  return null;
}

function resolveBridgeSocket(urlString) {
  let u;
  try {
    u = new URL(String(urlString));
  } catch {
    return null;
  }
  if (u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return null;
  if (!/^\d+$/.test(u.port)) return null;
  const port = Number(u.port);
  const dir = socketDirectory();
  if (!dir || port < 1 || port > 65535) return null;

  const socketPath = path.join(dir, `bridge-${port}.sock`);
  try {
    if (!fs.statSync(socketPath).isSocket()) return null;
  } catch {
    return null;
  }
  return { socketPath, parsedUrl: u };
}

function fetchOverUnixSocket(socketPath, parsedUrl, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
    headers.host = parsedUrl.host;
  }
  let bodyBuf = null;
  if (options.body !== undefined && options.body !== null) {
    bodyBuf = Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8');
    headers['content-length'] = String(bodyBuf.length);
  }

  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath, method, path: `${parsedUrl.pathname}${parsedUrl.search}`, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const status = Number(res.statusCode) || 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: res.headers,
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            text: async () => buf.toString('utf8'),
            json: async () => JSON.parse(buf.toString('utf8')),
          });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function bridgeFetch(url, options = {}) {
  const resolved = resolveBridgeSocket(url);
  if (!resolved) return fetch(url, options);
  try {
    return await fetchOverUnixSocket(resolved.socketPath, resolved.parsedUrl, options);
  } catch (err) {
    if (err && (err.code === 'ECONNREFUSED' || err.code === 'ENOENT')) {
      return fetch(url, options);
    }
    throw err;
  }
}

module.exports = { bridgeFetch, resolveBridgeSocket };
