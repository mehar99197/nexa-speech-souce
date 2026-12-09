# MariaDB 11.8 verification — Phase 2 (system-design track)

- **Date:** 2026-12-09. **Base:** main HEAD `30c6fa6`.
- **Rule of this document:** a step is `VERIFIED` only if it was executed
  here, against the actual code. Anything needing a live MariaDB 11.8, R2,
  or a provider key is `BLOCKED` with the exact reason. Nothing in this
  document claims the MariaDB path "works".

## A. Statement-splitter dry run — VERIFIED (executed 2026-12-09, no DB needed)

Ran the exact splitter from `config/schema.js:initSchema` against
`migrations/001_initial_mariadb118.sql` in Node (read-only):

```
total chunks (split on /;\s*\n/): 23
kept statements (after .filter(s => s && !s.startsWith('--'))): 21
first kept statement: "SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED"
"SET NAMES ..." present in kept statements: false
"SET time_zone ..." present in kept statements: false
CREATE TABLE statements kept: 20
```

Findings:

1. **`SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci` is silently dropped.**
   The file opens with a `--` comment line, so the first chunk is
   `"-- NexaSpeech …\nSET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci"` and
   the `startsWith('--')` filter discards the whole chunk — comment *and*
   statement. Mitigated in practice by the table-level
   `DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci` on every `CREATE
   TABLE` and by the pool `connection` handler re-issuing `SET NAMES`, but
   the boot path does not do what its author intended. Fix: strip `--`
   comment lines *before* splitting, or move the `SET` statements after a
   non-comment first line.
2. **`SET time_zone = '+00:00'` is not in 001 at all.** The exploration
   doc assumed it was dropped with `SET NAMES`; it is not in the file.
   Timezone is set only by the pool `connection` handler (`db.js`
   `MARIA_CONNECTION_INIT_SQL`). If a connection is ever used before that
   handler runs, its session timezone is the server default.
3. **20 `CREATE TABLE` statements survive the splitter** — the count
   matches the 20-table inventory in `docs/architecture/data-model.md` §2
   (corrected from 19 in Phase 2).
4. The kept `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED` is
   the only session statement the boot path actually executes from the
   file.

## B. Prepared-statement vs text-protocol audit (DDL) — VERIFIED BY CODE READING, LIVE CONFIRMATION BLOCKED

The DB layer (`config/db.js`) routes **everything** through
`mysql2/promise` `pool.execute` / `conn.execute` — i.e. the binary
`COM_STMT_PREPARE` protocol — including DDL. There is no `pool.query`
(text-protocol) call anywhere in `services/control-api/src`.

| Statement class | Protocol used | MariaDB 11.8 behaviour | Verdict |
|---|---|---|---|
| `CREATE TABLE …` (20×, via `initSchema`) | `execute` (prepared) | MariaDB rejects most DDL in the prepared-statement protocol: error 1295 `ER_UNSUPPORTED_PS` ("This command is not supported in the prepared statement protocol yet"). `CREATE TABLE` is on the unsupported list. | **HIGH-CONFIDENCE FAILURE, unconfirmed live.** If true, **no MariaDB install has ever booted** — this is the first live test (T-1). Fix: run DDL via `pool.query` (text protocol) and re-run from empty. |
| `SET NAMES …` / `SET SESSION …` (pool `connection` handler) | `connection.query` (text) | Valid; but fire-and-forget with no await/callback — a failure surfaces as an unhandled rejection, not a boot error (F14). | Code-verified: protocol OK, error handling missing. |
| `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED` (from 001, via `initSchema`) | `execute` (prepared) | `SET` **is** preparable in MySQL/MariaDB, so this statement survives the protocol. | OK (protocol), but see §A: it is the only SET the file actually delivers. |
| `ALTER TABLE …` (migration 002, manual only) | n/a — never executed by code | 002 is never applied by `initSchema` or `scripts/migrate.js` (which only calls `initSchema`). Its header is also stale: it claims `migrate.js` does not exist — it does now. And 002 as written fails on a fresh install: it does `DROP INDEX idempotency_key`, but 001 names the index `uq_user_idempotency`, and re-adding `uq_user_idempotency` duplicates 001's key. 002 is valid only for DBs provisioned from pre-fix 001. | **VERIFIED (by reading): 002 is dead code for fresh installs and broken if applied blindly.** Needs a real migration runner with a `schema_migrations` table and idempotent guards. |
| All DML (`SELECT`/`INSERT`/`UPDATE`/`DELETE`) | `execute` (prepared) | Preparable. See §C for per-query notes. | OK (protocol). |

