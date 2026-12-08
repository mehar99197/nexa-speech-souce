'use strict';

const crypto = require('node:crypto');
const router = require('express').Router();
const { z } = require('zod');
const User = require('../models/User');
const UsageLedger = require('../models/UsageLedger');
const db = require('../config/db');
const { signAccessToken, signAdminToken, signRootToken } = require('../utils/jwt');
const { ok, fail, asyncHandler } = require('../utils/respond');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { isRootUser } = require('../middleware/adminAuth');
const { loginLimiter, registerLimiter } = require('../middleware/rateLimits');

const registerSchema = z.object({
  email: z.string().email().max(190),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(120).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

router.post(
  '/register',
  registerLimiter,
  asyncHandler(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);

    const existing = await User.findByEmail(parsed.data.email);
    if (existing) return fail(res, 'EMAIL_TAKEN', 'An account with this email already exists', 409);

    const user = await User.create(parsed.data);
    const token = signAccessToken(user);
    const usage = await UsageLedger.summaryForUser(user.id);
    return ok(res, { token, user: User.toPublicUser(user), usage }, 201);
  })
);

router.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', 'Email and password are required', 400);

    const user = await User.findByEmail(parsed.data.email);
    if (!user || !(await User.verifyPassword(user, parsed.data.password))) {
      return fail(res, 'INVALID_CREDENTIALS', 'Invalid email or password', 401);
    }
    if (user.banned) return fail(res, 'ACCOUNT_BANNED', 'This account has been suspended', 403);

    const token = signAccessToken(user);
    const usage = await UsageLedger.summaryForUser(user.id);
    return ok(res, { token, user: User.toPublicUser(user), usage });
  })
);

router.post(
  '/admin-login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', 'Email and password are required', 400);

    const user = await User.findByEmail(parsed.data.email);
    if (!user || !(await User.verifyPassword(user, parsed.data.password))) {
      return fail(res, 'INVALID_CREDENTIALS', 'Invalid admin credentials', 401);
    }
    if (user.banned) return fail(res, 'ACCOUNT_BANNED', 'Account suspended', 403);

    if (isRootUser(user)) {
      const token = signRootToken(user);
      return ok(res, { token, realm: 'root', user: User.toPublicUser(user) });
    }
    if (user.role === 'admin') {
      const token = signAdminToken(user);
      return ok(res, { token, realm: 'admin', user: User.toPublicUser(user) });
    }
    return fail(res, 'FORBIDDEN', 'Control dashboard access requires admin or root privileges', 403);
  })
);

router.get(
  '/me',
  optionalAuth,
  asyncHandler(async (req, res) => {
    if (!req.user) {
      return ok(res, { authenticated: false, user: null });
    }
    const usage = await UsageLedger.summaryForUser(req.user.id);
    return ok(res, { authenticated: true, user: User.toPublicUser(req.user), usage });
  })
);

// 1-click skippable onboarding per approved funnel specification
router.post(
  '/onboarding/skip',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await User.completeOnboarding(req.user.id);
    return ok(res, { user: User.toPublicUser(updated), skipped: true });
  })
);

// Developer API keys (`nxs_live_*` / `nxs_test_*`)
router.get(
  '/api-keys',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await db.query(
      `SELECT id, name, key_prefix, scopes_json, rate_limit_rpm, last_used_at, revoked_at, created_at
         FROM api_keys WHERE user_id = ? ORDER BY id DESC`,
      [req.user.id]
    );
    return ok(res, {
      keys: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        keyPrefix: r.key_prefix,
        scopes: JSON.parse(r.scopes_json || '["*"]'),
        rateLimitRpm: Number(r.rate_limit_rpm),
        lastUsedAt: r.last_used_at,
        revokedAt: r.revoked_at,
        createdAt: r.created_at,
      })),
    });
  })
);

router.post(
  '/api-keys',
  requireAuth,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || 'NexaSpeech Integration').trim().slice(0, 100);
    const mode = req.body?.mode === 'test' ? 'test' : 'live';
    const scopes = Array.isArray(req.body?.scopes) && req.body.scopes.length > 0 ? req.body.scopes : ['*'];
    const rawSecret = `nxs_${mode}_${crypto.randomBytes(24).toString('base64url')}`;
    const keyPrefix = `${rawSecret.slice(0, 14)}••••`;
    const keyHash = crypto.createHash('sha256').update(rawSecret).digest('hex');
    const now = new Date().toISOString();

    const id = await db.insert(
      `INSERT INTO api_keys (user_id, name, key_prefix, key_hash, scopes_json, rate_limit_rpm, created_at)
       VALUES (?, ?, ?, ?, ?, 120, ?)`,
      [req.user.id, name, keyPrefix, keyHash, JSON.stringify(scopes), now]
    );

    return ok(res, {
      id,
      name,
      apiKey: rawSecret, // Returned ONCE at creation time
      keyPrefix,
      scopes,
    }, 201);
  })
);

router.delete(
  '/api-keys/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const now = new Date().toISOString();
    await db.execute(
      'UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ?',
      [now, Number(req.params.id), req.user.id]
    );
    return ok(res, { revoked: true });
  })
);

module.exports = router;
