import { z } from 'zod';
import {
  MODALITIES,
  RenderJobLeaseSchema,
  RenderJobSchema,
  SseJobEventSchema,
  UsageLedgerEntrySchema,
} from './entitlementsAndJobs.js';

/**
 * Phase 2 contracts (overnight system-design track, branch
 * `feat/overnight-system-design`).
 *
 * Everything in this file is CONTRACT ONLY: Zod shapes for endpoints and
 * tables the backend expert owns the implementation of. Nothing here calls
 * a provider, signs a token, or touches R2. A schema marked
 * `status: 'contract-only'` means: the route/table does not exist yet in
 * `services/control-api`; the backend expert implements it against this
 * shape, and until then the route MUST answer `501 NOT_IMPLEMENTED`
 * (never a fabricated success payload).
 *
 * Sources: `docs/architecture/adr-05-queue.md` … `adr-08-media.md`,
 * `.claude/CONTRACT.md` §3.2, `docs/architecture/p2-interfaces.md`.
 */

// ---------------------------------------------------------------------------
// ADR-07 — Sessions: rotating refresh tokens, SSE tokens, revocation
// ---------------------------------------------------------------------------

/** One row of the proposed `refresh_tokens` table (ADR-07). */
export const RefreshTokenRowSchema = z.object({
  id: z.number().int().positive().optional(),
  user_id: z.number().int().positive(),
  device_fingerprint: z.string().min(8).max(128),
  family_id: z.string().min(1).max(80),
  /** SHA-256 hex of the opaque token. The raw token is never stored. */
  token_hash: z.string().length(64),
  expires_at: z.string(),
  revoked_at: z.string().nullable().optional(),
  replaced_by: z.string().nullable().optional(),
  created_at: z.string(),
});
export type RefreshTokenRow = z.infer<typeof RefreshTokenRowSchema>;

/** `POST /api/auth/refresh` — the refresh token travels as an httpOnly cookie
 *  on web; non-web clients send it in the body field below. */
export const RefreshTokenRequestSchema = z.object({
  refresh_token: z.string().min(32).max(128).optional(),
  device_fingerprint: z.string().min(8).max(128),
});
export type RefreshTokenRequest = z.infer<typeof RefreshTokenRequestSchema>;

export const RefreshTokenResponseSchema = z.object({
  /** Fresh 15-minute access JWT. */
  access_token: z.string().min(1),
  token_type: z.literal('Bearer'),
  expires_in: z.literal(900),
  /** True when the presented refresh token was rotated (old token is now
   *  marked `replaced_by` the new family member). */
  rotated: z.boolean(),
});
export type RefreshTokenResponse = z.infer<typeof RefreshTokenResponseSchema>;

/** `POST /api/auth/logout` — revokes the refresh-token family presented. */
export const LogoutRequestSchema = z.object({
  refresh_token: z.string().min(32).max(128).optional(),
  revoke_all_devices: z.boolean().default(false),
});
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>;

/** `POST /api/auth/revoke-sessions` — bumps `users.token_version`; every
 *  access JWT minted before the bump stops verifying. */
export const RevokeSessionsResponseSchema = z.object({
  user_id: z.number().int().positive(),
  token_version: z.number().int().nonnegative(),
  refresh_families_revoked: z.number().int().nonnegative(),
  device_tokens_revoked: z.number().int().nonnegative(),
});
export type RevokeSessionsResponse = z.infer<typeof RevokeSessionsResponseSchema>;

/** Short-lived, single-job SSE token (ADR-07 / F32). Long-lived credentials
 *  (`nxs_*`, `ndt_*`, access JWTs) MUST NEVER appear in a query string. */
export const SseTokenRequestSchema = z.object({
  job_id: z.string().min(1),
});
export type SseTokenRequest = z.infer<typeof SseTokenRequestSchema>;

export const SseTokenResponseSchema = z.object({
  sse_token: z.string().min(1),
  job_id: z.string().min(1),
  /** 60 seconds; single use, single job. */
  expires_in: z.literal(60),
});
export type SseTokenResponse = z.infer<typeof SseTokenResponseSchema>;

