# NexaSpeech MariaDB 11.8 Data Model & Job-Lease Flow

> Source of truth for tables: `services/control-api/src/migrations/001_initial_mariadb118.sql`
> through `003_overnight_backend.sql`, applied in order by the migration
> runner `services/control-api/src/config/migrations.js` (`schema_migrations`
> tracking table; SQLite + MariaDB paths).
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
  `users.role` (`'admin'` / `'root'`) and access sessions are stateless JWTs
  (customer `access` 15m; staff `admin` 8h; creator `root` 4h). Refresh state
  IS server-side, by design: rotating opaque refresh tokens live in
  `refresh_tokens` (one row per issued token, grouped by `family_id` so a
  replayed already-rotated token revokes the whole family —
  `401 REUSE_DETECTED`), carried in the httpOnly `nx_refresh` cookie
  (`POST /api/auth/refresh`, `/logout`, `/change-password`). Paired desktops
  hold `ndt_*` device tokens (`device_tokens`, 90-day expiry).

## 2. Table inventory (20 tables in migration 001; +5 in migration 003)

| Table | Purpose | Key columns / notes |
|---|---|---|
| `users` | Accounts, all realms | `role ENUM('user','admin','root')`, `plan ENUM('free','creator','pro','team','enterprise')` (default `'pro'`), `token_version` (bump to revoke JWTs), `totp_secret_enc` |
| `device_codes` | RFC 8628 `/activate` pairing | `device_code_hash CHAR(64) UNIQUE`, `user_code` (`ABCD-1234`, UNIQUE), `status ENUM('pending','approved','denied','consumed')`, `expires_at` |
| `device_tokens` | Paired desktops (`ndt_*`, SHA-256 hashed) | `token_hash CHAR(64) UNIQUE`, `device_fingerprint`, `expires_at` (90 days), `last_seen_at`, `revoked_at` / `revoked_reason` |
| `api_keys` | Developer keys (`nxs_live_*`, SHA-256 hashed) | `key_prefix`, `key_hash CHAR(64) UNIQUE`, `scopes_json`, `rate_limit_rpm` (default 120) |
| `ai_providers` | AES-256-GCM provider mesh | `modality` (9 values), `driver` (9 values), `api_key_enc` + `api_key_last4`, `models_json` (per-model `param_schema`), `priority`, `circuit_state ENUM('closed','open','half_open')`, `ui_price` / `api_price` (Stage 3 multipliers) |
| `projects_v4` | Studio v4 drafts | `id CHAR(36)` UUID, `kind ENUM('studio_v4','video_translate_v4','audiobook_studio','node_flow','video_agent_v2')` (migration 003 added `video_agent_v2` — the code already inserted it, which drifted the ENUM before), `draft_json LONGTEXT` (validated by `TextDraftV4Schema`), `lock_holder_id` / `lock_heartbeat_at`, `version_num` |
| `voices` | Stock + cloned/designed/remixed voices | `category ENUM('stock','instant_clone','pro_clone','designed','remixed')`, `model_family` (default `'v4'`), `remixing_session_id`, `sample_r2_key` |
| `avatar_twins` | Digital twins & photo avatars | `kind ENUM('stock','digital_twin','photo_avatar')`, `consent_status ENUM('pending_consent','pending_review','approved','rejected')` — render returns `422 CONSENT_REQUIRED` until `approved` |
| `consent_verifications` | AI Consent Video evidence | `avatar_id UNIQUE`, `spoken_transcript`, `phrase_match_score` / `face_match_score DECIMAL(5,4)`, `consent_video_r2_key`, `status ENUM('pending_review','approved','rejected')` |
| `render_jobs` | Render job queue (see §3) | `status ENUM('queued','leased','running','composing','completed','partial_failed','failed','cancelled','dead')` (`composing` = all scenes checkpointed, awaiting `complete`; `dead` = attempts exhausted), `idempotency_key VARCHAR(160) UNIQUE`, `lease_expires_at`, `progress_pct`, `total_scenes` / `completed_scenes`, `payload_json`, `output_r2_key`, `c2pa_manifest_json`, `executor ENUM('oss_worker','heygen_async')`, `provider_job_id`, `attempt_count` / `max_attempts` (default 3), `last_error` |
| `render_job_scenes` | Per-scene checkpoints (see §3) | `UNIQUE(job_id, scene_idx)`, `content_hash CHAR(64)` (SHA-256 of `model + voice + settings + text + avatar_look`), `status ENUM('queued','completed','failed','refunded')`, `r2_key`, `c2pa_manifest_json`, `refunded_at` |
| `ai_usage_ledger` | Double-entry usage ledger (see §4) | `entry_type ENUM('hold','settle','refund','admin_grant','admin_adjust')`, `modality`, `units` (signed), `provider_id`, `job_id`, `scene_idx` — **note:** grant rows use modality `'all'`, which v1 `UsageLedgerEntrySchema` rejects; v2 schema accepts it |
| `ai_usage_quotas` | Per-user soft/hard governors | `user_id` PK, `soft_limit_units` (default 250,000), `hard_limit_units` (default 500,000) |
| `agent_workflows` | Conversational agent graphs | `workflow_json LONGTEXT` (validated by `AgentWorkflowRequestSchema` — `nodes` + `edges`, **no Twilio**), `last_eval_json` |
| `releases` | Signed desktop releases | `platform ENUM('linux_deb','linux_appimage','windows_exe','macos_dmg')`, `sha256 CHAR(64)`, `ed25519_sig`, `rollout_pct` |
| `ads` | Promo ads / popups | `placement`, `popup_delay_sec`, `geo_countries`, `impressions` / `clicks` |
| `skills` | Remote skills registry | `manifest_json`, `enabled` |
| `audit_logs` | Append-only audit trail | `actor_id`, `actor_role`, `action`, `target_type`, `target_id`, `details_json`, `ip` |
| `admin_ip_rules` | Admin/root IP allowlist | `cidr_or_ip UNIQUE`, `created_by` |
| `stripe_webhook_events` | Stage 3 webhook dedup | `event_id` PK, `event_type`, `processed_at` |
| `job_events` | (003) Append-only per-job audit trail | `job_id`, `seq` (monotonic per job, UNIQUE(`job_id`, `seq`)), `event`, `payload_json` — backs SSE `Last-Event-ID` replay past the 200-event ring buffer |
| `media_assets` | (003) R2 multipart upload registry | `id`, `user_id`, `r2_key`, `status ENUM('initiated','uploading','staged','aborted')`, `upload_id`, `parts_json` |
| `refresh_tokens` | (003) Rotating opaque refresh tokens | `family_id`, `token_hash UNIQUE`, `expires_at`, `revoked_at`, `replaced_by_hash`, `last_used_at` |
| `workers` | (003) GPU worker registry (liveness) | `worker_id` PK, `capabilities_json`, `last_seen_at`, `enabled` |
| `schema_migrations` | (003) Migration tracking | `migration_id` PK, `applied_at` |

