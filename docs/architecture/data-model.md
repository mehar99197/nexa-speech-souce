# NexaSpeech MariaDB 11.8 Data Model & Job-Lease Flow

> Source of truth for tables: `services/control-api/src/migrations/001_initial_mariadb118.sql`.
> Wire shapes for jobs, scenes, leases, and ledger entries live in
> `packages/shared-contract/src/entitlementsAndJobs.ts`
> (`RenderJobSchema`, `RenderJobSceneSchema`, `RenderJobLeaseSchema`,
> `RenderJobCreateRequestSchema`, `UsageLedgerEntrySchema`).
> Lease/ledger behaviour is implemented in
> `services/control-api/src/models/RenderJobQueue.js` and `UsageLedger.js`.

## 1. Hostinger / MariaDB ground rules

- MariaDB 11.8, InnoDB, `utf8mb4_unicode_ci`, `SET time_zone = '+00:00'`.
- Every transaction runs `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED`.
- Control API pool: `connectionLimit: 8` (capped at `MAX_HOSTINGER_POOL_LIMIT`),
  `UV_THREADPOOL_SIZE=2`. No Redis, no PostgreSQL, no incoming WebSockets.
- Timestamps are ISO-8601 UTC strings (`VARCHAR(40)`), not `DATETIME`, so the
  `node:sqlite` embedded driver used for local/CI verification stores the same
  values as MariaDB.
- There are deliberately **no** `sessions` or `admins` tables: staff/root are
  `users.role` (`'admin'` / `'root'`) and sessions are stateless JWTs
  (customer `access` 15m + refresh cookie; staff `admin` 8h; creator `root` 4h).

## 2. Table inventory (19 tables, migration 001)

| Table | Purpose | Key columns / notes |
|---|---|---|
| `users` | Accounts, all realms | `role ENUM('user','admin','root')`, `plan ENUM('free','creator','pro','team','enterprise')` (default `'pro'`), `token_version` (bump to revoke JWTs), `totp_secret_enc` |
| `device_codes` | RFC 8628 `/activate` pairing | `device_code_hash CHAR(64) UNIQUE`, `user_code` (`ABCD-1234`), `status ENUM('pending','approved','denied','consumed')`, `expires_at` |
| `device_tokens` | Paired desktops (`ndt_*`, SHA-256 hashed) | `token_hash CHAR(64) UNIQUE`, `device_fingerprint`, `revoked_at` / `revoked_reason` |
| `api_keys` | Developer keys (`nxs_live_*`, SHA-256 hashed) | `key_prefix`, `key_hash CHAR(64) UNIQUE`, `scopes_json`, `rate_limit_rpm` (default 120) |
| `ai_providers` | AES-256-GCM provider mesh | `modality` (9 values), `driver` (9 values), `api_key_enc` + `api_key_last4`, `models_json` (per-model `param_schema`), `priority`, `circuit_state ENUM('closed','open','half_open')`, `ui_price` / `api_price` (Stage 3 multipliers) |
| `projects_v4` | Studio v4 drafts | `id CHAR(36)` UUID, `kind ENUM('studio_v4','video_translate_v4','audiobook_studio','node_flow')`, `draft_json LONGTEXT` (validated by `TextDraftV4Schema`), `lock_holder_id` / `lock_heartbeat_at`, `version_num` |
| `voices` | Stock + cloned/designed/remixed voices | `category ENUM('stock','instant_clone','pro_clone','designed','remixed')`, `model_family` (default `'v4'`), `remixing_session_id`, `sample_r2_key` |
| `avatar_twins` | Digital twins & photo avatars | `kind ENUM('stock','digital_twin','photo_avatar')`, `consent_status ENUM('pending_consent','pending_review','approved','rejected')` — render returns `422 CONSENT_REQUIRED` until `approved` |
| `consent_verifications` | AI Consent Video evidence | `avatar_id UNIQUE`, `spoken_transcript`, `phrase_match_score` / `face_match_score DECIMAL(5,4)`, `consent_video_r2_key`, `status ENUM('pending_review','approved','rejected')` |
| `render_jobs` | Render job queue (see §3) | `status ENUM('queued','leased','running','completed','partial_failed','failed','cancelled')`, `idempotency_key VARCHAR(160) UNIQUE`, `lease_expires_at`, `progress_pct`, `total_scenes` / `completed_scenes`, `payload_json`, `output_r2_key`, `c2pa_manifest_json` |
| `render_job_scenes` | Per-scene checkpoints (see §3) | `UNIQUE(job_id, scene_idx)`, `content_hash CHAR(64)` (SHA-256 of `model + voice + settings + text + avatar_look`), `status ENUM('queued','completed','failed','refunded')`, `r2_key`, `c2pa_manifest_json` |
| `ai_usage_ledger` | Double-entry usage ledger (see §4) | `entry_type ENUM('hold','settle','refund','admin_grant','admin_adjust')`, `modality`, `units` (signed), `provider_id`, `job_id`, `scene_idx` |
| `ai_usage_quotas` | Per-user soft/hard governors | `user_id` PK, `soft_limit_units` (default 250,000), `hard_limit_units` (default 500,000) |
| `agent_workflows` | Conversational agent graphs | `workflow_json LONGTEXT` (validated by `AgentWorkflowRequestSchema` — `nodes` + `edges`, **no Twilio**), `last_eval_json` |
| `releases` | Signed desktop releases | `platform ENUM('linux_deb','linux_appimage','windows_exe','macos_dmg')`, `sha256 CHAR(64)`, `ed25519_sig`, `rollout_pct` |
| `ads` | Promo ads / popups | `placement`, `popup_delay_sec`, `geo_countries`, `impressions` / `clicks` |
| `skills` | Remote skills registry | `manifest_json`, `enabled` |
| `audit_logs` | Append-only audit trail | `actor_id`, `actor_role`, `action`, `target_type`, `target_id`, `details_json`, `ip` |
| `admin_ip_rules` | Admin/root IP allowlist | `cidr_or_ip UNIQUE`, `created_by` |
| `stripe_webhook_events` | Stage 3 webhook dedup | `event_id` PK, `event_type`, `processed_at` |

