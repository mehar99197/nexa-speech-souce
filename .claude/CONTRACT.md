# NexaSpeech Wire, Database & Security Contract (`CONTRACT.md`)

## 1. Response Envelope & Exceptions
Standard JSON envelope across `/api/*`:
- Success: `{ "ok": true, "data": { ... } }`
- Error: `{ "ok": false, "error": { "code": "UPPER_SNAKE_CODE", "message": "Human-readable explanation", "details"?: ... } }`

Documented Envelope Exceptions:
1. `GET /api/v1/jobs/:id/events`: `text/event-stream; charset=utf-8` (`X-Accel-Buffering: no`, `Cache-Control: no-store`), emitting `id: <seq>\nevent: <type>\ndata: <json>\n\n` and `: heartbeat\n\n` every `15s`.
2. `/v1/*` Developer Public API (`Authorization: Bearer nxs_live_*`) when returning raw binary audio/media streams (`audio/wav`, `audio/mpeg`) or OpenAI/MCP JSON-RPC 2.0 responses (`/api/mcp`).

## 2. Authentication Realms
| Realm | Secret / Key | Token `typ` | TTL | Allowed Prefix |
|---|---|---|---|---|
| Customer Web/Studio | `JWT_SECRET` (HMAC-SHA256) | `access` | `15m` (no refresh flow yet — see §3.4) | `/api/auth/*`, `/api/user/*`, `/api/v1/*`, `/api/device/approve` |
| Desktop Entitlement | `LICENSE_JWT_PRIVATE_KEY` (Ed25519) | `license` | `15m` (`900s`) | Verified offline in Rust + accepted on `/api/v1/*` |
| Staff Admin | `JWT_ADMIN_SECRET` (HMAC-SHA256) | `admin` | `8h` | `/api/admin/*` (**Denied `403` on `/api/root/*`**) |
| Creator Root | `JWT_ROOT_SECRET` (HMAC-SHA256) | `root` | `4h` | `/api/root/*` AND `/api/admin/*` |
| Developer API Key | SHA-256 in `api_keys` (`nxs_live_*`) | API Key | Until revoked | `/v1/*`, `/api/mcp` |
| GPU Media Worker | `WORKER_HMAC_SECRET` (HMAC-SHA256) | `X-Nexa-Worker-Sig` + `X-Nexa-Worker-Nonce` | `300s` skew cap | `/api/worker/leases/*` |

Worker requests MUST also send `X-Nexa-Worker-Nonce` (32 hex chars, fresh per request, signed into the HMAC canonical string). The server rejects a repeated `(workerId, nonce)` inside the 300 s window with `401 WORKER_REPLAY`. The pre-Phase-2 signature-only scheme is gone: two identical requests in the same second previously signed identically and the second was wrongly rejected as a replay.