### 2.1 Proposed tables (Phase 2, ADRs 05–08 — NOT in migration 001)

These tables exist only as contracts in
`packages/shared-contract/src/phase2Contracts.ts`. The backend expert owns
the DDL (migration 003); the names below are the contract names. **If the
backend lands a different name, this doc must be updated to the actual name
— do not invent a second name and do not keep both.**

| Table | ADR | Purpose | Key columns / notes |
|---|---|---|---|
| `job_events` | ADR-05 | Persistent append-only job audit + SSE replay source of truth | `job_id`, `seq` (monotonic per job), `event` (incl. `job_cancelled`, `job_dead`, `job_compose_started/completed`), `progress_pct`, `scene_idx`, `r2_key`, `refunded_units`, `actor`, `created_at` |
| `user_balances` | ADR-06 | Atomic ledger admission gate (single indexed row read) | `user_id PK`, `granted`, `held`, `settled`, `refunded`, `version`, `updated_at` |
| `media_assets` | ADR-08 | R2 asset registry; render inputs must be `staged` | `id`, `user_id`, `r2_key`, `size_bytes`, `sha256`, `status ENUM('uploading','staged','failed','deleted')`, `upload_id` |
| `refresh_tokens` | ADR-07 | Rotating opaque refresh tokens with family reuse detection | `user_id`, `device_fingerprint`, `family_id`, `token_hash CHAR(64)`, `expires_at`, `revoked_at`, `replaced_by` |
| `workers` | ADR-05 | Per-worker identity (replaces the single shared HMAC secret) | `worker_id`, `secret_hash CHAR(64)`, `capabilities`, `enabled`, `last_seen_at` |

Proposed column additions on existing tables (migration 003, backend-owned):
`render_jobs.executor` / `provider_job_id` / `lease_token` /
`attempt_count` / `max_attempts` / `last_error` / `compose_status` /
status `dead`; `render_job_scenes.refunded_at`;
`device_codes.user_code` UNIQUE (approve race, P1-29);
`projects_v4.kind` += `'video_agent_v2'` (P0-02).

## 3. Job-lease flow (`render_jobs` / `render_job_scenes`)