## 3. Job-lease flow (`render_jobs` / `render_job_scenes`)

Enqueue → claim → checkpoint → settle/refund → resume. All state changes run
inside one DB transaction per step; SSE events (`SseJobEventSchema`) mirror each
transition for the Studio client (`GET /api/v1/jobs/:id/events`, 15s heartbeat,
`Last-Event-ID` replay, 3s HTTP poll fallback).

### 3.1 Enqueue — `RenderJobQueue.enqueueJob` / `POST /api/v1/text_draft.generate`

1. If `idempotency_key` is supplied and a job with that key exists, the
   existing job + scenes are returned (`deduplicated: true`, `retries: 0`).
2. Each scene gets a `content_hash` (SHA-256 of the canonical
   `model + voice + settings + text + avatar_look` string). A scene whose hash
   already exists as `completed` with an `r2_key` is served from the R2 cache:
   status `completed`, **0 units held**.
3. A usage `hold` is placed in `ai_usage_ledger` for the sum of the
   not-yet-rendered scenes only (`UsageLedger.holdUnitsInTx`).
4. The job starts `queued` (or `completed` at 100% when every scene was cached).

Wire shape: `RenderJobCreateRequestSchema` (`project_id`, `modality`,
`idempotency_key` ≤ 160 chars, `priority` 1–100, `scenes[1..200]`, `payload`).

### 3.2 Claim — `POST /api/worker/leases/claim` (HMAC-SHA256 worker auth)

```sql
SELECT * FROM render_jobs
 WHERE status = 'queued'
    OR (status = 'leased' AND lease_expires_at < ?)
 ORDER BY priority ASC, id ASC
 LIMIT ?
 FOR UPDATE SKIP LOCKED
```

- Lease TTL is **2 minutes** (`LEASE_DURATION_MS`); expired leases are
  re-claimable by any worker. The `UPDATE ... WHERE id = ? AND (status =
  'queued' OR (status = 'leased' AND lease_expires_at < ?))` guard makes the
  claim atomic — a worker only owns a job when `affectedRows === 1`.
- Workers declare `capabilities[]` (modalities); jobs outside them are skipped.
- Claim response shape: `RenderJobLeaseSchema` — `job_id`, `modality`,
  `resolution`, `lease_expires_at`, and per-scene `r2_key` +
  `presigned_put_url` (direct-to-R2 upload, nothing buffers through the API).