## 3. Core Endpoint Contract
- `GET /api/health` -> `{ status: "up", dbDriver, poolLimit: 8, uvThreadpoolSize: "2", billing: "disabled" | "mock" | "live" }`
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/onboarding/skip`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/change-password`, `GET/POST/DELETE /api/auth/api-keys`
- `POST /api/device/code`, `POST /api/device/approve`, `POST /api/device/poll`, `GET /api/device/list`, `DELETE /api/device/:id`
- `POST /api/license/heartbeat` -> mints 15m `EdDSA` token (`iss: "nexaspeech-control"`, `product: "nexaspeech"`)
- `POST /api/v1/media/presign-multipart`, `POST /api/v1/media/complete-multipart`, `POST /api/v1/media/:assetId/abort`, `POST /api/v1/media/ephemeral-ref`
- `POST /api/v1/live-avatar/token` (see §3.2 — `503 LIVEKIT_NOT_CONFIGURED` with `mock: true` until LiveKit keys exist)
- `POST /api/v1/text_draft.create`, `POST /api/v1/text_draft.save` (`< 48 KiB` unload beacon compatible, rejects `blob:` URLs), `POST /api/v1/text_draft.generate` (`Idempotency-Key` required/supported, `retries: 0`)
- `GET /api/v1/avatars`, `POST /api/v1/avatars/twins`, `POST /api/v1/avatars/:id/consent` (enforces `422 CONSENT_REQUIRED` on render until `status === 'approved'`)
- `GET /api/v1/models`, `POST /api/v1/tts/synthesize`, `POST /api/v1/tts/dialogue`, `POST /api/v1/voices/clone`, `POST /api/v1/voices/:id/remix`
- `POST /api/v1/video_translate/create`, `POST /api/v1/video_translate/:id/proofread`, `POST /api/v1/video_translate/:id/generate`
- `POST /api/v1/video_agent/plan`
- `POST /api/v1/audiobooks/projects` (`auto_assign_voices` + ACX mastering)
- `POST /api/v1/scribe/transcribe` (`keyterms`, diarization, PII `entity_redaction`)
- `POST /api/v1/music/generate` (`composition_plan`, `sign_with_c2pa`)
- `POST /api/v1/flows/execute`, `POST /api/v1/agents/workflows` (`nodes` + `edges`, channels: `web`, `widget`, `livekit`, `sip_uri`, `whatsapp_cloud` — **no Twilio**), `POST /api/v1/agents/:id/evaluate`
- `GET /api/v1/jobs/:id`, `GET /api/v1/jobs/:id/events` (SSE), `POST /api/v1/jobs/:id/resume`, `POST /api/v1/jobs/:id/refund`
- `POST /api/worker/leases/claim`, `POST /api/worker/leases/:id/checkpoint`, `POST /api/worker/leases/:id/fail`, `POST /api/worker/leases/:id/complete`, `POST /api/worker/leases/:id/heartbeat`, `POST /api/worker/heartbeat`
- `GET/POST/PATCH/DELETE /api/root/ai-providers`, `POST /api/root/ai-providers/reorder`, `POST /api/root/ai-providers/:id/test`, `GET/POST /api/root/ai-usage/quotas`
- `GET /api/admin/consents`, `POST /api/admin/consents/:avatarId/{approve,reject}`, `GET /api/admin/jobs`, `POST /api/admin/jobs/:id/refund`, `POST /api/admin/jobs/:id/cancel`, `POST /api/admin/users/:id/revoke-sessions`, `GET/POST /api/admin/releases`, `GET/POST /api/admin/ads`, `GET /api/admin/users`, `GET /api/admin/audit-logs`
- `POST /api/root/heygen/reconcile` (see §3.2)
- `GET /api/billing/plans`, `POST /api/billing/checkout`, `POST /api/webhooks/stripe` (Stage 3)

### 3.1 Specified but not yet implemented — RESOLVED (2026-12-09)

The five endpoints listed here in the Milestone 1.1 audit (2026-12-09) are all implemented and covered by `services/control-api/test/controlApi.test.js`:

- `POST /api/license/token` — standalone license minting; **device-bound**: an access JWT with an arbitrary fingerprint is rejected (`403`); the caller must present a paired device token (`ndt_*`) whose fingerprint matches the device row, or a license JWT renewing its own device. License features derive from the caller's actual plan tier.
- `GET /api/device/handoff` — read-only status + `nexaspeech://app-handoff/callback` URI; never leaks device tokens or license JWTs (`404` for unknown codes).
- `POST /api/v1/video_agent/:id/edit_scene` — per-scene patch (`404 SCENE_NOT_FOUND` for unknown scenes).
- `POST /api/worker/leases/:id/complete` — completes a job only when all scenes are checkpointed (`409 JOB_NOT_COMPLETE` while scenes remain); requires the lease-owning worker (`403` otherwise); the already-completed branch is idempotent and read-only (output key / C2PA unchanged on re-complete).
- `POST /api/admin/jobs/:id/cancel` — admin cancel; completed jobs cannot be refunded via this path (`409 JOB_ALREADY_COMPLETED`).

### 3.2 Client-referenced endpoints with no route — DECISIONS (Phase 2, 2026-12-09)

> All five decisions below are now IMPLEMENTED by the overnight backend
> (2026-12-09); the implementation notes are in §3.3. The table is kept as
> the decision record.

Five endpoints are referenced by Studio / admin-dashboard code or comments
but have no route. Each is decided here as **IMPLEMENT or DROP**; the
contract shapes live in `packages/shared-contract/src/phase2Contracts.ts`
and the backend expert owns the route implementation. Until a route exists
**and** its provider dependency is live, the route MUST answer
`501 NOT_IMPLEMENTED` — never a fabricated success payload, never a DB row
pretending a provider call happened.

