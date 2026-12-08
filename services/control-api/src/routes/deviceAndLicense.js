'use strict';

const router = require('express').Router();
const DeviceAuth = require('../models/DeviceAuth');
const { signLicenseToken } = require('../utils/jwt');
const { ok, fail, asyncHandler } = require('../utils/respond');
const { requireAuth } = require('../middleware/auth');
const config = require('../config/env');
const db = require('../config/db');

// RFC 8628 Step 1: Desktop Tauri app requests a pairing code (`ABCD-1234`)
router.post(
  '/device/code',
  asyncHandler(async (req, res) => {
    const deviceFingerprint = String(req.body?.deviceFingerprint || '').trim();
    if (deviceFingerprint.length < 8) {
      return fail(res, 'VALIDATION_ERROR', 'deviceFingerprint (>= 8 chars) is required', 400);
    }
    const created = await DeviceAuth.createCode({
      deviceFingerprint,
      deviceName: String(req.body?.deviceName || 'NexaSpeech Studio Desktop').slice(0, 120),
      appVersion: String(req.body?.appVersion || '1.0.0').slice(0, 32),
      ip: req.ip,
    });
    return ok(res, {
      deviceCode: created.deviceCode,
      userCode: created.userCode,
      verificationUri: `${config.FRONTEND_URL}/activate`,
      expiresAt: created.expiresAt,
      interval: created.interval,
    }, 201);
  })
);

// RFC 8628 Step 2: Signed-in browser user approves `ABCD-1234` on `/activate`
router.post(
  '/device/approve',
  requireAuth,
  asyncHandler(async (req, res) => {
    const approved = await DeviceAuth.approveByUserCode(req.body?.userCode, req.user.id);
    if (!approved) {
      return fail(res, 'INVALID_CODE', 'Pairing code is invalid, expired, or already used', 404);
    }
    return ok(res, {
      approved: true,
      userCode: approved.userCode,
      deviceName: approved.deviceName,
      handoffUri: `nexaspeech://app-handoff/callback?state=${encodeURIComponent(approved.userCode)}`,
    });
  })
);

// RFC 8628 Step 3: Desktop app polls with `deviceCode` -> receives `ndt_*` + 15m Ed25519 License JWT
router.post(
  '/device/poll',
  asyncHandler(async (req, res) => {
    const deviceCode = String(req.body?.deviceCode || '');
    const deviceFingerprint = String(req.body?.deviceFingerprint || '');
    if (!deviceCode || !deviceFingerprint) {
      return fail(res, 'VALIDATION_ERROR', 'deviceCode and deviceFingerprint are required', 400);
    }

    const result = await DeviceAuth.consume(deviceCode, deviceFingerprint);
    if (result.status !== 'approved') {
      return ok(res, { status: result.status });
    }

    const licenseJwt = signLicenseToken({
      userId: result.user.id,
      deviceFingerprint,
      plan: result.user.plan || 'pro',
    });

    return ok(res, {
      status: 'approved',
      deviceToken: result.deviceToken,
      licenseJwt,
      handoffUri: `nexaspeech://app-handoff/callback?device_token=${encodeURIComponent(result.deviceToken)}`,
      user: result.user,
    });
  })
);

router.get(
  '/device/list',
  requireAuth,
  asyncHandler(async (req, res) => {
    const devices = await DeviceAuth.listForUser(req.user.id);
    return ok(res, { devices });
  })
);

router.delete(
  '/device/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const revoked = await DeviceAuth.revokeById(req.user.id, req.params.id);
    return ok(res, { revoked });
  })
);

// Mint / renew 15-minute Ed25519 offline entitlement token
router.post(
  '/license/heartbeat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const deviceFingerprint = String(req.body?.deviceFingerprint || 'desktop_studio');
    const licenseJwt = signLicenseToken({
      userId: req.user.id,
      deviceFingerprint,
      plan: req.user.plan || 'pro',
    });
    return ok(res, {
      licenseJwt,
      ttlSeconds: 900,
      product: 'nexaspeech',
    });
  })
);

// Signed desktop release feed (`/api/releases/feed?product=nexaspeech`)
router.get(
  '/releases/feed',
  asyncHandler(async (req, res) => {
    const product = String(req.query?.product || 'nexaspeech');
    const rows = await db.query(
      'SELECT * FROM releases WHERE product = ? ORDER BY id DESC LIMIT 20',
      [product]
    );
    return ok(res, {
      product,
      releases: rows.map((r) => ({
        id: Number(r.id),
        version: r.version,
        platform: r.platform,
        downloadUrl: r.download_url,
        sha256: r.sha256,
        signature: r.ed25519_sig,
        rolloutPct: Number(r.rollout_pct),
        notes: r.notes,
        createdAt: r.created_at,
      })),
    });
  })
);

module.exports = router;
