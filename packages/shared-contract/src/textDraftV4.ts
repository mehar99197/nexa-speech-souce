import { z } from 'zod';

export const MAX_BEACON_AUTOSAVE_BYTES = 48 * 1024; // 49,152 bytes (<48 KiB keepalive cap)

export const AVATAR_ENGINES = [
  'nexa_avatar_6_2k',
  'nexa_avatar_iv_quality',
  'nexa_avatar_iv_turbo',
  'expressive_full_body',
  'talking_photo',
  'video_ref',
  'musetalk_oss',
  'liveportrait_oss',
  'latentsync_oss',
  'cinematic_broll',
] as const;

export const WordTimestampSchema = z.object({
  word: z.string(),
  script_id: z.string().min(1),
  start_ms: z.number().nonnegative(),
  end_ms: z.number().nonnegative(),
}).refine((w) => w.end_ms >= w.start_ms, {
  message: 'WordTimestamp end_ms must be >= start_ms',
});

export const SceneAlignmentSchema = z.object({
  alignment_info: z.object({
    start: z.object({ script_id: z.string().min(1) }),
    end: z.object({ script_id: z.string().min(1) }),
  }),
});

export const NonBlobUrlSchema = z
  .string()
  .refine((u) => !u.trim().toLowerCase().startsWith('blob:'), 'blob: URLs forbidden in persisted drafts')
  .pipe(z.string().url());

export const HyperframesLayerSchema = z.object({
  layer_id: z.string().min(1),
  template_id: z.string().min(1),
  props: z.record(z.unknown()).default({}),
});

export const StudioSceneV4Schema = z.object({
  scene_id: z.string().min(1),
  avatar_engine: z.enum(AVATAR_ENGINES),
  avatar_id: z.string().optional(),
  look_id: z.string().optional(),
  background: z.record(z.unknown()).default({ type: 'color', value: '#0f172a' }),
  visual_elements: z.array(z.record(z.unknown())).default([]),
  hyperframes_layers: z.array(HyperframesLayerSchema).default([]),
});

export const ScriptElementV4Schema = z.object({
  script_id: z.string().min(1),
  speaker_voice_id: z.string().min(1),
  text: z.string(),
  acting_tags: z.array(z.string()).default([]),
});

export const TextDraftV4Schema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  video_output: z.object({
    resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
    aspect_ratio: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
    fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30),
    sign_with_c2pa: z.boolean().default(true),
  }),
  metadata: z.array(z.object({
    element_id: z.string().min(1),
    type: z.enum(['tts', 'audio', 'dialogue', 'music']),
    r2_key: z.string().optional(),
    url: NonBlobUrlSchema,
    word_timestamps: z.array(WordTimestampSchema).default([]),
  })).default([]),
  text_draft: z.object({
    scenes: z.array(StudioSceneV4Schema).min(1),
    script: z.object({
      elements: z.array(ScriptElementV4Schema).min(1),
      brand_kit_id: z.string().optional(),
      brand_voice_id: z.string().optional(),
    }),
    alignments: z.record(SceneAlignmentSchema),
    background_audio: z.object({
      r2_key: z.string().optional(),
      ducking_db: z.number().min(-36).max(0).default(-14),
    }).optional(),
  }),
}).superRefine((draft, ctx) => {
  const validScriptIds = new Set(draft.text_draft.script.elements.map((e) => e.script_id));
  for (const m of draft.metadata) {
    for (const wt of m.word_timestamps) {
      validScriptIds.add(wt.script_id);
    }
  }
  for (const [sceneId, alignment] of Object.entries(draft.text_draft.alignments)) {
    if (!validScriptIds.has(alignment.alignment_info.start.script_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text_draft', 'alignments', sceneId, 'alignment_info', 'start', 'script_id'],
        message: `Unknown start script_id '${alignment.alignment_info.start.script_id}'`,
      });
    }
    if (!validScriptIds.has(alignment.alignment_info.end.script_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text_draft', 'alignments', sceneId, 'alignment_info', 'end', 'script_id'],
        message: `Unknown end script_id '${alignment.alignment_info.end.script_id}'`,
      });
    }
  }
});

export type TextDraftV4 = z.infer<typeof TextDraftV4Schema>;

/**
 * Strips transient `blob:` URLs from metadata before unload beacon autosave and
 * enforces the `< 48 KiB` (`keepalive` fetch / `sendBeacon`) browser payload ceiling.
 */
export function prepareKeepaliveDraftPayload(draft: TextDraftV4): {
  json: string;
  byteLength: number;
  withinKeepaliveLimit: boolean;
} {
  const sanitized: TextDraftV4 = {
    ...draft,
    metadata: draft.metadata.filter((m) => !m.url.trim().toLowerCase().startsWith('blob:')),
  };
  const json = JSON.stringify(sanitized);
  const byteLength = new TextEncoder().encode(json).byteLength;
  return {
    json,
    byteLength,
    withinKeepaliveLimit: byteLength < MAX_BEACON_AUTOSAVE_BYTES,
  };
}
