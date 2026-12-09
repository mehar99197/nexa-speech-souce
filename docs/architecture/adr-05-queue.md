# ADR-05 — Job queue: guarded state-machine queue with renewal, attempts, and a compose stage

- **Status:** Proposed (Phase 2, P0). Supersedes the lease design in
  `docs/architecture/implementation_plan.md` ADR-02 **for the queue only**;
  ADR-02's Hostinger single-process constraint stands.
- **Date:** 2026-12-09. **Author:** overnight system-design track.
- **Sources:** system-design exploration F01, F03, F05, F07, F10, F13, F20,
  F24, F27; code review P0-01, P0-03, P0-05, P0-06, P0-11, P1-27, P1-28;
  security round 2 (worker-output integrity).

## Context

`render_jobs` + `render_job_scenes` with a fixed 2-minute lease, no renewal,
no attempt counting, no terminal `dead` state, no compose stage, and
transitions implemented as unguarded multi-statement JS. Concretely, at main
HEAD `30c6fa6`:

- `main()` in `workers/gpu-media-worker/app/worker.py` only prints a banner —
  the shipped Docker container never polls, claims, or checkpoints (F01).
- Lease TTL is a flat 2 minutes (`RenderJobQueue.js:14`); there is no
  heartbeat/renew endpoint, so any real render loses its lease mid-flight
  (F03).
- `failFromScene`/`cancelJob` refund every non-`completed` scene, including
  already-`failed`/`refunded` ones — double/triple refunds on retry (F05,
  P0-01). `checkpointScene`/`completeJob` have no job-status guard, so a
  stale worker can resurrect a cancelled job, and `completeJob` has no
  lease-ownership check at all (P0-03, P0-06). `resumeJob` can re-queue a
  cancelled job (P0-06).
- Claim orders by `(priority ASC, id ASC)` where `id` is random hex — equal
  priority order is random, not creation order — and capability filtering
  happens in JS after `LIMIT 3×` (F10, P1-28), so a worker can starve while
  matching work sits beyond the window.
- A multi-scene job's `output_r2_key` is just the last checkpointed scene's
  key; nothing ever composites scenes into one watchable file (F24).
- SSE sequence numbers are recomputed from a capped (200) array length, so
  every event after the 200th reuses `seq = 201` and `Last-Event-ID` replay
  breaks (F13, P0-05). SSE history is process-local and wiped on restart.
- Idempotency dedup returns failed/cancelled jobs forever with no re-enqueue
  path (F27, P1-27).
- HeyGen dispatch is fire-and-forget with no `job_id`, no result path, and
  the same job stays in the lease queue — double render, double charge (F07).

## Decision

1. **Every transition is a single guarded statement.** Each mutating method
   takes the allowed prior states and fails closed otherwise:
   `UPDATE … WHERE id = ? AND status IN (<allowed priors>)`, and
   `affectedRows === 1` is the commit proof. Refunds touch only scenes in
   `queued`/`leased` state, exactly once (see ADR-06 for the refund
   idempotency key). `resume` only from `failed`/`partial_failed`;
   `checkpoint`/`fail`/`complete` only from `leased`/`running` **and** with
   lease-owner match; `cancel` only from non-terminal states and idempotent
   by scene state, not just job state.
2. **Persistent `job_events` audit table** (`JobEventRowSchema` in
   `packages/shared-contract/src/phase2Contracts.ts`): every transition
   writes one row in the same transaction. `seq` is monotonic per job
   (auto-increment scoped by job, or `MAX(seq)+1` in-tx) and never
   recomputed from an array length. SSE replay reads from this table; the
   in-process bus stays only as a fan-out cache. New events
   `job_cancelled` (missing from v1 `SseJobEventSchema` — contract bug),
   `job_dead`, `job_compose_started`, `job_compose_completed` are in
   `SseJobEventV2Schema`.
3. **Leases carry a per-claim opaque `lease_token` and a cost-scaled TTL**
   (`max(5 min, estimated_seconds × 2)` stored per lease).
   `POST /api/worker/leases/:id/heartbeat` (`LeaseHeartbeatRequestSchema`)
   extends `lease_expires_at` by the TTL, callable only by the lease owner
   presenting the current token; the worker heartbeats every TTL/3 during
   render and upload, and may report per-scene progress in the same call.
   `RenderJobLeaseV2Schema` carries `lease_token`, `ttl_seconds`,
   `attempt_count`, `max_attempts`.
