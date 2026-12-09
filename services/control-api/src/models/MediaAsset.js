'use strict';

/**
 * `media_assets` registry (overnight backend, Phase 2): every multipart
 * upload the server presigns is recorded here so complete/abort can be
 * validated server-side and incomplete uploads can be swept.
 */

const db = require('../config/db');

const MediaAsset = {
  async create({ id, userId, r2Key, filename, sizeBytes, contentType = null, uploadId = null }) {
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO media_assets (id, user_id, r2_key, filename, size_bytes, content_type, status, upload_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'initiated', ?, ?, ?)`,
      [id, Number(userId), r2Key, filename, Number(sizeBytes) || 0, contentType, uploadId, now, now]
    );
    return MediaAsset.getById(id);
  },

  async getById(id) {
    return db.queryOne('SELECT * FROM media_assets WHERE id = ?', [String(id)]);
  },

  async getOwnedByUser(id, userId) {
    return db.queryOne('SELECT * FROM media_assets WHERE id = ? AND user_id = ?', [String(id), Number(userId)]);
  },

  async setStatus(id, status, { uploadId = undefined, parts = undefined } = {}) {
    const now = new Date().toISOString();
    const sets = ['status = ?', 'updated_at = ?'];
    const params = [status, now];
    if (uploadId !== undefined) {
      sets.push('upload_id = ?');
      params.push(uploadId);
    }
    if (parts !== undefined) {
      sets.push('parts_json = ?');
      params.push(JSON.stringify(parts));
    }
    params.push(String(id));
    await db.execute(`UPDATE media_assets SET ${sets.join(', ')} WHERE id = ?`, params);
    return MediaAsset.getById(id);
  },

  async listForUser(userId, limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return db.query(
      'SELECT * FROM media_assets WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
      [Number(userId), safeLimit]
    );
  },

  /** Assets stuck in initiated/uploading past `olderThanMs` (abort sweep). */
  async listStaleUploads(olderThanMs) {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    return db.query(
      `SELECT * FROM media_assets
        WHERE status IN ('initiated', 'uploading') AND updated_at < ? AND upload_id IS NOT NULL
        ORDER BY updated_at ASC LIMIT 100`,
      [cutoff]
    );
  },
};

module.exports = MediaAsset;