**Required backend change before T-1 can pass:** a `queryText(sql)` path
in `db.js` using `pool.query`, used for DDL only; `initSchema` splits 001
after stripping comment lines (fixing §A.1) and applies 002 through the
new migration runner.

## C. Dialect audit — every query in `services/control-api/src` vs MariaDB 11.8

Method: extracted every SQL string literal from `config/`, `models/`,
`routes/`, `middleware/`, `services/`, `scripts/` and checked each against
MariaDB 11.8 semantics and the SQLite DDL in `config/schema.js`. "OK"
means: valid on both dialects as written. "DIVERGENCE" means: behaves
differently on the two dialects. "RISK" means: valid SQL, wrong result or
latent failure under production conditions.

### C.1 Queue / lease (`models/RenderJobQueue.js`)

| Query | Verdict |
|---|---|
| `SELECT … WHERE status='queued' OR (status='leased' AND lease_expires_at < ?) ORDER BY priority ASC, id ASC LIMIT ? FOR UPDATE SKIP LOCKED` | **OK (dialect).** `SKIP LOCKED` is supported since MariaDB 10.6; `LIMIT ?` with a bound integer is allowed in prepared statements. SQLite path strips the locking clause (db.js regex) and relies on `BEGIN IMMEDIATE`. Note the *ordering* is still wrong by design (random `id`, F10) — a logic bug, not a dialect bug. |
| `SELECT * FROM render_jobs WHERE idempotency_key = ? AND user_id = ?` | OK. |
| `SELECT s.r2_key … FROM render_job_scenes s JOIN render_jobs j ON j.id = s.job_id WHERE s.content_hash = ? AND s.status = ? …` | OK. Uses `idx_scene_hash (content_hash, status)` on MariaDB; on SQLite it is a full scan (no indexes at all in SQLite DDL — see C.5). |
| `INSERT INTO render_jobs (…) VALUES (…)` / `INSERT INTO render_job_scenes …` | OK. |
| `UPDATE render_jobs SET status = ?, … output_r2_key = COALESCE(?, output_r2_key) …` | OK. `COALESCE(?, col)` is valid on both dialects. |
| `SELECT status FROM render_job_scenes WHERE job_id = ?` | OK. |
| `UPDATE render_job_scenes SET status = ? … WHERE id = ?` | OK. |
| `SELECT * FROM render_job_scenes WHERE job_id = ? AND status IN (…)` | OK (parameterised list built in JS — verify placeholder count matches at runtime; the pattern is used with a fixed small set). |

### C.2 Ledger (`models/UsageLedger.js`)

| Query | Verdict |
|---|---|
| `SELECT entry_type, units FROM ai_usage_ledger WHERE user_id = ?` (in `summaryForUser` and `holdUnitsInTx`) | **RISK (correctness, not dialect).** Valid SQL on both dialects; the bug is the full-history scan + check-then-insert with no row lock under `READ COMMITTED` (F06). MariaDB has `idx_ledger_user (user_id, created_at)`; SQLite has no index. ADR-06 replaces this with the `user_balances` atomic gate. |
| `SELECT * FROM ai_usage_quotas WHERE user_id = ?` | OK. |
| `INSERT INTO ai_usage_ledger (…, entry_type, …) VALUES (?, 'hold'/'settle'/'refund', …)` | OK. Literal entry-type strings are valid against the MariaDB ENUM; on SQLite they are plain TEXT. |
| `SELECT * FROM ai_usage_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?` | OK. Bound `LIMIT ?` is allowed on both dialects. |
| `SELECT user_id FROM ai_usage_quotas WHERE user_id = ?` / upsert in `setQuotas` | **DIVERGENCE (latent).** `setQuotas` does SELECT-then-INSERT/UPDATE with no guard; two concurrent calls can both INSERT and hit the PK. Same TOCTOU family as F06. Also accepts NaN/negative/soft>hard without validation (P1-20). |

