# NexaSpeech Security Review — `feat/security-audit` (against `ecf1377`)

Auditor: Cybersecurity Expert (parallel branch). Scope: auth/crypto/validation
across `services/control-api`, `packages/shared-contract`, `apps/desktop-tauri`
license guard, `workers/gpu-media-worker` HMAC. Other areas read-only.

## Verdict on the `ecf1377` foundation

**Conditional sign-off: NO as shipped at `ecf1377` — YES after the fixes on this
branch, with the open items below.** The foundation's crypto design is sound
(Ed25519 license JWTs, AES-256-GCM provider keys, HMAC worker auth, realm
separation), but `ecf1377` shipped three cross-user isolation holes, a
fail-open consent gate, known default root credentials, and an unverified
Stripe webhook. All five are fixed on this branch with regression tests.

## Fixed on this branch

### Critical

| # | Finding | File(s) | Fix |
|---|---|---|---|
| C1 | **Seeded default root/admin accounts with hardcoded, publicly-known passwords** (`NexaRoot!2026` / `NexaAdmin!2026`) on every non-hardened boot — any network-reachable dev/staging deploy shipped a known root login. Also bcrypt cost 8. | `services/control-api/src/config/schema.js` | Seeding now requires `NODE_ENV=test` or explicit `SEED_DEV_ADMINS=1`; passwords overridable via `DEV_ROOT_PASSWORD`/`DEV_ADMIN_PASSWORD` (≥12 chars enforced outside test mode); bcrypt cost 10. **Action required:** any deployment that ever booted `ecf1377` must rotate/delete these accounts. |
| C2 | **Consent gate fail-open**: `text_draft.generate` skipped the 422 gate when the avatar row did not exist, so any invented `avatar_id` rendered without consent. | `services/control-api/src/routes/studioV1.js` | Unknown `avatar_id` now fails closed with `404 AVATAR_NOT_FOUND`. Only seeded `kind === 'stock'` avatars are exempt. |
| C3 | **Idempotency keys were global, not per-user**: replaying another user's `Idempotency-Key` returned their job. | `services/control-api/src/models/RenderJobQueue.js` | Lookup scoped to `user_id`. **Schema fix too:** the DB itself enforced a global `UNIQUE(idempotency_key)` (a second user's legitimate reuse 500'd) — replaced with composite `UNIQUE(user_id, idempotency_key)` in `001_initial_mariadb118.sql` + SQLite DDL, with `002_user_scoped_idempotency.sql` for already-provisioned DBs. |

### High

| # | Finding | File(s) | Fix |
|---|---|---|---|
| H1 | **Content-addressed scene cache was cross-user**: an identical scene hash handed another user's completed `r2_key` to the requester (media leak + quota bypass). | `services/control-api/src/models/RenderJobQueue.js` | Cache lookup joins `render_jobs` and filters `user_id`. |
| H2 | **Worker lease had no ownership check**: any HMAC-authenticated worker could checkpoint/fail any other worker's job and poison its `r2_key`/`c2pa_manifest`. | `services/control-api/src/models/RenderJobQueue.js`, `src/routes/workerLeases.js` | `checkpointScene`/`failFromScene` enforce `job.worker_id === req.workerId` (403 otherwise). Existing test updated to claim the lease first (the real protocol). |
| H3 | **Stripe webhook accepted unsigned events**: any POST with a fresh `id` was recorded as genuine; once fulfillment lands, forged events could grant credits/plans. | `services/control-api/src/routes/developerAndBilling.js`, `src/app.js` | Manual `Stripe-Signature` HMAC-SHA256 verification over the raw body (`t,v1`, 300s tolerance, constant-time compare). Raw body captured for `/api/billing`. No Stripe SDK dependency added. |

### Medium

