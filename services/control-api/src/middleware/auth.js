'use strict';

const { verifyAccess, verifyLicense, verifyAdmin, verifyRoot } = require('../utils/jwt');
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

// Developer API keys are only valid on the developer surface
// (`/v1/*` and `/api/mcp`, CONTRACT.md §2). A key presented anywhere else
// (Studio routes, device/license, key management, admin/root) is rejected
// — previously a `tts`-scoped key could call every requireAuth route.
function apiKeyAllowedHere(req) {
  const url = req.originalUrl || req.url || '';
  return url.startsWith('/v1/') || url === '/api/mcp' || url.startsWith('/api/mcp/');
}

// Per-key rate limiting (in-memory sliding window, per process; the
// single-process Hostinger deployment makes this exact — see ADR-02).
// Keys without a stored rpm fall back to 120.
const apiKeyWindows = new Map(); // keyId -> { windowStartMs, count }
function checkApiKeyRateLimit(keyRow) {
  const rpm = Math.max(1, Number(keyRow.rate_limit_rpm) || 120);
  const now = Date.now();
  const windowStart = Math.floor(now / 60000) * 60000;
  const entry = apiKeyWindows.get(keyRow.id);
  if (!entry || entry.windowStartMs !== windowStart) {
    apiKeyWindows.set(keyRow.id, { windowStartMs: windowStart, count: 1 });
    return true;
  }
  if (entry.count >= rpm) return false;
  entry.count += 1;
  return true;
}
function pruneApiKeyWindows() {
  const cutoff = Date.now() - 120000;
  for (const [id, e] of apiKeyWindows) {
    if (e.windowStartMs < cutoff) apiKeyWindows.delete(id);
  }
}

/**
 * Authenticates a bearer token into req.user + req.authKind. Throws on
 * failure (callers decide the response). Supports customer access JWT,
 * Ed25519 license JWT, paired device token, and developer API key.
 */