// ---------------------------------------------------------------------------
// ADR-08 — Media plane: media_assets registry + complete-multipart
// ---------------------------------------------------------------------------

export const MediaAssetStatusSchema = z.enum(['uploading', 'staged', 'failed', 'deleted']);
export type MediaAssetStatus = z.infer<typeof MediaAssetStatusSchema>;

/** One row of the proposed `media_assets` table (ADR-08). An asset is
 *  usable as a render input ONLY once `status === 'staged'`. */
export const MediaAssetSchema = z.object({
  id: z.string().min(1),
  user_id: z.number().int().positive(),
  r2_key: z.string().min(1),
  size_bytes: z.number().int().nonnegative(),
  sha256: z.string().length(64).nullable().optional(),
  status: MediaAssetStatusSchema,
  upload_id: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

/** `POST /api/v1/media/complete-multipart` — DECISION: IMPLEMENT (P0, ADR-08).
 *  The server verifies part ETags with real SigV4 `CompleteMultipartUpload`
 *  and only then marks the asset `staged`. Until real SigV4 lands, this
 *  route MUST answer 501; it must never mark an asset staged on the basis
 *  of client-asserted ETags alone. */
export const CompleteMultipartRequestSchema = z.object({
  asset_id: z.string().min(1),
  r2_key: z.string().min(1),
  upload_id: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        etag: z.string().min(1),
      })
    )
    .min(1)
    .max(10_000),
});
export type CompleteMultipartRequest = z.infer<typeof CompleteMultipartRequestSchema>;

export const CompleteMultipartResponseSchema = z.object({
  asset_id: z.string().min(1),
  r2_key: z.string().min(1),
  status: z.literal('staged'),
  size_bytes: z.number().int().nonnegative(),
  sha256: z.string().length(64).nullable().optional(),
});
export type CompleteMultipartResponse = z.infer<typeof CompleteMultipartResponseSchema>;

/** V2 presign response. The current v1 response has no `upload_id`, which
 *  makes a real S3 `CompleteMultipartUpload` impossible — the backend MUST
 *  add it (from a real `CreateMultipartUploadCommand`) when SigV4 lands. */
export const PresignMultipartV2ResponseSchema = z.object({
  asset_id: z.string().min(1),
  r2_key: z.string().min(1),
  bucket: z.string().min(1),
  upload_id: z.string().min(1),
  parts: z.array(
    z.object({
      partNumber: z.number().int().min(1),
      putUrl: z.string().url(),
    })
  ),
});
export type PresignMultipartV2Response = z.infer<typeof PresignMultipartV2ResponseSchema>;

// ---------------------------------------------------------------------------
// Endpoint decisions (§3.2): voice-changer, live-avatar token, voice design,
// admin catalog — all IMPLEMENT, contract-only until the backend lands them.
// ---------------------------------------------------------------------------

/** `POST /api/v1/voices/:id/voice-changer` (STS) — DECISION: IMPLEMENT.
 *  Conversion runs as a render job (`modality: 'voice_clone'`), not a
 *  synchronous call: source clips can be minutes long. Until a real STS
 *  provider (ElevenLabs STS or an OSS worker pipeline) is wired, 501. */
export const VoiceChangerRequestSchema = z.object({
  /** A `staged` media asset (see MediaAssetSchema) holding the source clip. */
  source_asset_id: z.string().min(1),
  target_voice_id: z.string().min(1),
  /** 0 = keep source prosody/timing; 1 = fully adopt the target voice. */
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.75),
  remove_background_noise: z.boolean().default(false),
  idempotency_key: z.string().min(1).max(160).optional(),
});
export type VoiceChangerRequest = z.infer<typeof VoiceChangerRequestSchema>;

