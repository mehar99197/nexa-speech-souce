'use strict';

/**
 * Double-Entry Atomic AI Usage & Quota Ledger (`ai_usage_ledger`).
 *
 * Semantics:
 * - `admin_grant` / `admin_adjust` (+units): adds available workspace quota
 * - `hold` (-units): reserves quota upfront before enqueuing a render job
 * - `settle` (0 delta audit marker, records settled units per scene)
 * - `refund` (+units): restores held quota automatically when any scene/turn fails
 */

const db = require('../config/db');

const UsageLedger = {
  async summaryForUser(userId) {
    const rows = await db.query(
      'SELECT entry_type, units FROM ai_usage_ledger WHERE user_id = ?',
      [Number(userId)]
    );
    let granted = 0;
    let held = 0;
    let settled = 0;
    let refunded = 0;

    for (const r of rows) {
      const u = Number(r.units) || 0;
      if (r.entry_type === 'admin_grant' || r.entry_type === 'admin_adjust') granted += u;
      else if (r.entry_type === 'hold') held += Math.abs(u);
      else if (r.entry_type === 'settle') settled += Math.abs(u);
      else if (r.entry_type === 'refund') refunded += Math.abs(u);
    }

    const netConsumed = Math.max(0, held - refunded);
    const quotaRow = await db.queryOne('SELECT * FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    const hardLimit = quotaRow ? Number(quotaRow.hard_limit_units) : Math.max(500000, granted);
    const softLimit = quotaRow ? Number(quotaRow.soft_limit_units) : Math.floor(hardLimit * 0.8);
    const available = Math.max(0, Math.min(hardLimit, granted || hardLimit) - netConsumed);

    return {
      userId: Number(userId),
      granted,
      held,
      settled,
      refunded,
      netConsumed,
      available,
      softLimit,
      hardLimit,
      softWarning: netConsumed >= softLimit,
    };
  },

  async holdUnitsInTx(tx, { userId, modality, units, jobId, providerId = null, note = '' }) {
    const safeUnits = Math.max(0, Math.round(Number(units) || 0));
    const rows = await tx.query('SELECT entry_type, units FROM ai_usage_ledger WHERE user_id = ?', [Number(userId)]);
    let granted = 0;
    let held = 0;
    let refunded = 0;
    for (const r of rows) {
      const u = Number(r.units) || 0;
      if (r.entry_type === 'admin_grant' || r.entry_type === 'admin_adjust') granted += u;
      else if (r.entry_type === 'hold') held += Math.abs(u);
      else if (r.entry_type === 'refund') refunded += Math.abs(u);
    }
    const quotaRow = await tx.queryOne('SELECT * FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    const ceiling = quotaRow ? Number(quotaRow.hard_limit_units) : Math.max(500000, granted || 500000);
    const netConsumed = Math.max(0, held - refunded);
    if (netConsumed + safeUnits > ceiling) {
      const err = new Error(`Quota hard limit (${ceiling} units) exceeded`);
      err.code = 'QUOTA_EXCEEDED';
      throw err;
    }

    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, provider_id, job_id, note, created_at)
       VALUES (?, 'hold', ?, ?, ?, ?, ?, ?)`,
      [Number(userId), modality, -safeUnits, providerId, jobId, note || 'Job upfront hold', now]
    );
    return safeUnits;
  },

  async settleSceneInTx(tx, { userId, modality, units, jobId, sceneIdx, providerId = null }) {
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, provider_id, job_id, scene_idx, note, created_at)
       VALUES (?, 'settle', ?, ?, ?, ?, ?, ?, ?)`,
      [Number(userId), modality, Math.abs(Number(units) || 0), providerId, jobId, Number(sceneIdx), `Settled scene #${sceneIdx}`, now]
    );
  },

  async refundSceneInTx(tx, { userId, modality, units, jobId, sceneIdx, reason = 'Scene render failed' }) {
    const safeUnits = Math.abs(Number(units) || 0);
    if (safeUnits === 0) return 0;
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, job_id, scene_idx, note, created_at)
       VALUES (?, 'refund', ?, ?, ?, ?, ?, ?)`,
      [Number(userId), modality, safeUnits, jobId, sceneIdx === undefined ? null : Number(sceneIdx), reason, now]
    );
    return safeUnits;
  },

  async listEntries({ userId = null, limit = 100 } = {}) {
    // SECURITY: clamp the caller-controlled LIMIT (previously unbounded —
    // `?limit=100000000` dumped the whole ledger in one response).
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    if (userId) {
      return db.query(
        'SELECT * FROM ai_usage_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?',
        [Number(userId), safeLimit]
      );
    }
    return db.query('SELECT * FROM ai_usage_ledger ORDER BY id DESC LIMIT ?', [safeLimit]);
  },

  async setQuotas(userId, { softLimitUnits, hardLimitUnits }) {
    const now = new Date().toISOString();
    const existing = await db.queryOne('SELECT user_id FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    if (existing) {
      await db.execute(
        'UPDATE ai_usage_quotas SET soft_limit_units = ?, hard_limit_units = ?, updated_at = ? WHERE user_id = ?',
        [Number(softLimitUnits), Number(hardLimitUnits), now, Number(userId)]
      );
    } else {
      await db.execute(
        'INSERT INTO ai_usage_quotas (user_id, soft_limit_units, hard_limit_units, updated_at) VALUES (?, ?, ?, ?)',
        [Number(userId), Number(softLimitUnits), Number(hardLimitUnits), now]
      );
    }
    return UsageLedger.summaryForUser(userId);
  },
};

module.exports = UsageLedger;
