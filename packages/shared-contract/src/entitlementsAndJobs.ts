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

export const RenderJobStatusSchema = z.enum([
  'queued',
  'leased',
  'running',
  'completed',
  'partial_failed',
  'failed',
  'cancelled',
]);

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