export const VoiceChangerResponseSchema = z.object({
  job_id: z.string().min(1),
  status: z.enum(['queued']),
  modality: z.literal('voice_clone'),
  output_asset_id: z.string().nullable(),
  deduplicated: z.boolean().default(false),
});
export type VoiceChangerResponse = z.infer<typeof VoiceChangerResponseSchema>;

/** `POST /api/v1/live-avatar/token` — DECISION: IMPLEMENT.
 *  Canonical path is the one Studio already references
 *  (`LiveAvatarRoom.tsx`). The alias `/api/v1/livekit/token` is REJECTED:
 *  one token endpoint, not two. Requires LiveKit credentials; until then 501. */
export const LiveAvatarTokenRequestSchema = z.object({
  avatar_id: z.string().min(1).optional(),
  agent_workflow_id: z.string().min(1).optional(),
  room_name: z.string().min(1).max(120).optional(),
});
export type LiveAvatarTokenRequest = z.infer<typeof LiveAvatarTokenRequestSchema>;

export const LiveAvatarTokenResponseSchema = z.object({
  token: z.string().min(1),
  ws_url: z.string().url(),
  room_name: z.string().min(1),
  participant_name: z.string().min(1),
  expires_in: z.number().int().positive(),
});
export type LiveAvatarTokenResponse = z.infer<typeof LiveAvatarTokenResponseSchema>;

/** `POST /api/v1/voices/design` — DECISION: IMPLEMENT.
 *  Creates a `voices` row with `category: 'designed'` ONLY after a real
 *  design provider returns a voice id. Until ElevenLabs Voice Design (or an
 *  OSS equivalent) is keyed, 501 — never a clone row with the prompt stuffed
 *  into `description` (the current VoiceLab fake). */
export const VoiceDesignRequestSchema = z.object({
  prompt: z.string().min(1).max(2000),
  reference_audio_asset_id: z.string().min(1).optional(),
  language_code: z.string().min(2).max(10).default('en'),
  name: z.string().min(1).max(120),
});
export type VoiceDesignRequest = z.infer<typeof VoiceDesignRequestSchema>;

export const VoiceDesignResponseSchema = z.object({
  voice_id: z.string().min(1),
  name: z.string().min(1),
  category: z.literal('designed'),
  model_family: z.string().min(1),
  provider_voice_id: z.string().min(1),
  /** Design is provider-side and synchronous today; if a provider ever
   *  makes it async, this becomes `pending` + a job id — do not fake it. */
  status: z.enum(['ready', 'pending']),
  job_id: z.string().nullable().optional(),
});
export type VoiceDesignResponse = z.infer<typeof VoiceDesignResponseSchema>;

/** `GET /api/admin/catalog` — DECISION: IMPLEMENT (new endpoint, admin/root
 *  realm only). Fixes P0-10 (admin catalog permanently empty) WITHOUT
 *  widening `/api/v1/*` read routes to admin/root tokens: the catalog is a
 *  read-only projection served from the admin realm. */
export const AdminCatalogResponseSchema = z.object({
  models: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      modality: z.enum(MODALITIES),
      provider_id: z.number().int().positive().nullable().optional(),
      enabled: z.boolean(),
    })
  ),
  voices: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      category: z.enum(['stock', 'instant_clone', 'pro_clone', 'designed', 'remixed']),
      language_code: z.string().min(1),
      is_public: z.boolean(),
      owner_user_id: z.number().int().positive().nullable().optional(),
    })
  ),
  avatars: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      kind: z.enum(['stock', 'digital_twin', 'photo_avatar']),
      consent_status: z.enum(['pending_consent', 'pending_review', 'approved', 'rejected']),
      owner_user_id: z.number().int().positive().nullable().optional(),
    })
  ),
});
export type AdminCatalogResponse = z.infer<typeof AdminCatalogResponseSchema>;

// ---------------------------------------------------------------------------
// ADR-05/ADR-06 — Queue + ledger: job_events, user_balances, lease heartbeat,
// worker registry. All tables/columns PROPOSED — the backend expert owns the
// migration (003); names below are the contract, not yet the database.
// ---------------------------------------------------------------------------