- On SQLite (local/CI) the same claim runs under serialized
  `BEGIN IMMEDIATE`; the SQL text is the MariaDB one above.

### 3.3 Checkpoint — `POST /api/worker/leases/:id/checkpoint`

Per completed scene: scene → `completed` with `r2_key` (+ optional
`content_hash` / C2PA manifest), the scene's held units are **settled**
(`UsageLedger.settleSceneInTx`), `progress_pct` is recomputed, and an SSE
`scene_completed` event fires with a preview URL. When the last scene
completes, the job → `completed` with `output_r2_key` and a `job_completed`
event. **There is no separate `complete` endpoint** — completion is the final
checkpoint (see `CONTRACT.md` §3.1).

### 3.4 Partial failure — `POST /api/worker/leases/:id/fail`

`failFromScene(jobId, failedSceneIdx)`: completed scenes stay `completed` and
settled; the failed scene → `failed`, all other unrendered scenes →
`refunded`, and every unrendered scene's hold is refunded to
`ai_usage_ledger` (`UsageLedger.refundSceneInTx`). Job status becomes
`partial_failed` (some scenes done) or `failed` (none done). SSE emits
`job_partial_failed` / `job_failed` with `refunded_units`.

### 3.5 Resume — `POST /api/v1/jobs/:id/resume`

Only `failed`/`refunded` scenes are re-queued; a fresh hold is placed for
**the remaining delta only** — completed scenes are never re-rendered or
re-charged. The job returns to `queued` with `worker_id` / `lease_expires_at`
cleared. `POST /api/v1/jobs/:id/refund` refunds outstanding holds for a job
without re-queueing it.

## 4. Usage ledger (double-entry, Stage 3-ready)

`ai_usage_ledger` is append-only. Entry types: `hold` (reserve units at
enqueue/resume), `settle` (0-delta audit marker recording consumed units per
scene at completion), `refund` (release held units at failure/cancel),
`admin_grant` / `admin_adjust` (add quota).

Balance rule (`UsageLedger.summaryForUser`):

```
net_consumed = max(0, held - refunded)          // settle does NOT reduce available
available    = max(0, min(hard_limit, granted || hard_limit) - net_consumed)
granted      = Σ(admin_grant + admin_adjust)
```

A held unit stays reserved until refunded, so `held - refunded` is the live
consumption figure; `settle` exists for per-scene audit, not for balance math.

Phases 1–2 enforce accounting without gating workflows behind paid Stripe
paywalls; commercial plans (`STAGE3_PLAN_CATALOG` in shared-contract) and
Stripe Checkout/Webhooks plug into the same ledger in Stage 3 (Milestone 3.1)
with no schema rewrites.

## 5. License claims (desktop entitlement)

`LicenseClaimsSchema` (alias `LicenseTokenClaimsSchema`) — the 15-minute
Ed25519 JWT minted by `signLicenseToken` (`iss: "nexaspeech-control"`,
`typ: "license"`, `product: "nexaspeech"`, `sub: "user_<id>"`, `acct`,
`device` ≥ 8 chars, `plan`, `features` from `EntitlementFeaturesSchema`,
`iat`, `exp = iat + 900`). Verified offline in Tauri Rust via `ed25519-dalek`
(`alg == "EdDSA"`, `iss == "nexaspeech-control"`) and accepted on `/api/v1/*`.
`LICENSE_TOKEN_TTL_SECONDS = 900` is exported from shared-contract.

## 6. Known gaps (Milestone 1.1 audit, 2026-12-09)

- `POST /api/v1/video_agent/:id/edit_scene`, `POST /api/license/token`,
  `GET /api/device/handoff`, `POST /api/worker/leases/:id/complete`, and
  `POST /api/admin/jobs/:id/cancel` are specified in earlier plans but have no
  route in `services/control-api` — see `CONTRACT.md` §3.1. The `complete`
  gap is by design (final checkpoint completes a job); the other four need a
  control-api decision: implement or drop from the contract.
- No `sessions` / `admins` tables exist (stateless JWTs + `users.role`);
  older plan text that listed them has been corrected.
- `render_jobs.modality` is `VARCHAR(40)` in SQL but validated against the
  9-value `MODALITIES` enum in shared-contract; a DB-level `ENUM` would match
  `ai_providers.modality` but was left as `VARCHAR` for forward compatibility.
