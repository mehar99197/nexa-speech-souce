'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { canonicalSceneCheckpointInput } = require('@nexaspeech/shared-contract');
const db = require('../config/db');
const config = require('../config/env');
const UsageLedger = require('./UsageLedger');
const { stampWorkerManifest } = require('../utils/c2pa');
const s3Client = require('../services/s3Client');

// Lease TTL is cost-scaled, not a fixed 2 minutes (which every real render
// outlived): ~60 s of render per 100 units, doubled as headroom, clamped to
// [5 min, 60 min]. Workers extend it via POST /leases/:id/heartbeat.
function leaseTtlMs(totalUnits) {
  const estSeconds = Math.max(1, Number(totalUnits) || 100) * 0.6;
  return Math.min(60 * 60 * 1000, Math.max(5 * 60 * 1000, Math.round(estSeconds * 2 * 1000)));
}

// ---------------------------------------------------------------------------
// Lease-claim queries (overnight DSA: perf B2/B3, correctness C2).
//
// The old single claim was
//   WHERE status='queued' OR (status='leased' AND lease_expires_at < ?)
//   ORDER BY priority ASC, id ASC LIMIT ? FOR UPDATE SKIP LOCKED
// The OR across statuses plus an ORDER BY that does not match the leading
// columns of idx_jobs_lease (status, lease_expires_at, priority, id) makes
// the optimiser filesort a full SCAN (measured on SQLite: 17 ms @100k
// queued jobs, `SCAN render_jobs` + `USE TEMP B-TREE FOR ORDER BY`).
// It is therefore split into two index-friendly probes, each with its own
// covering index:
//   - queued probe:  WHERE status='queued' ORDER BY priority, created_at, id
//     index idx_jobs_claim_queued (status, priority, created_at, id)
//     — also mirrored into the SQLite DDL (config/schema.js) and
//     migrations/003_claim_and_ledger_indexes.sql for MariaDB.
//   - expired probe: WHERE status='leased' AND lease_expires_at < ?
//     ORDER BY priority, created_at, id
//     index idx_jobs_lease (status, lease_expires_at, priority, id)
// ORDER BY now uses created_at before id, so equal-priority jobs claim in
// creation (FIFO) order instead of random id order (old ids are random hex).
//
// Capability filtering (C2) happens IN SQL (`AND modality IN (...)`),
// not after a LIMIT in JS: the old LIMIT-then-filter starved niche workers
// (a tts-only worker claimed 0/5 queued tts jobs behind 10 avatar jobs).
//
// MariaDB verification still outstanding (no live MariaDB on this VM):
//   EXPLAIN SELECT * FROM render_jobs WHERE status='queued'
//     ORDER BY priority, created_at, id LIMIT 2 FOR UPDATE SKIP LOCKED;
//   EXPLAIN SELECT * FROM render_jobs WHERE status='leased'
//     AND lease_expires_at < NOW() ORDER BY priority, created_at, id LIMIT 2
//     FOR UPDATE SKIP LOCKED;
// Both must show index use with no filesort; see
// docs/notes in hidden_files/overnight (performance-exploration B2/B5).
// ---------------------------------------------------------------------------
// Legacy single-query claim, kept exported for the contract test;
// claimLeases uses the split probes below.

// SECURITY (round 2, N-04): the server owns the output key namespace.
// Workers never choose where finished media lives: scene output is always
// `renders/<jobId>/scene_<idx>.mp4` and a job's composited output must live
// under `renders/<jobId>/`. A worker-supplied key outside that prefix is
// rejected — it can no longer point a victim's job at an attacker's (or a
// third party's) object, and `content_hash` is never taken from the worker
// either (the stored, server-computed hash stands).
function serverSceneKey(jobId, sceneIdx) {
  return `renders/${jobId}/scene_${sceneIdx}.mp4`;
}

function isJobOwnedKey(jobId, r2Key) {
  return typeof r2Key === 'string' && r2Key.startsWith(`renders/${jobId}/`);
}

// Job statuses in which a worker may still act on a job. Anything else
// (cancelled / failed / partial_failed / completed) is terminal for worker
// writes — a stale lease must not resurrect it (N-06 / P0-06).
const WORKER_ACTIVE_JOB_STATUSES = ['queued', 'leased', 'running'];

// Scene statuses whose hold may still be refunded. `failed`/`refunded`
// scenes have already had their refund issued (or never held one) —
// refunding them again is the N-02 infinite credit mint.
const REFUNDABLE_SCENE_STATUSES = ['queued', 'leased', 'running'];

// Job statuses that may still transition (non-terminal).
const ACTIVE_JOB_STATUSES = ['queued', 'leased', 'running', 'composing'];
const TERMINAL_JOB_STATUSES = ['completed', 'partial_failed', 'failed', 'cancelled', 'dead'];

