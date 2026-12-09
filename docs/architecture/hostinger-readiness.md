# Hostinger risk register — Phase 2 update + deploy readiness checklist

- **Date:** 2026-12-09. **Base:** main HEAD `30c6fa6`.
- **Source risks H01–H12:** system-design exploration §5. This document
  updates each risk with what Phase 2 (system-design track) closed, what
  remains, and who owns the remainder. Nothing here is a deploy approval:
  **no step below authorises a production deploy, a real key, or a paying
  user** — that decision needs the P0 list closed and the live verification
  in `mariadb-verification.md` T-1…T-11 passing.

## H01–H12 — Phase 2 status

| # | Risk | Likelihood / Impact | Phase 2 (this track) | Remains / owner |
|---|---|---|---|---|
| H01 | LiteSpeed/PHP worker exhaustion: one long-lived PHP process per SSE connection; ~100 OS threads account-wide. 20 concurrent SSE listeners + normal traffic can stall all `/api/*`. | High / site-wide outage | **Contract only.** ADR-05 persists SSE history in `job_events` (replay survives restarts) and `SseJobEventV2Schema` fixes seq reuse; the client contract is now "poll only while SSE is down". No connection cap or 55 s recycle exists in code. | **OPEN — backend.** Cap SSE connections per process/user; 55 s server-side SSE recycle; probe SSE concurrency through LiteSpeed (T-7, needs Hostinger staging). |
| H02 | API process death detected only by 1-min cron; DB-dead process reports "up". | High / unbounded silent downtime | **Documented, not fixed.** `mariadb-verification.md` §E lists the readiness probe as a required backend change; F14 recorded. | **OPEN — backend.** Readiness probe (DB ping) in `run-api.sh`; split liveness/readiness endpoints; alert on 2 consecutive failed restarts. |
| H03 | MariaDB 75-connection cap shared across the account; pool 8 is fine alone, but a second Node process (stale PID after cron overlap) doubles it, plus phpMyAdmin/CLI sessions. | Medium / connection refused under load | **Documented.** Single-process constraint restated in ADR-05 (ADR-02 stands) and in the checklist below. | **OPEN — backend/deploy.** Single-process guarantee (flock + stale-PID reaping); pool-exhaustion metric + 503 shedding (`queueLimit` bounded — currently 0, unbounded). |
| H04 | MariaDB `wait_timeout` kills idle pooled connections; first request after idle fails (`PROTOCOL_CONNECTION_LOST`) with no retry. | Medium / intermittent 500s, worst at low traffic | **Documented.** `mariadb-verification.md` D8 lists the exact pool changes. | **OPEN — backend.** `enableKeepAlive` + idle timeout below server value; retry once on lost-connection errors for idempotent reads (T-10). |
| H05 | `UV_THREADPOOL_SIZE=2` + sync bcrypt/SQLite + DNS + crypto share 2 threads. | Medium / p99 latency spikes | **Not in this track's scope** (backend/runtime). Recorded for completeness. | **OPEN — backend.** Async scrypt/argon2; never SQLite in prod; load-test p99 with concurrent logins + TTS before launch. |
| H06 | No Redis/WebSockets by design — all shared state must live in MariaDB or be single-process. | Certain / caps scaling; silent multi-process bugs | **Contract advanced.** ADR-05 moves SSE history to MariaDB (`job_events`); ADR-06 moves the balance to MariaDB (`user_balances`); ADR-07 requires DB-backed per-key rate-limit counters. Rate-limit counters and the provider cache are still in-process. | **PARTLY OPEN — backend.** Document single-process as a hard constraint and enforce it in deploy scripts; move the remaining shared state (rate limits, provider cache version) to MariaDB if a second process is ever needed. |
| H07 | LiteSpeed strips/rewrites `Authorization` unless `.htaccess` preserves it; SSE `?token=` lands in access logs. | Medium / auth failures; credential leakage | **Contract fixed.** ADR-07: SSE uses short-lived single-job `sse_token`s (60 s, single use); long-lived tokens must never appear in a query string. Shapes in shared-contract. | **OPEN — backend + staging probe.** Verify the header path end-to-end on Hostinger (not localhost); implement `POST /api/v1/jobs/:id/events-token`; never log query strings (see H10). |
| H08 | Unix socket deployment: stale socket, permission drift (`chmod 0600`), two processes racing `claimSocketPath`. | Low–Med / boot failure after deploy | **Not in this track's scope.** Recorded for completeness. | **OPEN — backend/deploy.** Socket claim under flock; boot self-test; log effective listen target at startup. |
| H09 | 5 GiB uploads through presigned URLs: no complete step, no orphan cleanup → R2 bills for abandoned multipart uploads; browser retry storms on 16 MiB parts. | High / cost leak; failed uploads | **Contract fixed.** ADR-08: real SigV4 presigning, `POST /media/complete-multipart`, `media_assets` registry, R2 lifecycle abort after 24 h, per-user storage quota. | **OPEN — backend + R2.** Implement SigV4 + complete endpoint; create the R2 lifecycle rule; client-side resumable upload with per-part retry (T-8, needs real R2). |
| H10 | Cron keepalive runs as the account user with `.env` readable; `run-api.sh` does `chmod 600 .env` only if present — secrets in `api.log` via `morgan('dev')` (logs full URLs incl. `?token=`). | Medium / secret leakage into logs | **Partially addressed by ADR-07** (SSE tokens remove the long-lived `?token=` case) — but `morgan('dev')` still logs full URLs. | **OPEN — backend/deploy.** Never log query strings; `morgan` skip SSE + tokenised URLs; log rotation + restricted log dir perms; verify `.env` is 600 on every boot, not only if present. |
| H11 | Deploy is manual (`build-and-upload.sh`) with no rollback; a bad merge ships to the socket the cron keeps alive. | Medium / bad deploy stays up | **Not in this track's scope.** Recorded for completeness. | **OPEN — deploy.** Versioned releases + `releases` table `rollout_pct` actually enforced at the feed; keep the previous build dir for instant rollback. |
| H12 | No backup story for MariaDB in the repo (no dump script, no R2 backup of DB). | Certain / data loss on Hostinger incident | **Not in this track's scope.** Recorded for completeness. | **OPEN — deploy.** Nightly `mysqldump` → R2 (encrypted), restore drill before launch. |

