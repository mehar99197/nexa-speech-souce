# ADR-07 — Sessions: rotating refresh tokens, device-bound license minting, real revocation

- **Status:** Proposed (Phase 2, P0).
- **Date:** 2026-12-09. **Author:** overnight system-design track.
- **Sources:** system-design exploration F08, F16, F28, F32; code review
  P0-08, P0-10, P1-22, P1-25, P1-26, P1-29; security round 2 (no session
  revocation, permanent `ndt_*`, unbound license minting).

## Context

15-minute access tokens with no refresh flow, a permanent `ndt_*` device
token, license minting bound to a caller-supplied fingerprint, API keys able
to mint licenses, and a `token_version` revocation mechanism with no
caller. Concretely, at main HEAD `30c6fa6`:

- `CONTRACT.md` promises "15m (+ refresh cookie)" — no refresh endpoint
  exists, no cookie is ever set (`routes/auth.js` returns the token in JSON
  only), and `config/env.js:102` admits the flow is missing. Users re-login
  every 15 minutes.
- `User.revokeSessions` (bumps `token_version`) has **no caller anywhere** —
  no password-change endpoint, no "revoke sessions" endpoint.
  `verifyLicense` never checks `token_version` or device revocation.
- `POST /api/license/token` and `/api/license/heartbeat` accept a
  caller-supplied `deviceFingerprint` (default `'desktop_studio'`) and
  accept API-key auth — any long-lived `nxs_live_*` key can mint license
  JWTs forever, and any access JWT can mint a license for an arbitrary
  device string. `signLicenseToken` embeds generous default features
  (`maxResolution 4k`, `monthlyCredits 500000`, `seats 3`) regardless of
  the user's actual plan/entitlements.
- The `ndt_*` token never expires, so the 15-min license expiry is
  revocable only by revoking the device token. Two devices sharing one
  fingerprint string (e.g. the `'desktop_studio'` default) revoke each
  other on pairing (`revoked_reason='replaced'`).
- Access tokens live in `localStorage` (XSS-stealable); `?token=` is read
  from the URL and never stripped from the address bar (Referer/history
  leak). `GET /api/v1/jobs/:id/events` accepts API keys and device tokens
  via query string — long-lived credentials in URLs, logged by LiteSpeed
  and the proxy.
- API-key scopes are stored but never enforced (`req.apiKeyScopes` is set
  and no route reads it); `api_keys.rate_limit_rpm` is never read. An
  `nxs_live_*` key passes `requireAuth` on **every** `/api/*` route,
  including minting more keys (P0-08).
- `DeviceAuth.approveByUserCode` has an approve race (two concurrent
  approves can both read `pending`); `device_codes.user_code` has no UNIQUE
  constraint (P1-29).

## Decision

1. **Opaque rotating refresh tokens.** New `refresh_tokens` table
   (`RefreshTokenRowSchema`): `id, user_id, device_fingerprint, family_id,
   token_hash (SHA-256), expires_at, revoked_at, replaced_by`. Refresh
   rotates (new token, old marked replaced) and **reuse of a replaced
   token revokes the whole family** (standard reuse detection). Web
   clients get the refresh token as an httpOnly + Secure + SameSite=Strict
   cookie; the access token stays a 15-min Bearer JWT. New endpoints
   `POST /api/auth/refresh`, `POST /api/auth/logout`,
   `POST /api/auth/revoke-sessions` — shapes in
   `packages/shared-contract/src/phase2Contracts.ts`
   (`RefreshTokenRequestSchema`/`RefreshTokenResponseSchema`,
   `LogoutRequestSchema`, `RevokeSessionsResponseSchema`).
2. **Device-bound license minting.** License minting requires a **verified
   paired device**: the caller authenticates with the `ndt_*` token, the
   server uses the token row's stored fingerprint (never a caller-supplied
   string), and the minted license embeds the plan/features resolved from
   the user's actual subscription (`STAGE3_PLAN_CATALOG`) — never hardcoded
   defaults. API-key callers are rejected from `/license/*`. The
   fingerprint must be ≥16 chars from a constrained alphabet and unique per
   user for live tokens (unique index on `(user_id, device_fingerprint)`).