| Endpoint | Decision | Contract shape | Blocks on |
|---|---|---|---|
| `POST /api/v1/voices/:id/voice-changer` (STS) | **IMPLEMENT** | `VoiceChangerRequestSchema` / `VoiceChangerResponseSchema` — runs as a render job (`modality: 'voice_clone'`), source must be a `staged` media asset | Real STS provider (ElevenLabs STS or OSS worker pipeline) |
| `POST /api/v1/live-avatar/token` | **IMPLEMENT** | `LiveAvatarTokenRequestSchema` / `LiveAvatarTokenResponseSchema` — LiveKit token + `ws_url` + room | LiveKit credentials. Canonical path is this one (the path Studio already references); the alias `/api/v1/livekit/token` is REJECTED — one token endpoint, not two |
| `POST /api/v1/media/complete-multipart` | **IMPLEMENT (P0, ADR-08)** | `CompleteMultipartRequestSchema` / `CompleteMultipartResponseSchema` — server verifies part ETags via real SigV4 `CompleteMultipartUpload`, then marks the asset `staged` | Real SigV4 presigning + `upload_id` in the presign response (v1 presign has none, so a real complete is currently impossible) |
| `POST /api/v1/voices/design` | **IMPLEMENT** | `VoiceDesignRequestSchema` / `VoiceDesignResponseSchema` — creates a `voices` row with `category: 'designed'` only after a real design provider returns a voice id | ElevenLabs Voice Design key (or OSS equivalent) |
| `GET /api/admin/catalog` | **IMPLEMENT (new endpoint)** | `AdminCatalogResponseSchema` — read-only projection of models/voices/avatars, admin/root realm only | Nothing (no provider key). Fixes P0-10 (admin catalog permanently empty) WITHOUT widening `/api/v1/*` read routes to admin/root tokens |

DROPPED: nothing. All five are implement; none is dropped, because each has
a live client waiting on it and a real provider path. The Studio code that
currently fakes around the missing endpoints (VoiceLab stuffing a design
prompt into a clone `description`; LiveAvatarRoom's MOCK transport;
`r2Multipart.ts` treating a key as staged after PUTs) must be removed when
the routes land — the fake must not survive alongside the real endpoint.

### 3.3 Phase 2 additions (overnight backend, 2026-12-09)

