'use strict';

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const router = require('express').Router();
const { z } = require('zod');
const User = require('../models/User');
const UsageLedger = require('../models/UsageLedger');
const RefreshToken = require('../models/RefreshToken');
const db = require('../config/db');
const { signAccessToken, signAdminToken, signRootToken } = require('../utils/jwt');
const { ok, fail, asyncHandler } = require('../utils/respond');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { rejectApiKeys } = require('../middleware/apiKeyScopes');
const { isRootUser } = require('../middleware/adminAuth');
const { loginLimiter, registerLimiter, apiKeyCreateLimiter } = require('../middleware/rateLimits');

const registerSchema = z.object({
  email: z.string().email().max(190),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(120).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// SECURITY (round 2, N-21): dummy hash for the not-found login path. The
// old code skipped bcrypt.compare entirely when the user did not exist, so
// response time differed measurably between existing and non-existing
// emails (user enumeration via timing). The dummy compare costs the same
// ~100-300 ms as a real one. (The 409 EMAIL_TAKEN register response still
// enumerates registered emails — that needs the email-verification flow in
// O6 to fix honestly; documented as a residual, not papered over.)
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-password-never-matches-nexaspeech', 10);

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
    const refresh = await RefreshToken.mint({ userId: user.id, deviceLabel: 'web' });
    res.cookie('nx_refresh', refresh.raw, RefreshToken.refreshCookieOptions(req));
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
    if (!user) {
      // Dummy compare so the not-found path costs the same as the found path.
      await bcrypt.compare(String(parsed.data.password), DUMMY_PASSWORD_HASH);
      return fail(res, 'INVALID_CREDENTIALS', 'Invalid email or password', 401);
    }
    if (!(await User.verifyPassword(user, parsed.data.password))) {
      return fail(res, 'INVALID_CREDENTIALS', 'Invalid email or password', 401);
    }
    if (user.banned) return fail(res, 'ACCOUNT_BANNED', 'This account has been suspended', 403);

    const token = signAccessToken(user);
    const refresh = await RefreshToken.mint({ userId: user.id, deviceLabel: 'web' });
    res.cookie('nx_refresh', refresh.raw, RefreshToken.refreshCookieOptions(req));
    const usage = await UsageLedger.summaryForUser(user.id);
    return ok(res, { token, user: User.toPublicUser(user), usage });
  })
);

// ---- Rotating refresh-token flow (overnight backend, Phase 2) -------------
// Access tokens are 15 min; the httpOnly `nx_refresh` cookie carries a
// rotating opaque refresh token. Presenting an already-rotated token is
// reuse (theft) and revokes the whole token family.
router.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const raw = req.cookies?.nx_refresh || req.body?.refresh_token || null;
    if (!raw) return fail(res, 'UNAUTHORIZED', 'Refresh token required', 401);
    const row = await RefreshToken.findLiveByRaw(raw);
    if (!row) return fail(res, 'UNAUTHORIZED', 'Refresh token invalid or revoked', 401);
    const rotated = await RefreshToken.rotate(row);
    if (rotated.reuseDetected) {
      res.clearCookie('nx_refresh', { path: '/api/auth' });
      return fail(res, 'REUSE_DETECTED', 'Refresh token reuse detected; all sessions revoked', 401);
    }
    if (rotated.invalid) {
      res.clearCookie('nx_refresh', { path: '/api/auth' });
      return fail(res, 'UNAUTHORIZED', 'Refresh token invalid or expired', 401);
    }
    const user = await User.findById(row.user_id);
    if (!user || user.banned) return fail(res, 'UNAUTHORIZED', 'Account unavailable', 401);
    res.cookie('nx_refresh', rotated.raw, RefreshToken.refreshCookieOptions(req));
    return ok(res, { token: signAccessToken(user), user: User.toPublicUser(user) });
  })
);

