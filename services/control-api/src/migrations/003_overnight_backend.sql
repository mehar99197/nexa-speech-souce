-- Migration 003 — Overnight backend (Phase 2).
--
-- Applies on MariaDB 11.8 via the migration runner
-- (`src/config/migrations.js`, invoked by `src/scripts/migrate.js`).
-- The SQLite path carries the equivalent DDL in
-- `src/config/schema.js` (SQLITE_SCHEMA_DDL + ensureSqliteColumns).
--
-- Contents:
--  1. projects_v4.kind ENUM gains 'video_agent_v2' (inserted by
--     POST /api/v1/video_agent/plan; previously a strict-mode 500).
--  2. render_jobs gains executor / provider_job_id (HeyGen reconciliation),
--     attempt_count / max_attempts / last_error (dead-letter), and the
--     status ENUM gains 'composing' (compose stage before job_completed)
--     and 'dead' (exhausted attempts).
--  3. render_job_scenes gains refunded_at (per-scene refund marker).
--  4. device_tokens gains expires_at (ndt_* tokens now expire, 90 days).
--  5. New tables: job_events (audit trail, monotonic seq),
--     media_assets (R2 multipart registry), refresh_tokens (rotating
--     refresh flow with reuse detection), workers (registry/liveness),
--     schema_migrations (runner tracking).
--  6. device_codes.user_code gains a UNIQUE key (pairing-code collisions).

ALTER TABLE projects_v4
  MODIFY kind ENUM('studio_v4','video_translate_v4','audiobook_studio','node_flow','video_agent_v2')
  NOT NULL DEFAULT 'studio_v4';

ALTER TABLE render_jobs
  MODIFY status ENUM('queued','leased','running','composing','completed','partial_failed','failed','cancelled','dead')
  NOT NULL DEFAULT 'queued';

ALTER TABLE render_jobs ADD COLUMN executor VARCHAR(32) NOT NULL DEFAULT 'oss_worker';
ALTER TABLE render_jobs ADD COLUMN provider_job_id VARCHAR(120) NULL;
ALTER TABLE render_jobs ADD COLUMN attempt_count INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE render_jobs ADD COLUMN max_attempts INT UNSIGNED NOT NULL DEFAULT 3;
ALTER TABLE render_jobs ADD COLUMN last_error VARCHAR(500) NULL;

ALTER TABLE render_job_scenes ADD COLUMN refunded_at VARCHAR(40) NULL;

ALTER TABLE device_tokens ADD COLUMN expires_at VARCHAR(40) NULL;

ALTER TABLE device_codes ADD UNIQUE KEY uq_device_user_code (user_code);

CREATE TABLE IF NOT EXISTS job_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_id VARCHAR(80) NOT NULL,
  seq INT UNSIGNED NOT NULL,
  event VARCHAR(64) NOT NULL,
  payload_json LONGTEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_job_event_seq (job_id, seq),
  INDEX idx_job_events_job (job_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS media_assets (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  r2_key VARCHAR(255) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  content_type VARCHAR(120) NULL,
  status ENUM('initiated','uploading','staged','aborted') NOT NULL DEFAULT 'initiated',
  upload_id VARCHAR(255) NULL,
  parts_json LONGTEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_media_assets_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  family_id VARCHAR(80) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  device_label VARCHAR(120) NULL,
  expires_at VARCHAR(40) NOT NULL,
  revoked_at VARCHAR(40) NULL,
  replaced_by_hash CHAR(64) NULL,
  last_used_at VARCHAR(40) NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_refresh_family (family_id),
  INDEX idx_refresh_user (user_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS workers (
  worker_id VARCHAR(80) NOT NULL PRIMARY KEY,
  capabilities_json LONGTEXT NULL,
  last_seen_at VARCHAR(40) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_migrations (
  migration_id VARCHAR(80) NOT NULL PRIMARY KEY,
  applied_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
