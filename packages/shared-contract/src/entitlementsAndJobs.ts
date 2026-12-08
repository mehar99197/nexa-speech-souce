import { z } from 'zod';

export const MODALITIES = [
  'tts',
  'voice_clone',
  'stt',
  'avatar_video',
  'video_translate',
  'music_sfx',
  'image_broll',
  'llm',
  'live_avatar',
] as const;

export const PROVIDER_DRIVERS = [
  'heygen_v3',
  'elevenlabs_v1',
  'fal',
  'replicate',
  'runpod',
  'openai_compat',
  'cli_bridge',
  'edge_tts',
  'oss_gpu_worker',
] as const;

export const PLAN_TIERS = ['free', 'creator', 'pro', 'team', 'enterprise'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const EntitlementFeaturesSchema = z.object({
  maxResolution: z.enum(['720p', '1080p', '2k', '4k']).default('4k'),
  customDigitalTwins: z.boolean().default(true),
  pvcCloning: z.boolean().default(true),
  c2paSigning: z.boolean().default(true),
  removeWatermark: z.boolean().default(true),
  monthlyCredits: z.number().int().nonnegative().default(100_000),
  seats: z.number().int().positive().default(1),
});

export type EntitlementFeatures = z.infer<typeof EntitlementFeaturesSchema>;

/**
 * Stage 3 Commercial Plan Tier Matrix (inactive for paywalling until Stage 3
 * Stripe billing is enabled; used for entitlement token shape & Stage 3 catalog).
 */
export const STAGE3_PLAN_CATALOG: Record<PlanTier, {
  tier: PlanTier;
  name: string;
  monthlyUsd: number;
  features: EntitlementFeatures;
}> = {
  free: {
    tier: 'free',
    name: 'Free Starter',
    monthlyUsd: 0,
    features: {
      maxResolution: '720p',
      customDigitalTwins: false,
      pvcCloning: false,
      c2paSigning: false,
      removeWatermark: false,
      monthlyCredits: 10_000,
      seats: 1,
    },
  },
  creator: {
    tier: 'creator',
    name: 'Creator',
    monthlyUsd: 29,
    features: {
      maxResolution: '1080p',
      customDigitalTwins: true,
      pvcCloning: false,
      c2paSigning: true,
      removeWatermark: true,
      monthlyCredits: 100_000,
      seats: 1,
    },
  },
  pro: {
    tier: 'pro',
    name: 'Pro Studio 4K',
    monthlyUsd: 99,
    features: {
      maxResolution: '4k',
      customDigitalTwins: true,
      pvcCloning: true,
      c2paSigning: true,
      removeWatermark: true,
      monthlyCredits: 500_000,
      seats: 3,
    },
  },
  team: {
    tier: 'team',
    name: 'Team Mesh',
    monthlyUsd: 249,
    features: {
      maxResolution: '4k',
      customDigitalTwins: true,
      pvcCloning: true,
      c2paSigning: true,
      removeWatermark: true,
      monthlyCredits: 2_000_000,
      seats: 10,
    },
  },
  enterprise: {
    tier: 'enterprise',
    name: 'Enterprise Sovereign',
    monthlyUsd: 999,
    features: {
      maxResolution: '4k',
      customDigitalTwins: true,
      pvcCloning: true,
      c2paSigning: true,
      removeWatermark: true,
      monthlyCredits: 10_000_000,
      seats: 100,
    },
  },
};

export const LicenseTokenClaimsSchema = z.object({
  iss: z.literal('nexaspeech-control'),
  typ: z.literal('license'),
  product: z.literal('nexaspeech'),
  sub: z.string().min(1),
  acct: z.number().int().positive(),
  device: z.string().min(8),
  plan: z.enum(PLAN_TIERS),
  features: EntitlementFeaturesSchema,
  iat: z.number().int(),
  exp: z.number().int(),
});

/**
 * Canonical name for the license-token claims (see PLAN.md Milestone 1.1).
 * Minted by `services/control-api` (`signLicenseToken`, 15-minute Ed25519
 * JWT) and verified offline by the Tauri Rust `ed25519-dalek` guard.
 */
export const LicenseClaimsSchema = LicenseTokenClaimsSchema;
export type LicenseClaims = z.infer<typeof LicenseClaimsSchema>;
export type LicenseTokenClaims = z.infer<typeof LicenseTokenClaimsSchema>;

/** License token TTL: 15 minutes (900s), matching `LICENSE_TOKEN_TTL_SECONDS`. */
export const LICENSE_TOKEN_TTL_SECONDS = 15 * 60;

export const RenderJobStatusSchema = z.enum([
  'queued',
  'leased',
  'running',
  'completed',
  'partial_failed',
  'failed',
  'cancelled',
]);

/** Per-scene checkpoint status in `render_job_scenes` (MariaDB 11.8). */
export const RenderJobSceneStatusSchema = z.enum(['queued', 'completed', 'failed', 'refunded']);

export const RenderJobSceneSchema = z.object({
  id: z.number().int().positive().optional(),
  job_id: z.string().min(1),
  scene_idx: z.number().int().nonnegative(),
  scene_id: z.string().min(1),
  /** SHA-256 of `model + voice + settings + text + avatar_look` (see canonicalSceneCheckpointInput). */
  content_hash: z.string().length(64),
  units: z.number().int().nonnegative().default(100),
  status: RenderJobSceneStatusSchema.default('queued'),
  r2_key: z.string().nullable().optional(),
  c2pa_manifest_json: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});

export type RenderJobScene = z.infer<typeof RenderJobSceneSchema>;

/**
 * Render job record — mirrors the `render_jobs` table (migration
 * `001_initial_mariadb118.sql`) as read back by `RenderJobQueue`.
 * `payload_json` holds the original submission payload (scenes, text, settings);
 * `c2pa_manifest_json` holds the C2PA manifest once the job completes.
 */
export const RenderJobSchema = z.object({
  id: z.string().min(1),
  user_id: z.number().int().positive(),
  project_id: z.string().nullable().optional(),
  modality: z.enum(MODALITIES),
  status: RenderJobStatusSchema.default('queued'),
  idempotency_key: z.string().nullable().optional(),
  provider_id: z.number().int().positive().nullable().optional(),
  worker_id: z.string().nullable().optional(),
  priority: z.number().int().default(10),
  lease_expires_at: z.string().nullable().optional(),
  progress_pct: z.number().int().min(0).max(100).default(0),
  total_scenes: z.number().int().nonnegative().default(1),
  completed_scenes: z.number().int().nonnegative().default(0),
  payload_json: z.string().default('{}'),
  output_r2_key: z.string().nullable().optional(),
  c2pa_manifest_json: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type RenderJob = z.infer<typeof RenderJobSchema>;

/**
 * `POST /api/v1/text_draft.generate` (and other render submissions) enqueue
 * request — mirrors `RenderJobQueue.enqueueJob` parameters. `idempotency_key`
 * deduplicates (`retries: 0`); scenes already completed under the same
 * `content_hash` are served from the R2 cache and charged 0 units.
 */
export const RenderJobCreateRequestSchema = z.object({
  project_id: z.string().nullable().optional(),
  modality: z.enum(MODALITIES).default('avatar_video'),
  idempotency_key: z.string().min(1).max(160).optional(),
  priority: z.number().int().min(1).max(100).default(10),
  scenes: z.array(z.object({
    scene_id: z.string().min(1),
    text: z.string().default(''),
    voice_id: z.string().optional(),
    avatar_engine: z.string().optional(),
    look_id: z.string().optional(),
    avatar_id: z.string().optional(),
    settings: z.record(z.unknown()).optional(),
    units: z.number().int().positive().max(100_000).optional(),
    content_hash: z.string().length(64).optional(),
  })).min(1).max(200),
  payload: z.record(z.unknown()).default({}),
});

export type RenderJobCreateRequest = z.infer<typeof RenderJobCreateRequestSchema>;

/**
 * Lease claim response handed to a GPU worker by
 * `POST /api/worker/leases/claim` (`RenderJobQueue.claimLeases`).
 * Leases last 2 minutes (`LEASE_DURATION_MS`); expired leases are
 * re-claimable via `FOR UPDATE SKIP LOCKED`. `presigned_put_url` is the
 * direct-to-R2 upload target for the rendered scene output.
 */
export const RenderJobLeaseSchema = z.object({
  job_id: z.string().min(1),
  modality: z.enum(MODALITIES),
  resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
  lease_expires_at: z.string(),
  scenes: z.array(z.object({
    scene_idx: z.number().int().nonnegative(),
    scene_id: z.string().min(1),
    content_hash: z.string().length(64),
    status: RenderJobSceneStatusSchema,
    text: z.string().default(''),
    voice_id: z.string().default('voice_aria_v4'),
    avatar_engine: z.string().default('musetalk_oss'),
    r2_key: z.string(),
    presigned_put_url: z.string().url(),
  })).min(1),
});

export type RenderJobLease = z.infer<typeof RenderJobLeaseSchema>;

/** Double-entry usage ledger entry types (`ai_usage_ledger`). */
export const UsageLedgerEntryTypeSchema = z.enum(['hold', 'settle', 'refund', 'admin_grant', 'admin_adjust']);

/**
 * Append-only `ai_usage_ledger` row. Balance rule (see `UsageLedger`):
 * `available = min(hard_limit, granted) - (held + settled - refunded)`,
 * where `granted` sums `admin_grant` + `admin_adjust` units.
 */
export const UsageLedgerEntrySchema = z.object({
  id: z.number().int().positive().optional(),
  user_id: z.number().int().positive(),
  entry_type: UsageLedgerEntryTypeSchema,
  modality: z.enum(MODALITIES),
  units: z.number().int(),
  provider_id: z.number().int().positive().nullable().optional(),
  job_id: z.string().nullable().optional(),
  scene_idx: z.number().int().nonnegative().nullable().optional(),
  note: z.string().max(255).nullable().optional(),
  created_at: z.string(),
});

export type UsageLedgerEntry = z.infer<typeof UsageLedgerEntrySchema>;

export const SseJobEventSchema = z.object({
  seq: z.number().int().positive(),
  job_id: z.string().min(1),
  event: z.enum([
    'job_queued',
    'job_leased',
    'scene_completed',
    'scene_failed',
    'job_completed',
    'job_partial_failed',
    'job_failed',
    'job_resumed',
    'usage_refunded',
  ]),
  progress_pct: z.number().min(0).max(100),
  scene_idx: z.number().int().nonnegative().optional(),
  r2_key: z.string().optional(),
  preview_url: z.string().optional(),
  refunded_units: z.number().nonnegative().optional(),
  timestamp: z.string(),
});

/**
 * Deterministic FNV-1a / WebCrypto-friendly canonical string builder for scene
 * & turn content-addressed checkpointing: `model + voice + settings + text + avatar_look`.
 */
export function canonicalSceneCheckpointInput(params: {
  model: string;
  voice: string;
  settings: unknown;
  text: string;
  avatar_look?: string;
}): string {
  const sortedSettings = JSON.stringify(
    params.settings && typeof params.settings === 'object'
      ? Object.keys(params.settings as Record<string, unknown>)
          .sort()
          .reduce<Record<string, unknown>>((acc, k) => {
            acc[k] = (params.settings as Record<string, unknown>)[k];
            return acc;
          }, {})
      : {}
  );
  return [
    params.model.trim(),
    params.voice.trim(),
    sortedSettings,
    params.text,
    (params.avatar_look || '').trim(),
  ].join('|');
}