| # | Finding | File(s) | Fix |
|---|---|---|---|
| M1 | **No per-endpoint brute-force limits**: global 300/min allowed ~18k login attempts/hour/IP; `/device/approve` user-code guessing unthrottled. | `src/middleware/rateLimits.js` (new), `src/routes/auth.js`, `src/routes/deviceAndLicense.js` | Login/admin-login 10/15min, register 5/hr, device-code 10/15min, approve 10/15min, poll 300/15min. Disabled in `test` env like the global limiter. |
| M2 | **Bearer tokens accepted via `?token=` on every route** — credentials in URLs leak to access logs, history, Referer. | `src/middleware/auth.js`, `src/routes/studioV1.js` | Query tokens now honored only on the SSE stream (`allowQueryToken`), where `EventSource` cannot set headers. |
| M3 | **`secretBox` silently derived the provider-key encryption key from `JWT_ADMIN_SECRET`** when no dedicated key was set — one leaked admin secret would decrypt all provider keys. | `src/utils/secretBox.js` | Hardened deployments now throw instead of falling back (env.js already refuses to boot hardened without `SECRET_BOX_KEY`; this is the second line of defence). |
| M4 | **Admin could approve a consent that was never submitted**, voiding the consent gate. | `src/routes/adminAndRoot.js` | Approve requires an existing `consent_verifications` row in `pending_review` (422 `CONSENT_NOT_SUBMITTED`, 409 if already reviewed). |
| M5 | **MCP `synthesize_tts` bypassed Zod validation** (unbounded text/settings straight into the router). | `src/routes/developerAndBilling.js` | Validated via `TtsSynthesisRequestSchema` (400 / JSON-RPC -32602 on failure). |
| M6 | **Access-token TTL default was `1h`, contract says `15m`**. | `src/config/env.js` | Default aligned to `15m`. See open item O2: no refresh-cookie flow exists yet, so sessions now expire after 15m until refresh lands. |
| M7 | **Avatar list leaked other users' `expected_consent_phrase` and `training_media_r2_key`** for public twins (phrase + private training-media pointer). | `src/routes/studioV1.js` | Both fields projected out unless the requester owns the twin. |
| M8 | **Upload-URL signatures reused the raw `WORKER_HMAC_SECRET`** (key reuse across purposes). | `src/routes/studioV1.js` | HKDF domain-separated key (`nexaspeech-upload-signing-v1`). Still a stub — see O4. |
| M9 | **`AiProvider.update` did not validate `modality`/`driver`** (create did). | `src/models/AiProvider.js` | Same allowlist validation as create (400 on invalid). |

### Low

| # | Finding | File(s) | Fix |
|---|---|---|---|
| L1 | `UsageLedger.listEntries` accepted an unbounded caller-controlled `LIMIT`. | `src/models/UsageLedger.js` | Clamped to 1–500. |
| L2 | SSE event history (`jobEventHistory`) grew unboundedly per process. | `src/models/RenderJobQueue.js` | Capped at 500 job histories (FIFO eviction). |
| L3 | `/jobs/:id` ownership bypass applied to *any* non-`'user'` role value. | `src/routes/studioV1.js` | Bypass now only for explicit `admin`/`root` roles. |

## Verified sound (no change needed)

- **Ed25519 license JWTs**: `alg == EdDSA` enforced, `iss == nexaspeech-control`, `product == nexaspeech`, 15m TTL, 64-byte signature check, 60s clock tolerance server-side; Tauri `license_guard.rs` verifies offline against the shipped key with a dev-key fallback only in `debug_assertions`/test builds. Shipped `packaging/license-public-key.txt` (`4a7c91…`) differs from the public dev key (`8e486e…`); the dev seed `[0x4e; 32]` is public knowledge but only verifies in debug builds. Server warns at boot if a local env holds the shipped production key.
- **Realm separation**: separate `JWT_SECRET` / `JWT_ADMIN_SECRET` / `JWT_ROOT_SECRET`, distinctness enforced in hardened boot; admin tokens return 403 on `/api/root/*` (covered by existing test); `typ` claim checked on verify; `token_version` revocation checked.
- **Provider keys**: AES-256-GCM + HKDF-SHA256, random 12-byte IV, 16-byte tag, `••••last4` hints only; plaintext never appears in API responses (existing test asserts this); decrypted keys cached in-process only for the 10s hot-swap TTL.
- **Worker HMAC**: canonical string over worker id / timestamp / method / path / body-SHA256, 300s skew cap, `timingSafeEqual`; Python worker signs identically.
- **DB layer**: all queries parameterized (mysql2 + node:sqlite prepared statements); `FOR UPDATE SKIP LOCKED` lease claims; `connectionLimit ≤ 8`; no SQL interpolation except a fixed-string `SET` clause in `AiProvider.update`.
- **Zod validation**: `TextDraftV4Schema` rejects `blob:` URLs and enforces the <48 KiB beacon cap; polymorphic voice settings are `.strict()` per model family; dialogue/flow/agent schemas bound sizes (100k-char TTS cap, 200 turns, 500 batch rows).
- **Scribe PII redaction**: raw matched emails/phones/SSNs are counted, not returned.
- **No secrets committed**: grep of history and tree for key/token patterns found none; `.env*` gitignored. `generateLicenseKeypair.js` prints the private key to stdout only (operator responsibility — do not log it).
- **Hyperframes SVG**: user-controlled words/titles pass through `escapeXml` before `dangerouslySetInnerHTML`; sandboxed-iframe mode available.
- **No Twilio anywhere** (existing test scans for it).

## Open items — NOT fixed on this branch (need decisions / other experts)