- **Refresh-token flow.** `POST /api/auth/refresh` rotates the opaque refresh token carried in the httpOnly `nx_refresh` cookie (`SameSite=Lax`, `Path=/api/auth`, `Secure` when hardened/HTTPS; also accepted as `refresh_token` in the body). Presenting an already-rotated token returns `401 REUSE_DETECTED` and revokes the whole token family. `POST /api/auth/logout` revokes the presented refresh token; `POST /api/auth/change-password` bumps `token_version` (revoking access JWTs) and clears the refresh cookie. Access tokens stay 15 min (`ACCESS_TOKEN_TTL` is clamped to at most 1 h). `ndt_*` device tokens now expire after 90 days (`expires_at`; pre-migration tokens are treated as 90 days from `created_at`).
- **Queue state machine.** After the last scene checkpoints a job enters `composing` (event `job_composing`), not `completed`; only `completeJob` emits `job_completed`. Jobs whose `attempt_count >= max_attempts` (default 3) move to terminal status `dead` (event `job_dead`) instead of being re-claimed forever. Lease TTL is cost-scaled (`leaseTtlMs(totalUnits)`, 5–60 min); the worker renews it via `POST /api/worker/leases/:id/heartbeat` (call every TTL/3; `403` for a non-owner). SSE `seq` is monotonic per job independent of the 200-event ring buffer (durable `job_events` audit table backs `Last-Event-ID` replay); the stream also ends on `job_cancelled` / `job_partial_failed` and sends `retry: 5000`.
- **Exactly-once refunds.** A scene refunds once only: refundable scenes are `queued` ones, guarded by a status-conditional update in the same transaction as the ledger insert (`failed` scenes were already refunded when they failed). Resume re-holds failed/refunded scenes with a fresh hold, so a later failure legitimately refunds the new hold. `summaryForUser` additionally caps `refunded` at `held`.
- **Worker-output integrity.** Checkpoints accept only server-owned keys under `renders/<jobId>/scene_<idx>.*` (other keys are replaced with the canonical key); worker-supplied `content_hash` is ignored (the enqueue-time hash is authoritative); C2PA manifests must be objects with a 64-hex `asset_sha256` (`400 INVALID_C2PA` otherwise). Claim responses carry real SigV4 presigned PUT/GET URLs (15 min) when R2 is configured; in disabled mode they fall back to the unsigned `${R2_PUBLIC_BASE_URL}` URL (labelled, dev-only).
- **R2 SigV4 (server-only).** `services/s3Client.js` signs with pure `node:crypto` (no AWS SDK); verified against the published AWS `get-vanilla` test vector (signature `5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31`). When `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_ENDPOINT` are unset, media endpoints honestly return `503 R2_NOT_CONFIGURED` instead of stub signatures. **Not verified against live R2.** `POST /api/v1/media/complete-multipart` validates part numbers/ETags and marks the asset `staged` in the `media_assets` registry; `POST /api/v1/media/:assetId/abort` frees R2-side parts. Migrations apply via `src/config/migrations.js` (`schema_migrations` table) in order 001 → 002 → 003 (SQLite + MariaDB; MariaDB DDL runs via `db.executeDDL` because prepared statements reject DDL).
- **TTS stitching.** `synthesizeTts` returns ALL chunks concatenated in order (WAV: PCM concat + one RIFF header; MP3: byte-wise frame concat); `durationMs` is the sum of real chunk durations and `wordTimestamps` are merged with cumulative offsets. The edge adapter scales each chunk's word timestamps onto its capped 12 s waveform, so timestamps never run past the audio (previously they ran to ~136 s for a 2800-char chunk while the WAV was 12 s).
- **API-key scopes + rate limits.** Keys are accepted only on `/v1/*` and `/api/mcp` (`403 API_KEY_NOT_ALLOWED_HERE` elsewhere). `requireScope(...)` gates developer/MCP routes (`models:read`, `tts:synthesize`, `jobs:read`); per-key `rate_limit_rpm` (default 120, sliding 1-minute window, per process) returns `429 API_KEY_RATE_LIMITED`.
- **Metering.** All synthesis is metered through the ledger via `metering.chargeForWork` (hold → execute → settle/refund): TTS 1 unit/10 chars (min 10), dialogue summed per turn, music 2 units/second (min 10), Scribe 5 units/second of audio (min 50), MCP `synthesize_tts` same as `/v1/tts`. The unauthenticated playground is the deliberate exception: capped at 600 chars + 10/hour/IP, documented in code — it cannot hold ledger quota.
- **Scribe (async STT).** Typed text is NOT audio: `simulated_audio_text` returns `400 AUDIO_REQUIRED`. `audio_r2_key` (must start with `uploads/u_<userId>/`) or `audio_base64` (≤ 8 MiB) enqueues an `stt` job (`202`, `stt_status: 'queued'`, transcript `null`, with `sse_url`/`poll_url`). The GPU worker transcribes with Faster-Whisper when installed and fails honestly with `STT_MODEL_UNAVAILABLE` when it is not — no transcript is ever fabricated.
- **LiveKit.** `POST /api/v1/live-avatar/token` mints a real HS256 LiveKit JWT (video grants for one room, 6 h TTL) when `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET` are set; otherwise `503 LIVEKIT_NOT_CONFIGURED` with `mock: true` in error details — no fake token is ever issued.
- **HeyGen dispatch.** One execution path per job is recorded at enqueue (`executor`: `oss_worker` | `heygen_async`). HeyGen dispatch is awaited (not fire-and-forget), carries `job_id` + `callback_id`, stores `provider_job_id`, writes a 0-unit ledger audit marker and emits `heygen_dispatched`; on dispatch failure the job falls back to `executor='oss_worker'`. `POST /api/root/heygen/reconcile` polls HeyGen status and checkpoints/completes/fails accordingly.
- **GPU worker run loop.** `python3 -m app.worker` polls (claim batch 2 → per-scene execute → checkpoint → `/fail` on error → `/complete` at end), with jittered 2–5 s backoff on empty claims, exponential backoff (max 60 s) on API 5xx, SIGTERM/SIGINT graceful drain, `--once` mode for tests, lease heartbeat every TTL/3, worker-registry heartbeat every 30 s, and a heartbeat file (`/tmp/nexaspeech-worker-alive`) for the Docker `HEALTHCHECK`. Modalities without a real execution path (`video_translate`, `voice_clone`) fail honestly with `WORKER_MODALITY_UNSUPPORTED` instead of producing a wrong-modality WAV.
- **Admin catalog 401 fix.** `GET /api/v1/models|voices|avatars` (Studio, `optionalAuth`) accept staff admin/root tokens as a read-only identity instead of `401`. Note the boundary: admin/root tokens are NOT developer credentials — `GET /v1/models` with a staff token correctly returns `401`.
- **E2E seed dev admins.** `SEED_DEV_ADMINS=1` with `DEV_ROOT_PASSWORD`/`DEV_ADMIN_PASSWORD` seeds `root@nexaspeech.local` / `admin@nexaspeech.local` (dev-only, never in production paths; test defaults are the documented `NexaRoot!2026` / `NexaAdmin!2026`).
- **Revocation.** `POST /api/admin/users/:id/revoke-sessions` bumps `token_version` and revokes refresh families + device tokens for the user.

