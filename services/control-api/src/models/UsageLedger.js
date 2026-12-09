'use strict';

/**
 * Double-Entry Atomic AI Usage & Quota Ledger (`ai_usage_ledger`).
 *
 * Semantics:
 * - `admin_grant` / `admin_adjust` (+units): adds available workspace quota
 * - `hold` (-units): reserves quota upfront before enqueuing a render job
 * - `settle` (0 delta audit marker, records settled units per scene)
 * - `refund` (+units): restores held quota automatically when any scene/turn fails
 *
 * Exactly-once refunds (overnight backend, Phase 2): a refund is NEVER
 * inserted unconditionally. Callers (RenderJobQueue) first perform a guarded
 * scene transition (`UPDATE ... WHERE status IN ('queued')`) and only call
 * `refundSceneInTx` when that UPDATE affected exactly 1 row. A scene can
 * therefore refund once per hold epoch: after a resume re-holds and resets
 * the scene to `queued`, a later failure legitimately refunds the new hold.
 * `summaryForUser` additionally caps `refunded` at `held` so a corrupt
 * ledger can never report more refunded than ever held.
 */

const db = require('../config/db');

// ---------------------------------------------------------------------------
// Ledger summary cache (P1, safe by construction)
// - Single-process deployment (ADR-02): one in-process cache is coherent.
// - TTL is 1 s, so a stale read can only lag a concurrent write by <= 1 s.
// - Every write path through this module invalidates immediately, so the
//   TTL only covers rows written by another path (e.g. a direct SQL seed
//   in tests) or a concurrent process (not supported on this deployment).
// - The quota gate in holdUnitsInTx NEVER reads this cache: it always runs
//   the aggregate query inside the caller's transaction (see below).
// ---------------------------------------------------------------------------
const SUMMARY_CACHE_TTL_MS = 1000;
const summaryCache = new Map(); // userId -> { at, summary }

function invalidateSummaryCache(userId) {
  if (userId === undefined) summaryCache.clear();
  else summaryCache.delete(Number(userId));
}

/**
 * One GROUP BY aggregate over the user's ledger rows — O(#entry_types),
 * not O(#rows). Replaces the old full-table SELECT + JS sum, which cost
 * ~110 ms at 100k rows on every summary / hold (see overnight
 * performance exploration B1). `signed_total` preserves the old semantics
 * for grants/adjusts (a negative admin_adjust still subtracts); the
 * abs_total is used for hold/settle/refund exactly as the old JS loop did.
 */
async function ledgerTotals(queryFn, userId) {
  const rows = await queryFn(
    `SELECT entry_type,
            SUM(units) AS signed_total,
            SUM(ABS(units)) AS abs_total
       FROM ai_usage_ledger WHERE user_id = ? GROUP BY entry_type`,
    [Number(userId)]
  );
  let granted = 0;
  let held = 0;
  let settled = 0;
  let refunded = 0;
  for (const r of rows) {
    if (r.entry_type === 'admin_grant' || r.entry_type === 'admin_adjust') granted += Number(r.signed_total) || 0;
    else if (r.entry_type === 'hold') held += Number(r.abs_total) || 0;
    else if (r.entry_type === 'settle') settled += Number(r.abs_total) || 0;
    else if (r.entry_type === 'refund') refunded += Number(r.abs_total) || 0;
  }
  return { granted, held, settled, refunded };
}

async function buildSummary(userId, totals, quotaRow) {
  const { granted, held, settled } = totals;
  // A ledger can never honestly claim more refunded than held; clamp so a
  // corrupt/legacy double-refund cannot mint balance (defence in depth —
  // the state machine is the primary guard).
  const refunded = Math.min(totals.refunded, held);
  const netConsumed = Math.max(0, held - refunded);
  // SECURITY (round 2, N-10): the hard limit defaults to what the user was
  // actually granted — NOT a 500k floor. The old `Math.max(500000, granted)`
  // let a 25k-grant account hold up to 500k units before the ceiling bit.
  const hardLimit = quotaRow ? Number(quotaRow.hard_limit_units) : granted;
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
}

