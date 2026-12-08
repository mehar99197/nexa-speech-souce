'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { canonicalSceneCheckpointInput } = require('@nexaspeech/shared-contract');
const db = require('../config/db');
const config = require('../config/env');
const UsageLedger = require('./UsageLedger');

const LEASE_DURATION_MS = 2 * 60 * 1000; // 2-minute worker lease TTL

// MariaDB 11.8 non-blocking transactional lease claim query
const MARIA_CLAIM_SQL = `
  SELECT * FROM render_jobs
   WHERE status = 'queued'
      OR (status = 'leased' AND lease_expires_at < ?)
   ORDER BY priority ASC, id ASC
   LIMIT ?
   FOR UPDATE SKIP LOCKED
`;

// In-process SSE event ring buffer (supports Last-Event-ID replay on LiteSpeed reconnects)
const jobEventsBus = new EventEmitter();
jobEventsBus.setMaxListeners(200);
const jobEventHistory = new Map(); // jobId -> Array<SseEvent>
// SECURITY: bound the history map — without eviction every completed job's
// events stayed in memory for the life of the process (unbounded growth).
const MAX_SSE_JOB_HISTORIES = 500;

function emitJobEvent(jobId, payload) {
  const list = jobEventHistory.get(jobId) || [];
  const seq = list.length + 1;
  const fullEvent = {
    seq,
    job_id: jobId,
    timestamp: new Date().toISOString(),
    ...payload,
  };
  list.push(fullEvent);
  if (list.length > 200) list.shift();
  if (!jobEventHistory.has(jobId) && jobEventHistory.size >= MAX_SSE_JOB_HISTORIES) {
    // Evict the oldest job history (Map preserves insertion order).
    jobEventHistory.delete(jobEventHistory.keys().next().value);
  }
  jobEventHistory.set(jobId, list);
  jobEventsBus.emit(jobId, fullEvent);
  return fullEvent;
}

function getEventsSince(jobId, lastEventId = 0) {
  const list = jobEventHistory.get(jobId) || [];
  return list.filter((e) => e.seq > Number(lastEventId || 0));
}

