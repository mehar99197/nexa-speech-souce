-- NexaSpeech MariaDB 11.8 Primary Schema (`utf8mb4_unicode_ci`, `READ COMMITTED`)
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(191) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(140) NOT NULL,
  role ENUM('user', 'admin', 'root') NOT NULL DEFAULT 'user',
  plan ENUM('free', 'creator', 'pro', 'team', 'enterprise') NOT NULL DEFAULT 'pro',
  email_verified TINYINT(1) NOT NULL DEFAULT 1,
  onboarding_completed TINYINT(1) NOT NULL DEFAULT 0,
  totp_enabled TINYINT(1) NOT NULL DEFAULT 0,
  totp_secret_enc VARCHAR(512) NULL,
  banned TINYINT(1) NOT NULL DEFAULT 0,
  token_version INT UNSIGNED NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_ip_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  cidr_or_ip VARCHAR(80) NOT NULL UNIQUE,
  note VARCHAR(255) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_id BIGINT UNSIGNED NULL,
  actor_role VARCHAR(32) NOT NULL,
  action VARCHAR(120) NOT NULL,
  target_type VARCHAR(64) NULL,
  target_id VARCHAR(128) NULL,
  details_json LONGTEXT NULL,
  ip VARCHAR(64) NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS device_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_code_hash CHAR(64) NOT NULL UNIQUE,
  user_code VARCHAR(16) NOT NULL,
  device_fingerprint VARCHAR(128) NOT NULL,
  device_name VARCHAR(140) NULL,
  app_version VARCHAR(40) NULL,
  ip VARCHAR(64) NULL,
  product VARCHAR(40) NOT NULL DEFAULT 'nexaspeech',
  status ENUM('pending', 'approved', 'denied', 'consumed') NOT NULL DEFAULT 'pending',
  user_id BIGINT UNSIGNED NULL,
  last_polled_at VARCHAR(40) NULL,
  expires_at VARCHAR(40) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_user_code (user_code, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS device_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  device_fingerprint VARCHAR(128) NOT NULL,
  device_name VARCHAR(140) NULL,
  app_version VARCHAR(40) NULL,
  product VARCHAR(40) NOT NULL DEFAULT 'nexaspeech',
  last_seen_at VARCHAR(40) NULL,
  expires_at VARCHAR(40) NULL,
  revoked_at VARCHAR(40) NULL,
  revoked_reason VARCHAR(64) NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_device_user (user_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  key_prefix VARCHAR(24) NOT NULL,
  key_hash CHAR(64) NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  rate_limit_rpm INT UNSIGNED NOT NULL DEFAULT 120,
  last_used_at VARCHAR(40) NULL,
  revoked_at VARCHAR(40) NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_apikey_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_providers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(140) NOT NULL,
  modality ENUM('tts','voice_clone','stt','avatar_video','video_translate','music_sfx','image_broll','llm','live_avatar') NOT NULL,
  driver ENUM('heygen_v3','elevenlabs_v1','fal','replicate','runpod','openai_compat','cli_bridge','edge_tts','oss_gpu_worker') NOT NULL,
  base_url VARCHAR(500) NOT NULL,
  api_key_enc VARCHAR(1024) NULL,
  api_key_last4 VARCHAR(8) NULL,
  models_json LONGTEXT NOT NULL,
  priority INT NOT NULL DEFAULT 10,
  circuit_state ENUM('closed','open','half_open') NOT NULL DEFAULT 'closed',
  circuit_opened_at VARCHAR(40) NULL,
  failure_count INT UNSIGNED NOT NULL DEFAULT 0,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  ui_price DECIMAL(10,4) NOT NULL DEFAULT 1.0000,
  api_price DECIMAL(10,4) NOT NULL DEFAULT 1.0000,
  last_test_at VARCHAR(40) NULL,
  last_test_ok TINYINT(1) NULL,
  last_test_message VARCHAR(255) NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_provider_modality_prio (modality, enabled, priority)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS projects_v4 (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('studio_v4','video_translate_v4','audiobook_studio','node_flow') NOT NULL DEFAULT 'studio_v4',
  title VARCHAR(200) NOT NULL,
  resolution ENUM('720p','1080p','2k','4k') NOT NULL DEFAULT '1080p',
  aspect_ratio ENUM('16:9','9:16','1:1') NOT NULL DEFAULT '16:9',
  draft_json LONGTEXT NOT NULL,
  lock_holder_id VARCHAR(80) NULL,
  lock_heartbeat_at VARCHAR(40) NULL,
  version_num INT UNSIGNED NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_projects_user (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS voices (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NULL,
  name VARCHAR(140) NOT NULL,
  category ENUM('stock','instant_clone','pro_clone','designed','remixed') NOT NULL DEFAULT 'stock',
  language_code VARCHAR(16) NOT NULL DEFAULT 'en',
  model_family VARCHAR(32) NOT NULL DEFAULT 'v4',
  remixing_session_id VARCHAR(80) NULL,
  sample_r2_key VARCHAR(255) NULL,
  metadata_json LONGTEXT NULL,
  is_public TINYINT(1) NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS avatar_twins (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NULL,
  name VARCHAR(140) NOT NULL,
  kind ENUM('stock','digital_twin','photo_avatar') NOT NULL DEFAULT 'digital_twin',
  consent_status ENUM('pending_consent','pending_review','approved','rejected') NOT NULL DEFAULT 'pending_consent',
  expected_consent_phrase VARCHAR(500) NULL,
  training_media_r2_key VARCHAR(255) NULL,
  looks_json LONGTEXT NULL,
  is_public TINYINT(1) NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS consent_verifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  avatar_id VARCHAR(80) NOT NULL UNIQUE,
  user_id BIGINT UNSIGNED NOT NULL,
  spoken_transcript TEXT NOT NULL,
  phrase_match_score DECIMAL(5,4) NOT NULL DEFAULT 0,
  face_match_score DECIMAL(5,4) NOT NULL DEFAULT 0,
  consent_video_r2_key VARCHAR(255) NOT NULL,
  status ENUM('pending_review','approved','rejected') NOT NULL DEFAULT 'pending_review',
  reviewed_by BIGINT UNSIGNED NULL,
  review_reason VARCHAR(500) NULL,
  reviewed_at VARCHAR(40) NULL,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS render_jobs (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(80) NULL,
  modality VARCHAR(40) NOT NULL,
  status ENUM('queued','leased','running','completed','partial_failed','failed','cancelled') NOT NULL DEFAULT 'queued',
  idempotency_key VARCHAR(160) NULL,
  provider_id BIGINT UNSIGNED NULL,
  worker_id VARCHAR(80) NULL,
  priority INT NOT NULL DEFAULT 10,
  lease_expires_at VARCHAR(40) NULL,
  progress_pct INT UNSIGNED NOT NULL DEFAULT 0,
  total_scenes INT UNSIGNED NOT NULL DEFAULT 1,
  completed_scenes INT UNSIGNED NOT NULL DEFAULT 0,
  payload_json LONGTEXT NOT NULL,
  output_r2_key VARCHAR(255) NULL,
  c2pa_manifest_json LONGTEXT NULL,
  error_message VARCHAR(500) NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  -- SECURITY: idempotency is scoped per user. A global UNIQUE(idempotency_key)
  -- let one user hijack another user's key (and 500'd their legitimate reuse).
  UNIQUE KEY uq_user_idempotency (user_id, idempotency_key),
  INDEX idx_jobs_lease (status, lease_expires_at, priority, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS render_job_scenes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_id VARCHAR(80) NOT NULL,
  scene_idx INT UNSIGNED NOT NULL,
  scene_id VARCHAR(80) NOT NULL,
  content_hash CHAR(64) NOT NULL,
  units INT UNSIGNED NOT NULL DEFAULT 100,
  status ENUM('queued','completed','failed','refunded') NOT NULL DEFAULT 'queued',
  r2_key VARCHAR(255) NULL,
  c2pa_manifest_json LONGTEXT NULL,
  error_message VARCHAR(500) NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_job_scene (job_id, scene_idx),
  INDEX idx_scene_hash (content_hash, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  entry_type ENUM('hold','settle','refund','admin_grant','admin_adjust') NOT NULL,
  modality VARCHAR(40) NOT NULL,
  units INT NOT NULL,
  provider_id BIGINT UNSIGNED NULL,
  job_id VARCHAR(80) NULL,
  scene_idx INT NULL,
  note VARCHAR(255) NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_ledger_user (user_id, created_at),
  INDEX idx_ledger_job (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_usage_quotas (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  soft_limit_units BIGINT NOT NULL DEFAULT 250000,
  hard_limit_units BIGINT NOT NULL DEFAULT 500000,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS agent_workflows (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(140) NOT NULL,
  workflow_json LONGTEXT NOT NULL,
  last_eval_json LONGTEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS releases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product VARCHAR(40) NOT NULL DEFAULT 'nexaspeech',
  version VARCHAR(40) NOT NULL,
  platform ENUM('linux_deb','linux_appimage','windows_exe','macos_dmg') NOT NULL,
  download_url VARCHAR(500) NOT NULL,
  sha256 CHAR(64) NOT NULL,
  ed25519_sig VARCHAR(255) NOT NULL,
  rollout_pct INT UNSIGNED NOT NULL DEFAULT 100,
  notes TEXT NULL,
  download_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  body VARCHAR(500) NOT NULL DEFAULT '',
  target_url VARCHAR(500) NOT NULL,
  cta_label VARCHAR(80) NOT NULL DEFAULT 'Upgrade',
  placement VARCHAR(64) NOT NULL DEFAULT 'studio_banner',
  popup_delay_sec INT UNSIGNED NOT NULL DEFAULT 0,
  geo_countries VARCHAR(255) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  impressions BIGINT UNSIGNED NOT NULL DEFAULT 0,
  clicks BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS skills (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  name VARCHAR(140) NOT NULL,
  description VARCHAR(500) NOT NULL,
  manifest_json LONGTEXT NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id VARCHAR(120) NOT NULL PRIMARY KEY,
  event_type VARCHAR(120) NOT NULL,
  processed_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