// MariaDB 11.8 non-blocking transactional lease claim query
const MARIA_CLAIM_SQL = `
  SELECT * FROM render_jobs
   WHERE status = 'queued'
      OR (status = 'leased' AND lease_expires_at < ?)
   ORDER BY priority ASC, id ASC
   LIMIT ?
   FOR UPDATE SKIP LOCKED
`;

// Queued probe (no capability filter baked in; claimLeases appends
// `AND modality IN (...)` when the worker declares capabilities).
const MARIA_CLAIM_QUEUED_SQL = `
  SELECT * FROM render_jobs
   WHERE status = 'queued'
   ORDER BY priority ASC, created_at ASC, id ASC
   LIMIT ?
   FOR UPDATE SKIP LOCKED
`;

// Expired-lease probe.
const MARIA_CLAIM_EXPIRED_SQL = `
  SELECT * FROM render_jobs
   WHERE status = 'leased' AND lease_expires_at < ?
   ORDER BY priority ASC, created_at ASC, id ASC
   LIMIT ?
   FOR UPDATE SKIP LOCKED
`;

// In-process SSE event ring buffer (supports Last-Event-ID replay on LiteSpeed reconnects)
const jobEventsBus = new EventEmitter();
jobEventsBus.setMaxListeners(200);
const jobEventHistory = new Map(); // jobId -> Array<SseEvent>
// Monotonic per-job sequence counter — independent of the ring buffer length,
// so `seq` never repeats after the 200-event cap evicts old frames.
const jobEventSeq = new Map(); // jobId -> last seq
// SECURITY: bound the history map — without eviction every completed job's
// events stayed in memory for the life of the process (unbounded growth).
const MAX_SSE_JOB_HISTORIES = 500;
// Pending async job_events persistence writes (tests await flushJobEvents()).
const pendingEventWrites = new Set();

async function persistJobEvent(jobId, seq, payload, timestamp) {
  try {
    await db.execute(
      `INSERT INTO job_events (job_id, seq, event, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`,
      [jobId, seq, String(payload.event || 'event'), JSON.stringify(payload), timestamp]
    );
  } catch {
    // The in-process bus is the live path; the audit table is best-effort
    // here (e.g. duplicate seq after a restart replay). Never fail a render
    // transition because the audit insert lost a race.
  }
}

function emitJobEvent(jobId, payload) {
  const seq = (jobEventSeq.get(jobId) || 0) + 1;
  jobEventSeq.set(jobId, seq);
  const timestamp = new Date().toISOString();
  const fullEvent = {
    seq,
    job_id: jobId,
    timestamp,
    ...payload,
  };
  const list = jobEventHistory.get(jobId) || [];
  list.push(fullEvent);
  if (list.length > 200) list.shift();
  if (!jobEventHistory.has(jobId) && jobEventHistory.size >= MAX_SSE_JOB_HISTORIES) {
    // Evict the oldest job history (Map preserves insertion order).
    jobEventHistory.delete(jobEventHistory.keys().next().value);
  }
  jobEventHistory.set(jobId, list);
  jobEventsBus.emit(jobId, fullEvent);
  const write = persistJobEvent(jobId, seq, payload, timestamp);
  pendingEventWrites.add(write);
  write.finally(() => pendingEventWrites.delete(write));
  return fullEvent;
}

async function flushJobEvents() {
  await Promise.all([...pendingEventWrites]);
}

/**
 * Replay source for SSE `Last-Event-ID`: the durable `job_events` table
 * merged with the in-process ring buffer (which may hold frames not yet
 * flushed), deduplicated by the monotonic `seq`.
 */
async function getEventsSince(jobId, lastEventId = 0) {
  const last = Number(lastEventId || 0);
  let fromDb = [];
  try {
    const rows = await db.query(
      'SELECT seq, payload_json, created_at FROM job_events WHERE job_id = ? AND seq > ? ORDER BY seq ASC',
      [jobId, last]
    );
    fromDb = rows.map((r) => {
      let payload = {};
      try { payload = JSON.parse(r.payload_json || '{}'); } catch { /* ignore */ }
      return { seq: Number(r.seq), job_id: jobId, timestamp: r.created_at, ...payload };
    });
  } catch {
    fromDb = [];
  }
  const fromMem = (jobEventHistory.get(jobId) || []).filter((e) => e.seq > last);
  const merged = new Map();
  for (const e of [...fromDb, ...fromMem]) merged.set(e.seq, e);
  return [...merged.values()].sort((a, b) => a.seq - b.seq);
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

function hashIdempotencyPayload({ modality, scenes }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ modality, scenes: (scenes || []).map((s) => ({ ...s, units: Number(s.units) || 100 })) }))
    .digest('hex');
}