router.post(
  '/logout',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const raw = req.cookies?.nx_refresh || null;
    if (raw) {
      const row = await RefreshToken.findLiveByRaw(raw);
      if (row) await RefreshToken.revokeFamily(row.family_id);
    }
    // Bump token_version so outstanding access tokens die immediately.
    if (req.user?.id) await User.revokeSessions(req.user.id);
    res.clearCookie('nx_refresh', { path: '/api/auth' });
    return ok(res, { loggedOut: true });
  })
);

const changePasswordSchema = z.object({
  // Accept both spellings: the security track used snake_case, the backend
  // track camelCase. One route, one behaviour — never two registrations.
  currentPassword: z.string().min(1).optional(),
  newPassword: z.string().min(8).max(128).optional(),
  current_password: z.string().min(1).optional(),
  new_password: z.string().min(8).max(128).optional(),
});

router.post(
  '/change-password',
  requireAuth,
  rejectApiKeys,
  asyncHandler(async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    const current = parsed.success
      ? (parsed.data.currentPassword ?? parsed.data.current_password)
      : undefined;
    const next = parsed.success
      ? (parsed.data.newPassword ?? parsed.data.new_password)
      : undefined;
    if (!parsed.success || !current || !next) {
      return fail(res, 'VALIDATION_ERROR', 'Current and new (min 8 chars) passwords are required', 400);
    }
    const user = await User.findById(req.user.id);
    if (!user || !(await User.verifyPassword(user, current))) {
      return fail(res, 'INVALID_CREDENTIALS', 'Current password is incorrect', 401);
    }
    await User.setPassword(user.id, next);
    // A password change implies possible compromise: kill every session
    // (access tokens via token_version, refresh families) AND every paired
    // device token, so a stolen credential cannot linger.
    await User.revokeSessions(user.id);
    await RefreshToken.revokeAllForUser(user.id);
    const DeviceAuth = require('../models/DeviceAuth');
    const devicesRevoked = await DeviceAuth.revokeAllForUser(user.id, 'password_changed');
    res.clearCookie('nx_refresh', { path: '/api/auth' });
    return ok(res, { changed: true, sessionsRevoked: true, devicesRevoked });
  })
);

router.post(
  '/admin-login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', 'Email and password are required', 400);

    const user = await User.findByEmail(parsed.data.email);
    if (!user) {
      await bcrypt.compare(String(parsed.data.password), DUMMY_PASSWORD_HASH);
      return fail(res, 'INVALID_CREDENTIALS', 'Invalid admin credentials', 401);
    }
    if (!(await User.verifyPassword(user, parsed.data.password))) {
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

// SECURITY (round 2, N-11): session revocation. `revokeSessions()` used to
// be dead code — no route called it, so a stolen token could only be killed
// by rotating the global secret. Logout, password change, and admin revoke
// all bump `token_version`, which every access/admin/root JWT check (and
// licence-token check, via the `tv` claim) enforces.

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
// SECURITY (round 2, N-09): keys are managed only from a user session —
// an API key must never mint, list, or revoke other keys (that was a
// privilege-escalation loop: a leaked read-only key could mint a god key).
router.get(
  '/api-keys',
  requireAuth,
  rejectApiKeys,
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
  apiKeyCreateLimiter,
  requireAuth,
  rejectApiKeys,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || 'NexaSpeech Integration').trim().slice(0, 100);
    const mode = req.body?.mode === 'test' ? 'test' : 'live';
    // SECURITY (round 2, N-09): scopes are validated against the canonical
    // set — an invented scope string used to be stored and then never
    // checked, which silently meant "no access" on every scoped route.
    const ALLOWED_SCOPES = ['*', 'models:read', 'tts:synthesize', 'jobs:read'];
    const scopes = Array.isArray(req.body?.scopes) && req.body.scopes.length > 0 ? req.body.scopes : ['*'];
    if (!scopes.every((s) => ALLOWED_SCOPES.includes(String(s)))) {
      return fail(res, 'VALIDATION_ERROR', `scopes must be a subset of: ${ALLOWED_SCOPES.join(', ')}`, 400);
    }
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
  rejectApiKeys,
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