### C.3 Auth / users / devices (`models/User.js`, `models/DeviceAuth.js`, `routes/auth.js`, `middleware/auth.js`)

| Query | Verdict |
|---|---|
| `SELECT * FROM users WHERE id = ?` / `WHERE email = ?` | OK. |
| `INSERT INTO users …` / `INSERT INTO ai_usage_ledger (… 'admin_grant' …)` (registration grant) | OK. Note: the registration grant writes modality — check it is not `'all'`-typed under v1 schema validation at runtime (v2 schema accepts `'all'`). |
| `UPDATE users SET token_version = token_version + 1 …` | OK — atomic, the correct revocation primitive (it just has no callers yet; ADR-07). |
| `SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL` / `UPDATE api_keys SET last_used_at = ?` | OK. |
| `INSERT INTO device_codes …` / `SELECT * FROM device_codes WHERE user_code = ? ORDER BY id DESC LIMIT 1` | **DIVERGENCE.** `user_code` has no UNIQUE constraint on either dialect; `ORDER BY id DESC LIMIT 1` picks the latest on collision (P1-29). The approve race (read-then-`UPDATE … WHERE status='pending'`) is saved by the guarded UPDATE on both dialects, but the second approver's success response is wrong. |
| `SELECT t.*, u.email AS user_email … FROM device_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL` | OK. |
| `UPDATE device_tokens SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND device_fingerprint = ?` (revoke-previous-on-pair) | OK. |

### C.4 Providers (`models/AiProvider.js`)

| Query | Verdict |
|---|---|
| `SELECT * FROM ai_providers WHERE modality = ? ORDER BY priority ASC, id ASC` | OK. |
| `INSERT INTO ai_providers (name, modality, driver, …)` in `create()` | **DIVERGENCE (verified).** `create()` does **not** validate `modality`/`driver` against the ENUMs, while `update()` does (its comment claims validation happens "exactly as on create" — it does not). On MariaDB strict mode an invalid value 500s; on SQLite it succeeds silently. T-2 must insert a bogus modality via `create` and require a clean 400. |
| `UPDATE ai_providers SET ${sets.join(', ')} …` in `update()` | **OK (injection).** Column names come from a fixed allowlist of `if (patch.X !== undefined)` branches, never from user input; all values are placeholders. Values `Number(priority)` / `Number(uiPrice)` can be NaN — `Number(NaN)` binds as NULL/0 depending on driver; validate finite numbers at the route (P1-20 family). |
| `SELECT failure_count FROM ai_providers …` then `UPDATE … SET failure_count = ?, circuit_state = ? …` in `recordOutcome` | **RISK (correctness).** Valid SQL; read-modify-write undercounts concurrent failures and can delay/skip the open transition (F12). Replace with an atomic `UPDATE … SET failure_count = failure_count + 1, circuit_state = CASE WHEN failure_count + 1 >= 3 THEN 'open' …`. |
| `SELECT * FROM ai_providers WHERE enabled = 1 ORDER BY priority ASC, id ASC` | OK. |

### C.5 Cross-cutting divergences

