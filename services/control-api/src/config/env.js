'use strict';

const crypto = require('node:crypto');
const deployment = require('./deployment');

const { NODE_ENV, FRONTEND_URL, isProd, isLocalDeployment, isHardened } = deployment;

function csv(value, fallback = []) {
  if (!value) return fallback;
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

function trustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (/^\d+$/.test(value)) return Number(value);
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

// Parse a duration like '15m' / '1h' / '90s' / '2d' into seconds. Returns null
// when unparseable so the caller can fall back to the default.
function parseTtlSeconds(raw) {
  const m = /^(\d+)\s*([smhd])$/i.exec(String(raw || '').trim());
  if (!m) return null;
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
  return Number(m[1]) * mult;
}

// SECURITY (round 2, N-01 + N-38): there are NO literal secret fallbacks in
// this file any more. In a hardened deployment every secret must come from
// the environment or boot refuses. In a non-hardened (explicit local dev)
// boot, missing secrets are generated as EPHEMERAL random values for this
// process only — tokens minted in one dev boot are invalid after a restart,
// and nothing an attacker can read from the repo will verify. The dev boot
// logs a loud warning naming each generated secret so a misconfigured
// staging box is obvious instead of silently "working" on known values.
const devSecretWarnings = [];
function ephemeralSecret(name) {
  devSecretWarnings.push(
    `[config] WARNING: ${name} is unset — generated an EPHEMERAL random value for this process only. ` +
      `Set ${name} in the environment for any deployment reachable beyond localhost.`
  );
  return crypto.randomBytes(32).toString('base64url');
}

function buildConfig(env = process.env) {
  const localCheck = deployment.isPrivateHost(env.FRONTEND_URL || FRONTEND_URL);
  // SECURITY: hardened is explicit only (NODE_ENV=production or HARDENED=1).
  // It is NEVER derived from FRONTEND_URL — see config/deployment.js.
  const hardened = env.NODE_ENV === 'production' || env.HARDENED === '1';
  const problems = [];

  function requiredSecret(name) {
    const val = env[name];
    if (!hardened) return val || ephemeralSecret(name);
    if (!val) {
      problems.push(`${name} is required in hardened deployments`);
      return '';
    }
    if (val.length < 32 || /^change_me|^dev_/i.test(val)) {
      problems.push(`${name} must be >= 32 characters and not a dev/change_me placeholder`);
    }
    return val;
  }

  const jwtSecret = requiredSecret('JWT_SECRET');
  const jwtAdminSecret = requiredSecret('JWT_ADMIN_SECRET');
  const jwtRootSecret = requiredSecret('JWT_ROOT_SECRET');
  const secretBoxKey = requiredSecret('SECRET_BOX_KEY');
  const workerHmacSecret = requiredSecret('WORKER_HMAC_SECRET');

  if (hardened) {
    const distinct = new Set([jwtSecret, jwtAdminSecret, jwtRootSecret].filter(Boolean));
    if (distinct.size < 3) {
      problems.push('JWT_SECRET, JWT_ADMIN_SECRET, and JWT_ROOT_SECRET must all be distinct');
    }
    if (!env.LICENSE_JWT_PRIVATE_KEY) {
      problems.push('LICENSE_JWT_PRIVATE_KEY (Ed25519 PEM) is required in hardened deployments');
    }
    if (!env.ADMIN_ALLOWED_IPS) {
      problems.push('ADMIN_ALLOWED_IPS must be explicitly configured in hardened deployments');
    }
    if (!env.ROOT_ADMIN_EMAIL) {
      problems.push('ROOT_ADMIN_EMAIL must be configured in hardened deployments');
    }
    if (!env.MYSQL_PASS && (env.DB_DRIVER === 'mysql' || env.DB_DRIVER === undefined)) {
      problems.push('MYSQL_PASS must be explicitly configured in hardened deployments');
    }
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) {
      problems.push('STRIPE_WEBHOOK_SECRET is required whenever STRIPE_SECRET_KEY is set');
    }
  }

  if (problems.length > 0) {
    throw new Error(`[config] Refusing to start hardened deployment:\n - ${problems.join('\n - ')}`);
  }

  // SECURITY (round 2, N-38): ACCESS_TOKEN_TTL is clamped to at most 1 hour.
  // `ACCESS_TOKEN_TTL=365d` used to be silently accepted, issuing year-long
  // access tokens. The contract default stays 15m.
  let accessTokenTtl = env.ACCESS_TOKEN_TTL || '15m';
  const ttlSeconds = parseTtlSeconds(accessTokenTtl);
  if (ttlSeconds === null) {
    devSecretWarnings.push(`[config] WARNING: unparseable ACCESS_TOKEN_TTL=${accessTokenTtl}; falling back to 15m`);
    accessTokenTtl = '15m';
  } else if (ttlSeconds > 3600) {
    devSecretWarnings.push(`[config] WARNING: ACCESS_TOKEN_TTL=${accessTokenTtl} exceeds the 1h maximum; clamped to 1h`);
    accessTokenTtl = '1h';
  }

  // Hostinger MariaDB 75-connection cap: enforce connectionLimit <= 8
  const rawPool = parseInt(env.MYSQL_POOL_LIMIT || '8', 10);
  const poolLimit = Number.isFinite(rawPool) && rawPool > 0 ? Math.min(8, rawPool) : 8;

  // TTL helper (shared by the ACCESS_TOKEN_TTL clamp above).
  function parseTtlSeconds(value, fallbackSeconds) {
    const m = /^(\d+)\s*([smhd])$/.exec(String(value || '').trim());
    if (!m) return fallbackSeconds;
    const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
    return Number(m[1]) * mult;
  }
  const stripeSecret = env.STRIPE_SECRET_KEY || '';
  const stripeMode = stripeSecret ? 'live' : 'disabled';

  return {
    NODE_ENV: env.NODE_ENV || NODE_ENV,
    FRONTEND_URL: env.FRONTEND_URL || FRONTEND_URL,
    isProd: (env.NODE_ENV || NODE_ENV) === 'production',
    isLocalDeployment: localCheck,
    isHardened: hardened,
    PORT: parseInt(env.PORT || '3001', 10) || 3001,
    LISTEN_SOCKET: String(env.LISTEN_SOCKET || '').trim(),
    TRUST_PROXY: trustProxy(env.TRUST_PROXY),

    // 'mysql' for MariaDB 11.8 on Hostinger/VPS; 'sqlite' (node:sqlite) for zero-daemon local/test runs
    DB_DRIVER: env.DB_DRIVER || (hardened ? 'mysql' : 'sqlite'),
    SQLITE_PATH: env.SQLITE_PATH || ':memory:',
    MYSQL_HOST: env.MYSQL_HOST || '127.0.0.1',
    MYSQL_PORT: parseInt(env.MYSQL_PORT || '3306', 10) || 3306,
    MYSQL_USER: env.MYSQL_USER || 'nexaspeech',
    MYSQL_PASS: env.MYSQL_PASS || (hardened ? '' : 'nexaspeech_dev_pass'),
    MYSQL_DB: env.MYSQL_DB || 'nexaspeech',
    MYSQL_POOL_LIMIT: poolLimit,

    JWT_SECRET: jwtSecret,
    JWT_ADMIN_SECRET: jwtAdminSecret,
    JWT_ROOT_SECRET: jwtRootSecret,
    SECRET_BOX_KEY: secretBoxKey,
    AI_PROVIDER_ENCRYPTION_KEY: env.AI_PROVIDER_ENCRYPTION_KEY || secretBoxKey,
    WORKER_HMAC_SECRET: workerHmacSecret,
    // Per-worker HMAC secrets: JSON object {"worker-id": "secret", ...}.
    // A worker whose id is listed here must sign with its own secret; ids
    // not listed fall back to the shared WORKER_HMAC_SECRET (warned at boot
    // by workerHmac.js). Rotate by changing the value and restarting workers.
    WORKER_HMAC_SECRETS: (() => {
      try {
        const parsed = JSON.parse(env.WORKER_HMAC_SECRETS || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    })(),

    // CONTRACT.md: customer access tokens are 15m. (The refresh-cookie flow
    // now exists — POST /api/auth/refresh — so this shortens sessions; do
    // not silently lengthen it again.)
    // Overnight backend: the rotating refresh-token flow now exists
    // (POST /api/auth/refresh, httpOnly nx_refresh cookie); the access TTL
    // is still clamped to at most 1h (see the clamp above).
    ACCESS_TOKEN_TTL: accessTokenTtl,
    REFRESH_TOKEN_TTL_DAYS: Math.max(1, Math.min(90, parseInt(env.REFRESH_TOKEN_TTL_DAYS || '30', 10) || 30)),
    ROOT_ADMIN_EMAIL: String(env.ROOT_ADMIN_EMAIL || 'root@nexaspeech.local').toLowerCase(),
    // SECURITY (round 2, N-07): no default allowlist. In hardened mode the
    // boot refuses without ADMIN_ALLOWED_IPS; in dev an empty list means
    // "admin routes follow the non-hardened open rule" (see adminAuth.js) —
    // there is no '*' wildcard default any more.
    ADMIN_ALLOWED_IPS: csv(env.ADMIN_ALLOWED_IPS, []),
    ROOT_ALLOWED_IPS: csv(env.ROOT_ALLOWED_IPS, []),
    CORS_ORIGINS: csv(env.CORS_ORIGINS, [
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:5174',
      'http://127.0.0.1:5175',
    ]),

    R2_PUBLIC_BASE_URL: (env.R2_PUBLIC_BASE_URL || 'https://media.nexaspeech.local').replace(/\/+$/, ''),
    R2_BUCKET: env.R2_BUCKET || 'nexaspeech-media',
    // Real R2/S3 SigV4 presigning (overnight backend, Phase 2). When the
    // credentials below are unset, media upload endpoints honestly refuse
    // with R2_NOT_CONFIGURED instead of issuing stub signatures.
    // R2_ENDPOINT is the S3-compatible endpoint, e.g.
    // https://<account-id>.r2.cloudflarestorage.com
    R2_ENDPOINT: (env.R2_ENDPOINT || '').replace(/\/+$/, ''),
    R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID || '',
    R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY || '',
    R2_REGION: env.R2_REGION || 'auto',
    LIVEKIT_WS_URL: env.LIVEKIT_WS_URL || 'wss://livekit.nexaspeech.local',
    // LiveKit token minting (POST /api/v1/live-avatar/token). Unset => the
    // endpoint honestly reports LIVEKIT_NOT_CONFIGURED (mock:true) instead
    // of minting a fake token.
    LIVEKIT_API_KEY: env.LIVEKIT_API_KEY || '',
    LIVEKIT_API_SECRET: env.LIVEKIT_API_SECRET || '',

    TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY || '',
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || '',

    STRIPE_SECRET_KEY: stripeSecret,
    STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET || '',
    stripeMode,
  };
}

const config = buildConfig(process.env);
config.buildConfig = buildConfig;

// Loud dev-mode warnings: printed once at boot so a deployment running on
// ephemeral secrets can never look like a healthy configured one.
for (const w of devSecretWarnings) {
  // eslint-disable-next-line no-console
  console.warn(w);
}

module.exports = config;