| # | Severity | Item | Owner / decision needed |
|---|---|---|---|
| O1 | **High (design)** | **Consent verification is self-attested.** `/avatars/:id/consent` accepts a client-supplied `spoken_transcript` and `face_match_score` (default 0.94); no server-side STT or face-match runs on the consent video. The only real control is the admin's manual review. Recommend: server-side transcript verification against the video (STT) and a face-match score computed server-side before `pending_review`, and require the reviewer to actually view the video. | User / Studio + Control-API decision |
| O2 | **Medium** | **No refresh-token flow.** Contract promises `15m (+ refresh cookie)` but only access tokens exist; with M6, users re-login every 15m. Implement rotating refresh tokens (httpOnly, `SameSite=Lax`, SHA-256 hashed at rest, reuse detection) before relying on the 15m TTL. | User decision |
| O3 | **Medium** | **Auth tokens stored in `localStorage`** (`studio`, `admin-dashboard`, `public-web`) — any XSS exfiltrates customer *and* admin/root tokens. Recommend httpOnly-cookie sessions for the dashboard apps at minimum. | Frontend experts |
| O4 | **High (pre-production)** | **R2 presigning is a stub.** `/media/presign-multipart` fabricates URLs against `R2_PUBLIC_BASE_URL` with a signature nothing validates, and lease claims hand workers unsigned `presigned_put_url`s. Must be replaced with real R2/S3 presigned URLs (short TTL, per-object key, content-type/size constraints) before any production media flow. | User / Control-API decision |
| O5 | **Medium** | **Turnstile is configured (`TURNSTILE_SECRET_KEY`) but never enforced** on register/login/device-code. Wire it up (or remove the config) before public signup. | User decision |
| O6 | **Medium** | **No email verification**: `User.create` sets `email_verified = 1` at registration. Add a verification flow before password-reset / sensitive actions depend on the email. | User decision |
| O7 | **Low** | `live-avatar.js` embed interpolates `data-agent-id` into `innerHTML`; an embedder-controlled value could inject markup on the host page. Use `textContent` instead. | Studio expert |
| O8 | **Low** | `bridgeFetch` plain-`fetch` fallback has no timeout; upstream hangs can hold connections. Add an `AbortSignal.timeout` (e.g. 30s). | Control-API follow-up |
| O9 | **Low** | Agent `webhook`/`mcp` tools store arbitrary user-supplied URLs; when tool execution lands, SSRF controls (allowlist, no private-IP targets, timeouts) are required. | Agents expert |
| O10 | **Low** | `GET /api/v1/voices` returns `sample_r2_key` for public voices (cloned-voice sample pointers). Confirm intended; project out if samples are private. | User decision |
| O11 | **Info** | E2E spec (`e2e/nexaspeech.spec.ts`) logs in with the seeded dev passwords — it now requires `SEED_DEV_ADMINS=1` (and `DEV_*_PASSWORD` overrides in shared environments). | E2E owner |
| O12 | **Low** | No migration runner exists: `package.json` references `src/scripts/migrate.js`, which is not in the repo, so `002_user_scoped_idempotency.sql` must be applied manually on existing MariaDB installs. | Control-API follow-up |

## Tests

- Added `Security audit regressions` test to `services/control-api/test/controlApi.test.js`
  covering C2, C3, H1, H2, M4, M7, query-token scoping, Stripe HMAC accept/reject
  + dedup, and the ledger limit clamp. Existing consent test updated to claim
  the lease before checkpointing (the real worker protocol).
- `corepack pnpm --filter @nexaspeech/control-api test` (pnpm 9.15.9; corepack
  not present in this VM, installed pnpm via npm): **6/7 pass**. The single
  failure is pre-existing and environmental — the RFC 8628 test shells out to
  `cargo build` and this VM has no Rust toolchain (`spawnSync cargo ENOENT`);
  the pairing/poll assertions in that test pass before the cargo step.
- `pnpm --filter @nexaspeech/shared-contract test`: **9/9 pass**.
- Not run: `cargo test` (no Rust toolchain in this VM; no Rust changes made),
  Python worker tests (no Python changes; HMAC code untouched).
- **Repo defect fixed in passing:** `pnpm-lock.yaml` at `ecf1377` was two
  concatenated lockfile documents (a pnpm self-management doc + the real
  workspace doc), so `pnpm install --frozen-lockfile` refused it outright
  (`ERR_PNPM_BROKEN_LOCKFILE`). Regenerated it with `pnpm install`
  (lockfileVersion stays 9.0; only drift is helmet 8.3.0 → 8.3.1). Installs now
  work; this unblocks every expert's test runs.

---

# NexaSpeech Security Review — Round 2 (Phase 2, `feat/overnight-security`, against `30c6fa6`)

Auditor: Cybersecurity Expert (Phase 2 security worktree). Scope: auth/crypto/
validation/rate-limiting across `services/control-api` and the license guard in
`apps/desktop-tauri` (untouched — no changes needed there), plus the worker HMAC
client in `workers/gpu-media-worker`. The backend expert owns endpoints; this
branch hardens them and does not delete any. Other areas read-only.

