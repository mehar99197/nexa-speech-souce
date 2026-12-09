# ADR-08 — Media plane: real SigV4 presigning, a `media_assets` registry, and a compose-aware worker contract

- **Status:** Proposed (Phase 2, P0).
- **Date:** 2026-12-09. **Author:** overnight system-design track.
- **Sources:** system-design exploration F04, F22, F24; code review P1-05;
  competitor exploration (R2 presigning is the P0 that breaks the whole
  5 GiB upload story).

## Context

Presigning is a stub, worker upload URLs are unsigned, there is no
complete-multipart step, no asset registry, no existence check before
enqueue, and the worker loads whole files into RAM. Concretely, at main
HEAD `30c6fa6`:

- `POST /api/v1/media/presign-multipart` builds
  `` `${R2_PUBLIC_BASE_URL}/multipart/${r2Key}?partNumber=N&sig=${signUploadPart(…)}` ``
  — `signUploadPart` is an HMAC nothing validates ("STUB signatures … no
  storage backend validates them today", comment at `studioV1.js` top).
  `R2_PUBLIC_BASE_URL` defaults to `https://media.nexaspeech.local`.
- Claim responses hand workers
  `` `${R2_PUBLIC_BASE_URL}/upload/${r2Key}` `` with **no signature at all**
  (`RenderJobQueue.js:259`).
- There is no `complete-multipart` endpoint: the client PUTs parts and then
  just *treats the key as staged* (`apps/studio/src/lib/r2Multipart.ts`).
  Real S3 multipart requires Create → UploadPart (real SigV4 presigned
  URLs) → CompleteMultipartUpload (with ETags); none exists. The v1 presign
  response also has no `upload_id`, which makes a real complete impossible
  without a response change.
- `/media/ephemeral-ref` returns an unauthenticated PUT URL with a claimed
  600 s expiry enforced nowhere.
- `POST /api/v1/video_translate/create` accepts any `source_r2_key` string —
  no check the object exists in R2, no size/duration validation — and the
  worker downloads it whole into RAM (a 5 GiB source OOMs the worker).
- No `HEAD`-check at enqueue, no per-user storage accounting, no lifecycle
  rule for aborted multipart uploads (which R2 bills for).

## Decision

1. **Server is the only presigner** (AWS SDK v3, SigV4, R2/S3): part PUT
   URLs (15 min), worker PUT URLs (per-lease, bound to the exact `r2_key`,
   30 min), GET URLs (5 min, signed — no public bucket). R2 credentials
   live in server env only, never in the client, never in the worker's
   environment beyond what the presigned URL itself carries.
2. **New `media_assets` table** (`MediaAssetSchema`):
   `id, user_id, r2_key, size_bytes, sha256, status: uploading|staged|
   failed|deleted, upload_id, created_at, updated_at`. Upload completes
   only via `POST /api/v1/media/complete-multipart`
   (`CompleteMultipartRequestSchema` /
   `CompleteMultipartResponseSchema`): the server verifies part ETags via
   `CompleteMultipartUploadCommand`, then marks the asset `staged`.
   Enqueue requires `staged` assets (server-side `HeadObject` proof).
   The presign response becomes `PresignMultipartV2ResponseSchema`, which
   adds the `upload_id` v1 omits.
3. **Worker contract v2:** streaming/chunked transfer (no whole-file RAM),
   per-scene progress heartbeats (see ADR-05 lease heartbeat), upload-then-
   checkpoint ordering (checkpoint only after R2 confirms the bytes), and a
   `compose` task type (see ADR-05).
4. **R2 lifecycle:** abort incomplete multipart uploads after 24 h;
   per-user storage quota in `user_balances` (ADR-06).
5. **Until SigV4 lands:** cap uploads at single-part PUT and say so in the
   contract and the Studio UI. The stub `sig=` parameter must be removed,
   not left as a decoration — an unvalidated signature is not a signature.

## Options considered

- **Proxy uploads through the API** — rejected: Hostinger thread/pool
  limits and LiteSpeed timeouts make multi-GB proxying a non-starter
  (ADR-02).
- **Keep the HMAC stub and "validate later"** — rejected: an unvalidated
  signature is not a signature; the stub has already shipped as if it
  were real.
- **Public bucket + obscured keys** — rejected: keys are guessable in
  structure and appear in SSE payloads.

## Consequences

- R2 credentials move to server env only; Studio's uploader is rewritten
  against the complete-multipart endpoint; the worker's upload path is
  rewritten for streaming; a migration backfills `media_assets` for
  existing keys (or marks them legacy — existing keys were never verified
  to exist, so backfill-as-`staged` would launder the stub; prefer legacy
  status + re-upload).
- `video_translate/create` and every other enqueue path gain a
  server-side `HeadObject` existence/size check before any quota hold is
  placed — a missing source fails fast with 404, not after a hold and a
  claim.
- The 5 GiB / 16 MiB-part / 320-part shape stays (it is the only part of
  the upload story that was already right).

## What is still unverified without live MariaDB / R2 / keys

- Everything in this ADR, end to end: presign → upload 5 GiB in 16 MiB
  parts → complete → `HeadObject` → download; abort path leaves no
  billable parts after the lifecycle rule fires (plan T-8, needs real R2).
- That SigV4 presigned URLs survive LiteSpeed + `api-proxy.php` untouched
  (query-string signing is sensitive to proxy rewriting — H07 family).
- Per-user storage quota enforcement against real bucket usage (R2 has no
  server-side per-prefix quota; the quota is enforced by the control API
  at presign/complete time, and a user who uploads outside the API can
  exceed it — document the gap).
- Who owns the R2 credentials and their rotation (open question for the
  user; needed before this ADR can land).