const UsageLedger = {
  async summaryForUser(userId) {
    const cached = summaryCache.get(Number(userId));
    if (cached && Date.now() - cached.at < SUMMARY_CACHE_TTL_MS) return cached.summary;
    const totals = await ledgerTotals((sql, params) => db.query(sql, params), userId);
    const quotaRow = await db.queryOne('SELECT * FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    const summary = await buildSummary(userId, totals, quotaRow);
    summaryCache.set(Number(userId), { at: Date.now(), summary });
    return summary;
  },

  async holdUnitsInTx(tx, { userId, modality, units, jobId, providerId = null, note = '' }) {
    const safeUnits = Math.max(0, Math.round(Number(units) || 0));
    // Quota gate reads the aggregate INSIDE this transaction — never the
    // summary cache (see header comment). Still O(#entry_types).
    const totals = await ledgerTotals((sql, params) => tx.query(sql, params), userId);
    const { granted, held, refunded } = totals;
    const quotaRow = await tx.queryOne('SELECT * FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    // SECURITY (round 2, N-10): same granted-is-the-ceiling rule as
    // summaryForUser — no 500k floor (see above).
    const ceiling = quotaRow ? Number(quotaRow.hard_limit_units) : granted;
    const netConsumed = Math.max(0, held - Math.min(refunded, held));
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
    invalidateSummaryCache(userId);
    return safeUnits;
  },

  async settleSceneInTx(tx, { userId, modality, units, jobId, sceneIdx, providerId = null }) {
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, provider_id, job_id, scene_idx, note, created_at)
       VALUES (?, 'settle', ?, ?, ?, ?, ?, ?, ?)`,
      [Number(userId), modality, Math.abs(Number(units) || 0), providerId, jobId, Number(sceneIdx), `Settled scene #${sceneIdx}`, now]
    );
    invalidateSummaryCache(userId);
  },

  /**
   * Generic settle for synchronous (non-job) metered work — see
   * services/metering.js. `jobId` is a `sync_<id>` reference, not a render job.
   */
  async settleInTx(tx, { userId, modality, units, jobId, note = '' }) {
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, job_id, note, created_at)
       VALUES (?, 'settle', ?, ?, ?, ?, ?)`,
      [Number(userId), modality, Math.abs(Number(units) || 0), jobId, note || 'Settled synchronous synthesis', now]
    );
  },

  /**
   * Scene refund. CALLERS MUST gate this on a guarded scene transition
   * (`UPDATE render_job_scenes ... WHERE status IN ('queued')` with
   * affectedRows === 1) in the SAME transaction — this insert is
   * unconditional by design and the transition is the exactly-once guard.
   */
  async refundSceneInTx(tx, { userId, modality, units, jobId, sceneIdx, reason = 'Scene render failed' }) {
    const safeUnits = Math.abs(Number(units) || 0);
    if (safeUnits === 0) return 0;
    // MERGE FIX (merge 4, N-02 vs backend resume flow): exactly-once refunds
    // mean ONCE PER HOLD EPOCH, not once ever. The primary guard is the
    // caller's state machine (only scenes in queued/leased/running are
    // refunded — see RenderJobQueue.failFromScene/cancelJob), but this
    // ledger-level dedupe is the defence in depth: a refund is a no-op
    // only if a refund for this (job, scene) already exists AFTER the
    // latest hold row for the job. A bare refund → refund loop is still
    // blocked (no new hold in between), while resume → re-hold → re-fail
    // legitimately refunds the NEW hold. Total refunds can never exceed
    // total holds (summaryForUser caps refunded at held, and resume
    // re-holds are quota-gated), so the loop cannot mint credits.
    if (jobId !== undefined && jobId !== null && sceneIdx !== undefined && sceneIdx !== null) {
      const latestHold = await tx.queryOne(
        `SELECT COALESCE(MAX(id), 0) AS maxId FROM ai_usage_ledger
          WHERE user_id = ? AND entry_type = 'hold' AND job_id = ?`,
        [Number(userId), jobId]
      );
      const existing = await tx.queryOne(
        `SELECT id FROM ai_usage_ledger
          WHERE user_id = ? AND entry_type = 'refund' AND job_id = ? AND scene_idx = ? AND id > ? LIMIT 1`,
        [Number(userId), jobId, Number(sceneIdx), Number(latestHold?.maxId) || 0]
      );
      if (existing) return 0;
    }
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, job_id, scene_idx, note, created_at)
       VALUES (?, 'refund', ?, ?, ?, ?, ?, ?)`,
      [Number(userId), modality, safeUnits, jobId, sceneIdx === undefined ? null : Number(sceneIdx), reason, now]
    );
    invalidateSummaryCache(userId);
    return safeUnits;
  },

  /** Generic refund for synchronous metered work (see services/metering.js). */
  async refundInTx(tx, { userId, modality, units, jobId, reason = 'Synchronous synthesis refund' }) {
    const safeUnits = Math.abs(Number(units) || 0);
    if (safeUnits === 0) return 0;
    const now = new Date().toISOString();
    await tx.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, job_id, note, created_at)
       VALUES (?, 'refund', ?, ?, ?, ?, ?)`,
      [Number(userId), modality, safeUnits, jobId, reason, now]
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
    const soft = Number(softLimitUnits);
    const hard = Number(hardLimitUnits);
    if (!Number.isFinite(soft) || !Number.isFinite(hard) || soft < 0 || hard < 0 || soft > hard) {
      const err = new Error('Quotas must satisfy 0 <= soft <= hard with finite numbers');
      err.code = 'VALIDATION_ERROR';
      err.status = 400;
      throw err;
    }
    const now = new Date().toISOString();
    const existing = await db.queryOne('SELECT user_id FROM ai_usage_quotas WHERE user_id = ?', [Number(userId)]);
    if (existing) {
      await db.execute(
        'UPDATE ai_usage_quotas SET soft_limit_units = ?, hard_limit_units = ?, updated_at = ? WHERE user_id = ?',
        [soft, hard, now, Number(userId)]
      );
    } else {
      await db.execute(
        'INSERT INTO ai_usage_quotas (user_id, soft_limit_units, hard_limit_units, updated_at) VALUES (?, ?, ?, ?)',
        [Number(userId), soft, hard, now]
      );
    }
    return UsageLedger.summaryForUser(userId);
  },
};

module.exports = UsageLedger;
module.exports._invalidateSummaryCache = invalidateSummaryCache;