async function authenticateToken(req, token) {
  // 1. Developer API Key (`nxs_live_*` / `nxs_test_*`)
  if (/^nxs_(live|test)_/.test(token)) {
    if (!apiKeyAllowedHere(req)) {
      const err = new Error('API keys are only accepted on /v1/* and /api/mcp');
      err.code = 'API_KEY_NOT_ALLOWED_HERE';
      err.status = 403;
      throw err;
    }
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const keyRow = await db.queryOne(
      'SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
      [hash]
    );
    if (!keyRow) {
      const err = new Error('API key is invalid or revoked');
      err.code = 'INVALID_API_KEY';
      err.status = 401;
      throw err;
    }
    pruneApiKeyWindows();
    if (!checkApiKeyRateLimit(keyRow)) {
      const err = new Error(`API key rate limit (${keyRow.rate_limit_rpm}/min) exceeded`);
      err.code = 'API_KEY_RATE_LIMITED';
      err.status = 429;
      throw err;
    }
    const user = await User.findById(keyRow.user_id);
    if (!user || user.banned) {
      const err = new Error('Account unavailable');
      err.code = 'FORBIDDEN';
      err.status = 403;
      throw err;
    }
    await db.execute('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [new Date().toISOString(), keyRow.id]);
    return {
      user,
      authKind: 'api_key',
      apiKeyId: keyRow.id,
      apiKeyScopes: JSON.parse(keyRow.scopes_json || '["*"]'),
      apiKeyRateLimitRpm: Number(keyRow.rate_limit_rpm) || 120,
    };
  }

  // 2. Paired Desktop Device Token (`ndt_*`)
  if (token.startsWith('ndt_')) {
    const live = await DeviceAuth.findLiveToken(token);
    if (!live || live.user_banned) {
      const err = new Error('Device token revoked or invalid');
      err.code = 'INVALID_DEVICE_TOKEN';
      err.status = 401;
      throw err;
    }
    const user = await User.findById(live.user_id);
    // SECURITY (round 2, N-11): record the use so /device/list shows
    // which devices are actually alive. Best-effort, never blocks auth.
    DeviceAuth.touchLastSeen(live.id);
    return {
      user,
      authKind: 'device_token',
      deviceFingerprint: live.device_fingerprint,
      deviceTokenId: live.id,
    };
  }

  // 3. Try Web Customer Access JWT first, then Desktop Ed25519 License JWT
  try {
    const payload = verifyAccess(token);
    const user = await User.findById(Number(payload.sub));
    if (!user || user.banned) {
      const err = new Error('Account invalid or banned');
      err.code = 'UNAUTHORIZED';
      err.status = 401;
      throw err;
    }
    if ((Number(payload.tv) || 0) !== (Number(user.token_version) || 0)) {
      const err = new Error('Session has been revoked');
      err.code = 'SESSION_REVOKED';
      err.status = 401;
      throw err;
    }
    return { user, authKind: 'access_jwt' };
  } catch (err) {
    if (err && (err.code === 'UNAUTHORIZED' || err.code === 'SESSION_REVOKED' || err.code === 'FORBIDDEN')) throw err;
    const lic = verifyLicense(token);
    const user = await User.findById(Number(lic.acct));
    if (!user || user.banned) {
      const e = new Error('Licensed account unavailable');
      e.code = 'UNAUTHORIZED';
      e.status = 401;
      throw e;
    }
    // SECURITY (round 2, N-11): licences minted after this change carry
    // the user's token_version; a logout / password change / admin revoke
    // bumps it and kills the licence server-side. Licences minted before
    // the change carry no `tv` claim and are honoured until their 15m
    // expiry (they cannot outlive one mint cycle).
    if (lic.tv !== undefined && lic.tv !== null && Number(lic.tv) !== (Number(user.token_version) || 0)) {
      const e = new Error('Session has been revoked');
      e.code = 'SESSION_REVOKED';
      e.status = 401;
      throw e;
    }
    return { user, authKind: 'ed25519_license', license: lic, deviceFingerprint: lic.device };
  }
}

/**
 * Authenticates Customer Web JWT (`typ: 'access'`), Desktop Ed25519 License JWT (`typ: 'license'`),
 * paired Device Token (`ndt_*`), OR Developer API Key (`nxs_live_*` / `nxs_test_*`).
 *
 * SECURITY (round 2, N-09): API keys are accepted ONLY on the developer
 * surface (`/v1/*` and `/api/mcp`, checked by URL in `authenticateToken`).
 * Everywhere else a
 * key is rejected with 403 — keys are developer credentials, not user
 * sessions, and must never mint licences, manage keys, revoke devices, or
 * touch Studio/admin routes.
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

    const auth = await authenticateToken(req, token);
    req.user = auth.user;
    req.authKind = auth.authKind;
    if (auth.apiKeyScopes) req.apiKeyScopes = auth.apiKeyScopes;
    if (auth.apiKeyId) req.apiKeyId = auth.apiKeyId;
    if (auth.license) req.license = auth.license;
    if (auth.deviceFingerprint) req.deviceFingerprint = auth.deviceFingerprint;
    if (auth.deviceTokenId) req.deviceTokenId = auth.deviceTokenId;
    return next();
  } catch (err) {
    return fail(res, err.code || 'UNAUTHORIZED', err.message || 'Invalid or expired authentication token', err.status || 401);
  }
}

/**
 * Scope enforcement for the developer surface. Customer JWTs / device
 * tokens / license JWTs are full-account auth and pass through; API keys
 * must carry one of the listed scopes (or `*`).
 */
function requireScope(...scopes) {
  return (req, res, next) => {
    if (req.authKind !== 'api_key') return next();
    const held = Array.isArray(req.apiKeyScopes) ? req.apiKeyScopes : ['*'];
    if (held.includes('*') || scopes.some((s) => held.includes(s))) return next();
    return fail(res, 'INSUFFICIENT_SCOPE', `API key lacks required scope (one of: ${scopes.join(', ')})`, 403);
  };
}

async function optionalAuth(req, res, next) {
  const token = extractBearer(req);
  if (!token) return next();
  try {
    const auth = await authenticateToken(req, token);
    req.user = auth.user;
    req.authKind = auth.authKind;
    if (auth.apiKeyScopes) req.apiKeyScopes = auth.apiKeyScopes;
    if (auth.license) req.license = auth.license;
    if (auth.deviceFingerprint) req.deviceFingerprint = auth.deviceFingerprint;
    return next();
  } catch (authErr) {
    // Admin catalog fix (P0-10): the admin dashboard calls GET
    // /api/v1/models|voices|avatars with a staff admin/root token, which
    // requireAuth rejects (401). On optional (public) routes, accept an
    // admin/root token as a read-only identity instead of failing.
    try {
      let payload;
      let family = null;
      try {
        payload = verifyAdmin(token);
        family = 'admin';
      } catch {
        payload = verifyRoot(token);
        family = 'root';
      }
      const user = await User.findById(Number(payload.sub));
      if (!user || user.banned) throw authErr;
      req.user = user;
      req.authKind = family;
      return next();
    } catch {
      // MERGE FIX (merge 4): a token that IS presented but invalid,
      // expired or revoked must fail here — silently serving the public
      // response hid revoked sessions/licences (security N-11 tests pin
      // 401 SESSION_REVOKED on /me and /v1/models). Only a MISSING token
      // proceeds anonymously.
      return fail(res, authErr.code || 'UNAUTHORIZED', authErr.message || 'Invalid token', authErr.status || 401);
    }
  }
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

module.exports = { extractBearer, requireAuth, optionalAuth, allowQueryToken, requireScope, authenticateToken };