/** One row of the proposed `job_events` table (ADR-05): the persistent,
 *  append-only audit log that replaces the in-process SSE ring buffer as
 *  the source of truth for replay. `seq` is monotonic per job forever —
 *  it MUST NOT be recomputed from a capped array length (the F13 bug). */
export const JobEventRowSchema = z.object({
  id: z.number().int().positive().optional(),
  job_id: z.string().min(1),
  seq: z.number().int().positive(),
  event: z.enum([
    'job_queued',
    'job_leased',
    'scene_completed',
    'scene_failed',
    'job_completed',
    'job_partial_failed',
    'job_failed',
    'job_cancelled',
    'job_resumed',
    'job_dead',
    'usage_refunded',
    'job_compose_started',
    'job_compose_completed',
  ]),
  progress_pct: z.number().min(0).max(100),
  scene_idx: z.number().int().nonnegative().nullable().optional(),
  r2_key: z.string().nullable().optional(),
  refunded_units: z.number().int().nonnegative().nullable().optional(),
  actor: z.enum(['user', 'worker', 'admin', 'system']),
  created_at: z.string(),
});
export type JobEventRow = z.infer<typeof JobEventRowSchema>;

/** V2 SSE event: the v1 `SseJobEventSchema` omits `job_cancelled` although
 *  `cancelJob` emits it — a contract bug (code review P1-32). V2 adds the
 *  missing event plus the compose/dead lifecycle events from ADR-05. */
export const SseJobEventV2Schema = SseJobEventSchema.extend({
  event: z.enum([
    'job_queued',
    'job_leased',
    'scene_completed',
    'scene_failed',
    'job_completed',
    'job_partial_failed',
    'job_failed',
    'job_cancelled',
    'job_resumed',
    'job_dead',
    'usage_refunded',
    'job_compose_started',
    'job_compose_completed',
  ]),
});
export type SseJobEventV2 = z.infer<typeof SseJobEventV2Schema>;

/** `render_jobs` as ADR-05 reshapes it. All new fields are optional here so
 *  v1 rows still parse; the backend migration (003) makes them NOT NULL
 *  with defaults once it lands. */
export const RenderJobV2Schema = RenderJobSchema.extend({
  status: z
    .enum([
      'queued',
      'leased',
      'running',
      'completed',
      'partial_failed',
      'failed',
      'cancelled',
      'dead',
    ])
    .default('queued'),
  /** Exactly one executor per job, chosen at enqueue (ADR-05/F07). A job is
   *  never BOTH HeyGen-dispatched and worker-claimed. */
  executor: z.enum(['oss_worker', 'heygen_async', 'serverless']).default('oss_worker'),
  /** Provider-side job id for `heygen_async` jobs; null otherwise. */
  provider_job_id: z.string().nullable().optional(),
  /** Opaque per-claim token; checkpoint/fail/complete must present it
   *  (a stale worker after re-claim cannot act). */
  lease_token: z.string().nullable().optional(),
  attempt_count: z.number().int().nonnegative().default(0),
  max_attempts: z.number().int().positive().default(3),
  last_error: z.string().nullable().optional(),
  /** Compose stage (ADR-05/F24): the single watchable output exists only
   *  after compose; before that the job exposes per-scene keys only. */
  compose_status: z.enum(['pending', 'running', 'completed', 'failed']).default('pending'),
  scene_r2_keys: z.array(z.string()).default([]),
});
export type RenderJobV2 = z.infer<typeof RenderJobV2Schema>;

/** Claim response v2: lease token + cost-scaled TTL + attempt accounting. */
export const RenderJobLeaseV2Schema = RenderJobLeaseSchema.extend({
  lease_token: z.string().min(1),
  /** Seconds until this lease expires (cost-scaled, min 300 — never the
   *  flat 2 minutes of v1). */
  ttl_seconds: z.number().int().min(300),
  attempt_count: z.number().int().nonnegative(),
  max_attempts: z.number().int().positive(),
});
export type RenderJobLeaseV2 = z.infer<typeof RenderJobLeaseV2Schema>;

