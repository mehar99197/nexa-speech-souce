'use strict';

const router = require('express').Router();
const DeviceAuth = require('../models/DeviceAuth');
const { signLicenseToken } = require('../utils/jwt');
const { ok, fail, asyncHandler } = require('../utils/respond');
const { requireAuth } = require('../middleware/auth');
const { deviceCodeLimiter, deviceApproveLimiter, devicePollLimiter } = require('../middleware/rateLimits');
const config = require('../config/env');
const db = require('../config/db');

// RFC 8628 Step 1: Desktop Tauri app requests a pairing code (`ABCD-1234`)
router.post(
  '/device/code',
  deviceCodeLimiter,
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
  deviceApproveLimiter,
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
  devicePollLimiter,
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

// RFC 8628 handoff status (`GET /api/device/handoff?user_code=ABCD-1234`):
// the `/activate` page and the desktop deep-link handler poll this read-only
// endpoint for the pairing state. It NEVER returns secrets — the `ndt_*`
// device token and Ed25519 license JWT are only issued via `/device/poll`
// to the holder of the matching `deviceCode`.
router.get(
  '/device/handoff',
  asyncHandler(async (req, res) => {
    const row = await DeviceAuth.findCodeByUserCode(req.query?.user_code);
    if (!row) return fail(res, 'INVALID_CODE', 'Pairing code not found', 404);
    return ok(res, {
      status: row.status,
      user_code: row.user_code,
      device_name: row.device_name,
      verification_uri: `${config.FRONTEND_URL}/activate`,
      handoff_uri: `nexaspeech://app-handoff/callback?state=${encodeURIComponent(row.user_code)}`,
      expires_at: row.expires_at,
      last_polled_at: row.last_polled_at,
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

// Mint a fresh 15-minute Ed25519 offline entitlement token (`POST /api/license/token`,
// CONTRACT.md §3). Accepts any authenticated caller (customer JWT, paired
// `ndt_*` device token, or developer API key via requireAuth); the token is
// bound to the caller's account + device fingerprint and verified offline in
// Tauri Rust via `ed25519-dalek` (`alg == "EdDSA"`, `iss == "nexaspeech-control"`).
router.post(
  '/license/token',
  requireAuth,
  asyncHandler(async (req, res) => {
    const deviceFingerprint = String(req.body?.deviceFingerprint || req.body?.device_fingerprint || 'desktop_studio');
    const licenseJwt = signLicenseToken({
      userId: req.user.id,
      deviceFingerprint,
      plan: req.user.plan || 'pro',
    });
    return ok(res, {
      licenseJwt,
      ttlSeconds: 900,
      issuer: 'nexaspeech-control',
      product: 'nexaspeech',
    });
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
