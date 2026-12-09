# ADR-06 — Ledger: append-only audit + a transactional balance row as the admission gate

- **Status:** Proposed (Phase 2, P0).
- **Date:** 2026-12-09. **Author:** overnight system-design track.
- **Sources:** system-design exploration F05, F06, F11; code review P0-01,
  P1-20; security round 2 (infinite credit mint via repeated refunds);
  performance exploration (ledger full-table JS sum 110–136 ms @100k rows).

## Context

`ai_usage_ledger` is the audit log *and* the balance, computed by full scan
in JS with a TOCTOU race on MariaDB. Concretely, at main HEAD `30c6fa6`:

- `UsageLedger.holdUnitsInTx` does `SELECT entry_type, units FROM
  ai_usage_ledger WHERE user_id = ?` (full history scan), computes the
  balance in JS, then inserts. On MariaDB `READ COMMITTED` there is no row
  lock — the ledger is insert-only, so there is nothing to lock. Two
  concurrent enqueues both read the same balance, both pass, both hold → the
  user exceeds the hard limit by up to 2× (F06). SQLite serialises
  everything via the process mutex, which is exactly why the tests pass and
  production won't.
- `summaryForUser` does the same full scan on **every** `/auth/me`,
  `/auth/login`, and register call (measured 110–136 ms @100k rows).
  There are no running-balance columns; MariaDB has `idx_ledger_user` but
  the scan still reads all rows.
- `refundSceneInTx` is an unconditional insert: no idempotency key, no
  "already refunded" check, no unique constraint. Calling refund twice
  refunds twice (P0-01; security round 2 reproduced infinite credit mint
  via repeated refunds). `netConsumed = max(0, held − refunded)` clamps the
  user-visible damage, but the ledger itself becomes unauditable (refunds
  with no matching hold) and Stage 3 billing built on it will be wrong.
- The "available" formula grants every user a 500k-unit ceiling with no
  grant (`Math.max(500000, granted)` in `summaryForUser`/`holdUnitsInTx`):
  a user with no grant has 500k available, not 0 (F06).
- Synchronous TTS / dialogue / music / scribe bypass the ledger entirely —
  no hold, no quota check, no idempotency. A 100k-char TTS costs the user 0
  units and the platform the full upstream bill (F11). The plan claims
  "atomic usage accounting" as a Phase 1 property; it only exists for
  render jobs.
- Schema drift: `UsageLedgerEntrySchema.modality` is `z.enum(MODALITIES)`
  but real grant rows use modality `'all'` (code review P1-32) — the schema
  rejects rows the code writes.

## Decision

1. **New `user_balances` table** (`UserBalanceSchema` in
   `packages/shared-contract/src/phase2Contracts.ts`):
   `user_id PK, granted, held, settled, refunded, version, updated_at`.
   Every ledger insert in the same transaction does an atomic conditional
   update — `UPDATE user_balances SET held = held + ? WHERE user_id = ? AND
   held + ? <= ceiling` — and the admission decision is
   `affectedRows === 1`. The ledger remains the audit trail; the balance
   row is the gate. `summaryForUser` becomes a single indexed row read.
2. **Refunds are idempotent per scene.** `render_job_scenes.refunded_at`
   plus a `refund_id` per `(job_id, scene_idx, reason)`
   (`UsageLedgerEntryV2Schema.refund_id`, unique) — a double refund becomes
   a no-op, not a second row. Refund paths only touch scenes in
   `queued`/`leased` state (see ADR-05).
3. **All metered work goes through one `metering.charge()` helper**
   (hold → run → settle/refund) with server-derived units (chars/seconds),
   never client-supplied: synchronous TTS, dialogue, music, scribe,
   playground, MCP, and jobs. For synchronous endpoints, hold before
   dispatch and refund on upstream failure. Until this lands, every
   unmetered endpoint must be labelled as such in the contract — the quota
   system is decorative for the most-used endpoints today.
4. **The default ceiling is explicit.** The hard limit applies only when
   `granted > 0` or the plan says so — a user with no grant has 0
   available, not 500k. Plan defaults live in one place
   (`STAGE3_PLAN_CATALOG` + `ai_usage_quotas` seed). Whether the 500k
   "free" ceiling is a deliberate free tier or an accident is an open
   product question for the user (see §Open questions) — the code must not
   silently decide it.
5. **Schema fix:** `UsageLedgerEntryV2Schema` accepts modality `'all'` for
   grant rows (`LedgerModalitySchema`).

## Options considered

- **`SELECT … FOR UPDATE` on a per-user lock row** — equivalent in effect,
  but the atomic-UPDATE form also enforces the ceiling without a second
  round-trip; the chosen form subsumes it.
- **Serialisable isolation** — rejected: MariaDB `SERIALIZABLE` on a hot
  ledger table serialises all users' enqueues and still doesn't fix the
  full-scan cost.
- **Keep scan-and-check** — rejected: provably racy, and O(history) per
  request.

## Consequences

- One backfill migration (compute balances from the ledger once; the
  backfill must reconcile `held − refunded` against scene states, and any
  row that cannot be reconciled is flagged for manual review — the ledger
  may already contain double refunds from the pre-fix code).
- `summaryForUser` becomes a single indexed row read; `/auth/me` and login
  stop doing full-table scans.
- Stage 3 billing can trust the ledger because refunds are now exactly-once.
- SQLite DDL must mirror the MariaDB indexes (today SQLite has zero
  indexes beyond PK/UNIQUE) or the perf gap reappears in CI as a false
  negative.
- The per-unit pricing basis (chars? seconds? scenes?) is still
  undocumented — the ledger's `units` are arbitrary per-endpoint constants
  (100/250/120/80) with no documented conversion to upstream cost. ADR-06
  needs this to set ceilings that mean something (open question for the
  user).

## What is still unverified without live MariaDB / R2 / keys

- The quota race under real concurrency: two concurrent `enqueueJob` calls
  that together exceed the hard limit must yield exactly one
  `QUOTA_EXCEEDED` (plan T-4). Unverifiable on SQLite (mutex serialises).
- `summaryForUser` latency with 100k ledger rows after the balance row
  lands (must be a single-row read — plan T-4).
- The backfill's reconciliation against a production ledger (no production
  ledger exists yet; the first real backfill is untested by definition).
- Whether the 500k default ceiling is intended as a free tier (user
  decision, not a technical verification).