## Verdict: NO sign-off for production — P0s closed on this branch, P2 residuals remain

Every Critical from the round-2 audit (`hidden_files/overnight/security-exploration.md`,
N-01…N-05) is fixed on this branch with attack-regression tests, and the
round-1 fixes were re-verified still holding (see §3). What still blocks a
production sign-off is **not code on this branch** — it is the P2 residuals
that need real-world provisioning: email verification + Turnstile (Sybil),
server-side consent verification (STT/face-match), real R2 SigV4 presigning,
a C2PA signing certificate, a live MariaDB verification run, and the secret
rotation for any host that ever booted the old dev secrets. Until those land,
the honest posture is: **safe for local/dev and for a closed staging deploy
with real secrets configured; not for public signup or paying users.**

## 1. Fixed on this branch

### Critical

| # | Finding | File(s) | Fix |
|---|---|---|---|
| N-01 | **Non-hardened deploys ran on public, in-repo dev secrets** (forgeable admin/root JWTs, mintable Ed25519 licences, `ADMIN_ALLOWED_IPS=['*']`) because hardened mode was derived from `FRONTEND_URL`. | `src/config/deployment.js`, `src/config/env.js`, `src/config/licenseKeys.js`, `src/config/schema.js`, `deploy/hostinger/run-api.sh` | Hardened is now explicit only (`NODE_ENV=production` or `HARDENED=1`); `FRONTEND_URL` is informational. **Zero literal secrets in production `src/`** — the `dev_nexaspeech_*` fallbacks and the seeded-password literals are deleted (a test scans `src/` for them). The single exception is `src/scripts/e2eServer.js`, a local-only Playwright harness (never deployed) that sets the same test-fixture passwords the E2E spec logs in with — the test explicitly documents that carve-out and still scans the file for the `dev_nexaspeech_` prefix. Non-hardened boots generate **ephemeral random secrets per process** and log a loud warning per secret; hardened boots refuse without env secrets. The deterministic Ed25519 seed (`[0x4e; 32]`) now exists ONLY under `NODE_ENV=test` (so the Rust cross-verification test keeps working); every other non-hardened boot gets an ephemeral keypair and warns. `run-api.sh` now exports `NODE_ENV=production` instead of unsetting it. **Action required:** any host that ever booted the old defaults must rotate `JWT_SECRET` / `JWT_ADMIN_SECRET` / `JWT_ROOT_SECRET` / `WORKER_HMAC_SECRET` / `LICENSE_JWT_PRIVATE_KEY` and delete/rotate the seeded root/admin accounts — the old values were public. |
| N-02 | **Infinite credit mint via repeated refunds** (reproduced in round-2 audit: refund → refund → refund restored the balance past the hold; refund → resume → refund looped forever). | `src/models/RenderJobQueue.js`, `src/models/UsageLedger.js` | Exactly-once refunds, three layers: (1) `failFromScene`/`cancelJob` refund only scenes in `queued`/`leased`/`running` and skip `failed`/`refunded` scenes; (2) `refundSceneInTx` dedupes on an existing refund row for `(job_id, scene_idx)` in the same transaction; (3) `refunded_at` per-scene marker (new column, migration 003) as the audit trail. `resumeJob` now refuses anything but `failed`/`partial_failed` (409 `JOB_NOT_RESUMABLE`) so cancel is terminal, and `failFromScene` refuses terminal jobs (409 `JOB_NOT_ACTIVE`). Repeat refund returns `refundedUnits: 0`; the ledger total is exactly one refund. |
| N-03 + N-04 | **Any HMAC worker could overwrite any completed job's output + C2PA** (reproduced); checkpoint replays also swapped output; worker-supplied `r2_key`/`content_hash` trusted blindly. | `src/models/RenderJobQueue.js`, `src/routes/workerLeases.js` | `completeJob` now takes `workerId` and requires `job.worker_id === workerId` (403 otherwise); the already-completed branch is read-only except for the **one** legitimate compositor flow — the leasing worker may record its final output exactly once, only while the stored output is still a per-scene key. `checkpointScene` rejects replays on completed scenes (409 `SCENE_ALREADY_COMPLETED`), rejects jobs in terminal states (409 `JOB_NOT_ACTIVE`), and enforces the server-owned output namespace: keys must live under `renders/<jobId>/` (400 otherwise), empty keys are replaced with the server-derived `renders/<jobId>/scene_<idx>.mp4`, and the worker-supplied `content_hash` is ignored (the stored server-computed hash stands). Worker C2PA manifests are shape-validated and re-labelled unsigned when they claim a signature they do not carry. |
| N-05 | **Consent gate checked approval, not ownership** — render anyone's approved twin; no consent gate at all on voice cloning / TTS / flows / video-translate. | `src/utils/consent.js` (new), `src/routes/studioV1.js` | New ownership module (`assertAvatarUsable` / `assertVoiceUsable` / `assertOwnR2Key`) enforced on every render path: `text_draft.generate` (twin + speaker voice), `tts/synthesize`, `tts/dialogue` (per turn), `voices/clone` (sample must be under the caller's `uploads/u_<id>/` prefix), `voices/:id/remix` (source voice must exist as public/stock or belong to the caller), `flows/execute` (node `config.avatar_id`/`voice_id`), `agents/workflows` (node `avatar_id`/`voice_id`), `video_translate/create` (source key must be caller-owned). Stock twins / built-in stock voices (no DB row, e.g. `voice_aria_v4`) remain usable by anyone. Cross-user render now fails 403 `CONSENT_NOT_OWNER` / `VOICE_NOT_OWNER` / `R2_KEY_NOT_OWNED`. |
| N-07 | **Admin IP allowlist ineffective behind LiteSpeed** (loopback always allowed; `trust proxy` off by default). | `src/middleware/adminAuth.js` | Loopback carve-out REMOVED — loopback is just another address and must be listed explicitly. CIDR ranges now match (IPv4, incl. `::ffff:`-mapped). The DB rule list is cached 30 s instead of queried per request. Denials log `req.ip` + `X-Forwarded-For` for proxy-misconfiguration diagnosis. `isRootUser` no longer treats every `role:'root'` row as creator when `ROOT_ADMIN_EMAIL` is unset (hardened boot refuses without it). Empty allowlist = open only in non-hardened boots; hardened boots refuse without `ADMIN_ALLOWED_IPS`. |
| N-12 | **Worker HMAC replayable for 300 s; single shared secret; self-asserted worker ids.** | `src/middleware/workerHmac.js`, `workers/gpu-media-worker/app/worker.py` | Per-request `X-Nexa-Worker-Nonce` (16–128 url-safe chars) is now required and part of the signed canonical string; the server keeps a bounded (10k) in-process replay cache keyed on `(workerId, nonce)` for the 300 s window — a replay is 401 `WORKER_REPLAYED`, including same-nonce/different-body. Per-worker secrets via `WORKER_HMAC_SECRETS` JSON env map (a listed worker must sign with its own secret; unlisted workers fall back to the shared secret). The Python worker generates a fresh `uuid4` nonce per request. |
| N-11 | **No session revocation; `revokeSessions()` dead code; `ndt_*` tokens never expired; `last_seen_at` never updated.** | `src/routes/auth.js`, `src/routes/adminAndRoot.js`, `src/models/DeviceAuth.js`, `src/models/User.js`, `src/utils/jwt.js`, `src/middleware/auth.js` | `POST /auth/logout` (bumps `token_version`), `POST /auth/change-password` (verifies current password, rotates hash, revokes sessions AND all device tokens), `POST /admin/users/:id/revoke-sessions` (admin-forced, audited). Licence JWTs now carry the `tv` claim and the API rejects licences whose `tv` no longer matches (pre-change licences without `tv` are honoured only until their 15 m expiry). Device tokens expire 90 days after issue (`expires_at`, migration 003; legacy NULL rows are treated as expired) and `last_seen_at` is touched on every authenticated use. `DeviceAuth.approveByUserCode` now checks `affectedRows` (lost race returns 404, N-34). |
| N-09 | **API-key scopes and per-key rate limits stored but never enforced — every `nxs_*` key was god-mode.** | `src/middleware/auth.js`, `src/middleware/apiKeyScopes.js` (new), `src/routes/developerAndBilling.js`, `src/routes/auth.js`, `src/routes/deviceAndLicense.js` | Default-deny: API keys are accepted ONLY on `/v1/*` and `/api/mcp` (routers opt in via `req.allowApiKeyAuth`); everywhere else a key gets 403 `API_KEY_NOT_ALLOWED`. On the developer surface each route declares its scope (`models:read`, `tts:synthesize`, `jobs:read`, `*`) via `requireApiKeyScope` (403 `SCOPE_FORBIDDEN` otherwise; MCP tools map to the same scopes). Per-key `rate_limit_rpm` is enforced with an in-memory windowed counter (429 `RATE_LIMITED`). Keys cannot mint/manage/revoke other keys, mint licences, or touch device pairing — those need a user session. Key creation validates scopes against the canonical set (400 on invented scopes). |
| N-10 | **Sybil farming: no email verification + 250k free grant per account.** | `src/models/User.js`, `src/models/UsageLedger.js` | Starter grant cut 250,000 → **25,000 units**, and the quota ceiling is now honestly the granted amount — the old `Math.max(500000, granted)` floor in `holdUnitsInTx`/`summaryForUser` let a 25k-grant account hold up to 500k units before the ceiling bit. Registration stays rate-limited at 5/hr/IP. **Residual (honest, not fixed):** there is still no email verification and no Turnstile, so account farming is still possible — the smaller grant only raises the cost 10×. No fake verification flow was built; see residuals. |
| N-06 | **Admin reject bypassed the consent state machine** (round-1 M4 half-fix). | `src/routes/adminAndRoot.js` | Reject now mirrors approve: requires an existing `pending_review` verification (422 `CONSENT_NOT_SUBMITTED`), 409 if already reviewed, 404 if the avatar is missing. An admin can no longer silently un-approve an approved twin. |
| N-13 | **Consent verification fully self-attested** (client-supplied transcript + face score defaulting to 0.94). | `src/routes/studioV1.js` | `face_match_score` is now REQUIRED, must be a number in [0, 1], and must clear a 0.7 floor (422 `CONSENT_FACE_MATCH_LOW`); the 0.94 default is gone. `consent_video_r2_key` must be the caller's own upload (default `uploads/u_<id>/consents/<avatar>.mp4`). Responses label the verification `self_attested_unverified` so no consumer mistakes it for proof. Server-side STT/face-match remains P2 (see residuals). |
| N-19 | **`GET /api/v1/voices` leaked `sample_r2_key`; `GET /api/v1/avatars` leaked owner ids.** | `src/routes/studioV1.js` | `sample_r2_key` is projected out for non-owners (same rule as avatar twins, round-1 M7); avatar rows no longer expose `user_id` to non-owners — callers use the new `is_mine` boolean. |
| N-20 | **No rate limit on sensitive low-auth surfaces.** | `src/middleware/rateLimits.js`, routes | New limiters: handoff 60/15min, licence mint/heartbeat 30/15min, API-key creation 10/hr, presign/ephemeral-ref 60/15min, worker claim 600/15min, admin/root 120/15min (all disabled in test env, same convention as the existing limiters). |
| N-21 | **Login timing oracle (no dummy compare on not-found path).** | `src/routes/auth.js` | Login and admin-login now run a dummy `bcrypt.compare` against a constant hash when the user does not exist, equalising response time. (Register `409 EMAIL_TAKEN` still enumerates emails — fixing that honestly needs the email-verification flow; residual.) |
| N-38 | **`ACCESS_TOKEN_TTL` had no max clamp (`365d` silently accepted).** | `src/config/env.js` | TTL is parsed and clamped to at most 1 h (warning logged); unparseable values fall back to 15 m. |