| # | Divergence | Evidence | Fix |
|---|---|---|---|
| D1 | **SQLite DDL has zero indexes** beyond PK/UNIQUE; MariaDB 001 has `idx_ledger_user`, `idx_ledger_job`, `idx_jobs_lease`, `idx_scene_hash`. Every per-user scan and the scene-cache lookup are full scans on SQLite and indexed on MariaDB. Perf numbers measured on SQLite do not transfer. | `config/schema.js` `SQLITE_SCHEMA_DDL` (no `CREATE INDEX` anywhere) vs `001` | Mirror the MariaDB indexes into the SQLite DDL (ADR-06/F18). |
| D2 | **ENUM drift: `projects_v4.kind` missing `'video_agent_v2'`.** `routes/studioV1.js:667` inserts it. | 001 line 116 vs studioV1.js:667 | Migration 003 adds the value (or ENUM → VARCHAR + Zod). T-2 must hit the real route. |
| D3 | **ENUM drift (same class): `releases.platform`.** Admin release POST passes an arbitrary body string; strict mode 500s instead of 400. | `routes/adminAndRoot.js:175` vs 001 line 250 | Validate against the allowlist at the route. |
| D4 | **No foreign keys anywhere, either dialect.** `render_job_scenes`, `ai_usage_ledger`, `consent_verifications` can orphan; there is no user-delete path at all. | Both DDLs | Add FKs with an `ON DELETE` policy per table, or explicit soft-delete (F18). |
| D5 | **Timestamps are `VARCHAR(40)` ISO strings, not `DATETIME`.** Lexicographic comparison (`lease_expires_at < ?`, `ORDER BY created_at DESC`) works only while every writer uses `new Date().toISOString()`; no DB-side date arithmetic, no TTL indexes. | All DDLs; F34 | Keep ISO strings for SQLite parity **or** switch MariaDB to `DATETIME(3)` with a documented mapping — do not mix. Minimum: a boot check that ISO round-trips through the configured driver (T-6). |
| D6 | **`UNIQUE(user_id, idempotency_key)` with NULL keys.** MariaDB treats NULLs as distinct, so multiple NULL keys are allowed — correct. SQLite `UNIQUE` behaves the same for NULLs. | 001; `schema.js` render_jobs DDL | OK as written; no fix. Recorded so nobody "fixes" it. |
| D7 | **`SELECT … FOR UPDATE` inside `withTransaction` uses `conn.execute`.** `SELECT … FOR UPDATE` is preparable, so this is valid on MariaDB. But `withTransaction`'s MySQL path does not set the session isolation per-connection — it relies on the pool `connection` handler's fire-and-forget `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED` (see §B). If that handler ever fails silently, transactions run at the server default (`REPEATABLE READ` on MariaDB), changing the queue/ledger semantics. | `db.js` `withTransaction` + `getMysqlPool` | Await the init statements in the `connection` handler and fail the connection on error; assert `@@session.transaction_isolation` in T-6. |
| D8 | **`queueLimit: 0` (unbounded) + no `pool.on('error')` handler.** Load piles up instead of shedding; a dead pool reports "up" (F14). | `db.js` `buildMysqlPoolOptions` | Bound `queueLimit` (e.g. 50) with 429/503 + `Retry-After` when full; `enableKeepAlive`; idle timeout below the server `wait_timeout`. |

## D. Verification plan T-1…T-12 — status

Source plan: system-design exploration §6. Each step is marked with what
was actually done in this track.

