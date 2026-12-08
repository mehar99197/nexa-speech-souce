'use strict';

const { verifyAccess, verifyLicense } = require('../utils/jwt');
const { fail } = require('../utils/respond');
const User = require('../models/User');
const DeviceAuth = require('../models/DeviceAuth');
const db = require('../config/db');
const crypto = require('node:crypto');

function extractBearer(req) {
  const header = String(req.headers.authorization || '');
  if (!/^bearer\s+\S/i.test(header)) return null;
  return header.replace(/^bearer\s+/i, '').trim();
}

/**
 * Authenticates Customer Web JWT (`typ: 'access'`), Desktop Ed25519 License JWT (`typ: 'license'`),
 * paired Device Token (`ndt_*`), OR Developer API Key (`nxs_live_*` / `nxs_test_*`).
 */
async function requireAuth(req, res, next) {
  try {
    // SECURITY: bearer tokens are accepted via the Authorization header.
    // A `?token=` query fallback is honored ONLY on routes that explicitly
    // opt in via `allowQueryToken` (the SSE `GET /jobs/:id/events` stream,
    // where browser EventSource cannot set headers). Credentials in URLs
    // leak into access logs, history, and Referer headers, so every other
    // route rejects query-string tokens.
    const token =
      extractBearer(req) ||
      (req.allowQueryToken && typeof req.query?.token === 'string' ? req.query.token : null);
    if (!token) {
      return fail(res, 'UNAUTHORIZED', 'Authentication required', 401);
    }

    // 1. Developer API Key (`nxs_live_*` / `nxs_test_*`)
    if (/^nxs_(live|test)_/.test(token)) {
      const hash = crypto.createHash('sha256').update(token).digest('hex');
      const keyRow = await db.queryOne(
        'SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
        [hash]
      );
      if (!keyRow) return fail(res, 'INVALID_API_KEY', 'API key is invalid or revoked', 401);
      const user = await User.findById(keyRow.user_id);
      if (!user || user.banned) return fail(res, 'FORBIDDEN', 'Account unavailable', 403);
      await db.execute('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [new Date().toISOString(), keyRow.id]);
      req.user = user;
      req.authKind = 'api_key';
      req.apiKeyScopes = JSON.parse(keyRow.scopes_json || '["*"]');
      return next();
    }

    // 2. Paired Desktop Device Token (`ndt_*`)
    if (token.startsWith('ndt_')) {
      const live = await DeviceAuth.findLiveToken(token);
      if (!live || live.user_banned) return fail(res, 'INVALID_DEVICE_TOKEN', 'Device token revoked or invalid', 401);
      const user = await User.findById(live.user_id);
      req.user = user;
      req.authKind = 'device_token';
      return next();
    }

    // 3. Try Web Customer Access JWT first, then Desktop Ed25519 License JWT
    try {
      const payload = verifyAccess(token);
      const user = await User.findById(Number(payload.sub));
      if (!user || user.banned) return fail(res, 'UNAUTHORIZED', 'Account invalid or banned', 401);
      if ((Number(payload.tv) || 0) !== (Number(user.token_version) || 0)) {
        return fail(res, 'SESSION_REVOKED', 'Session has been revoked', 401);
      }
      req.user = user;
      req.authKind = 'access_jwt';
      return next();
    } catch {
      const lic = verifyLicense(token);
      const user = await User.findById(Number(lic.acct));
      if (!user || user.banned) return fail(res, 'UNAUTHORIZED', 'Licensed account unavailable', 401);
      req.user = user;
      req.license = lic;
      req.authKind = 'ed25519_license';
      return next();
    }
  } catch {
    return fail(res, 'UNAUTHORIZED', 'Invalid or expired authentication token', 401);
  }
}

async function optionalAuth(req, res, next) {
  const token = extractBearer(req);
  if (!token) return next();
  return requireAuth(req, res, next);
}

/**
 * Opt-in for the SSE events stream only: browser `EventSource` cannot set
 * an `Authorization` header, so `GET /api/v1/jobs/:id/events` accepts a
 * `?token=` query parameter. No other route honors query-string tokens.
 */
function allowQueryToken(req, _res, next) {
  req.allowQueryToken = true;
  return next();
}

module.exports = { extractBearer, requireAuth, optionalAuth, allowQueryToken };