/** `POST /api/worker/leases/:id/heartbeat` (ADR-05/F03) — extends
 *  `lease_expires_at` by the lease TTL. Owner-only: the lease token must
 *  match the current claim, or 403. The worker calls this every TTL/3
 *  during render and upload. */
export const LeaseHeartbeatRequestSchema = z.object({
  lease_token: z.string().min(1),
  /** Optional per-scene progress so a crash resumes from the last
   *  checkpoint instead of re-rendering the whole scene (F20). */
  scene_idx: z.number().int().nonnegative().optional(),
  progress_pct: z.number().min(0).max(100).optional(),
});
export type LeaseHeartbeatRequest = z.infer<typeof LeaseHeartbeatRequestSchema>;

export const LeaseHeartbeatResponseSchema = z.object({
  job_id: z.string().min(1),
  lease_expires_at: z.string(),
  ttl_seconds: z.number().int().positive(),
});
export type LeaseHeartbeatResponse = z.infer<typeof LeaseHeartbeatResponseSchema>;

/** One row of the proposed `workers` table (ADR-05/F19/F20): per-worker
 *  identity replaces the single shared `WORKER_HMAC_SECRET`. */
export const WorkerRegistrationSchema = z.object({
  worker_id: z.string().min(1).max(80),
  /** SHA-256 hex of the per-worker secret. The raw secret is never stored. */
  secret_hash: z.string().length(64),
  capabilities: z.array(z.enum(MODALITIES)).min(1),
  enabled: z.boolean().default(true),
  last_seen_at: z.string().nullable().optional(),
});
export type WorkerRegistration = z.infer<typeof WorkerRegistrationSchema>;

/** `POST /api/worker/heartbeat` (F20) — worker liveness for the admin
 *  Render Queue Monitor; a worker that stops heartbeating is shown dead,
 *  not idle. */
export const WorkerHeartbeatRequestSchema = z.object({
  worker_id: z.string().min(1),
  capabilities: z.array(z.enum(MODALITIES)).min(1),
  active_job_ids: z.array(z.string()).default([]),
  gpu_free_vram_mb: z.number().int().nonnegative().nullable().optional(),
});
export type WorkerHeartbeatRequest = z.infer<typeof WorkerHeartbeatRequestSchema>;

export const WorkerHeartbeatResponseSchema = z.object({
  worker_id: z.string().min(1),
  accepted: z.literal(true),
  server_time: z.string(),
});
export type WorkerHeartbeatResponse = z.infer<typeof WorkerHeartbeatResponseSchema>;

/** One row of the proposed `user_balances` table (ADR-06): the atomic
 *  admission gate. The ledger stays the append-only audit; this row is
 *  the source of truth for "can this user hold N more units". */
export const UserBalanceSchema = z.object({
  user_id: z.number().int().positive(),
  granted: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
  settled: z.number().int().nonnegative(),
  refunded: z.number().int().nonnegative(),
  /** Optimistic-concurrency guard for the backfill/migration only; the
   *  admission gate itself is the atomic conditional UPDATE. */
  version: z.number().int().nonnegative(),
  updated_at: z.string(),
});
export type UserBalance = z.infer<typeof UserBalanceSchema>;

/** Ledger entry v2: the v1 `UsageLedgerEntrySchema.modality` rejects the
 *  `'all'` modality the code actually writes for grant rows (code review
 *  P1-32). Grants are not tied to one modality; the schema now says so. */
export const LedgerModalitySchema = z.enum([...MODALITIES, 'all']);
export type LedgerModality = z.infer<typeof LedgerModalitySchema>;

export const UsageLedgerEntryV2Schema = UsageLedgerEntrySchema.extend({
  modality: LedgerModalitySchema,
  /** Idempotency for refunds (ADR-06): at most one refund row per
   *  (job_id, scene_idx, reason). A second refund attempt is a no-op. */
  refund_id: z.string().nullable().optional(),
});
export type UsageLedgerEntryV2 = z.infer<typeof UsageLedgerEntryV2Schema>;