| Step | What it needs | Status | Evidence / reason |
|---|---|---|---|
| T-1 Boot/DDL | Live MariaDB 11.8, empty DB | **BLOCKED — no live MariaDB.** | §A + §B executed instead: the splitter drops `SET NAMES`; DDL runs via the prepared-statement protocol, which MariaDB rejects for `CREATE TABLE` (error 1295, high-confidence, unconfirmed live). First live run must use `pool.query` for DDL. |
| T-2 ENUM divergence | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | §C.4/D2/D3 verified by reading: `video_agent_v2` is absent from the ENUM while the route inserts it; `AiProvider.create` does not validate enums (verified against `update`, whose comment claims otherwise). |
| T-3 Lease claim concurrency | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | The claim SQL is dialect-valid (§C.1), but the `affectedRows` discipline under real concurrency cannot be proven on SQLite — its process mutex serialises the race away. |
| T-4 Quota race | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | Same reason as T-3; the race is in `holdUnitsInTx`'s check-then-insert (§C.2). ADR-06's balance row is the fix to test. |
| T-5 Double-refund / resurrection matrix | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | The guard logic can be tested on SQLite for *logic* (status-matrix tests), but the MariaDB-specific part (guarded UPDATE + `affectedRows` under concurrency) needs the live DB. |
| T-6 Timestamp/charset round-trip | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | D5 recorded; `READ COMMITTED` must be asserted from inside a transaction (`SELECT @@session.transaction_isolation`) — see D7. |
| T-7 SSE through LiteSpeed | Hostinger staging | **BLOCKED — no staging access.** | SSE seq bug (F13) is fixed in contract only (`job_events` + `SseJobEventV2Schema`); the 15-min LiteSpeed probe (1/10/30 concurrent streams, reconnect replay, traffic responsiveness) is unrun. |
| T-8 R2 presign round-trip | Real R2 credentials | **BLOCKED — no R2 account.** | ADR-08 is contract-only; no SigV4 code exists yet. |
| T-9 Provider dispatch | Real ElevenLabs key | **BLOCKED — no key (by design, Phase 2 takes no keys).** | TTS stitching fix is backend-owned; the 6000-char regression test shape is defined by `TtsSynthesisRequestSchema` (100k chars allowed). |
| T-10 Pool exhaustion + idle expiry | Live MariaDB 11.8 | **BLOCKED — no live MariaDB.** | D8 recorded: `queueLimit: 0`, no pool error handler, no keepalive config. |
| T-11 Cron keepalive drill | Hostinger staging | **BLOCKED — no staging access.** | Readiness probe (DB ping) does not exist yet — `/api/health` returns static fields (F14). |
| T-12 Locally verifiable now | Nothing live | **PARTLY VERIFIED.** | (a) Worker `main()` loop test — backend/worker track, not this track. (b) TTS stitching test — backend track. (c) Idempotency/status-matrix tests on SQLite — backend track; this track contributed the contract (`RenderJobV2Schema`, `SseJobEventV2Schema`). (d) **`migrate.js` dry-run / splitter output — VERIFIED here (§A).** |

## E. What must change before T-1 can pass (checklist for the backend expert)

1. `db.js`: add a text-protocol `queryText(sql)` using `pool.query`; use it
   for DDL only. Keep `execute` for DML.
2. `config/schema.js:initSchema`: strip `--` comment lines before splitting
   001 (fixes §A.1); apply migrations through a real runner with a
   `schema_migrations` table (001, 002, 003 in order); 002 must be guarded
   so it is a no-op on fresh installs (its `DROP INDEX idempotency_key`
   fails there — see §B).
3. Migration 003: `projects_v4.kind` += `'video_agent_v2'` (D2); the
   ADR-05/06/07/08 tables and columns (`job_events`, `user_balances`,
   `media_assets`, `refresh_tokens`, `workers`; `render_jobs` additions;
   `render_job_scenes.refunded_at`; `device_codes.user_code` UNIQUE).
4. `AiProvider.create`: validate `modality`/`driver` exactly as `update`
   does (C.4); routes validate `releases.platform` and `projects_v4.kind`
   against allowlists before insert (D3).
5. `db.js` pool: `queueLimit` bounded, `enableKeepAlive`, idle timeout
   below the server `wait_timeout`, `pool.on('error')` handler; the
   `connection` init statements awaited, not fire-and-forget (D7/D8).
6. SQLite DDL mirrors the MariaDB indexes (D1); a boot check asserts the
   session isolation is `READ COMMITTED` and that ISO timestamps round-trip
   (D5/D7).