Enqueue → claim → checkpoint → `composing` → `complete` → settle/refund → resume; exhausted attempts → `dead`. All state changes run
inside one DB transaction per step; SSE events (`SseJobEventSchema`) mirror each
transition for the Studio client (`GET /api/v1/jobs/:id/events`, 15s heartbeat,
`Last-Event-ID` replay, 3s HTTP poll fallback). Lease TTL is cost-scaled
(5–60 min) and renewed via `POST /api/worker/leases/:id/heartbeat`.

### 3.1 Enqueue — `RenderJobQueue.enqueueJob` / `POST /api/v1/text_draft.generate`

1. If `idempotency_key` is supplied and a job with that key exists **in an
   active state (`queued`/`leased`/`running`)**, the existing job + scenes
   are returned (`deduplicated: true`, `retries: 0`). **Correction
   2026-12-09 (ADR-05/F27):** the current code returns the existing job
   regardless of status — a failed/cancelled job is returned forever with
   no re-enqueue path. The rule above is the contract; `completed` returns
   the stored result, `failed`/`partial_failed`/`cancelled` re-enqueue as a
   new job (same key, after the old key is released) or return 409 with
   `retry_with_new_key: true`. A `request_hash` joins the dedup lookup so a
   same-key/different-payload request is a 409, not a wrong answer.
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

- Lease TTL is **2 minutes** (`LEASE_DURATION_MS`) **today — this is the
  F03 bug, not the design.** ADR-05 replaces it with a cost-scaled TTL
  (`max(5 min, estimated_seconds × 2)`) plus `POST
  /api/worker/leases/:id/heartbeat` (owner-only, lease-token checked) and a
  per-claim opaque `lease_token` (`RenderJobLeaseV2Schema`). Expired leases
  are re-claimable by any worker. The `UPDATE ... WHERE id = ? AND (status =
  'queued' OR (status = 'leased' AND lease_expires_at < ?))` guard makes the
  claim atomic — a worker only owns a job when `affectedRows === 1`.
- **Correction 2026-12-09 (ADR-05/F10):** the claim SQL above orders by
  `(priority ASC, id ASC)` where `id` is random hex, so equal-priority order
  is random, not creation order; and capability filtering happens in JS
  after `LIMIT 3×`, which can starve a worker. The contract is
  `(priority ASC, created_at ASC, id ASC)` with capabilities filtered in
  SQL (`AND modality IN (…)`), `executor = 'oss_worker'`, and priority
  validated server-side (1–100).
- Workers declare `capabilities[]` (modalities); jobs outside them are skipped.
- Claim response shape: `RenderJobLeaseSchema` — `job_id`, `modality`,
  `resolution`, `lease_expires_at`, and per-scene `r2_key` +
  `presigned_put_url` (direct-to-R2 upload, nothing buffers through the API).
  **The v1 `presigned_put_url` is an unsigned bare public URL — ADR-08
  replaces it with a per-lease, key-bound SigV4 PUT URL.**
- On SQLite (local/CI) the same claim runs under serialized
  `BEGIN IMMEDIATE`; the SQL text is the MariaDB one above.

### 3.3 Checkpoint — `POST /api/worker/leases/:id/checkpoint`

Per completed scene: scene → `completed` with `r2_key` (+ optional
`content_hash` / C2PA manifest), the scene's held units are **settled**
(`UsageLedger.settleSceneInTx`), `progress_pct` is recomputed, and an SSE
`scene_completed` event fires with a preview URL. When the last scene
completes, the job → `completed` with `output_r2_key` and a `job_completed`
event. **Corrections 2026-12-09 (ADR-05/F24/P0-03):**

- The "final checkpoint completes the job" path is real, but a separate
  `POST /api/worker/leases/:id/complete` endpoint **does exist**
  (`routes/workerLeases.js:21`) — `CONTRACT.md` §3.1 previously claimed it
  did not. It currently performs **no lease-ownership check** and can
  overwrite a completed job's output; the backend must enforce ownership
  exactly as `checkpointScene` does.
- `checkpointScene`/`completeJob` today have **no job-status guard**: a
  worker checkpointing after admin cancel flips the job back to `running` /
  `completed` and settles units whose hold was already refunded (free
  output after refund). The contract is: checkpoint/complete only from
  `leased`/`running` **and** lease-owner match, else 409.
- `output_r2_key` is currently just the last scene's key — there is **no
  compositing step**. ADR-05 adds a `compose` stage: after the last scene
  checkpoint the job runs compose (concatenate scenes, mix ducked audio,
  burn Hyperframes overlays, one `output_r2_key` + composite C2PA
  manifest) and only then emits `job_completed`. Until compose exists, the
  API returns `scene_r2_keys[]` and must not present a single scene file
  as "the output".