function hashScene(scene) {
  const canonical = canonicalSceneCheckpointInput({
    model: String(scene.avatar_engine || scene.model_id || 'nexa_v4'),
    voice: String(scene.voice_id || 'voice_aria_v4'),
    settings: scene.settings || {},
    text: String(scene.text || ''),
    avatar_look: String(scene.look_id || scene.avatar_id || ''),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

const RenderJobQueue = {
  MARIA_CLAIM_SQL,
  jobEventsBus,
  getEventsSince,
  hashScene,

  async enqueueJob({
    userId,
    projectId = null,
    modality = 'avatar_video',
    idempotencyKey = null,
    priority = 10,
    scenes = [],
    payload = {},
  }) {
    // SECURITY (fix): idempotency keys are scoped per-user. A global lookup let
    // one user replay another user's key and receive their job (cross-user
    // job hijack / data leak). Keys are only deduplicated within the caller's account.
    if (idempotencyKey) {
      const existing = await db.queryOne(
        'SELECT * FROM render_jobs WHERE idempotency_key = ? AND user_id = ?',
        [String(idempotencyKey), Number(userId)]
      );
      if (existing) {
        const existingScenes = await db.query(
          'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
          [existing.id]
        );
        return { job: existing, scenes: existingScenes, deduplicated: true };
      }
    }

    const normalizedScenes = scenes.length > 0
      ? scenes
      : [{ scene_id: 'scene_1', text: payload.text || 'Scene 1', units: 100 }];

    const jobId = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const now = new Date().toISOString();

    const created = await db.withTransaction(async (tx) => {
      // Check content-addressed cache across previously completed scenes!
      const preparedScenes = [];
      let totalHoldUnits = 0;
      let preCompletedCount = 0;

      for (let idx = 0; idx < normalizedScenes.length; idx += 1) {
        const sc = normalizedScenes[idx];
        const contentHash = sc.content_hash || hashScene(sc);
        // SECURITY (fix): the content-addressed scene cache is scoped to the
        // requesting user. Previously any user whose scene hashed identically
        // to another user's completed scene was handed that user's R2 output
        // key for free (cross-user media leak + quota bypass).
        const cached = await tx.queryOne(
          `SELECT s.r2_key, s.c2pa_manifest_json FROM render_job_scenes s
             JOIN render_jobs j ON j.id = s.job_id
            WHERE s.content_hash = ? AND s.status = 'completed' AND s.r2_key IS NOT NULL
              AND j.user_id = ?
            LIMIT 1`,
          [contentHash, Number(userId)]
        );
        const units = Math.max(10, Number(sc.units) || 100);
        if (cached) {
          preCompletedCount += 1;
          preparedScenes.push({
            idx,
            sceneId: sc.scene_id || `scene_${idx + 1}`,
            contentHash,
            units: 0,
            status: 'completed',
            r2Key: cached.r2_key,
            c2pa: cached.c2pa_manifest_json,
          });
        } else {
          totalHoldUnits += units;
          preparedScenes.push({
            idx,
            sceneId: sc.scene_id || `scene_${idx + 1}`,
            contentHash,
            units,
            status: 'queued',
            r2Key: null,
            c2pa: null,
          });
        }
      }

      if (totalHoldUnits > 0) {
        await UsageLedger.holdUnitsInTx(tx, {
          userId,
          modality,
          units: totalHoldUnits,
          jobId,
          note: `Hold for ${preparedScenes.length} scene(s)`,
        });
      }

      const allCached = preCompletedCount === preparedScenes.length;
      const initialStatus = allCached ? 'completed' : 'queued';
      const initialPct = allCached ? 100 : Math.round((preCompletedCount / preparedScenes.length) * 100);

      await tx.execute(
        `INSERT INTO render_jobs
           (id, user_id, project_id, modality, status, idempotency_key, priority, progress_pct, total_scenes, completed_scenes, payload_json, output_r2_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          jobId,
          Number(userId),
          projectId,
          modality,
          initialStatus,
          idempotencyKey ? String(idempotencyKey) : null,
          Number(priority),
          initialPct,
          preparedScenes.length,
          preCompletedCount,
          JSON.stringify({ ...payload, scenes: normalizedScenes }),
          allCached ? preparedScenes[preparedScenes.length - 1].r2Key : null,
          now,
          now,
        ]
      );

      for (const ps of preparedScenes) {
        await tx.execute(
          `INSERT INTO render_job_scenes
             (job_id, scene_idx, scene_id, content_hash, units, status, r2_key, c2pa_manifest_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [jobId, ps.idx, ps.sceneId, ps.contentHash, ps.units, ps.status, ps.r2Key, ps.c2pa, now]
        );
      }

      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      const sceneRows = await tx.query('SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC', [jobId]);
      return { job, scenes: sceneRows, deduplicated: false };
    });

    emitJobEvent(jobId, {
      event: created.job.status === 'completed' ? 'job_completed' : 'job_queued',
      progress_pct: Number(created.job.progress_pct),
    });

    return created;
  },

  /**
   * Atomically claims up to `limit` queued (or expired-lease) jobs.
   * Uses `FOR UPDATE SKIP LOCKED` on MariaDB 11.8 and serialized `BEGIN IMMEDIATE` on node:sqlite.
   */
  async claimLeases({ workerId, capabilities = [], limit = 2 }) {
    const safeLimit = Math.max(1, Math.min(20, Number(limit) || 2));
    const now = new Date().toISOString();
    const leaseExpires = new Date(Date.now() + LEASE_DURATION_MS).toISOString();

    return db.withTransaction(async (tx) => {
      const candidates = await tx.query(MARIA_CLAIM_SQL, [now, safeLimit * 3]);
      const claimed = [];

      for (const job of candidates) {
        if (claimed.length >= safeLimit) break;
        if (capabilities.length > 0 && !capabilities.includes(job.modality)) continue;

        const upd = await tx.execute(
          `UPDATE render_jobs
              SET status = 'leased', worker_id = ?, lease_expires_at = ?, updated_at = ?
            WHERE id = ? AND (status = 'queued' OR (status = 'leased' AND lease_expires_at < ?))`,
          [String(workerId), leaseExpires, now, job.id, now]
        );
        if (!upd.affectedRows) continue;

        const scenes = await tx.query(
          'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
          [job.id]
        );
        let parsedPayload = {};
        try { parsedPayload = JSON.parse(job.payload_json || '{}'); } catch { /* ignore */ }

        claimed.push({
          job_id: job.id,
          modality: job.modality,
          resolution: parsedPayload.resolution || '1080p',
          lease_expires_at: leaseExpires,
          scenes: scenes.map((s) => {
            const rawSc = (parsedPayload.scenes || [])[s.scene_idx] || {};
            const r2Key = s.r2_key || `renders/${job.id}/scene_${s.scene_idx}.mp4`;
            return {
              scene_idx: Number(s.scene_idx),
              scene_id: s.scene_id,
              content_hash: s.content_hash,
              status: s.status,
              text: rawSc.text || '',
              voice_id: rawSc.voice_id || 'voice_aria_v4',
              avatar_engine: rawSc.avatar_engine || 'musetalk_oss',
              r2_key: r2Key,
              presigned_put_url: `${config.R2_PUBLIC_BASE_URL}/upload/${r2Key}`,
            };
          }),
        });
      }

      for (const c of claimed) {
        emitJobEvent(c.job_id, { event: 'job_leased', progress_pct: 5 });
      }
      return claimed;
    });
  },

  async checkpointScene({ jobId, sceneIdx, r2Key, contentHash = null, c2paManifest = null, workerId = null }) {
    const now = new Date().toISOString();
    const outcome = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      // SECURITY: a worker may only checkpoint a job currently leased to it.
      // Without this, any HMAC-authenticated worker could mark any other
      // worker's scenes complete (or poison their r2_key / c2pa manifest).
      if (workerId !== null && job.worker_id !== workerId) return 'NOT_LEASED_TO_WORKER';
      const scene = await tx.queryOne(
        'SELECT * FROM render_job_scenes WHERE job_id = ? AND scene_idx = ?',
        [jobId, Number(sceneIdx)]
      );
      if (!scene) return null;

      if (scene.status !== 'completed') {
        await tx.execute(
          `UPDATE render_job_scenes
              SET status = 'completed', r2_key = ?, content_hash = COALESCE(?, content_hash), c2pa_manifest_json = ?, updated_at = ?
            WHERE id = ?`,
          [r2Key, contentHash, c2paManifest ? JSON.stringify(c2paManifest) : null, now, scene.id]
        );
        await UsageLedger.settleSceneInTx(tx, {
          userId: job.user_id,
          modality: job.modality,
          units: scene.units,
          jobId: job.id,
          sceneIdx,
          providerId: job.provider_id,
        });
      }

      const allScenes = await tx.query('SELECT status FROM render_job_scenes WHERE job_id = ?', [jobId]);
      const completedCount = allScenes.filter((s) => s.status === 'completed').length;
      const pct = Math.round((completedCount / Math.max(1, allScenes.length)) * 100);
      const isDone = completedCount === allScenes.length;

      await tx.execute(
        `UPDATE render_jobs
            SET status = ?, completed_scenes = ?, progress_pct = ?, output_r2_key = COALESCE(?, output_r2_key),
                c2pa_manifest_json = COALESCE(?, c2pa_manifest_json), updated_at = ?
          WHERE id = ?`,
        [
          isDone ? 'completed' : 'running',
          completedCount,
          pct,
          isDone ? r2Key : null,
          c2paManifest ? JSON.stringify(c2paManifest) : null,
          now,
          jobId,
        ]
      );

      return { isDone, pct, completedCount };
    });

    if (!outcome) return null;
    if (outcome === 'NOT_LEASED_TO_WORKER') return outcome;
    emitJobEvent(jobId, {
      event: 'scene_completed',
      scene_idx: Number(sceneIdx),
      r2_key: r2Key,
      preview_url: `${config.R2_PUBLIC_BASE_URL}/${r2Key}`,
      progress_pct: outcome.pct,
    });
    if (outcome.isDone) {
      emitJobEvent(jobId, {
        event: 'job_completed',
        r2_key: r2Key,
        preview_url: `${config.R2_PUBLIC_BASE_URL}/${r2Key}`,
        progress_pct: 100,
      });
    }
    return outcome;
  },

  /**
   * Partial-failure handler: keeps scenes `0..k-1` cached & settled, marks scenes `k..N-1`
   * refunded/failed, and automatically refunds all unrendered scene holds back to `ai_usage_ledger`.
   */
  async failFromScene({ jobId, failedSceneIdx, errorMessage = 'Upstream render error', workerId = null }) {
    const now = new Date().toISOString();
    const res = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      // SECURITY: same lease-ownership check as checkpointScene (see above).
      // Admin/user refund paths pass no workerId and are already ownership-
      // checked by their route handlers.
      if (workerId !== null && job.worker_id !== workerId) return 'NOT_LEASED_TO_WORKER';

      const scenes = await tx.query(
        'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
        [jobId]
      );

      let refundedUnits = 0;
      let completedCount = 0;

      for (const sc of scenes) {
        if (sc.status === 'completed') {
          completedCount += 1;
          continue;
        }
        const nextStatus = Number(sc.scene_idx) === Number(failedSceneIdx) ? 'failed' : 'refunded';
        await tx.execute(
          `UPDATE render_job_scenes SET status = ?, error_message = ?, updated_at = ? WHERE id = ?`,
          [nextStatus, errorMessage, now, sc.id]
        );
        refundedUnits += await UsageLedger.refundSceneInTx(tx, {
          userId: job.user_id,
          modality: job.modality,
          units: sc.units,
          jobId: job.id,
          sceneIdx: sc.scene_idx,
          reason: `Auto-refund unrendered scene #${sc.scene_idx} (${errorMessage})`,
        });
      }

      const jobStatus = completedCount > 0 ? 'partial_failed' : 'failed';
      const pct = Math.round((completedCount / Math.max(1, scenes.length)) * 100);
      await tx.execute(
        `UPDATE render_jobs SET status = ?, completed_scenes = ?, progress_pct = ?, error_message = ?, updated_at = ? WHERE id = ?`,
        [jobStatus, completedCount, pct, String(errorMessage).slice(0, 480), now, jobId]
      );

      return { jobStatus, completedCount, refundedUnits, pct };
    });

    if (!res) return null;
    if (res === 'NOT_LEASED_TO_WORKER') return res;
    emitJobEvent(jobId, {
      event: res.jobStatus === 'partial_failed' ? 'job_partial_failed' : 'job_failed',
      scene_idx: Number(failedSceneIdx),
      refunded_units: res.refundedUnits,
      progress_pct: res.pct,
    });
    return res;
  },

  /**
   * Resumes a `partial_failed` or `failed` job: leaves completed scenes untouched,
   * re-holds ONLY the remaining delta scene units, and re-queues the job.
   */
  async resumeJob(jobId, userId = null) {
    const now = new Date().toISOString();
    const resumed = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      if (userId !== null && Number(job.user_id) !== Number(userId)) {
        const err = new Error('Forbidden');
        err.code = 'FORBIDDEN';
        throw err;
      }

      const unrendered = await tx.query(
        `SELECT * FROM render_job_scenes WHERE job_id = ? AND status IN ('failed', 'refunded') ORDER BY scene_idx ASC`,
        [jobId]
      );
      if (unrendered.length === 0) {
        return { job, deltaScenes: 0, reheldUnits: 0 };
      }

      const deltaUnits = unrendered.reduce((sum, s) => sum + Number(s.units || 0), 0);
      await UsageLedger.holdUnitsInTx(tx, {
        userId: job.user_id,
        modality: job.modality,
        units: deltaUnits,
        jobId: job.id,
        note: `Resume delta hold for ${unrendered.length} remaining scene(s)`,
      });

      await tx.execute(
        `UPDATE render_job_scenes SET status = 'queued', error_message = NULL, updated_at = ?
          WHERE job_id = ? AND status IN ('failed', 'refunded')`,
        [now, jobId]
      );
      await tx.execute(
        `UPDATE render_jobs SET status = 'queued', worker_id = NULL, lease_expires_at = NULL, error_message = NULL, updated_at = ?
          WHERE id = ?`,
        [now, jobId]
      );

      const updatedJob = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      return { job: updatedJob, deltaScenes: unrendered.length, reheldUnits: deltaUnits };
    });

    if (resumed && resumed.deltaScenes > 0) {
      emitJobEvent(jobId, {
        event: 'job_resumed',
        progress_pct: Number(resumed.job.progress_pct),
      });
    }
    return resumed;
  },

  /**
   * Worker finalization (`POST /api/worker/leases/:id/complete`, CONTRACT.md §3):
   * the worker has checkpointed every scene and composited the final output.
   * Idempotent when the job is already `completed`; refuses (409-shape
   * `{ complete: false, remaining }`) while any scene is still unrendered so
   * a worker cannot silently drop scenes — it must checkpoint or fail first.
   */
  async completeJob({ jobId, outputR2Key = null, c2paManifest = null }) {
    const now = new Date().toISOString();
    const res = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      if (job.status === 'completed') {
        // Already finished by the final checkpoint: still record the worker's
        // composited final output key if one is supplied now.
        if (outputR2Key && outputR2Key !== job.output_r2_key) {
          await tx.execute(
            `UPDATE render_jobs
                SET output_r2_key = ?, c2pa_manifest_json = COALESCE(?, c2pa_manifest_json), updated_at = ?
              WHERE id = ?`,
            [outputR2Key, c2paManifest ? JSON.stringify(c2paManifest) : null, now, jobId]
          );
          const refreshed = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
          return { alreadyCompleted: true, job: refreshed };
        }
        return { alreadyCompleted: true, job };
      }
      const scenes = await tx.query(
        'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
        [jobId]
      );
      const remaining = scenes.filter((s) => s.status !== 'completed');
      if (remaining.length > 0) {
        return {
          complete: false,
          job,
          remaining: remaining.map((s) => ({ scene_idx: Number(s.scene_idx), status: s.status })),
        };
      }
      const finalKey = outputR2Key || job.output_r2_key;
      await tx.execute(
        `UPDATE render_jobs
            SET status = 'completed', completed_scenes = ?, progress_pct = 100,
                output_r2_key = COALESCE(?, output_r2_key),
                c2pa_manifest_json = COALESCE(?, c2pa_manifest_json), updated_at = ?
          WHERE id = ?`,
        [
          scenes.length,
          finalKey,
          c2paManifest ? JSON.stringify(c2paManifest) : null,
          now,
          jobId,
        ]
      );
      const updated = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      return { complete: true, job: updated };
    });

    if (!res) return null;
    if (res.complete && !res.alreadyCompleted) {
      emitJobEvent(jobId, {
        event: 'job_completed',
        r2_key: res.job.output_r2_key,
        preview_url: res.job.output_r2_key ? `${config.R2_PUBLIC_BASE_URL}/${res.job.output_r2_key}` : null,
        progress_pct: 100,
      });
    }
    return res;
  },

  /**
   * Admin cancellation (`POST /api/admin/jobs/:id/cancel`): refunds every
   * unrendered scene hold back to `ai_usage_ledger`, keeps completed scenes
   * settled, and moves the job to `cancelled` (never deletes history).
   * Idempotent on an already-cancelled job.
   */
  async cancelJob(jobId, reason = 'Cancelled by admin') {
    const now = new Date().toISOString();
    const res = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      if (job.status === 'cancelled') {
        return { jobStatus: 'cancelled', alreadyCancelled: true, completedCount: Number(job.completed_scenes), refundedUnits: 0 };
      }
      if (job.status === 'completed') {
        const err = new Error('Completed jobs cannot be cancelled; use refund for unrendered scenes');
        err.code = 'JOB_ALREADY_COMPLETED';
        throw err;
      }

      const scenes = await tx.query(
        'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
        [jobId]
      );
      let refundedUnits = 0;
      let completedCount = 0;
      for (const sc of scenes) {
        if (sc.status === 'completed') {
          completedCount += 1;
          continue;
        }
        await tx.execute(
          `UPDATE render_job_scenes SET status = 'refunded', error_message = ?, updated_at = ? WHERE id = ?`,
          [String(reason).slice(0, 480), now, sc.id]
        );
        refundedUnits += await UsageLedger.refundSceneInTx(tx, {
          userId: job.user_id,
          modality: job.modality,
          units: sc.units,
          jobId: job.id,
          sceneIdx: sc.scene_idx,
          reason: `Admin cancel: ${reason}`,
        });
      }

      const pct = Math.round((completedCount / Math.max(1, scenes.length)) * 100);
      await tx.execute(
        `UPDATE render_jobs SET status = 'cancelled', completed_scenes = ?, progress_pct = ?, error_message = ?, updated_at = ? WHERE id = ?`,
        [completedCount, pct, String(reason).slice(0, 480), now, jobId]
      );
      return { jobStatus: 'cancelled', completedCount, refundedUnits, pct };
    });

    if (!res) return null;
    if (!res.alreadyCancelled) {
      emitJobEvent(jobId, {
        event: 'job_cancelled',
        refunded_units: res.refundedUnits,
        progress_pct: res.pct,
      });
    }
    return res;
  },

  async getJobWithScenes(jobId) {
    const job = await db.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
    if (!job) return null;
    const scenes = await db.query(
      'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
      [jobId]
    );
    return { job, scenes };
  },
};

module.exports = RenderJobQueue;
