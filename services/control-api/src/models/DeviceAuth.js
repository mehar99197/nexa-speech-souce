'use strict';

const crypto = require('node:crypto');
const db = require('../config/db');

const CODE_TTL_MS = 10 * 60 * 1000;
const POLL_INTERVAL_SECONDS = 5;
// SECURITY (round 2, N-11): device tokens expire 90 days after issue.
// Previously `ndt_*` tokens NEVER expired — a stolen device token was a
// permanent credential. 90 days matches a typical desktop install lifetime;
// the desktop re-pairs (RFC 8628) after expiry. `last_seen_at` is updated
// on every authenticated use (see middleware/auth.js) so stale devices are
// visible in /device/list.
const USER_CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXYZ234679';
const TOKEN_PREFIX = 'ndt_';
// Overnight backend (Phase 2): device tokens expire. Previously `ndt_*`
// never expired, so a stolen device token was a permanent credential.
const DEVICE_TOKEN_TTL_DAYS = 90;
const DEVICE_TOKEN_TTL_MS = DEVICE_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

function randomUserCode() {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i += 1) {
    code += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function normaliseUserCode(value) {
  const raw = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 8) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function isDeviceToken(value) {
  return typeof value === 'string' && /^ndt_[A-Za-z0-9_-]{43}$/.test(value);
}

const DeviceAuth = {
  CODE_TTL_MS,
  DEVICE_TOKEN_TTL_MS,
  POLL_INTERVAL_SECONDS,
  DEVICE_TOKEN_TTL_DAYS,
  normaliseUserCode,
  isDeviceToken,
  hashToken: sha256,

  async createCode({ deviceFingerprint, deviceName = 'NexaSpeech Desktop', appVersion = '1.0.0', ip = null }) {
    const deviceCode = crypto.randomBytes(32).toString('base64url');
    const userCode = randomUserCode();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();

    const id = await db.insert(
      `INSERT INTO device_codes
         (device_code_hash, user_code, device_fingerprint, device_name, app_version, ip, product, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'nexaspeech', 'pending', ?, ?)`,
      [sha256(deviceCode), userCode, deviceFingerprint, deviceName, appVersion, ip, expiresAt, now]
    );
    return { id, deviceCode, userCode, expiresAt, interval: POLL_INTERVAL_SECONDS };
  },

  async findCodeByUserCode(rawUserCode) {
    const code = normaliseUserCode(rawUserCode);
    if (!code) return null;
    return db.queryOne('SELECT * FROM device_codes WHERE user_code = ? ORDER BY id DESC LIMIT 1', [code]);
  },

  async approveByUserCode(rawUserCode, userId) {
    const code = normaliseUserCode(rawUserCode);
    if (!code) return null;
    const now = new Date().toISOString();
    const row = await db.queryOne(
      `SELECT * FROM device_codes WHERE user_code = ? AND status = 'pending' AND expires_at > ?`,
      [code, now]
    );
    if (!row) return null;
    // SECURITY (round 2, N-34): the conditional UPDATE is the arbiter — two
    // concurrent approves must not both report success. A lost race returns
    // null so the second caller gets 404 INVALID_CODE, not a false approve.
    const claimed = await db.execute(
      `UPDATE device_codes SET status = 'approved', user_id = ? WHERE id = ? AND status = 'pending'`,
      [Number(userId), row.id]
    );
    if (!claimed.affectedRows) return null;
    return { id: row.id, userCode: code, deviceName: row.device_name, deviceFingerprint: row.device_fingerprint };
  },

  async consume(deviceCode, deviceFingerprint) {
    const now = new Date().toISOString();
    const row = await db.queryOne(
      'SELECT * FROM device_codes WHERE device_code_hash = ?',
      [sha256(deviceCode)]
    );
    if (!row || row.status === 'consumed' || row.expires_at <= now) {
      return { status: 'expired' };
    }
    if (row.device_fingerprint !== deviceFingerprint) {
      return { status: 'expired' };
    }
    if (row.status === 'denied') return { status: 'denied' };
    if (row.status === 'pending') {
      await db.execute('UPDATE device_codes SET last_polled_at = ? WHERE id = ?', [now, row.id]);
      return { status: 'pending' };
    }

    const claimed = await db.execute(
      `UPDATE device_codes SET status = 'consumed' WHERE id = ? AND status = 'approved'`,
      [row.id]
    );
    if (!claimed.affectedRows) return { status: 'expired' };

    const user = await db.queryOne('SELECT * FROM users WHERE id = ?', [row.user_id]);
    if (!user || user.banned) return { status: 'denied' };

    await db.execute(
      `UPDATE device_tokens SET revoked_at = ?, revoked_reason = 'replaced'
        WHERE user_id = ? AND device_fingerprint = ? AND revoked_at IS NULL`,
      [now, user.id, deviceFingerprint]
    );
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + DEVICE_TOKEN_TTL_MS).toISOString();
    await db.insert(
      `INSERT INTO device_tokens
         (user_id, token_hash, device_fingerprint, device_name, app_version, product, last_seen_at, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'nexaspeech', ?, ?, ?)`,
      [user.id, sha256(token), deviceFingerprint, row.device_name, row.app_version, now, expiresAt, now]
    );

    return {
      status: 'approved',
      deviceToken: token,
      user: { id: Number(user.id), email: user.email, name: user.name, plan: user.plan, token_version: Number(user.token_version) || 0 },
    };
  },

  async findLiveToken(token) {
    if (!isDeviceToken(token)) return null;
    // MERGE FIX (merge 4): `now` was referenced by the expiry query before
    // its declaration (TDZ ReferenceError) — every device-token auth
    // failed with 401. Declare it first.
    const now = new Date();
    const row = await db.queryOne(
      `SELECT t.*, u.email AS user_email, u.name AS user_name, u.plan AS user_plan, u.banned AS user_banned
         FROM device_tokens t
         JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ? AND t.revoked_at IS NULL
          AND t.expires_at IS NOT NULL AND t.expires_at > ?`,
      [sha256(token), now.toISOString()]
    );
    if (!row) return null;
    // Expiry: explicit expires_at when set, otherwise 90 days from
    // creation (covers tokens minted before this migration).
    const expiry = row.expires_at
      ? new Date(row.expires_at)
      : new Date(new Date(row.created_at).getTime() + DEVICE_TOKEN_TTL_MS);
    if (now > expiry) return null;
    // Track last use so stale/compromised device tokens are visible.
    await db.execute('UPDATE device_tokens SET last_seen_at = ? WHERE id = ?', [
      now.toISOString(),
      row.id,
    ]);
    return row;
  },

  // SECURITY (round 2, N-11): `last_seen_at` is updated on every
  // authenticated use, so a stolen-but-unused token and a live device are
  // distinguishable in /device/list. Fire-and-forget from the auth
  // middleware — a failed touch must never fail authentication.
  async touchLastSeen(tokenId) {
    try {
      await db.execute('UPDATE device_tokens SET last_seen_at = ? WHERE id = ?', [
        new Date().toISOString(),
        Number(tokenId),
      ]);
    } catch {
      // Best effort only.
    }
  },

  // Revoke every live device token for a user (password change, admin
  // session revoke). Returns the number of tokens revoked.
  async revokeAllForUser(userId, reason = 'sessions_revoked') {
    const now = new Date().toISOString();
    const res = await db.execute(
      `UPDATE device_tokens SET revoked_at = ?, revoked_reason = ?
        WHERE user_id = ? AND revoked_at IS NULL`,
      [now, reason, Number(userId)]
    );
    return Number(res.affectedRows || 0);
  },

  async listForUser(userId) {
    return db.query(
      `SELECT id, device_fingerprint, device_name, app_version, product, created_at, last_seen_at, expires_at
         FROM device_tokens
        WHERE user_id = ? AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [Number(userId)]
    );
  },

  async revokeById(userId, tokenId) {
    const now = new Date().toISOString();
    const res = await db.execute(
      `UPDATE device_tokens SET revoked_at = ?, revoked_reason = 'user_revoked'
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
      [now, Number(tokenId), Number(userId)]
    );
    return res.affectedRows > 0;
  },
};

module.exports = DeviceAuth;
