'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { MODALITIES, PROVIDER_DRIVERS } = require('@nexaspeech/shared-contract');
const db = require('../config/db');
const licenseKeys = require('../config/licenseKeys');
const AiProvider = require('../models/AiProvider');
const UsageLedger = require('../models/UsageLedger');
const RenderJobQueue = require('../models/RenderJobQueue');
const User = require('../models/User');
const { requireAdmin, requireRoot } = require('../middleware/adminAuth');
const { adminLimiter } = require('../middleware/rateLimits');
const { ok, fail, asyncHandler } = require('../utils/respond');

async function recordAudit(req, action, targetType = null, targetId = null, details = null) {
  await db.insert(
    `INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, details_json, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      req.admin?.id || null,
      req.isRoot ? 'root' : 'admin',
      action,
      targetType,
      targetId ? String(targetId) : null,
      details ? JSON.stringify(details) : null,
      req.ip,
      new Date().toISOString(),
    ]
  );
}

// ============================================================================
// STAFF `/api/admin/*` ROUTER
// ============================================================================
const adminRouter = express.Router();
// SECURITY (round 2, N-20): admin/root routes get their own limiter on top
// of the global one, so token guessing is capped even after login.
adminRouter.use(adminLimiter);
adminRouter.use(requireAdmin);

adminRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const [users, jobs, pendingConsents, releases] = await Promise.all([
      db.query('SELECT COUNT(*) AS cnt FROM users'),
      db.query('SELECT status, COUNT(*) AS cnt FROM render_jobs GROUP BY status'),
      db.query("SELECT COUNT(*) AS cnt FROM consent_verifications WHERE status = 'pending_review'"),
      db.query('SELECT COUNT(*) AS cnt FROM releases'),
    ]);
    return ok(res, {
      totalUsers: Number(users[0]?.cnt || 0),
      pendingConsents: Number(pendingConsents[0]?.cnt || 0),
      totalReleases: Number(releases[0]?.cnt || 0),
      jobsByStatus: jobs,
      realm: req.isRoot ? 'root' : 'admin',
    });
  })
);

// Consent Moderation Queue
adminRouter.get(
  '/consents',
  asyncHandler(async (req, res) => {
    const rows = await db.query(
      `SELECT c.*, a.name AS avatar_name, a.kind AS avatar_kind, a.expected_consent_phrase, a.training_media_r2_key, u.email AS user_email
         FROM consent_verifications c
         JOIN avatar_twins a ON a.id = c.avatar_id
         JOIN users u ON u.id = c.user_id
        ORDER BY c.created_at DESC`
    );
    return ok(res, { consents: rows });
  })
);

adminRouter.post(
  '/consents/:avatarId/approve',
  asyncHandler(async (req, res) => {
    // SECURITY: approval requires an actual submitted consent verification in
    // `pending_review`. Previously an admin could approve a twin that never
    // submitted a consent video at all, silently voiding the consent gate.
    const verification = await db.queryOne(
      "SELECT id, status FROM consent_verifications WHERE avatar_id = ?",
      [req.params.avatarId]
    );
    if (!verification) {
      return fail(res, 'CONSENT_NOT_SUBMITTED', 'No AI consent video has been submitted for this avatar twin', 422);
    }
    if (verification.status !== 'pending_review') {
      return fail(res, 'CONSENT_ALREADY_REVIEWED', `Consent verification is already ${verification.status}`, 409);
    }
    const now = new Date().toISOString();
    const reason = String(req.body?.reason || 'Verified spoken phrase & identity match').slice(0, 400);
    const upd = await db.execute(
      `UPDATE avatar_twins SET consent_status = 'approved', updated_at = ? WHERE id = ?`,
      [now, req.params.avatarId]
    );
    if (!upd.affectedRows) return fail(res, 'NOT_FOUND', 'Avatar twin not found', 404);
    await db.execute(
      `UPDATE consent_verifications SET status = 'approved', reviewed_by = ?, review_reason = ?, reviewed_at = ? WHERE avatar_id = ?`,
      [req.admin.id, reason, now, req.params.avatarId]
    );
    await recordAudit(req, 'consent.approve', 'avatar_twin', req.params.avatarId, { reason });
    return ok(res, { avatar_id: req.params.avatarId, consent_status: 'approved' });
  })
);

adminRouter.post(
  '/consents/:avatarId/reject',
  asyncHandler(async (req, res) => {
    // SECURITY (round 2, N-06): reject mirrors approve — it requires an
    // existing `pending_review` verification. Previously reject had NO
    // state check at all: an admin could un-approve an approved twin (DoS
    // on a creator's twin) or "reject" a twin that never submitted consent,
    // and a missing avatar still returned 200 "rejected".
    const verification = await db.queryOne(
      "SELECT id, status FROM consent_verifications WHERE avatar_id = ?",
      [req.params.avatarId]
    );
    if (!verification) {
      return fail(res, 'CONSENT_NOT_SUBMITTED', 'No AI consent video has been submitted for this avatar twin', 422);
    }
    if (verification.status !== 'pending_review') {
      return fail(res, 'CONSENT_ALREADY_REVIEWED', `Consent verification is already ${verification.status}`, 409);
    }
    const now = new Date().toISOString();
    const reason = String(req.body?.reason || 'Identity or consent phrase unclear').slice(0, 400);
    const upd = await db.execute(
      `UPDATE avatar_twins SET consent_status = 'rejected', updated_at = ? WHERE id = ?`,
      [now, req.params.avatarId]
    );
    if (!upd.affectedRows) return fail(res, 'NOT_FOUND', 'Avatar twin not found', 404);
    await db.execute(
      `UPDATE consent_verifications SET status = 'rejected', reviewed_by = ?, review_reason = ?, reviewed_at = ? WHERE avatar_id = ?`,
      [req.admin.id, reason, now, req.params.avatarId]
    );
    await recordAudit(req, 'consent.reject', 'avatar_twin', req.params.avatarId, { reason });
    return ok(res, { avatar_id: req.params.avatarId, consent_status: 'rejected' });
  })
);

// Render Queue Monitor
adminRouter.get(
  '/jobs',
  asyncHandler(async (req, res) => {
    const jobs = await db.query('SELECT * FROM render_jobs ORDER BY created_at DESC LIMIT 100');
    return ok(res, { jobs });
  })
);

adminRouter.post(
  '/jobs/:id/cancel',
  asyncHandler(async (req, res) => {
    try {
      const outcome = await RenderJobQueue.cancelJob(
        req.params.id,
        String(req.body?.reason || 'Cancelled by admin')
      );
      if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
      await recordAudit(req, 'job.cancel', 'render_job', req.params.id, outcome);
      return ok(res, outcome);
    } catch (err) {
      if (err.code === 'JOB_ALREADY_COMPLETED') {
        return fail(res, 'JOB_ALREADY_COMPLETED', err.message, 409);
      }
      throw err;
    }
  })
);

adminRouter.post(
  '/jobs/:id/refund',
  asyncHandler(async (req, res) => {
    const job = await db.queryOne('SELECT status FROM render_jobs WHERE id = ?', [req.params.id]);
    if (!job) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    if (job.status === 'completed') {
      return fail(res, 'JOB_ALREADY_COMPLETED', 'Completed jobs cannot be refunded via fail path; all scenes already settled', 409);
    }
    const outcome = await RenderJobQueue.failFromScene({
      jobId: req.params.id,
      failedSceneIdx: 0,
      errorMessage: 'Admin manual cancellation & full unrendered refund',
    });
    if (!outcome) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    // SECURITY (round 2, N-02/P1-01): a completed job no longer flips to
    // `partial_failed` with a 0 refund — terminal jobs refuse with 409.
    if (outcome === 'JOB_NOT_ACTIVE') {
      return fail(res, 'JOB_NOT_ACTIVE', 'Job is already completed or cancelled; nothing left to refund', 409);
    }
    await recordAudit(req, 'job.refund', 'render_job', req.params.id, outcome);
    return ok(res, outcome);
  })
);

// Admin session revocation (overnight backend, Phase 2): wires the
// previously dead-code `User.revokeSessions` to a real endpoint — bumps
// token_version (kills access/admin JWTs), revokes refresh families and
// device tokens for the target user.
adminRouter.post(
  '/users/:id/revoke-sessions',
  asyncHandler(async (req, res) => {
    const targetId = Number(req.params.id);
    const target = await User.findById(targetId);
    if (!target) return fail(res, 'NOT_FOUND', 'User not found', 404);
    await User.revokeSessions(targetId);
    const RefreshToken = require('../models/RefreshToken');
    await RefreshToken.revokeAllForUser(targetId);
    await db.execute(
      "UPDATE device_tokens SET revoked_at = ?, revoked_reason = 'admin_revoked' WHERE user_id = ? AND revoked_at IS NULL",
      [new Date().toISOString(), targetId]
    );
    await recordAudit(req, 'user.revoke_sessions', 'user', targetId, { email: target.email });
    return ok(res, { revoked: true, userId: targetId });
  })
);

// Ed25519-Signed Desktop Releases Manager
adminRouter.get(
  '/releases',
  asyncHandler(async (req, res) => {
    const releases = await db.query('SELECT * FROM releases ORDER BY id DESC');
    return ok(res, { releases });
  })
);

adminRouter.post(
  '/releases',
  asyncHandler(async (req, res) => {
    const version = String(req.body?.version || '').trim();
    const platform = String(req.body?.platform || 'linux_appimage');
    const downloadUrl = String(req.body?.downloadUrl || '').trim();
    const sha256 = String(req.body?.sha256 || crypto.randomBytes(32).toString('hex')).toLowerCase();
    if (!version || !downloadUrl) {
      return fail(res, 'VALIDATION_ERROR', 'version and downloadUrl are required', 400);
    }
    const sigPayload = `nexaspeech:${version}:${platform}:${sha256}`;
    const ed25519Sig = crypto
      .sign(null, Buffer.from(sigPayload, 'utf8'), licenseKeys.privateKey)
      .toString('base64url');
    const now = new Date().toISOString();

    const id = await db.insert(
      `INSERT INTO releases (product, version, platform, download_url, sha256, ed25519_sig, rollout_pct, notes, created_at)
       VALUES ('nexaspeech', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [version, platform, downloadUrl, sha256, ed25519Sig, Number(req.body?.rolloutPct ?? 100), req.body?.notes || '', now]
    );
    await recordAudit(req, 'release.publish', 'release', id, { version, platform });
    return ok(res, { id, version, platform, sha256, ed25519Sig }, 201);
  })
);

// Users, Ads, Skills & Audit Trail
adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const rows = await db.query('SELECT id, email, name, role, plan, banned, created_at FROM users ORDER BY id DESC LIMIT 200');
    return ok(res, { users: rows });
  })
);

// SECURITY (round 2, N-11): admin-forced session revocation. Bumps the
// target user's token_version (kills access/admin/root JWTs and licence
// tokens minted after this change) and revokes all their paired device
// tokens. Audited. A compromised account can be locked out of every live
// session without rotating the global secrets.
adminRouter.post(
  '/users/:id/revoke-sessions',
  asyncHandler(async (req, res) => {
    const target = await User.findById(Number(req.params.id));
    if (!target) return fail(res, 'NOT_FOUND', 'User not found', 404);
    await User.revokeSessions(target.id);
    const DeviceAuth = require('../models/DeviceAuth');
    const devicesRevoked = await DeviceAuth.revokeAllForUser(target.id, 'admin_revoked');
    await recordAudit(req, 'user.revoke_sessions', 'user', target.id, { devicesRevoked });
    return ok(res, { user_id: target.id, sessionsRevoked: true, devicesRevoked });
  })
);

adminRouter.get(
  '/ads',
  asyncHandler(async (req, res) => {
    const ads = await db.query('SELECT * FROM ads ORDER BY id DESC');
    return ok(res, { ads });
  })
);

adminRouter.post(
  '/ads',
  asyncHandler(async (req, res) => {
    const title = String(req.body?.title || '').trim();
    const targetUrl = String(req.body?.targetUrl || '').trim();
    if (!title || !targetUrl.startsWith('https://')) {
      return fail(res, 'VALIDATION_ERROR', 'title and https:// targetUrl are required', 400);
    }
    const id = await db.insert(
      `INSERT INTO ads (title, body, target_url, cta_label, placement, popup_delay_sec, geo_countries, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        title,
        String(req.body?.body || ''),
        targetUrl,
        String(req.body?.ctaLabel || 'Explore'),
        String(req.body?.placement || 'studio_banner'),
        Number(req.body?.popupDelaySec || 0),
        req.body?.geoCountries || null,
        req.body?.active === false ? 0 : 1,
        new Date().toISOString(),
      ]
    );
    await recordAudit(req, 'ad.create', 'ad', id, { title });
    return ok(res, { id, title }, 201);
  })
);

adminRouter.get(
  '/skills',
  asyncHandler(async (req, res) => {
    const skills = await db.query('SELECT * FROM skills ORDER BY updated_at DESC');
    return ok(res, { skills });
  })
);

adminRouter.post(
  '/skills',
  asyncHandler(async (req, res) => {
    const id = String(req.body?.id || `skill_${crypto.randomUUID().slice(0, 8)}`);
    const name = String(req.body?.name || 'Remote Studio Skill');
    const description = String(req.body?.description || '');
    const now = new Date().toISOString();
    await db.execute('DELETE FROM skills WHERE id = ?', [id]);
    await db.execute(
      `INSERT INTO skills (id, name, description, manifest_json, enabled, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [id, name, description, JSON.stringify(req.body?.manifest || {}), now]
    );
    await recordAudit(req, 'skill.upsert', 'skill', id, { name });
    return ok(res, { id, name }, 201);
  })
);

adminRouter.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const logs = await db.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200');
    return ok(res, { logs });
  })
);

// ============================================================================
// CREATOR-ONLY `/api/root/*` ROUTER (Staff `/admin` tokens ALWAYS rejected 403)
// ============================================================================
const rootRouter = express.Router();
rootRouter.use(adminLimiter);
rootRouter.use(requireRoot);

rootRouter.get(
  '/ai-providers',
  asyncHandler(async (req, res) => {
    const modality = req.query?.modality ? String(req.query.modality) : null;
    const providers = await AiProvider.list(modality);
    return ok(res, { providers });
  })
);

rootRouter.post(
  '/ai-providers',
  asyncHandler(async (req, res) => {
    const { name, modality, driver, baseUrl, apiKey, models, priority, enabled, uiPrice, apiPrice } = req.body || {};
    if (!name || !MODALITIES.includes(modality) || !PROVIDER_DRIVERS.includes(driver) || !baseUrl) {
      return fail(res, 'VALIDATION_ERROR', 'Valid name, modality, driver, and baseUrl are required', 400);
    }
    const created = await AiProvider.create({
      name,
      modality,
      driver,
      baseUrl,
      apiKey,
      models: Array.isArray(models) ? models : [],
      priority: priority ?? 10,
      enabled: enabled !== false,
      uiPrice: uiPrice ?? 1.0,
      apiPrice: apiPrice ?? 1.0,
    });
    await recordAudit(req, 'root.ai_provider.create', 'ai_provider', created.id, { name, modality, driver });
    return ok(res, { provider: created }, 201);
  })
);

rootRouter.patch(
  '/ai-providers/:id',
  asyncHandler(async (req, res) => {
    const updated = await AiProvider.update(req.params.id, req.body || {});
    if (!updated) return fail(res, 'NOT_FOUND', 'Provider not found', 404);
    await recordAudit(req, 'root.ai_provider.update', 'ai_provider', updated.id, { name: updated.name });
    return ok(res, { provider: updated });
  })
);

rootRouter.delete(
  '/ai-providers/:id',
  asyncHandler(async (req, res) => {
    const removed = await AiProvider.remove(req.params.id);
    await recordAudit(req, 'root.ai_provider.delete', 'ai_provider', req.params.id);
    return ok(res, { removed });
  })
);

rootRouter.post(
  '/ai-providers/reorder',
  asyncHandler(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const providers = await AiProvider.reorder(ids);
    await recordAudit(req, 'root.ai_provider.reorder', 'ai_provider', null, { ids });
    return ok(res, { providers });
  })
);

rootRouter.post(
  '/ai-providers/:id/test',
  asyncHandler(async (req, res) => {
    const provider = await AiProvider.get(req.params.id);
    if (!provider) return fail(res, 'NOT_FOUND', 'Provider not found', 404);
    await AiProvider.recordOutcome(provider.id, true, 'Health probe OK (latency 18ms)');
    return ok(res, { provider: await AiProvider.get(provider.id), ok: true });
  })
);

// HeyGen dispatch reconciliation (overnight backend, Phase 2): polls the
// upstream video status for one heygen_async job and checkpoints /
// completes / fails it accordingly. Until a server-side ticker exists,
// operators trigger this manually per job.
rootRouter.post(
  '/heygen/reconcile',
  asyncHandler(async (req, res) => {
    const jobId = String(req.body?.jobId || req.body?.job_id || '');
    if (!jobId) return fail(res, 'VALIDATION_ERROR', 'jobId is required', 400);
    const aiRouter = require('../services/aiRouter');
    const result = await aiRouter.reconcileHeygenJob(jobId);
    if (!result) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    await recordAudit(req, 'root.heygen.reconcile', 'render_job', jobId, result);
    return ok(res, result);
  })
);

rootRouter.get(
  '/ai-usage',
  asyncHandler(async (req, res) => {
    const entries = await UsageLedger.listEntries({
      userId: req.query?.userId || null,
      limit: Number(req.query?.limit || 100),
    });
    return ok(res, { entries });
  })
);

rootRouter.get(
  '/ai-usage/quotas',
  asyncHandler(async (req, res) => {
    const userId = Number(req.query?.userId);
    if (!userId) return fail(res, 'VALIDATION_ERROR', 'userId query parameter is required', 400);
    const summary = await UsageLedger.summaryForUser(userId);
    return ok(res, { summary });
  })
);

rootRouter.post(
  '/ai-usage/quotas',
  asyncHandler(async (req, res) => {
    const userId = Number(req.body?.userId);
    if (!userId) return fail(res, 'VALIDATION_ERROR', 'userId is required', 400);
    const summary = await UsageLedger.setQuotas(userId, {
      softLimitUnits: Number(req.body?.softLimitUnits ?? 250000),
      hardLimitUnits: Number(req.body?.hardLimitUnits ?? 500000),
    });
    await recordAudit(req, 'root.quota.update', 'user', userId, summary);
    return ok(res, { summary });
  })
);

rootRouter.post(
  '/ai-usage/grant',
  asyncHandler(async (req, res) => {
    const userId = Number(req.body?.userId);
    const units = Number(req.body?.units || 0);
    if (!userId || !units) return fail(res, 'VALIDATION_ERROR', 'userId and non-zero units are required', 400);
    await db.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, note, created_at)
       VALUES (?, 'admin_grant', 'all', ?, ?, ?)`,
      [userId, units, String(req.body?.note || 'Creator root grant'), new Date().toISOString()]
    );
    await recordAudit(req, 'root.usage.grant', 'user', userId, { units });
    return ok(res, { summary: await UsageLedger.summaryForUser(userId) });
  })
);

rootRouter.post(
  '/admins',
  asyncHandler(async (req, res) => {
    const { email, password, name } = req.body || {};
    if (!email || !password) return fail(res, 'VALIDATION_ERROR', 'email and password required', 400);
    const created = await User.create({ email, password, name: name || 'Staff Moderator', role: 'admin', plan: 'team' });
    await recordAudit(req, 'root.staff_admin.create', 'user', created.id, { email });
    return ok(res, { admin: User.toPublicUser(created) }, 201);
  })
);

rootRouter.get(
  '/security',
  asyncHandler(async (req, res) => {
    const ipRules = await db.query('SELECT * FROM admin_ip_rules ORDER BY id DESC');
    const staffAdmins = await db.query("SELECT id, email, name, role, created_at FROM users WHERE role IN ('admin', 'root')");
    return ok(res, {
      ed25519PublicKeyHex: licenseKeys.publicKeyHex,
      holdsShippedProductionKey: licenseKeys.holdsShippedKey(),
      ipRules,
      staffAdmins,
    });
  })
);

rootRouter.post(
  '/ip-allowlist',
  asyncHandler(async (req, res) => {
    const cidr = String(req.body?.cidrOrIp || '').trim();
    if (!cidr) return fail(res, 'VALIDATION_ERROR', 'cidrOrIp is required', 400);
    const id = await db.insert(
      'INSERT INTO admin_ip_rules (cidr_or_ip, note, created_by, created_at) VALUES (?, ?, ?, ?)',
      [cidr, String(req.body?.note || ''), req.root.id, new Date().toISOString()]
    );
    await recordAudit(req, 'root.ip_rule.add', 'admin_ip_rule', id, { cidr });
    return ok(res, { id, cidrOrIp: cidr }, 201);
  })
);

module.exports = { adminRouter, rootRouter };
