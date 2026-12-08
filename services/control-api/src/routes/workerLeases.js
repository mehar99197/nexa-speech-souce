'use strict';

const router = require('express').Router();
const RenderJobQueue = require('../models/RenderJobQueue');
const { requireWorkerHmac } = require('../middleware/workerHmac');
const { ok, fail, asyncHandler } = require('../utils/respond');

router.use(requireWorkerHmac);

router.post(
  '/leases/claim',
  asyncHandler(async (req, res) => {
    const workerId = req.workerId;
    const capabilities = Array.isArray(req.body?.capabilities) ? req.body.capabilities : [];
    const limit = Number(req.body?.limit || 2);
    const leases = await RenderJobQueue.claimLeases({ workerId, capabilities, limit });
    return ok(res, { worker_id: workerId, leases });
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
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job or scene not found', 404);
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
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    return ok(res, outcome);
  })
);

module.exports = router;
