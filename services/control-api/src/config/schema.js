'use strict';

const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { BUILTIN_MODEL_PARAM_SCHEMAS } = require('@nexaspeech/shared-contract');
const db = require('./db');
const config = require('./env');

const SQLITE_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  plan TEXT NOT NULL DEFAULT 'pro',
  email_verified INTEGER NOT NULL DEFAULT 1,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_secret_enc TEXT,
  banned INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_ip_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cidr_or_ip TEXT NOT NULL UNIQUE,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details_json TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_code_hash TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL,
  device_fingerprint TEXT NOT NULL,
  device_name TEXT,
  app_version TEXT,
  ip TEXT,
  product TEXT NOT NULL DEFAULT 'nexaspeech',
  status TEXT NOT NULL DEFAULT 'pending',
  user_id INTEGER,
  last_polled_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_fingerprint TEXT NOT NULL,
  device_name TEXT,
  app_version TEXT,
  product TEXT NOT NULL DEFAULT 'nexaspeech',
  last_seen_at TEXT,
  -- SECURITY (round 2, N-11): device tokens expire (90 days from issue).
  -- Previously ndt_* tokens never expired — a stolen device token was a
  -- permanent credential. NULL means "legacy row, treat as expired" (see
  -- DeviceAuth.findLiveToken); migration 003 backfills existing rows.
  expires_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  rate_limit_rpm INTEGER NOT NULL DEFAULT 120,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  modality TEXT NOT NULL,
  driver TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT,
  api_key_last4 TEXT,
  models_json TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 10,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  circuit_opened_at TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  ui_price REAL NOT NULL DEFAULT 1.0,
  api_price REAL NOT NULL DEFAULT 1.0,
  last_test_at TEXT,
  last_test_ok INTEGER,
  last_test_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects_v4 (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'studio_v4',
  title TEXT NOT NULL,
  resolution TEXT NOT NULL DEFAULT '1080p',
  aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  draft_json TEXT NOT NULL,
  lock_holder_id TEXT,
  lock_heartbeat_at TEXT,
  version_num INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voices (
  id TEXT PRIMARY KEY,
  user_id INTEGER,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'stock',
  language_code TEXT NOT NULL DEFAULT 'en',
  model_family TEXT NOT NULL DEFAULT 'v4',
  remixing_session_id TEXT,
  sample_r2_key TEXT,
  metadata_json TEXT,
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS avatar_twins (
  id TEXT PRIMARY KEY,
  user_id INTEGER,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'digital_twin',
  consent_status TEXT NOT NULL DEFAULT 'pending_consent',
  expected_consent_phrase TEXT,
  training_media_r2_key TEXT,
  looks_json TEXT,
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS consent_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  avatar_id TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  spoken_transcript TEXT NOT NULL,
  phrase_match_score REAL NOT NULL DEFAULT 0,
  face_match_score REAL NOT NULL DEFAULT 0,
  consent_video_r2_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review',
  reviewed_by INTEGER,
  review_reason TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS render_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  project_id TEXT,
  modality TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  idempotency_key TEXT,
  provider_id INTEGER,
  worker_id TEXT,
  priority INTEGER NOT NULL DEFAULT 10,
  lease_expires_at TEXT,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  total_scenes INTEGER NOT NULL DEFAULT 1,
  completed_scenes INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  output_r2_key TEXT,
  c2pa_manifest_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- SECURITY: idempotency is scoped per user (see migration 001).
  UNIQUE(user_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS render_job_scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  scene_idx INTEGER NOT NULL,
  scene_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'queued',
  r2_key TEXT,
  c2pa_manifest_json TEXT,
  error_message TEXT,
  -- SECURITY (round 2, N-02): per-scene refund marker for the exactly-once
  -- refund guard. Set in the same transaction as the refund ledger row.
  refunded_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, scene_idx)
);

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  entry_type TEXT NOT NULL,
  modality TEXT NOT NULL,
  units INTEGER NOT NULL,
  provider_id INTEGER,
  job_id TEXT,
  scene_idx INTEGER,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage_quotas (
  user_id INTEGER PRIMARY KEY,
  soft_limit_units INTEGER NOT NULL DEFAULT 250000,
  hard_limit_units INTEGER NOT NULL DEFAULT 500000,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_workflows (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  workflow_json TEXT NOT NULL,
  last_eval_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product TEXT NOT NULL DEFAULT 'nexaspeech',
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  download_url TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  ed25519_sig TEXT NOT NULL,
  rollout_pct INTEGER NOT NULL DEFAULT 100,
  notes TEXT,
  download_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT 'Upgrade',
  placement TEXT NOT NULL DEFAULT 'studio_banner',
  popup_delay_sec INTEGER NOT NULL DEFAULT 0,
  geo_countries TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Index parity with migrations/001_initial_mariadb118.sql (overnight DSA).
-- The SQLite DDL previously had NO indexes at all, so every local/dev/test
-- measurement was pessimistic AND behaviour diverged from MariaDB (notably
-- the scene-cache lookup scanned the user's whole job history). These mirror
-- the MariaDB indexes 1:1 (same names/columns), plus idx_jobs_claim_queued,
-- the covering index for the split lease-claim probe added in
-- migrations/003_claim_and_ledger_indexes.sql (status, priority, id) —
-- the expired-lease probe reuses idx_jobs_lease.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_user_code ON device_codes (user_code, status);
CREATE INDEX IF NOT EXISTS idx_device_user ON device_tokens (user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_apikey_user ON api_keys (user_id);
CREATE INDEX IF NOT EXISTS idx_provider_modality_prio ON ai_providers (modality, enabled, priority);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects_v4 (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_jobs_lease ON render_jobs (status, lease_expires_at, priority, id);
CREATE INDEX IF NOT EXISTS idx_jobs_claim_queued ON render_jobs (status, priority, created_at, id);
CREATE INDEX IF NOT EXISTS idx_scene_hash ON render_job_scenes (content_hash, status);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ai_usage_ledger (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ledger_job ON ai_usage_ledger (job_id);
-- Covering index for the GROUP BY ledger aggregate in UsageLedger
-- (user_id, entry_type, units): the aggregate becomes an index-only scan
-- with no temp B-tree — 43 ms -> ~13 ms at 100k rows on SQLite. Any
-- aggregate must still visit every row, so true O(1) needs a maintained
-- balance row (see UsageLedger.js header note); this index is the cheap
-- 8x win that keeps the ledger itself the source of truth.
CREATE INDEX IF NOT EXISTS idx_ledger_cover ON ai_usage_ledger (user_id, entry_type, units);

-- Overnight backend (Phase 2): append-only per-job audit trail. seq is
-- monotonic per job (never reused, even after the 200-event SSE ring buffer
-- evicts old frames) so Last-Event-ID replay is correct.
CREATE TABLE IF NOT EXISTS job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_job_events_job_seq ON job_events(job_id, seq);

-- Overnight backend (Phase 2): registry of user media assets staged in R2/S3
-- via real SigV4 presigned multipart uploads.
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content_type TEXT,
  status TEXT NOT NULL DEFAULT 'initiated',
  upload_id TEXT,
  parts_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_assets_user ON media_assets(user_id, created_at);

-- Overnight backend (Phase 2): rotating opaque refresh tokens. One row per
-- issued token; family_id groups rotations so a replayed (already-rotated)
-- token revokes the whole family (reuse detection).
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  family_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by_hash TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id, revoked_at);

-- Overnight backend (Phase 2): GPU worker registry (liveness via heartbeat).
CREATE TABLE IF NOT EXISTS workers (
  worker_id TEXT PRIMARY KEY,
  capabilities_json TEXT,
  last_seen_at TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- Overnight backend (Phase 2): migration tracking (MariaDB + SQLite).
CREATE TABLE IF NOT EXISTS schema_migrations (
  migration_id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_user_idem ON render_jobs(user_id, idempotency_key);
`;

async function ensureSqliteColumn(table, column, columnDdl) {
  const dbConn = db.getSqlite();
  const cols = dbConn.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    dbConn.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${columnDdl}`);
  }
}

async function ensureSqliteColumns() {
  // Overnight backend (Phase 2) columns added to pre-existing tables.
  // ALTER TABLE ... ADD COLUMN is not IF NOT EXISTS in SQLite, so each
  // column is added only when PRAGMA table_info says it is missing.
  await ensureSqliteColumn('render_jobs', 'executor', "TEXT NOT NULL DEFAULT 'oss_worker'");
  await ensureSqliteColumn('render_jobs', 'provider_job_id', 'TEXT');
  await ensureSqliteColumn('render_jobs', 'attempt_count', 'INTEGER NOT NULL DEFAULT 0');
  await ensureSqliteColumn('render_jobs', 'max_attempts', 'INTEGER NOT NULL DEFAULT 3');
  await ensureSqliteColumn('render_jobs', 'last_error', 'TEXT');
  await ensureSqliteColumn('render_job_scenes', 'refunded_at', 'TEXT');
  await ensureSqliteColumn('device_tokens', 'expires_at', 'TEXT');
}

async function seedDefaults() {
  const now = new Date().toISOString();

  // Seed default stock voices, stock avatars, and free/OSS providers if empty
  const existingVoices = await db.query('SELECT id FROM voices LIMIT 1');
  if (existingVoices.length === 0) {
    const stockVoices = [
      ['voice_aria_v4', 'Aria — Keynote Expressive', 'stock', 'en', 'v4'],
      ['voice_marcus_v2', 'Marcus — Documentary Baritone', 'stock', 'en', 'v2'],
      ['voice_elena_flash', 'Elena — Ultra-Low-Latency Flash', 'stock', 'es', 'flash_v2_5'],
      ['voice_kenji_oss', 'Kenji — Sovereign Fish-Speech 1.5', 'stock', 'ja', 'oss_zeroshot'],
    ];
    for (const [id, name, cat, lang, fam] of stockVoices) {
      await db.execute(
        `INSERT INTO voices (id, user_id, name, category, language_code, model_family, is_public, created_at)
         VALUES (?, NULL, ?, ?, ?, ?, 1, ?)`,
        [id, name, cat, lang, fam, now]
      );
    }
  }

  const existingAvatars = await db.query('SELECT id FROM avatar_twins LIMIT 1');
  if (existingAvatars.length === 0) {
    await db.execute(
      `INSERT INTO avatar_twins (id, user_id, name, kind, consent_status, looks_json, is_public, created_at, updated_at)
       VALUES (?, NULL, ?, 'stock', 'approved', ?, 1, ?, ?)`,
      [
        'av_stock_sophia_4k',
        'Sophia 4K Studio Anchor',
        JSON.stringify([{ look_id: 'look_keynote', label: 'Keynote Dark' }, { look_id: 'look_casual', label: 'Creator Loft' }]),
        now,
        now,
      ]
    );
  }

  const existingProviders = await db.query('SELECT id FROM ai_providers LIMIT 1');
  if (existingProviders.length === 0) {
    await db.execute(
      `INSERT INTO ai_providers
         (name, modality, driver, base_url, models_json, priority, enabled, created_at, updated_at)
       VALUES (?, 'tts', 'edge_tts', 'local://edge-free-synth', ?, 10, 1, ?, ?)`,
      [
        'NexaSpeech Built-in Sovereign Synth (Edge/Local Fallback)',
        JSON.stringify([
          { id: 'nexa_expressive_v4', label: 'Nexa Expressive v4 (Inline Tags + Prosody)', param_schema: BUILTIN_MODEL_PARAM_SCHEMAS.v4 },
          { id: 'eleven_multilingual_v2', label: 'Multilingual v2 (5-Slider Classic)', param_schema: BUILTIN_MODEL_PARAM_SCHEMAS.v2 },
          { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (75ms Ultra-Low-Latency)', param_schema: BUILTIN_MODEL_PARAM_SCHEMAS.flash_v2_5 },
          { id: 'fish_speech_1_5_oss', label: 'Fish-Speech 1.5 OSS Zero-Shot', param_schema: BUILTIN_MODEL_PARAM_SCHEMAS.oss_zeroshot },
        ]),
        now,
        now,
      ]
    );

    await db.execute(
      `INSERT INTO ai_providers
         (name, modality, driver, base_url, models_json, priority, enabled, created_at, updated_at)
       VALUES (?, 'avatar_video', 'oss_gpu_worker', 'worker://render_jobs', ?, 10, 1, ?, ?)`,
      [
        'Sovereign Docker GPU Worker Mesh (MuseTalk 1.5 + LivePortrait 4K)',
        JSON.stringify([
          { id: 'nexa_avatar_iv_quality', label: 'Nexa Avatar IV 4K Quality' },
          { id: 'musetalk_oss', label: 'MuseTalk 1.5 + Real-ESRGAN 4K' },
        ]),
        now,
        now,
      ]
    );
  }

  // SECURITY (round 2, N-01 / C1 residual): there are NO literal passwords in
  // this file any more. Seeding dev admin accounts is opt-in only
  // (`NODE_ENV=test` or explicit `SEED_DEV_ADMINS=1`, e.g. local e2e runs)
  // and the passwords MUST come from the environment:
  //   DEV_ROOT_PASSWORD / DEV_ADMIN_PASSWORD (>= 12 chars).
  // Previously the fallbacks were the publicly-known dev passwords from
  // the original audit (since rotated — see SECURITY-REVIEW.md round 1),
  // so any `SEED_DEV_ADMINS=1` boot without env overrides shipped a known
  // root login. If the env vars are absent, seeding is SKIPPED (with a loud
  // Test suites set DEV_*_PASSWORD in their own harness (test fixtures only).
  // ACTION REQUIRED: any deployment that ever booted with the old literals
  // must rotate/delete those accounts — the passwords were public.
  const seedDevAdmins = process.env.NODE_ENV === 'test' || process.env.SEED_DEV_ADMINS === '1';
  if (seedDevAdmins) {
    const devRootPassword = process.env.DEV_ROOT_PASSWORD || '';
    const devAdminPassword = process.env.DEV_ADMIN_PASSWORD || '';
    if (devRootPassword.length < 12 || devAdminPassword.length < 12) {
      // eslint-disable-next-line no-console
      console.warn(
        '[schema] WARNING: SEED_DEV_ADMINS requested but DEV_ROOT_PASSWORD/DEV_ADMIN_PASSWORD ' +
          'are unset or < 12 chars — skipping dev-admin seeding. Set both env vars to seed.'
      );
    } else {
      const rootExisting = await db.queryOne('SELECT id FROM users WHERE email = ?', [config.ROOT_ADMIN_EMAIL]);
      if (!rootExisting) {
        const hash = bcrypt.hashSync(devRootPassword, 10);
        await db.insert(
          `INSERT INTO users (email, password_hash, name, role, plan, email_verified, onboarding_completed, created_at, updated_at)
           VALUES (?, ?, 'Nexa Creator Root', 'root', 'enterprise', 1, 1, ?, ?)`,
          [config.ROOT_ADMIN_EMAIL, hash, now, now]
        );
      }
    const adminExisting = await db.queryOne('SELECT id FROM users WHERE email = ?', ['admin@nexaspeech.local']);
    if (!adminExisting) {
      const hash = bcrypt.hashSync(devAdminPassword, 10);
      await db.insert(
        `INSERT INTO users (email, password_hash, name, role, plan, email_verified, onboarding_completed, created_at, updated_at)
         VALUES ('admin@nexaspeech.local', ?, 'Nexa Staff Moderator', 'admin', 'team', 1, 1, ?, ?)`,
        [hash, now, now]
      );
    }
    }
  }
}

async function initSchema() {
  if (db.getDriver() === 'mysql') {
    const sqlPath = path.join(__dirname, '..', 'migrations', '001_initial_mariadb118.sql');
    const raw = fs.readFileSync(sqlPath, 'utf8');
    const statements = splitSqlStatements(raw);
    for (const stmt of statements) {
      await db.executeDDL(stmt);
    }
    // Migrations 002+ are applied by the ordered runner
    // (src/config/migrations.js); initSchema owns 001 only. Required lazily
    // to avoid a require cycle (migrations.js requires splitSqlStatements
    // from this file).
    await require('./migrations').runMigrations();
  } else {
    db.getSqlite().exec(SQLITE_SCHEMA_DDL);
    await ensureSqliteColumns();
  }
  await seedDefaults();
}

/**
 * Splits a migration file into executable statements. Full-line `--`
 * comments and blank lines are dropped; `;` at end-of-line terminates a
 * statement. (The previous splitter dropped the leading `SET NAMES ...`
 * chunk because it started with `--`.)
 */
function splitSqlStatements(raw) {
  const lines = raw.split('\n').filter((line) => {
    const trimmed = line.trim();
    return trimmed && !trimmed.startsWith('--');
  });
  return lines
    .join('\n')
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.endsWith(';') ? s.slice(0, -1) : s));
}

module.exports = { initSchema, SQLITE_SCHEMA_DDL, splitSqlStatements };