### Also fixed while in the area

| # | Finding | Fix |
|---|---|---|
| P0-09 (code review) | **No migration runner for 002** — pre-001 MariaDB installs kept the global `UNIQUE(idempotency_key)`. | `src/config/schema.js` now runs pending migrations from `src/migrations/` with a `schema_migrations` tracking table on MariaDB boot: 002 applied only if the composite key is absent (fresh installs already have it from 001), 003 applied idempotently (`IF NOT EXISTS`). The old statement splitter also dropped the first statement of any file starting with a comment block (001's `SET NAMES`/`SET SESSION` were silently lost) — comment lines are now stripped per chunk instead. |
| N-23 | **`resumeJob` resurrected cancelled jobs; non-owner resume returned 500.** | Resume only from `failed`/`partial_failed` (409 `JOB_NOT_RESUMABLE`); `FORBIDDEN` now carries status 403. |
| N-02 (ledger) | **`summaryForUser`/`holdUnitsInTx` 500k floor** (see N-10 above). | Ceiling = granted (or the quota row's hard limit). |
| P0-12a (code review) | **E2E server never seeded dev admins**, so the spec's admin login could never succeed. | `src/scripts/e2eServer.js` now sets `NODE_ENV=test`, `SEED_DEV_ADMINS=1`, and the test-fixture `DEV_*_PASSWORD` values. |
| P1-29 / N-34 | **Device approve race ignored `affectedRows`.** | Fixed in `DeviceAuth.approveByUserCode` (see N-11 row). |
| P1-25 | **`isRootUser` fallback + no CIDR parsing.** | Fixed in `adminAuth.js` (see N-07 row). |

### C2PA honesty (task item 7)

- New `src/utils/c2pa.js`: `buildUnsignedManifest()` / `signManifest()` / `stampWorkerManifest()`. Every manifest emitted without a signing certificate is labelled `signed: false`, `signature_status: 'unsigned'`, `alg: null`, `signature: null` — the TTS adapter (`edgeTtsFreeAdapter.js`) and the GPU worker (`build_c2pa_manifest`) both use it, and the old `"alg": "Ed25519"` claim on an unsigned hash is gone everywhere in the control plane and worker.
- The real signing structure is implemented and **cert-gated**: set `C2PA_SIGNING_KEY` (Ed25519 private key PEM) and optionally `C2PA_SIGNING_CERT_PEM` and `signManifest()` returns a manifest with a real detached Ed25519 signature over the canonical claim JSON (keys sorted, `signature` excluded) — verifiable from the stored manifest alone, no code changes needed when the certificate arrives. **Provisioning step:** generate the key with `openssl genpkey -algorithm ed25519`, store the PEM in the deployment secret store (never in the repo), set `C2PA_SIGNING_KEY`, and — when a certificate exists — `C2PA_SIGNING_CERT_PEM`. Until then every manifest is honestly unsigned.

## 2. Tests

- **New `services/control-api/test/securityRound2.test.js` — 13/13 pass.** Each test is an attack reproduction: refund loop (repeat user/admin/worker refund + cancel + resume), cross-user twin render + private-voice TTS/remix + foreign R2 keys + foreign agent binding, consent evidence floor, admin reject guard, worker output hijack (foreign complete/checkpoint, replayed checkpoint, foreign-namespace keys, claimed-signed manifest re-labelling), HMAC replay (identical request, same-nonce/different-body, missing nonce, per-worker secret), god-mode API key (narrow scopes, key management / licence mint / studio use rejected, `*` key still works, invented scopes rejected at creation), session revocation (logout, password change incl. licence death, admin revoke), device-token expiry + `last_seen_at`, hardened-mode secret-freedom (source scan for literals, ephemeral dev secrets differ per boot, TTL clamp), C2PA unsigned labelling + real-signature verification with a generated key, forged webhook + voices projection, grant cap (25,000 + hold above grant refused).
- **Existing `services/control-api/test/controlApi.test.js` — 7/8 pass.** The one failure is pre-existing and environmental: the RFC 8628 test shells out to `cargo build` and this VM has no Rust toolchain (`spawnSync cargo ENOENT`) — the same failure round 1 reported. Its pairing/poll assertions pass before the cargo step. No Rust changes were made on this branch.
- **Combined control-api suite — 20/21 pass** (same single cargo failure).
- **`packages/shared-contract` — 15/15 pass.**
- **Worker Python tests — 5/5 pass** (`PYTHONPATH=~/.local/lib/python3.12/site-packages python3 -m pytest tests/ -q`; pytest was installed into the user site for this run — the mock HMAC handler was updated to pass the nonce through, and the C2PA manifest test now asserts the unsigned labelling).
- Not run: `cargo test` (no Rust toolchain in this VM; no Rust changes made), E2E Playwright (needs built apps + browser), live MariaDB (see residuals).

## 3. Re-verification of round-1 fixes (after this branch's changes)

| # | Round-1 claim | Re-verdict |
|---|---|---|
| C1 | Seeded passwords opt-in only | **HOLDS, strengthened** — literals deleted from `src/` entirely; seeding requires `DEV_*_PASSWORD` env (≥12 chars) or is skipped with a warning. Test fixtures live only in test harnesses. |
| C2 | Consent gate fail-closed on unknown avatar | **HOLDS, strengthened** — unknown avatar 404s; ownership is now enforced too (N-05). |
| C3 | Per-user idempotency | **HOLDS** — existing test still passes; migration runner now actually applies 002 on old MariaDB installs. |
| H1 | Per-user scene cache | **HOLDS** — unchanged code, existing test passes. |
| H2 | Lease ownership on checkpoint/fail | **HOLDS, completed** — `completeJob` now enforces it too (was the known gap). |
| H3 | Stripe webhook HMAC | **HOLDS** — forged-webhook test re-run in the round-2 suite. |
| M1 | Per-endpoint rate limiters | **HOLDS, extended** — six new limiters (N-20). |
| M2 | Query tokens SSE-only | **HOLDS** — unchanged, existing test passes. |
| M3 | secretBox no silent admin-secret fallback (hardened) | **HOLDS** — hardened throw intact; in dev the fallback now derives from an ephemeral random secret, not a public one. |
| M4 | Admin approve requires submitted consent | **HOLDS, completed** — reject now mirrors approve (N-06). |
| M5 | MCP TTS validation | **HOLDS** — unchanged, existing test passes. |
| M6 | Access TTL 15m | **HOLDS, strengthened** — 1 h max clamp added. |
| M7 | Avatar list projection | **HOLDS, extended** — voices projected too; owner ids hidden (N-19). |
| M8 | Upload-signature key separation | **HOLDS** — unchanged (still a stub; see O4). |
| M9 | AiProvider.update validation | **HOLDS** — unchanged. |
| L1 | Ledger LIMIT clamp | **HOLDS** — unchanged, existing test passes. |
| L2 | SSE history cap | **HOLDS** — unchanged. |
| L3 | Jobs role bypass | **HOLDS** — unchanged. |

## 4. Residuals — still need keys / certs / MariaDB / P2 builds

| # | Residual | What is needed |
|---|---|---|
| R1 | **Secret rotation for old boots.** Any host that ever booted with the public dev secrets (JWT secrets, worker HMAC secret, deterministic Ed25519 seed, seeded root/admin passwords) must rotate them and delete/rotate the seeded accounts. This branch cannot rotate them — it only stops minting new exposure. | Operator action: set real `JWT_SECRET` / `JWT_ADMIN_SECRET` / `JWT_ROOT_SECRET` / `WORKER_HMAC_SECRET` / `SECRET_BOX_KEY` / `LICENSE_JWT_PRIVATE_KEY` (Ed25519 PEM) + `ADMIN_ALLOWED_IPS` + `ROOT_ADMIN_EMAIL` + `MYSQL_PASS`, delete the seeded `root@nexaspeech.local` / `admin@nexaspeech.local` accounts (or reset their passwords), and redeploy. |
| R2 | **No email verification / Turnstile (Sybil).** Grant is 25k and registration is 5/hr/IP, but farming is still possible. Register still returns `409 EMAIL_TAKEN` (enumeration). | Build the verification flow (O6) + Turnstile enforcement (O5) before public signup. Do not fake it. |
| R3 | **Consent verification is still self-attested (O1).** Transcript/face score are client-supplied; only a 0.7 floor and an ownership check on the video key were added. Responses are labelled `self_attested_unverified`. | Server-side STT + face-match on the consent video before `pending_review`, and admin review UI that shows the video + server-computed scores. |
| R4 | **R2 presigning is still a stub (O4).** Signatures have no expiry and nothing validates them; worker upload URLs are unsigned; no `complete-multipart`. Server-owned key namespace + prefix checks limit the damage, but the storage layer itself is still unvalidated. | Real R2/S3 SigV4 presigning (short TTL, per-object key, content-type/size constraints) + `complete-multipart` + `media_assets` registry before any production media flow. |
| R5 | **C2PA signing needs a certificate.** Structure is cert-gated and ready (see §1), but no key/cert exists yet. Tauri `ffmpeg_compositor.rs` still emits an unsigned manifest claiming `"alg": "Ed25519"` — out of scope for this branch (no Rust toolchain here); it needs the same unsigned labelling. | Provision `C2PA_SIGNING_KEY` (+ `C2PA_SIGNING_CERT_PEM`) in the secret store; label the Rust compositor's manifest unsigned until then. |
| R6 | **MariaDB path never live-tested.** SQLite serialises via a mutex and masks the `READ COMMITTED` races (N-14/N-15); the migration runner, `FOR UPDATE SKIP LOCKED` claims, and the 003 backfill UPDATE have not run against a real MariaDB 11.8. | Run `migrate` + the suite against MariaDB before any Hostinger deploy; verify 002/003 apply cleanly on a pre-001 database. |
| R7 | **Replay cache + per-key rate limits are in-process.** A second Node process doubles the replay window exposure and multiplies rate limits. Per-worker secrets live in env (`WORKER_HMAC_SECRETS`), not a DB registry — rotation needs a restart. | Move the replay cache and rate counters to MariaDB/Redis if the deployment ever runs 2+ processes; add a root-managed `workers` table with hashed per-worker secrets and rotation when the fleet grows. |
| R8 | **Licence tokens are still offline-unrevocable in Tauri.** The API checks `tv` on licence-authenticated requests, but the desktop verifies offline and cannot — a revoked licence still works offline until its 15 m expiry. | Acceptable by design (15 m bound); note it in the desktop security story. |
| R9 | **Refresh-token flow still missing (O2).** Sessions are 15 m access tokens with no refresh; logout/change-password now revoke, but users still re-login every 15 m. | Implement rotating refresh tokens (httpOnly cookie, reuse detection) before relying on the 15 m TTL as a UX property. |
| R10 | **LocalStorage tokens (O3), Turnstile unenforced (O5), live-avatar innerHTML (O7), bridgeFetch timeout (O8), agent webhook SSRF (O9), model-list inventory (N-35), audit gaps (N-37).** | Unchanged from round 1 — owned by frontend / control-API follow-ups respectively. |

## 5. Sign-off

**NO for production / public signup / paying users** — not because of open
Criticals in this branch's scope (those are closed and tested), but because
R1–R6 are provisioning and P2-build gates that no code change on this branch
can close: rotate the old public secrets, verify email + Turnstile, verify
consent server-side, replace stub R2 presigning, drop in a C2PA certificate,
and run the migration + suite against live MariaDB. For a closed staging
deploy with real secrets configured (`NODE_ENV=production`, all secrets set,
`ADMIN_ALLOWED_IPS` set, `TRUST_PROXY` set correctly for LiteSpeed), this
branch is the correct baseline to stage from.
