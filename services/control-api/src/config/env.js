'use strict';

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

function buildConfig(env = process.env) {
  const localCheck = deployment.isPrivateHost(env.FRONTEND_URL || FRONTEND_URL);
  const hardened = (env.NODE_ENV === 'production') || !localCheck;
  const problems = [];

  function requiredSecret(name, devFallback) {
    const val = env[name];
    if (!hardened) return val || devFallback;
    if (!val) {
      problems.push(`${name} is required in production/public deployments`);
      return '';
    }
    if (val.length < 32 || /^change_me|^dev_/i.test(val)) {
      problems.push(`${name} must be >= 32 characters and not a dev/change_me placeholder`);
    }
    return val;
  }

  const jwtSecret = requiredSecret('JWT_SECRET', 'dev_nexaspeech_customer_jwt_secret_01');
  const jwtAdminSecret = requiredSecret('JWT_ADMIN_SECRET', 'dev_nexaspeech_admin_jwt_secret_0002');
  const jwtRootSecret = requiredSecret('JWT_ROOT_SECRET', 'dev_nexaspeech_root_jwt_secret_00003');
  const secretBoxKey = requiredSecret('SECRET_BOX_KEY', env.AI_PROVIDER_ENCRYPTION_KEY || '');
  const workerHmacSecret = requiredSecret('WORKER_HMAC_SECRET', 'dev_nexaspeech_worker_hmac_secret_04');

  if (hardened) {
    const distinct = new Set([jwtSecret, jwtAdminSecret, jwtRootSecret].filter(Boolean));
    if (distinct.size < 3) {
      problems.push('JWT_SECRET, JWT_ADMIN_SECRET, and JWT_ROOT_SECRET must all be distinct');
    }
    if (!env.LICENSE_JWT_PRIVATE_KEY) {
      problems.push('LICENSE_JWT_PRIVATE_KEY (Ed25519 PEM) is required in production/public deployments');
    }
    if (!env.ADMIN_ALLOWED_IPS) {
      problems.push('ADMIN_ALLOWED_IPS must be explicitly configured in production/public deployments');
    }
    if (!env.ROOT_ADMIN_EMAIL) {
      problems.push('ROOT_ADMIN_EMAIL must be configured in production/public deployments');
    }
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) {
      problems.push('STRIPE_WEBHOOK_SECRET is required whenever STRIPE_SECRET_KEY is set');
    }
  }

  if (problems.length > 0) {
    throw new Error(`[config] Refusing to start hardened deployment:\n - ${problems.join('\n - ')}`);
  }

  // Hostinger MariaDB 75-connection cap: enforce connectionLimit <= 8
  const rawPool = parseInt(env.MYSQL_POOL_LIMIT || '8', 10);
  const poolLimit = Number.isFinite(rawPool) && rawPool > 0 ? Math.min(8, rawPool) : 8;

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
    MYSQL_PASS: env.MYSQL_PASS || 'nexaspeech_dev_pass',
    MYSQL_DB: env.MYSQL_DB || 'nexaspeech',
    MYSQL_POOL_LIMIT: poolLimit,

    JWT_SECRET: jwtSecret,
    JWT_ADMIN_SECRET: jwtAdminSecret,
    JWT_ROOT_SECRET: jwtRootSecret,
    SECRET_BOX_KEY: secretBoxKey,
    AI_PROVIDER_ENCRYPTION_KEY: env.AI_PROVIDER_ENCRYPTION_KEY || secretBoxKey,
    WORKER_HMAC_SECRET: workerHmacSecret,

    // CONTRACT.md: customer access tokens are 15m. (A refresh-cookie flow is
    // still missing — see SECURITY-REVIEW.md — so this shortens sessions
    // until refresh lands; do not silently lengthen it again.)
    ACCESS_TOKEN_TTL: env.ACCESS_TOKEN_TTL || '15m',
    ROOT_ADMIN_EMAIL: String(env.ROOT_ADMIN_EMAIL || 'root@nexaspeech.local').toLowerCase(),
    ADMIN_ALLOWED_IPS: csv(env.ADMIN_ALLOWED_IPS, hardened ? [] : ['*']),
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
    LIVEKIT_WS_URL: env.LIVEKIT_WS_URL || 'wss://livekit.nexaspeech.local',

    TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY || '',
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || '',

    STRIPE_SECRET_KEY: stripeSecret,
    STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET || '',
    stripeMode,
  };
}

const config = buildConfig(process.env);
config.buildConfig = buildConfig;

module.exports = config;