### 3.4 Routes that exist but are unlisted in §3 (verified 2026-12-09)

§3 above is the contract's endpoint list; the following 18 routes exist in
`services/control-api/src/routes/*` but were never listed in it. They are
real routes, not drift to fix by deletion — §3 is corrected by listing them
here. (The overnight code review said "~16"; the exact count is 18.)

| Route | Mounted as | Realm / notes |
|---|---|---|
| `POST /api/auth/admin-login` | `/api/auth` | Staff admin login (separate from customer login) |
| `GET /api/auth/api-keys` | `/api/auth` | List the caller's developer keys |
| `POST /api/auth/api-keys` | `/api/auth` | Mint an `nxs_live_*` key (scopes stored, NOT enforced — P0-08) |
| `DELETE /api/auth/api-keys/:id` | `/api/auth` | Revoke a key |
| `POST /api/v1/playground/tts` | `/api/v1` | Zero-signup playground TTS — currently UNMETERED (F11) |
| `GET /api/v1/voices` | `/api/v1` | Voice list — leaks raw `sample_r2_key` for public voices (P1-31, intent unconfirmed) |
| `GET /api/v1/agents/workflows` | `/api/v1` | List agent workflows |
| `GET /api/admin/overview` | `/api/admin` | Admin dashboard counts |
| `GET /api/root/ai-usage` | `/api/root` | Usage overview (root) |
| `POST /api/root/ai-usage/grant` | `/api/root` | Grant units (root) |
| `POST /api/root/admins` | `/api/root` | Create a staff admin (root) |
| `GET /api/root/security` | `/api/root` | Security view: IP rules + staff admins |
| `POST /api/root/ip-allowlist` | `/api/root` | Add an IP allowlist rule (root) |
| `GET /api/releases/feed` | `/api` | Public release feed (also never called by public-web — P1-08) |
| `POST /api/mcp` | `/api/mcp` | MCP JSON-RPC 2.0 — only `list_models` + `synthesize_tts` exist; public-web lists 4 more tools that do not exist |
| `GET /v1/models` | `/v1` | Developer API model list |
| `POST /v1/tts` | `/v1` | Developer API TTS (same unmetered `synthesizeTts` as Studio — F11) |
| `GET /v1/jobs/:id` | `/v1` | Developer API job read |

### 3.5 Sessions: what the contract promises vs what exists (ADR-07) — UPDATED 2026-12-09 (overnight backend)

- The access token is 15 minutes, returned in JSON only. The refresh-token
  flow now EXISTS: `POST /api/auth/refresh` rotates the opaque refresh token
  carried in the httpOnly `nx_refresh` cookie; presenting an already-rotated
  token returns `401 REUSE_DETECTED` and revokes the whole token family.
  `POST /api/auth/logout` revokes the presented refresh token;
  `POST /api/auth/change-password` bumps `token_version` (revoking access
  JWTs) and clears the refresh cookie. The access-token TTL is clamped to at
  most 1 h (`config/env.js`).
- `User.revokeSessions` (bumps `token_version`) now HAS callers:
  `POST /api/admin/users/:id/revoke-sessions` and the change-password route.
- The `ndt_*` device token now expires after 90 days
  (`device_tokens.expires_at`; pre-migration tokens are treated as 90 days
  from `created_at`).
- Contract shapes: `RefreshTokenRowSchema`,
  `RefreshTokenRequestSchema` / `RefreshTokenResponseSchema`,
  `LogoutRequestSchema`, `RevokeSessionsResponseSchema`,
  `SseTokenRequestSchema` / `SseTokenResponseSchema` in
  `packages/shared-contract/src/phase2Contracts.ts`.
