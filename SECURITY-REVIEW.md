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