// Alias kept for the backend claim/checkpoint code paths; the namespace rule
// lives in serverSceneKey (security round 2, N-04) — one definition only.
function canonicalSceneKey(jobId, sceneIdx) {
  return serverSceneKey(jobId, sceneIdx);
}

function validC2paManifest(manifest) {
  if (manifest === null || manifest === undefined) return true;
  if (typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  // A manifest that claims provenance must bind to the rendered bytes.
  if (typeof manifest.asset_sha256 !== 'string') return false;
  return /^[0-9a-f]{64}$/i.test(manifest.asset_sha256);
}

function businessError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

const RenderJobQueue = {
  MARIA_CLAIM_SQL,
  MARIA_CLAIM_QUEUED_SQL,
  MARIA_CLAIM_EXPIRED_SQL,
  jobEventsBus,
  emitJobEvent,
  getEventsSince,
  flushJobEvents,
  hashScene,
  leaseTtlMs,

  async enqueueJob({
    userId,
    projectId = null,
    modality = 'avatar_video',
    idempotencyKey = null,
    priority = 10,
    scenes = [],
    payload = {},
    executor = 'oss_worker',
  }) {
    const safePriority = Math.max(1, Math.min(100, Number(priority) || 10));
    const normalizedScenesInput = scenes.length > 0
      ? scenes.slice(0, 200)
      : [{ scene_id: 'scene_1', text: payload.text || 'Scene 1', units: 100 }];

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
        // Dedup only for jobs still active. Terminal jobs must not be
        // returned forever: a completed job returns its stored result, but
        // a failed/cancelled/dead job releases its key so the same request
        // can run again (previously a retry got the dead job back).
        if (ACTIVE_JOB_STATUSES.includes(existing.status) || existing.status === 'completed') {
          if (existing.status === 'completed') {
            return { job: existing, scenes: existingScenes, deduplicated: true };
          }
          // Same key, different payload is a 409, not a wrong answer.
          let storedPayload = {};
          try { storedPayload = JSON.parse(existing.payload_json || '{}'); } catch { /* ignore */ }
          const storedHash = hashIdempotencyPayload({
            modality: existing.modality,
            scenes: storedPayload.scenes || [],
          });
          const incomingHash = hashIdempotencyPayload({ modality, scenes: normalizedScenesInput });
          if (storedHash !== incomingHash) {
            throw businessError(
              'IDEMPOTENCY_PAYLOAD_MISMATCH',
              'Idempotency-Key was already used with a different payload',
              409
            );
          }
          return { job: existing, scenes: existingScenes, deduplicated: true };
        }
        // Terminal non-completed job: release the key so a fresh job can
        // take it (avoids the UNIQUE(user_id, idempotency_key) violation).
        await db.execute('UPDATE render_jobs SET idempotency_key = NULL WHERE id = ?', [existing.id]);
      }
    }

    const jobId = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const now = new Date().toISOString();

    const created = await db.withTransaction(async (tx) => {
      // Content-addressed cache, BATCHED (perf B5): the old code ran one
      // cache-lookup query per scene, sequentially, and on SQLite (no
      // content_hash index) each lookup scanned the user's whole job
      // history — enqueue was O(scenes x user job history), 137 ms for
      // 10 scenes at 100k jobs. One `content_hash IN (...)` query now
      // serves all scenes (idx_scene_hash, mirrored into the SQLite DDL).
      //
      // Two steps, hash-first, ON PURPOSE: a single JOIN
      // (`scenes JOIN jobs ... AND j.user_id = ?`) lets the planner scan
      // all of the user's jobs first (~70 ms at 100k jobs on SQLite —
      // measured), while the scenes-only lookup is 0.03 ms. Step 1 finds
      // candidate completed scenes by hash; step 2 confirms ownership
      // with PK lookups on render_jobs. Same shape is index-friendly on
      // MariaDB too (idx_scene_hash), but verify with EXPLAIN there.
      const sceneHashes = normalizedScenesInput.map((sc) => sc.content_hash || hashScene(sc));
      const cachedByHash = new Map();
      if (sceneHashes.length > 0) {
        const placeholders = sceneHashes.map(() => '?').join(', ');
        const candidateRows = await tx.query(
          `SELECT s.content_hash, s.r2_key, s.c2pa_manifest_json, s.job_id FROM render_job_scenes s
            WHERE s.content_hash IN (${placeholders}) AND s.status = 'completed' AND s.r2_key IS NOT NULL`,
          [...sceneHashes]
        );
        if (candidateRows.length > 0) {
          const jobIds = [...new Set(candidateRows.map((r) => r.job_id))];
          const jobPlaceholders = jobIds.map(() => '?').join(', ');
          const ownedRows = await tx.query(
            `SELECT id FROM render_jobs WHERE id IN (${jobPlaceholders}) AND user_id = ?`,
            [...jobIds, Number(userId)]
          );
          const owned = new Set(ownedRows.map((r) => r.id));
          for (const row of candidateRows) {
            if (owned.has(row.job_id) && !cachedByHash.has(row.content_hash)) {
              cachedByHash.set(row.content_hash, row);
            }
          }
        }
      }

      // Check content-addressed cache across previously completed scenes!
      const preparedScenes = [];
      let totalHoldUnits = 0;
      let preCompletedCount = 0;

      for (let idx = 0; idx < normalizedScenesInput.length; idx += 1) {
        const sc = normalizedScenesInput[idx];
        const contentHash = sc.content_hash || hashScene(sc);
        // SECURITY (fix): the content-addressed scene cache is scoped to the
        // requesting user. Previously any user whose scene hashed identically
        // to another user's completed scene was handed that user's R2 output
        // key for free (cross-user media leak + quota bypass).
        const cached = cachedByHash.get(contentHash);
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
           (id, user_id, project_id, modality, status, idempotency_key, priority, progress_pct, total_scenes, completed_scenes, payload_json, output_r2_key, executor, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          jobId,
          Number(userId),
          projectId,
          modality,
          initialStatus,
          idempotencyKey ? String(idempotencyKey) : null,
          safePriority,
          initialPct,
          preparedScenes.length,
          preCompletedCount,
          JSON.stringify({ ...payload, scenes: normalizedScenesInput }),
          allCached ? preparedScenes[preparedScenes.length - 1].r2Key : null,
          executor === 'heygen_async' ? 'heygen_async' : 'oss_worker',
          now,
          now,
        ]
      );

      // Multi-row INSERT (perf B5): one statement for all scenes instead
      // of one round-trip per scene.
      const scenePlaceholders = preparedScenes.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
      const sceneParams = preparedScenes.flatMap((ps) => [
        jobId, ps.idx, ps.sceneId, ps.contentHash, ps.units, ps.status, ps.r2Key, ps.c2pa, now,
      ]);
      await tx.execute(
        `INSERT INTO render_job_scenes
           (job_id, scene_idx, scene_id, content_hash, units, status, r2_key, c2pa_manifest_json, updated_at)
         VALUES ${scenePlaceholders}`,
        sceneParams
      );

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
   *
   * Split probes (perf B2) + capability filter in SQL (correctness C2):
   * probe 1 claims fresh queued jobs, probe 2 only reclaims expired leases
   * when probe 1 under-fills. Capabilities are part of the WHERE clause, so
   * a niche worker is never starved by a LIMIT window full of other
   * modalities. SSE `job_leased` events are emitted AFTER the transaction
   * commits (previously inside it — a failed commit could leave subscribers
   * believing a lease existed that never did).
   * Jobs whose attempts are exhausted are moved to `dead` instead of
   * being re-claimed forever (poison-job dead-letter).
   */
  async claimLeases({ workerId, capabilities = [], limit = 2 }) {
    const safeLimit = Math.max(1, Math.min(20, Number(limit) || 2));
    const safeCapabilities = (Array.isArray(capabilities) ? capabilities : []).map(String).filter(Boolean);
    const now = new Date().toISOString();
    // Bound parameters only — no string interpolation of caller input.
    // OSS workers only claim oss_worker jobs; HeyGen-dispatched jobs are
    // reconciled by the HeyGen path, never by the GPU worker pool.
    const capSql = safeCapabilities.length > 0 ? ` AND modality IN (${safeCapabilities.map(() => '?').join(', ')})` : '';
    const queuedSql = MARIA_CLAIM_QUEUED_SQL.replace(
      "WHERE status = 'queued'",
      `WHERE status = 'queued' AND executor = 'oss_worker'${capSql}`
    );
    const expiredSql = MARIA_CLAIM_EXPIRED_SQL.replace(
      'AND lease_expires_at < ?',
      `AND lease_expires_at < ? AND executor = 'oss_worker'${capSql}`
    );

    const claimed = await db.withTransaction(async (tx) => {
      const out = [];
      // Bounded re-probe rounds: a guarded UPDATE can lose a race, and the
      // queued probe may under-fill while expired leases exist (or vice
      // versa). Stop as soon as a full round finds no new candidates.
      for (let round = 0; round < 3 && out.length < safeLimit; round += 1) {
        let sawCandidates = false;
        for (const [sql, params] of [
          [queuedSql, [...safeCapabilities, safeLimit - out.length]],
          [expiredSql, [now, ...safeCapabilities, safeLimit - out.length]],
        ]) {
          if (out.length >= safeLimit) break;
          const candidates = await tx.query(sql, params);
          if (candidates.length > 0) sawCandidates = true;
          for (const job of candidates) {
            if (out.length >= safeLimit) break;
            // Defence in depth: SQL already filtered by modality; keep the
            // JS check so a future query change cannot leak other modalities.
            if (safeCapabilities.length > 0 && !safeCapabilities.includes(job.modality)) continue;

            // Dead-letter: a job that has burned its attempts is terminal.
            if (Number(job.attempt_count || 0) >= Number(job.max_attempts || 3)) {
              await tx.execute(
                `UPDATE render_jobs SET status = 'dead', last_error = ?, updated_at = ?
                  WHERE id = ? AND status IN ('queued', 'leased')`,
                ['Max attempts exhausted; moved to dead-letter', now, job.id]
              );
              emitJobEvent(job.id, { event: 'job_dead', reason: 'max_attempts_exhausted', progress_pct: Number(job.progress_pct || 0) });
              continue;
            }

            // Cost-scaled lease TTL (backend): ~60 s of render per 100
            // units, doubled as headroom, clamped to [5 min, 60 min].
            const estimatedUnits = Math.max(100, Number(job.total_scenes || 1) * 100);
            const leaseExpires = new Date(Date.now() + leaseTtlMs(estimatedUnits)).toISOString();
            const upd = await tx.execute(
              `UPDATE render_jobs
                  SET status = 'leased', worker_id = ?, lease_expires_at = ?, attempt_count = attempt_count + 1, updated_at = ?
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

            out.push({
              job_id: job.id,
              modality: job.modality,
              resolution: parsedPayload.resolution || '1080p',
              lease_expires_at: leaseExpires,
              lease_ttl_ms: leaseTtlMs(estimatedUnits),
              scenes: scenes.map((s) => {
                const rawSc = (parsedPayload.scenes || [])[s.scene_idx] || {};
                const r2Key = s.r2_key || serverSceneKey(job.id, s.scene_idx);
                // Worker upload URLs are real SigV4 presigned PUTs (15 min)
                // when R2 is configured; the legacy unsigned public-base URL
                // remains only in disabled/dev mode (labelled in CONTRACT.md).
                const putUrl = s3Client.isConfigured()
                  ? s3Client.presignPutObject({ key: r2Key, expiresSec: 900 })
                  : `${config.R2_PUBLIC_BASE_URL}/upload/${r2Key}`;
                const scene = {
                  scene_idx: Number(s.scene_idx),
                  scene_id: s.scene_id,
                  content_hash: s.content_hash,
                  status: s.status,
                  text: rawSc.text || '',
                  voice_id: rawSc.voice_id || 'voice_aria_v4',
                  avatar_engine: rawSc.avatar_engine || 'musetalk_oss',
                  r2_key: r2Key,
                  presigned_put_url: putUrl,
                };
                // Source media (translate/STT): hand the worker a GET URL when
                // the enqueue payload carried a source key.
                if (parsedPayload.source_r2_key) {
                  scene.source_r2_key = parsedPayload.source_r2_key;
                  scene.source_get_url = s3Client.isConfigured()
                    ? s3Client.presignGetObject({ key: parsedPayload.source_r2_key, expiresSec: 900 })
                    : `${config.R2_PUBLIC_BASE_URL}/${parsedPayload.source_r2_key}`;
                }
                return scene;
              }),
            });
          }
        }
        if (!sawCandidates) break;
      }
      return out;
    });

    // SSE `job_leased` events are emitted AFTER the transaction commits.
    for (const c of claimed) {
      emitJobEvent(c.job_id, { event: 'job_leased', progress_pct: 5 });
    }
    await RenderJobQueue.touchWorker({ workerId, capabilities: safeCapabilities });
    return claimed;
  },

    /**
   * Lease heartbeat: extends `lease_expires_at` by the cost-scaled TTL.
   * Only the lease owner may renew; a stale worker (lease already taken
   * over) gets 403, and a terminal job gets 409.
   */
  async heartbeatLease({ jobId, workerId }) {
    const now = new Date().toISOString();
    const res = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      if (job.worker_id !== workerId) return 'NOT_LEASED_TO_WORKER';
      if (!['leased', 'running'].includes(job.status)) return 'JOB_NOT_ACTIVE';
      const scenes = await tx.query('SELECT units FROM render_job_scenes WHERE job_id = ?', [jobId]);
      const totalUnits = scenes.reduce((sum, s) => sum + Number(s.units || 0), 0);
      const leaseExpires = new Date(Date.now() + leaseTtlMs(totalUnits)).toISOString();
      await tx.execute(
        `UPDATE render_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND worker_id = ?`,
        [leaseExpires, now, jobId, workerId]
      );
      return { jobId, lease_expires_at: leaseExpires, lease_ttl_ms: leaseTtlMs(totalUnits) };
    });
    if (!res) return null;
    if (typeof res === 'string') return res;
    await RenderJobQueue.touchWorker({ workerId });
    return res;
  },

  /** Upserts the worker registry row (liveness via last_seen_at). */
  async touchWorker({ workerId, capabilities = null }) {
    const now = new Date().toISOString();
    try {
      const caps = capabilities ? JSON.stringify(capabilities) : null;
      const existing = await db.queryOne('SELECT worker_id FROM workers WHERE worker_id = ?', [String(workerId)]);
      if (existing) {
        await db.execute(
          'UPDATE workers SET last_seen_at = ?, capabilities_json = COALESCE(?, capabilities_json) WHERE worker_id = ?',
          [now, caps, String(workerId)]
        );
      } else {
        await db.execute(
          'INSERT INTO workers (worker_id, capabilities_json, last_seen_at, created_at) VALUES (?, ?, ?, ?)',
          [String(workerId), caps, now, now]
        );
      }
    } catch {
      // Registry is observability, not the claim path — never fail a claim.
    }
  },

  /**
   * Refunds ONLY scenes that are still `queued`, via a guarded UPDATE.
   * The `affectedRows === 1` check is the exactly-once guard: a scene that
   * already transitioned to `failed`/`refunded` (or `completed`) is never
   * refunded again, so repeated fail/cancel/refund calls cannot mint
   * credits. Returns the refunded units.
   */
  async refundQueuedSceneInTx(tx, { job, scene, errorMessage, reason }) {
    const now = new Date().toISOString();
    const nextStatus = reason === 'failed' ? 'failed' : 'refunded';
    const upd = await tx.execute(
      `UPDATE render_job_scenes
          SET status = ?, error_message = ?, refunded_at = ?, updated_at = ?
        WHERE id = ? AND status = 'queued'`,
      [nextStatus, String(errorMessage || reason || '').slice(0, 480), now, now, scene.id]
    );
    if (!upd.affectedRows) return 0; // already failed/refunded/completed: no second refund
    return UsageLedger.refundSceneInTx(tx, {
      userId: job.user_id,
      modality: job.modality,
      units: scene.units,
      jobId: job.id,
      sceneIdx: scene.scene_idx,
      reason: reason === 'failed'
        ? `Scene #${scene.scene_idx} failed (${errorMessage})`
        : `Auto-refund unrendered scene #${scene.scene_idx} (${errorMessage})`,
    });

    for (const c of claimed) {
      emitJobEvent(c.job_id, { event: 'job_leased', progress_pct: 5 });
    }
    return claimed;
  },

  async checkpointScene({ jobId, sceneIdx, r2Key, contentHash = null, c2paManifest = null, workerId = null }) {
    if (!validC2paManifest(c2paManifest)) return 'INVALID_C2PA';
    const now = new Date().toISOString();
    const outcome = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      // SECURITY: a worker may only checkpoint a job currently leased to it.
      if (workerId !== null && job.worker_id !== workerId) return 'NOT_LEASED_TO_WORKER';
      // SECURITY (round 2, N-03/N-06): no worker writes to a terminal job —
      // a stale lease must not resurrect a cancelled/failed job.
      if (!WORKER_ACTIVE_JOB_STATUSES.includes(job.status)) return 'JOB_NOT_ACTIVE';
      const scene = await tx.queryOne(
        'SELECT * FROM render_job_scenes WHERE job_id = ? AND scene_idx = ?',
        [jobId, Number(sceneIdx)]
      );
      if (!scene) return null;
      // SECURITY (round 2, N-03): replaying a checkpoint for an already
      // completed scene is rejected (409) instead of re-applied — the old
      // code ran the job-level output update unconditionally, so a replay
      // with a different r2_key swapped the delivered media.
      if (scene.status === 'completed') return 'SCENE_ALREADY_COMPLETED';

      // SECURITY (round 2, N-04): server-owned output key. An empty key is
      // replaced with the server-derived one; a key outside the job's
      // `renders/<jobId>/` prefix is rejected outright.
      const safeR2Key = r2Key ? String(r2Key) : serverSceneKey(jobId, sceneIdx);
      if (!isJobOwnedKey(jobId, safeR2Key)) return 'INVALID_R2_KEY';
      // The worker-supplied content_hash is IGNORED (parameter kept for
      // wire compatibility): the stored server-computed hash stands, so a
      // worker cannot poison the content-addressed cache (N-04).
      // C2PA manifests are shape-validated and re-labelled unsigned when
      // they carry no verifiable signature (see utils/c2pa.js).
      let stampedManifest = null;
      try {
        stampedManifest = stampWorkerManifest(c2paManifest);
      } catch (err) {
        return err.code === 'INVALID_C2PA_MANIFEST' ? 'INVALID_C2PA' : null;
      }

      await tx.execute(
        `UPDATE render_job_scenes
            SET status = 'completed', r2_key = ?, c2pa_manifest_json = ?, updated_at = ?
          WHERE id = ? AND status != 'completed'`,
        [safeR2Key, stampedManifest ? JSON.stringify(stampedManifest) : null, now, scene.id]
      );
      await UsageLedger.settleSceneInTx(tx, {
        userId: job.user_id,
        modality: job.modality,
        units: scene.units,
        jobId: job.id,
        sceneIdx,
        providerId: job.provider_id,
      });

      // Aggregate count (perf B7): the old code re-read ALL scene statuses
      // on every checkpoint and counted in JS — O(scenes^2) per job. One
      // indexed COUNT/SUM is flat in scene count.
      const counts = await tx.queryOne(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed
           FROM render_job_scenes WHERE job_id = ?`,
        [jobId]
      );
      const totalScenes = Number(counts?.total) || 0;
      const completedCount = Number(counts?.completed) || 0;
      const pct = Math.round((completedCount / Math.max(1, totalScenes)) * 100);
      const isDone = totalScenes > 0 && completedCount === totalScenes;

      // Compose stage: when the last scene lands, the job moves to
      // `composing` (not `completed`). The worker then composites the
      // final output and calls completeJob, which is the only transition
      // that emits job_completed. This stops a multi-scene job from
      // advertising scene N's file as "the" output.
      await tx.execute(
        `UPDATE render_jobs
            SET status = ?, completed_scenes = ?, progress_pct = ?, updated_at = ?
          WHERE id = ?`,
        [isDone ? 'composing' : 'running', completedCount, pct, now, jobId]
      );

      return { isDone, pct, completedCount, r2Key: safeR2Key };
    });

    if (!outcome) return null;
    if (typeof outcome === 'string') return outcome;
    emitJobEvent(jobId, {
      event: 'scene_completed',
      scene_idx: Number(sceneIdx),
      r2_key: outcome.r2Key,
      preview_url: `${config.R2_PUBLIC_BASE_URL}/${outcome.r2Key}`,
      progress_pct: outcome.pct,
    });
    if (outcome.isDone) {
      emitJobEvent(jobId, {
        event: 'job_composing',
        progress_pct: 100,
      });
    }
    return outcome;
  },

  /**
   * Partial-failure handler: keeps scenes `0..k-1` cached & settled, marks scenes `k..N-1`
   * refunded/failed, and automatically refunds all unrendered scene holds back to `ai_usage_ledger`.
   * Exactly-once: only `queued` scenes refund (see refundQueuedSceneInTx);
   * calling fail twice on the same job is a no-op the second time.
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
      // SECURITY (round 2, N-02/N-06): failing a terminal job is a no-op
      // rejection, not a second refund round. A cancelled/completed job has
      // already settled its ledger; re-running the refund loop here was the
      // second half of the infinite credit mint.
      if (!WORKER_ACTIVE_JOB_STATUSES.includes(job.status) && job.status !== 'partial_failed' && job.status !== 'failed') {
        return 'JOB_NOT_ACTIVE';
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
        const isFailedScene = Number(sc.scene_idx) === Number(failedSceneIdx);
        refundedUnits += await RenderJobQueue.refundQueuedSceneInTx(tx, {
          job,
          scene: sc,
          errorMessage,
          reason: isFailedScene ? 'failed' : 'refunded',
        });
      }

      const jobStatus = completedCount > 0 ? 'partial_failed' : 'failed';
      const pct = Math.round((completedCount / Math.max(1, scenes.length)) * 100);
      await tx.execute(
        `UPDATE render_jobs SET status = ?, completed_scenes = ?, progress_pct = ?, error_message = ?, last_error = ?, updated_at = ? WHERE id = ?`,
        [jobStatus, completedCount, pct, String(errorMessage).slice(0, 480), String(errorMessage).slice(0, 480), now, jobId]
      );

      return { jobStatus, completedCount, refundedUnits, pct, alreadyTerminal: false };
    });

    if (!res) return null;
    if (typeof res === 'string') return res;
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
   * Resume is only legal from `failed`/`partial_failed` — a `cancelled` job
   * stays cancelled and a `completed`/`leased`/`running` job cannot resume.
   */
  async resumeJob(jobId, userId = null) {
    const now = new Date().toISOString();
    const resumed = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      if (userId !== null && Number(job.user_id) !== Number(userId)) {
        const err = new Error('Forbidden');
        err.code = 'FORBIDDEN';
        err.status = 403;
        throw err;
      }
      // SECURITY (round 2, N-23/N-02): resume only from failed states. A
      // `cancelled` job's scenes were refunded — resuming it re-held units
      // and re-queued it, making cancel reversible and feeding the
      // refund → resume → refund loop. A `completed`/`leased`/`running`
      // job must never be resumed either.
      if (!['failed', 'partial_failed'].includes(job.status)) {
        const err = new Error(`Job in status '${job.status}' cannot be resumed`);
        err.code = 'JOB_NOT_RESUMABLE';
        err.status = 409;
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
        `UPDATE render_job_scenes SET status = 'queued', error_message = NULL, refunded_at = NULL, updated_at = ?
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
   * Requires lease ownership (workerId) — previously ANY HMAC worker could
   * complete ANY job. The already-completed branch is READ-ONLY: it never
   * overwrites output_r2_key / c2pa_manifest_json. A job with zero scenes
   * cannot complete. Only `composing` (or `leased`/`running` with all
   * scenes checkpointed) may transition to `completed`.
   */
  async completeJob({ jobId, outputR2Key = null, c2paManifest = null, workerId = null }) {
    if (!validC2paManifest(c2paManifest)) return 'INVALID_C2PA';
    if (outputR2Key !== null && typeof outputR2Key === 'string' && !outputR2Key.startsWith(`renders/${jobId}/`)) {
      return 'INVALID_OUTPUT_KEY';
    }
    const now = new Date().toISOString();
    const res = await db.withTransaction(async (tx) => {
      const job = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      if (!job) return null;
      // Lease ownership is mandatory for every complete call, including the
      // already-completed branch (otherwise any worker could re-complete
      // and — before this fix — overwrite the output). workerId === null is
      // the trusted in-process caller only (HeyGen reconciler); routes
      // ALWAYS pass req.workerId, so HTTP callers can never take this path.
      if (workerId !== null && job.worker_id !== workerId) return 'NOT_LEASED_TO_WORKER';
      if (job.status === 'completed') {
        // Read-only idempotent repeat: never overwrite output/C2PA.
        return { alreadyCompleted: true, job };
      }
      if (!['leased', 'running', 'composing'].includes(job.status)) return 'JOB_NOT_ACTIVE';
      const scenes = await tx.query(
        'SELECT * FROM render_job_scenes WHERE job_id = ? ORDER BY scene_idx ASC',
        [jobId]
      );
      if (scenes.length === 0) {
        return { complete: false, job, remaining: [], reason: 'job has no scenes' };
      }
      const remaining = scenes.filter((s) => s.status !== 'completed');
      if (remaining.length > 0) {
        return {
          complete: false,
          job,
          remaining: remaining.map((s) => ({ scene_idx: Number(s.scene_idx), status: s.status })),
        };
      }
      // Server-owned output key (N-04): worker-supplied keys must live
      // under renders/<jobId>/; otherwise fall back to the job's existing
      // output (last checkpointed scene) — never an arbitrary key.
      let finalKey = job.output_r2_key;
      if (outputR2Key) {
        if (!isJobOwnedKey(jobId, outputR2Key)) return 'INVALID_R2_KEY';
        finalKey = outputR2Key;
      }
      let stampedManifest = null;
      try {
        stampedManifest = stampWorkerManifest(c2paManifest);
      } catch (err) {
        return err.code === 'INVALID_C2PA_MANIFEST' ? 'INVALID_C2PA_MANIFEST' : null;
      }
      await tx.execute(
        `UPDATE render_jobs
            SET status = 'completed', completed_scenes = ?, progress_pct = 100,
                output_r2_key = COALESCE(?, output_r2_key),
                c2pa_manifest_json = COALESCE(?, c2pa_manifest_json), updated_at = ?
          WHERE id = ? AND status IN ('leased', 'running', 'composing')`,
        [
          scenes.length,
          finalKey,
          stampedManifest ? JSON.stringify(stampedManifest) : null,
          now,
          jobId,
        ]
      );
      const updated = await tx.queryOne('SELECT * FROM render_jobs WHERE id = ?', [jobId]);
      return { complete: true, job: updated };
    });

    if (!res) return null;
    if (typeof res === 'string') return res;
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
   * Idempotent on an already-cancelled job; exactly-once per scene via the
   * guarded refund (a second cancel refunds 0).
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
        refundedUnits += await RenderJobQueue.refundQueuedSceneInTx(tx, {
          job,
          scene: sc,
          errorMessage: reason,
          reason: 'refunded',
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

  /** Recent audit events for a job (admin/diagnostics). */
  async listJobEvents(jobId, limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    return db.query(
      'SELECT seq, event, payload_json, created_at FROM job_events WHERE job_id = ? ORDER BY seq ASC LIMIT ?',
      [jobId, safeLimit]
    );
  },
};

module.exports = RenderJobQueue;

// The MariaDB claim SQLs are the DSA split probes (MARIA_CLAIM_QUEUED_SQL /
// MARIA_CLAIM_EXPIRED_SQL above, exported on RenderJobQueue for the
// Hostinger-boundaries regression test); the SQLite path serializes with
// BEGIN IMMEDIATE instead.