### 3.4 Partial failure — `POST /api/worker/leases/:id/fail`

`failFromScene(jobId, failedSceneIdx)`: completed scenes stay `completed` and
settled; the failed scene → `failed`, all other unrendered scenes →
`refunded`, and every unrendered scene's hold is refunded to
`ai_usage_ledger` (`UsageLedger.refundSceneInTx`). Job status becomes
`partial_failed` (some scenes done) or `failed` (none done). SSE emits
`job_partial_failed` / `job_failed` with `refunded_units`. **Correction
2026-12-09 (ADR-06/P0-01):** refunds today are unconditional inserts —
calling refund twice refunds twice. The contract is exactly-once refunds:
only scenes in `queued`/`leased` state, one refund row per
`(job_id, scene_idx, reason)` (`refund_id` unique), `refunded_at` recorded
on the scene.

### 3.5 Resume — `POST /api/v1/jobs/:id/resume`

Only `failed`/`refunded` scenes are re-queued; a fresh hold is placed for
**the remaining delta only** — completed scenes are never re-rendered or
re-charged. The job returns to `queued` with `worker_id` / `lease_expires_at`
cleared. `POST /api/v1/jobs/:id/refund` refunds outstanding holds for a job
without re-queueing it. **Correction 2026-12-09 (ADR-05/P0-06):** `resumeJob`
today has no status guard — it can re-queue a `cancelled` job (scenes
already refunded) or a job currently `leased`/`running`. The contract is:
resume only from `failed`/`partial_failed`, else 409.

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

**Phase 2 change (ADR-06):** the full-scan balance above is the TOCTOU race
(F06) and the per-login perf cost. The contract is a `user_balances` row
updated atomically in the same transaction as the ledger insert
(`UPDATE … SET held = held + ? WHERE user_id = ? AND held + ? <= ceiling`,
`affectedRows === 1` = admission). The ledger stays the append-only audit;
the balance row is the source of truth for admission. `summaryForUser`
becomes a single indexed row read. Refunds are exactly-once per scene
(`refund_id` unique). The 500k default ceiling is explicit, not silent: a
user with no grant has 0 available unless the plan says otherwise (open
product question — see ADR-06).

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

## 6. Known gaps (Milestone 1.1 audit, 2026-12-09 — corrected Phase 2, 2026-12-09)

- ~~`POST /api/v1/video_agent/:id/edit_scene`, `POST /api/license/token`,
  `GET /api/device/handoff`, `POST /api/worker/leases/:id/complete`, and
  `POST /api/admin/jobs/:id/cancel` are specified in earlier plans but have no
  route in `services/control-api` — see `CONTRACT.md` §3.1. The `complete`
  gap is by design (final checkpoint completes a job); the other four need a
  control-api decision: implement or drop from the contract.~~ **CORRECTED:**
  all five exist (verified 2026-12-09 against the route files; see
  `CONTRACT.md` §3.1). `complete` exists but has no lease-ownership check
  (P0-03) — that is the gap now, not its absence. The five
  client-referenced endpoints that genuinely have no route are decided in
  `CONTRACT.md` §3.2 (all five IMPLEMENT, contract-only until the backend
  lands them).
- No `sessions` / `admins` tables exist (stateless JWTs + `users.role`);
  older plan text that listed them has been corrected.
- `render_jobs.modality` is `VARCHAR(40)` in SQL but validated against the
  9-value `MODALITIES` enum in shared-contract; a DB-level `ENUM` would match
  `ai_providers.modality` but was left as `VARCHAR` for forward compatibility.
- **New in Phase 2 (§2.1):** the proposed tables `job_events`,
  `user_balances`, `media_assets`, `refresh_tokens`, `workers` do not exist
  yet. The backend expert owns migration 003; if a landed name differs from
  the contract name, this doc records the actual name.

## 7. Cross-references (Phase 2)

- ADRs: `adr-05-queue.md` (queue state machine, lease renewal, compose),
  `adr-06-ledger.md` (`user_balances`, exactly-once refunds, `metering.charge`),
  `adr-07-sessions.md` (refresh tokens, device-bound licensing, revocation,
  SSE tokens), `adr-08-media.md` (SigV4, `media_assets`, complete-multipart).
- MariaDB verification (what was actually checked without a live DB, and
  what is still blocked): `mariadb-verification.md`.
- Hostinger risks + deploy readiness checklist: `hostinger-readiness.md`.
- P2 interfaces (real avatar video, end-to-end translate, agent runtime):
  `p2-interfaces.md` + schemas in
  `packages/shared-contract/src/phase2Contracts.ts`.