**Tally:** 0 of 12 closed in code by this track (this track owns contracts
and docs, not implementations). 3 advanced to contract (H01, H06, H07, H09
— the ADR-05/06/07/08 shapes exist and are tested); 9 remain open for the
backend/deploy tracks, all listed above with owners.

## Deploy readiness checklist (honest version)

Use this before any future Hostinger deploy. A box is checked only when the
evidence exists; "planned" is not "done".

### Keys, secrets & rotation

- [ ] `NODE_ENV=production` set explicitly in `run-api.sh` (today hardened
  mode is derived from `FRONTEND_URL` — a mis-set value silently boots
  non-hardened with public dev secrets).
- [ ] No literal dev passwords in the repo or the deploy; `ADMIN_ALLOWED_IPS`
  is explicit, never `['*']` outside local dev; boot refuses to start if
  admin IPs are `['*']` in production.
- [ ] Ed25519 license keypair: production key generated, private key in
  server env only, public key shipped to Tauri; **rotation procedure
  documented and drilled** (pending since the merge; owner: user — see
  open questions in the ADRs).
- [ ] R2 credentials in server env only; rotation owner named (needed
  before ADR-08 lands).
- [ ] Provider keys (ElevenLabs / HeyGen / LiveKit) supplied by the user,
  stored in the AES-256-GCM vault — **Phase 2 takes no real keys.**
- [ ] `.env` is `chmod 600` on every boot; `api.log` never contains query
  strings or tokens (H10).

### MariaDB

- [ ] Throwaway MariaDB 11.8 provisioned for staging (Docker
  `mariadb:11.8` or a Hostinger staging DB — never the production DB),
  `max_connections` low (e.g. 20), `wait_timeout=60`, strict SQL mode.