// ---------------------------------------------------------------------------
// Consent ownership (security round 2 + F15). Server-computed evidence only.
// ---------------------------------------------------------------------------

/** Consent verification as the server must store it. The v1 shape accepts
 *  client-supplied `face_match_score` (defaulting to 0.94) — this v2 shape
 *  forbids that: scores are server-computed, the consent video must be a
 *  `staged` asset owned by the same user, and `verification_method`
 *  records HOW the scores were produced. A row with
 *  `verification_method: 'pending'` is honest about being unverified. */
export const ConsentVerificationV2Schema = z.object({
  avatar_id: z.string().min(1),
  user_id: z.number().int().positive(),
  /** Must equal the avatar's `user_id` — consent checks ownership, not
   *  just approval (security round 2). */
  avatar_owner_user_id: z.number().int().positive(),
  consent_video_asset_id: z.string().min(1),
  spoken_transcript: z.string().min(1),
  expected_phrase: z.string().min(1),
  /** Order-sensitive STT-vs-phrase score, computed server-side. */
  phrase_match_score: z.number().min(0).max(1),
  /** Face-embedding match against training media, computed server-side. */
  face_match_score: z.number().min(0).max(1),
  verification_method: z.enum(['server_stt_face_match', 'pending']),
  status: z.enum(['pending_review', 'approved', 'rejected']),
  reviewed_by: z.number().int().positive().nullable().optional(),
  review_reason: z.string().nullable().optional(),
  created_at: z.string(),
});
export type ConsentVerificationV2 = z.infer<typeof ConsentVerificationV2Schema>;

// ---------------------------------------------------------------------------
// P2 interfaces (Phase 3 build targets — schemas + endpoint shapes ONLY.
// No fake implementations. See docs/architecture/p2-interfaces.md.)
// ---------------------------------------------------------------------------

/** Real avatar video (P2-1). The worker MUST load a real lip-sync model
 *  (MuseTalk / LatentSync / LivePortrait) when CUDA weights are present
 *  and FAIL the scene (never render a colour card) when they are absent.
 *  `simulated` is always false in a real response; a placeholder render
 *  is a 501, not a video. */
export const AvatarVideoRenderRequestSchema = z.object({
  job_id: z.string().min(1).optional(),
  avatar_id: z.string().min(1),
  look_id: z.string().min(1).optional(),
  voice_id: z.string().min(1),
  text: z.string().min(1).max(100_000),
  engine: z.enum(['musetalk_1_5', 'latentsync', 'liveportrait', 'heygen_avatar_6']),
  resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
  aspect_ratio: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
  fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30),
  idempotency_key: z.string().min(1).max(160).optional(),
});
export type AvatarVideoRenderRequest = z.infer<typeof AvatarVideoRenderRequestSchema>;

export const AvatarVideoRenderResponseSchema = z.object({
  job_id: z.string().min(1),
  status: z.enum(['queued', 'completed']),
  engine: z.enum(['musetalk_1_5', 'latentsync', 'liveportrait', 'heygen_avatar_6']),
  output_r2_key: z.string().nullable(),
  scene_r2_keys: z.array(z.string()).default([]),
  /** Honest labelling: a real render reports false. There is no true
   *  value for this field in a shipped response — a placeholder is a 501. */
  simulated: z.literal(false),
});
export type AvatarVideoRenderResponse = z.infer<typeof AvatarVideoRenderResponseSchema>;

/** End-to-end video translate (P2-2). One pipeline, five stages, each
 *  independently observable and retryable; the v1 "one hardcoded segment"
 *  response is deleted, not extended. */
export const TranslateStageSchema = z.enum([
  'stt',
  'translate',
  'tts',
  'lipsync',
  'compose',
]);
export type TranslateStage = z.infer<typeof TranslateStageSchema>;

