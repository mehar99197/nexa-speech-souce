'use strict';

/**
 * Rotating opaque refresh tokens (overnight backend, Phase 2).
 *
 * - Tokens are random 32-byte values, SHA-256 stored, never logged.
 * - Each token belongs to a `family_id`; rotation mints a new token in the
 *   same family and marks the old one replaced.
 * - REUSE DETECTION: presenting an already-rotated (replaced) token means
 *   the token was stolen and replayed — the whole family is revoked
 *   immediately and the caller gets 401 REUSE_DETECTED.
 * - Access tokens stay 15 min; refresh tokens live REFRESH_TOKEN_TTL_DAYS
 *   (default 30, server-side).
 */

const crypto = require('node:crypto');
const db = require('../config/db');
const config = require('../config/env');

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

function refreshCookieOptions(req) {
  const secure = Boolean(config.isHardened) || req.secure || req.headers['x-forwarded-proto'] === 'https';
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: (Number(config.REFRESH_TOKEN_TTL_DAYS) || 30) * 24 * 60 * 60 * 1000,
  };
}

const RefreshToken = {
  sha256,
  refreshCookieOptions,

  async mint({ userId, deviceLabel = null }) {
    const raw = crypto.randomBytes(32).toString('base64url');
    const familyId = `fam_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date().toISOString();
    const expiresAt = new Date(
      Date.now() + (Number(config.REFRESH_TOKEN_TTL_DAYS) || 30) * 24 * 60 * 60 * 1000
    ).toISOString();
    await db.insert(
      `INSERT INTO refresh_tokens (user_id, family_id, token_hash, device_label, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [Number(userId), familyId, sha256(raw), deviceLabel, expiresAt, now]
    );
    return { raw, familyId, expiresAt };
  },

  async findLiveByRaw(raw) {
    if (!raw) return null;
    return db.queryOne('SELECT * FROM refresh_tokens WHERE token_hash = ?', [sha256(raw)]);
  },

  async revokeFamily(familyId) {
    const now = new Date().toISOString();
    await db.execute(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL',
      [now, familyId]
    );
  },

  async revokeAllForUser(userId) {
    const now = new Date().toISOString();
    await db.execute(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      [now, Number(userId)]
    );
  },

  /**
   * Rotates a live refresh token. Returns { raw, familyId, expiresAt } for
   * the new token, or { reuseDetected: true } when the presented token was
   * already rotated (theft signal — family revoked).
   */
  async rotate(row) {
    const now = new Date().toISOString();
    if (!row || row.revoked_at) {
      // A revoked token presented again: if it was rotated (replaced_by_hash
      // set), this is a replay of a stolen token — kill the whole family.
      if (row && row.replaced_by_hash) {
        await RefreshToken.revokeFamily(row.family_id);
        return { reuseDetected: true, familyId: row.family_id };
      }
      return { invalid: true };
    }
    if (row.expires_at <= now) return { invalid: true, expired: true };

    const raw = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + (Number(config.REFRESH_TOKEN_TTL_DAYS) || 30) * 24 * 60 * 60 * 1000
    ).toISOString();
    await db.insert(
      `INSERT INTO refresh_tokens (user_id, family_id, token_hash, device_label, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [row.user_id, row.family_id, sha256(raw), row.device_label, expiresAt, now]
    );
    const upd = await db.execute(
      `UPDATE refresh_tokens SET revoked_at = ?, replaced_by_hash = ?, last_used_at = ?
        WHERE id = ? AND revoked_at IS NULL`,
      [now, sha256(raw), now, row.id]
    );
    if (!upd.affectedRows) {
      // Lost a rotation race — the token was rotated concurrently.
      return { invalid: true };
    }
    return { raw, familyId: row.family_id, expiresAt };
  },
};

module.exports = RefreshToken;