4. **Attempts and dead-letter.** `render_jobs.attempt_count` increments on
   each claim; `max_attempts = 3` (default) then status `dead` + admin
   alert. A poison job is never re-claimed forever. `RenderJobV2Schema`
   adds status `dead`.
5. **Claim filters capabilities in SQL** (`AND modality IN (…)`), orders by
   `(priority ASC, created_at ASC, id ASC)` with `created_at` indexed, and
   priority is validated server-side (1–100) in `enqueueJob`, not only in
   the Zod schema no route uses.
6. **Exactly one executor per job, chosen at enqueue**
   (`render_jobs.executor`: `oss_worker` | `heygen_async` | `serverless`;
   `provider_job_id` for HeyGen). HeyGen jobs are excluded from worker
   claims (`WHERE executor = 'oss_worker'`); HeyGen status is polled
   server-side and checkpoints scenes from its callbacks. No unreconciled
   upstream call is ever fired.
7. **A `compose` stage runs after the last scene checkpoint and before
   `job_completed`.** The compositor concatenates scenes in order, mixes
   ducked background audio, burns Hyperframes overlays, and writes one
   `output_r2_key` (+ C2PA manifest for the composite). Only then is
   `job_completed` emitted. Until compose exists, the API returns
   `scene_r2_keys[]` and does not pretend a single output exists.
8. **The worker poll loop is part of this ADR**, not a separate task:
   claim → execute → checkpoint/fail, jittered backoff on empty claims,
   backoff + circuit-break on API 5xx, graceful SIGTERM drain, `--once`
   mode for tests, and a smoke test proving claim → checkpoint → complete
   against a stub API.
9. **Idempotency:** dedup only for jobs in active states
   (`queued`/`leased`/`running`); `completed` returns the stored result;
   `failed`/`partial_failed`/`cancelled` re-enqueue as a new job (same key,
   after the old key is released) or return 409 with
   `retry_with_new_key: true` and a documented rule. A `request_hash` joins
   the dedup lookup so same-key/different-payload is a 409, not a wrong
   answer.

## Options considered

- **Redis/BullMQ** — rejected: Hostinger has no Redis and the MariaDB queue
  is a deliberate constraint (ADR-02 stands).
- **Keep the current table and patch guards only** — rejected: the missing
  compose stage, attempts, and renewal are structural, not patches;
  patching preserves the wrong shape.
- **Move queueing to the GPU host (worker pulls from R2/SQS)** — rejected:
  keeps the control plane sovereign and single-source-of-truth, and adds a
  new vendor dependency.

## Consequences

- Migration 003: new columns on `render_jobs` (`executor`,
  `provider_job_id`, `lease_token`, `attempt_count`, `max_attempts`,
  `last_error`, `compose_status`) + `render_job_scenes.refunded_at` (see
  ADR-06) + new tables `job_events` and `workers`; `dead` added to the
  `render_jobs.status` ENUM (or the ENUM becomes VARCHAR + Zod validation —
  see ADR-06/§MariaDB notes; ENUM changes need a migration either way).
- Worker protocol versioned (`X-Nexa-Worker-Proto: 2`); old workers get 426
  on claim until upgraded.
- All queue tests must run against MariaDB (see
  `docs/architecture/mariadb-verification.md` T-3/T-5), not only SQLite,
  because the guard semantics differ by dialect (SQLite serialises via a
  process mutex; MariaDB does not).
- The Studio client must re-fetch job state once on SSE `open`, then apply
  events with `seq` greater than the last applied; polling runs only while
  SSE is down (exponential backoff), not in parallel with a healthy stream.

## What is still unverified without live MariaDB / R2 / keys

- That `FOR UPDATE SKIP LOCKED` + the guarded `UPDATE … WHERE status IN (…)` +
  `affectedRows` discipline holds under 50 concurrent claims (plan T-3).
- That the double-refund / resurrection matrix passes on MariaDB (plan T-5).
- That SSE replay from `job_events` survives a process restart and a
  LiteSpeed reconnect (plan T-7, needs Hostinger staging).
- HeyGen reconciliation polling (needs a HeyGen key; endpoint is v2 today
  and must move to v3/v4).
- Compose throughput/latency at 4K (needs GPU + real scenes).