export const TranslateStageStatusSchema = z.object({
  stage: TranslateStageSchema,
  status: z.enum(['pending', 'running', 'completed', 'failed', 'skipped']),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  output_asset_id: z.string().nullable().optional(),
});
export type TranslateStageStatus = z.infer<typeof TranslateStageStatusSchema>;

export const VideoTranslateJobSchema = z.object({
  id: z.string().min(1),
  user_id: z.number().int().positive(),
  source_asset_id: z.string().min(1),
  source_language: z.string().min(2).max(10),
  target_language: z.string().min(2).max(10),
  preserve_voice: z.boolean().default(true),
  proofread_first: z.boolean().default(true),
  stages: z.array(TranslateStageStatusSchema).length(5),
  segments: z.array(
    z.object({
      segment_idx: z.number().int().nonnegative(),
      source_text: z.string(),
      translated_text: z.string(),
      start_ms: z.number().int().nonnegative(),
      end_ms: z.number().int().nonnegative(),
      approved: z.boolean().default(false),
    })
  ),
  output_asset_id: z.string().nullable().optional(),
  created_at: z.string(),
});
export type VideoTranslateJob = z.infer<typeof VideoTranslateJobSchema>;

/** Agent runtime (P2-3). The graph (`AgentWorkflowRequestSchema`) is the
 *  CONFIG; these schemas are the RUNTIME: a live session in a LiveKit room
 *  (or HTTP fallback) running STT → LLM → TTS with tool calls. Eval is
 *  scored against `AgentEvalScenarioSchema` (`expected_must_contain` /
 *  `forbidden_phrases`) — never a hardcoded `passed: true`. */
export const AgentSessionStartRequestSchema = z.object({
  workflow_id: z.string().min(1),
  channel: z.enum(['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud']),
  room_name: z.string().min(1).max(120).optional(),
  /** End-user identity for the session (never a staff credential). */
  participant_name: z.string().min(1).max(120).optional(),
});
export type AgentSessionStartRequest = z.infer<typeof AgentSessionStartRequestSchema>;

export const AgentSessionSchema = z.object({
  session_id: z.string().min(1),
  workflow_id: z.string().min(1),
  channel: z.enum(['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud']),
  room_name: z.string().nullable().optional(),
  livekit_token: z.string().nullable().optional(),
  status: z.enum(['starting', 'active', 'ended', 'failed']),
  started_at: z.string(),
  ended_at: z.string().nullable().optional(),
});
export type AgentSession = z.infer<typeof AgentSessionSchema>;

export const AgentRuntimeTurnSchema = z.object({
  session_id: z.string().min(1),
  turn_idx: z.number().int().nonnegative(),
  speaker: z.enum(['user', 'agent']),
  /** STT transcript (user) or LLM text (agent) — never typed-in text
   *  presented as transcribed audio. */
  text: z.string(),
  audio_asset_id: z.string().nullable().optional(),
  tool_calls: z
    .array(
      z.object({
        tool_name: z.string().min(1),
        kind: z.enum(['webhook', 'mcp', 'rag_kb']),
        arguments_json: z.string(),
        result_json: z.string().nullable().optional(),
        status: z.enum(['called', 'succeeded', 'failed']),
      })
    )
    .default([]),
  latency_ms: z.number().int().nonnegative().optional(),
  created_at: z.string(),
});
export type AgentRuntimeTurn = z.infer<typeof AgentRuntimeTurnSchema>;

export const AgentEvalResultSchema = z.object({
  workflow_id: z.string().min(1),
  scenario_id: z.string().min(1),
  passed: z.boolean(),
  must_contain_hits: z.array(z.string()).default([]),
  must_contain_misses: z.array(z.string()).default([]),
  forbidden_hits: z.array(z.string()).default([]),
  reply: z.string(),
  latency_ms: z.number().int().nonnegative(),
  evaluated_at: z.string(),
});
export type AgentEvalResult = z.infer<typeof AgentEvalResultSchema>;

// (Plan tiers live in entitlementsAndJobs.ts; a license must resolve them
// from the user's ACTUAL subscription per ADR-07 — never hardcoded defaults.)