3. **`token_version` is wired to real events:** password change (new
   endpoint), "revoke all sessions" (`POST /api/auth/revoke-sessions`),
   device revoke, and admin ban — all call `User.revokeSessions`.
   `verifyLicense` checks a server-side revocation view (device revoked or
   `token_version` changed since `iat`).
4. **SSE auth uses short-lived single-job `sse_token`s** (F32):
   `POST /api/v1/jobs/:id/events-token` (authed, 60 s TTL, single job,
   single use) returning an `sse_token`; the SSE endpoint accepts **only**
   that token type. Never accept `nxs_*`/`ndt_*`/access JWT in a query
   string. `SseTokenRequestSchema`/`SseTokenResponseSchema` in shared-contract.
5. **Access tokens move out of `localStorage`** in Studio (in-memory +
   refresh cookie); `?token=` is stripped from the address bar with
   `history.replaceState` immediately after reading.
6. **API-key scopes and per-key rate limits are enforced** (F16/P0-08):
   a `requireScope(…)` middleware on the developer surface (`/v1/*` +
   `/api/mcp` only); API keys are rejected on `/api/auth/*`,
   `/api/device/*`, `/api/admin/*`, `/api/root/*`; `rate_limit_rpm` is
   enforced with a DB-backed counter (in-memory counters don't survive
   restarts — and a second process would multiply the limit).
7. **Device-code hardening:** approve is a single guarded
   `UPDATE … WHERE status='pending'` + `affectedRows` check; add the UNIQUE
   constraint on `device_codes.user_code` (migration).

## Options considered

- **Simply lengthen the access token to 8 h** — rejected: it trades the
  symptom for a larger theft window and contradicts the 15-min contract.
- **Stateless refresh via a second JWT** — rejected: cannot revoke without
  a denylist, which is the same table as (1) with worse properties.
- **Keep `ndt_*` as the desktop session and drop license JWTs** — rejected:
  offline verification in Tauri is a real requirement; the license JWT
  stays, but minted only from a verified device.

## Consequences

- New tables + 3 endpoints (`/auth/refresh`, `/auth/logout`,
  `/auth/revoke-sessions`) + 1 SSE-token endpoint; desktop must store the
  refresh token in the OS keychain (Tauri) instead of relying on `ndt_*`
  alone; the 15-min claim in `CONTRACT.md` becomes true (see
  `CONTRACT.md` §3.4, corrected 2026-12-09).
- The Tauri pairing client (F28) must generate a stable per-install
  fingerprint from OS machine-id + app install id, stored in the OS
  keychain; pairing UI must show device name + fingerprint suffix so users
  can tell devices apart in `/device/list`.
- Ed25519 key rotation procedure is still pending (noted since the merge)
  and is a prerequisite for trusting long-lived license verification —
  rotation owner is an open question for the user.
- Admin/root IP allowlist: CIDR parsing (`adminAuth.js` compares with exact
  string equality today, so CIDR ranges never match); localhost bypass
  checked before the empty-list deny; `ROOT_ADMIN_EMAIL` required in
  hardened mode. Hardened mode must be derived from explicit
  `NODE_ENV=production`, never from `FRONTEND_URL` alone.

## What is still unverified without live MariaDB / R2 / keys

- Refresh rotation + reuse-detection revoking the whole family under
  concurrent replay (needs a live MariaDB; SQLite serialises the race away).
- That `verifyLicense`'s revocation view actually rejects a token minted
  before a `token_version` bump (no live Tauri client exercises the guard
  today — the desktop pairing flow has no client implementation at all).
- Cookie behaviour through LiteSpeed + `api-proxy.php` (Secure/SameSite
  cookies, `Authorization` header preservation — H07; needs Hostinger
  staging).
- Whether the existing `ndt_*` tokens in the wild (if any) survive the
  migration to device-bound minting, or need a forced re-pair.
