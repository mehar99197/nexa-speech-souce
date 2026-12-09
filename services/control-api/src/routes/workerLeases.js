'use strict';

const router = require('express').Router();
const RenderJobQueue = require('../models/RenderJobQueue');
const { requireWorkerHmac } = require('../middleware/workerHmac');
const { workerClaimLimiter } = require('../middleware/rateLimits');
const { ok, fail, asyncHandler } = require('../utils/respond');

router.use(requireWorkerHmac);

// Sentinel strings returned by RenderJobQueue worker methods, mapped here to
// HTTP responses. (The queue returns sentinels instead of throwing so the
// model stays transport-agnostic.)
function mapWorkerSentinel(res, outcome) {
  if (outcome === 'NOT_LEASED_TO_WORKER') {
    return fail(res, 'FORBIDDEN', 'Job is not leased to this worker', 403);
  }
  if (outcome === 'JOB_NOT_ACTIVE') {
    return fail(res, 'JOB_NOT_ACTIVE', 'Job is in a terminal state (cancelled, failed, or already completed) and no longer accepts worker writes', 409);
  }
  if (outcome === 'SCENE_ALREADY_COMPLETED') {
    return fail(res, 'SCENE_ALREADY_COMPLETED', 'Scene is already completed; checkpoints are not re-applied', 409);
  }
  if (outcome === 'INVALID_R2_KEY') {
    return fail(res, 'INVALID_R2_KEY', 'Output key must live under renders/<job_id>/ (server-owned output namespace)', 400);
  }
  if (outcome === 'INVALID_C2PA_MANIFEST') {
    return fail(res, 'INVALID_C2PA_MANIFEST', 'c2pa_manifest must be a JSON object with a 64-char hex asset_sha256', 400);
  }
  if (outcome === 'JOB_HAS_NO_SCENES') {
    return fail(res, 'JOB_HAS_NO_SCENES', 'Job has no scenes and cannot complete', 409);
  }
  if (outcome === 'INVALID_C2PA') {
    return fail(res, 'INVALID_C2PA', 'c2pa_manifest must include a 64-hex asset_sha256', 400);
  }
  if (outcome === 'INVALID_OUTPUT_KEY') {
    return fail(res, 'INVALID_OUTPUT_KEY', 'output_r2_key must live under renders/<job_id>/', 400);
  }
  return null;
}

router.post(
  '/leases/claim',
  workerClaimLimiter,
  asyncHandler(async (req, res) => {
    const workerId = req.workerId;
    const capabilities = Array.isArray(req.body?.capabilities) ? req.body.capabilities : [];
    const limit = Number(req.body?.limit || 2);
    const leases = await RenderJobQueue.claimLeases({ workerId, capabilities, limit });
    return ok(res, { worker_id: workerId, leases });
  })
);

// Lease heartbeat: extends the lease by the cost-scaled TTL. The worker
// calls this every TTL/3 while rendering so a long scene is never
// re-claimed mid-flight by a second worker.
router.post(
  '/leases/:id/heartbeat',
  asyncHandler(async (req, res) => {
    const outcome = await RenderJobQueue.heartbeatLease({ jobId: req.params.id, workerId: req.workerId });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    if (outcome === 'NOT_LEASED_TO_WORKER') {
      return fail(res, 'FORBIDDEN', 'Job is not leased to this worker', 403);
    }
    if (outcome === 'JOB_NOT_ACTIVE') {
      return fail(res, 'JOB_NOT_ACTIVE', 'Job is no longer leased or running', 409);
    }
    return ok(res, outcome);
  })
);

// Worker liveness registry: the run loop posts this every 30 s so the
// admin Render Queue Monitor can tell a dead worker from an idle one.
router.post(
  '/heartbeat',
  asyncHandler(async (req, res) => {
    const capabilities = Array.isArray(req.body?.capabilities) ? req.body.capabilities : null;
    await RenderJobQueue.touchWorker({ workerId: req.workerId, capabilities });
    return ok(res, { worker_id: req.workerId, server_time: new Date().toISOString() });
  })
);

router.post(
  '/leases/:id/complete',
  asyncHandler(async (req, res) => {
    const outcome = await RenderJobQueue.completeJob({
      jobId: req.params.id,
      outputR2Key: req.body?.output_r2_key || null,
      c2paManifest: req.body?.c2pa_manifest || null,
      // SECURITY (round 2, N-03): the leasing worker must own the job.
      workerId: req.workerId,
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    const mapped = mapWorkerSentinel(res, outcome);
    if (mapped) return mapped;
    if (outcome.complete === false) {
      return fail(res, 'JOB_NOT_COMPLETE', 'Job still has unrendered scenes; checkpoint or fail them first', 409, {
        remaining: outcome.remaining,
      });
    }
    return ok(res, { completed: true, alreadyCompleted: Boolean(outcome.alreadyCompleted), job: outcome.job });
  })
);

router.post(
  '/leases/:id/checkpoint',
  asyncHandler(async (req, res) => {
    const outcome = await RenderJobQueue.checkpointScene({
      jobId: req.params.id,
      sceneIdx: Number(req.body?.scene_idx || 0),
      r2Key: String(req.body?.r2_key || ''),
      contentHash: req.body?.content_hash || null,
      c2paManifest: req.body?.c2pa_manifest || null,
      workerId: req.workerId,
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job or scene not found', 404);
    const mapped = mapWorkerSentinel(res, outcome);
    if (mapped) return mapped;
    return ok(res, { checkpointed: true, ...outcome });
  })
);

router.post(
  '/leases/:id/fail',
  asyncHandler(async (req, res) => {
    const outcome = await RenderJobQueue.failFromScene({
      jobId: req.params.id,
      failedSceneIdx: Number(req.body?.scene_idx || 0),
      errorMessage: String(req.body?.error_message || 'GPU worker reported scene failure'),
      workerId: req.workerId,
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    const mapped = mapWorkerSentinel(res, outcome);
    if (mapped) return mapped;
    return ok(res, outcome);
  })
);

module.exports = router;