- [ ] T-1 passes: `DB_DRIVER=mysql node src/scripts/migrate.js` against an
  empty 11.8 creates all 20 tables (requires the §E fixes in
  `mariadb-verification.md`: text-protocol DDL, comment-stripping splitter,
  migration runner incl. 002/003).
- [ ] T-2 passes: every `kind` the code inserts (`video_agent_v2` included)
  inserts via the real routes; bogus provider modality/driver → clean 400.
- [ ] T-3 passes: 50 concurrent claims, exactly 10 claims on 10 jobs, no
  double-claim, stale-worker checkpoint → 403.
- [ ] T-4 passes: concurrent enqueues over the hard limit → exactly one
  `QUOTA_EXCEEDED`; `summaryForUser` is a single-row read at 100k rows.
- [ ] T-5 passes: refund-twice / cancel-twice / cancel-then-resume /
  fail-then-checkpoint / cancel-then-checkpoint matrix, no ledger drift.
- [ ] T-6 passes: non-ASCII/emoji round-trip; `@@session.transaction_isolation`
  is `READ COMMITTED` inside a transaction.
- [ ] T-10 passes: idle 90 s past `wait_timeout=60` → request succeeds;
  pool full → fast 503, not an unbounded hang.
- [ ] Nightly encrypted `mysqldump` → R2 + a restore drill (H12).

### R2 / media

- [ ] T-8 passes against real R2: presign → 5 GiB upload in 16 MiB parts →
  complete → `HeadObject` → download; abort leaves no billable parts after
  the lifecycle rule fires.
- [ ] R2 lifecycle rule aborting incomplete multipart uploads after 24 h is
  created (H09).
- [ ] No public bucket; GET URLs are signed, 5-min expiry (ADR-08).

### Sessions & auth

- [ ] Refresh-token flow live: rotation + family reuse-detection revoking
  the whole family; httpOnly + Secure + SameSite=Strict cookie on web.
- [ ] License minting device-bound (ADR-07); API keys rejected from
  `/license/*`; features resolved from the actual plan.
- [ ] `revokeSessions` wired to password change, revoke-all, device revoke,
  admin ban; `verifyLicense` consults revocation.
- [ ] SSE uses `sse_token` only; no long-lived credential in any query string.
- [ ] API-key scopes + per-key RPM enforced; keys accepted only on `/v1/*`
  + `/api/mcp`.

### Queue, ledger & worker

- [ ] Guarded state machine live (ADR-05/06): exactly-once refunds,
  terminal-state guards, lease heartbeat + cost-scaled TTL, attempts +
  `dead`, compose stage before `job_completed`, single executor per job.
- [ ] Worker poll loop live with graceful SIGTERM drain; smoke test proves
  claim → checkpoint → complete against a stub API.
- [ ] `job_events` persists SSE history; reconnect replay works after a
  process restart.

### Hostinger platform

- [ ] T-7 passes on staging: 1/10/30 concurrent SSE streams for 15 min,
  heartbeats arrive, no stream cut before 55 s, `Last-Event-ID` replays,
  normal `/api/*` traffic stays responsive (H01).
- [ ] T-11 passes: kill the process → restart within ~1 min; kill MariaDB
  while the API stays up → readiness fails and the restart/alert path
  triggers (H02).
- [ ] Health split: cheap liveness (`/api/health/live`, no DB) for the cron
  + readiness (`/api/health/ready`, DB + R2 HEAD) for restart decisions.
- [ ] Single-process guarantee enforced (flock + stale-PID reaping, H03);
  `.htaccess` preserves `Authorization` (H07); socket claim under flock
  (H08); previous build dir kept for instant rollback (H11).

### What is still untested even after this checklist

- Real provider behaviour (ElevenLabs/HeyGen/LiveKit) with real keys —
  T-9 is a separate, key-gated step.
- 4K export throughput; browser visual pass (light theme / mobile Studio).
- Any load beyond the T-3/T-7 probes (50 concurrent claims, 30 SSE
  streams) — the numbers above are smoke levels, not a load test.
