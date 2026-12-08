import { z } from 'zod';

/**
 * Polymorphic per-model VoiceSettings matching ElevenLabs OpenAPI 3.1.0 strict
 * `additionalProperties: false` contracts + open-source Fish-Speech / CosyVoice
 * parameter schemas.
 */

export const V2VoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.75),
  style: z.number().min(0).max(1).default(0),
  use_speaker_boost: z.boolean().default(true),
  speed: z.number().min(0.7).max(1.2).default(1.0),
}).strict();

export const FlashV25VoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.75),
  speed: z.number().min(0.7).max(1.2).default(1.0),
}).strict();

export const V4ExpressiveVoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  prosody_prompt: z.string().max(500).optional(),
}).strict();

export const OssZeroShotVoiceSettingsSchema = z.object({
  temperature: z.number().min(0.1).max(1.5).default(0.7),
  top_p: z.number().min(0.1).max(1.0).default(0.8),
  repetition_penalty: z.number().min(1.0).max(2.0).default(1.1),
  speed: z.number().min(0.5).max(2.0).default(1.0),
}).strict();

export type VoiceSettingsFamily = 'v2' | 'flash_v2_5' | 'v4' | 'oss_zeroshot';

export const AudioEffectsSchema = z.object({
  filter_preset: z.enum(['none', 'telephone', 'radio', 'podcast_warm', 'megaphone']).default('none'),
  environment: z.enum(['dry', 'studio', 'room', 'hall', 'cathedral']).default('dry'),
  background_noise: z.enum(['none', 'cafe', 'rain', 'office', 'vinyl']).default('none'),
  noise_level: z.number().min(0).max(0.5).default(0),
}).strict();

export const INLINE_ACTING_TAGS = [
  '[whispers]',
  '[laughs]',
  '[sighs]',
  '[excited]',
  '[calm]',
  '[pause]',
  '[sarcastically]',
  '[breath]',
] as const;

export const TtsSynthesisRequestSchema = z.object({
  voice_id: z.string().min(1),
  model_id: z.string().min(1),
  text: z.string().min(1).max(100_000),
  language_code: z.string().min(2).max(12).optional(),
  voice_settings: z.record(z.unknown()).optional(),
  previous_request_ids: z.array(z.string().min(1)).max(3).optional(),
  next_request_ids: z.array(z.string().min(1)).max(3).optional(),
  previous_text: z.string().max(5_000).optional(),
  next_text: z.string().max(5_000).optional(),
  pronunciation_dictionary_Ids: z.array(z.string()).optional(),
  audio_effects: AudioEffectsSchema.optional(),
  sign_with_c2pa: z.boolean().default(false),
});

export const DialogueTurnSchema = z.object({
  turn_id: z.string().min(1),
  voice_id: z.string().min(1),
  speaker_name: z.string().min(1).max(80).default('Speaker'),
  text: z.string().min(1).max(10_000),
  acting_tags: z.array(z.string()).default([]),
  prosody_prompt: z.string().max(500).optional(),
});

export const DialogueSynthesisRequestSchema = z.object({
  model_id: z.string().min(1).default('nexa_expressive_v4'),
  turns: z.array(DialogueTurnSchema).min(1).max(200),
  audio_effects: AudioEffectsSchema.optional(),
  sign_with_c2pa: z.boolean().default(false),
});

export const ModelParamFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(['slider', 'boolean', 'text', 'select']),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  defaultValue: z.union([z.number(), z.boolean(), z.string()]),
  options: z.array(z.string()).optional(),
});

export const ModelParamDescriptorSchema = z.object({
  family: z.enum(['v2', 'flash_v2_5', 'v4', 'oss_zeroshot']),
  max_chars: z.number().int().positive().default(10_000),
  supports_inline_tags: z.boolean().default(false),
  supports_request_stitching: z.boolean().default(true),
  fields: z.array(ModelParamFieldSchema),
});

export const BUILTIN_MODEL_PARAM_SCHEMAS: Record<VoiceSettingsFamily, z.infer<typeof ModelParamDescriptorSchema>> = {
  v2: {
    family: 'v2',
    max_chars: 10_000,
    supports_inline_tags: false,
    supports_request_stitching: true,
    fields: [
      { key: 'stability', label: 'Stability', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: 'similarity_boost', label: 'Similarity Boost', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.75 },
      { key: 'style', label: 'Style Exaggeration', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0 },
      { key: 'speed', label: 'Speed', type: 'slider', min: 0.7, max: 1.2, step: 0.05, defaultValue: 1.0 },
      { key: 'use_speaker_boost', label: 'Speaker Boost', type: 'boolean', defaultValue: true },
    ],
  },
  flash_v2_5: {
    family: 'flash_v2_5',
    max_chars: 40_000,
    supports_inline_tags: false,
    supports_request_stitching: true,
    fields: [
      { key: 'stability', label: 'Stability', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: 'similarity_boost', label: 'Similarity Boost', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.75 },
      { key: 'speed', label: 'Speed', type: 'slider', min: 0.7, max: 1.2, step: 0.05, defaultValue: 1.0 },
    ],
  },
  v4: {
    family: 'v4',
    max_chars: 100_000,
    supports_inline_tags: true,
    supports_request_stitching: true,
    fields: [
      { key: 'stability', label: 'Expressive Stability', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: 'prosody_prompt', label: 'Prosody Delivery Prompt', type: 'text', defaultValue: '' },
    ],
  },
  oss_zeroshot: {
    family: 'oss_zeroshot',
    max_chars: 50_000,
    supports_inline_tags: true,
    supports_request_stitching: true,
    fields: [
      { key: 'temperature', label: 'Temperature', type: 'slider', min: 0.1, max: 1.5, step: 0.05, defaultValue: 0.7 },
      { key: 'top_p', label: 'Top P', type: 'slider', min: 0.1, max: 1.0, step: 0.05, defaultValue: 0.8 },
      { key: 'repetition_penalty', label: 'Repetition Penalty', type: 'slider', min: 1.0, max: 2.0, step: 0.05, defaultValue: 1.1 },
      { key: 'speed', label: 'Speed', type: 'slider', min: 0.5, max: 2.0, step: 0.05, defaultValue: 1.0 },
    ],
  },
};

export function inferVoiceSettingsFamily(modelId: string): VoiceSettingsFamily {
  const m = String(modelId || '').toLowerCase();
  if (m.includes('flash') || m.includes('v2_5') || m.includes('v2.5') || m.includes('turbo_v2_5')) {
    return 'flash_v2_5';
  }
  if (m.includes('v4') || m.includes('v3') || m.includes('expressive')) {
    return 'v4';
  }
  if (m.includes('fish') || m.includes('cosy') || m.includes('f5') || m.includes('kokoro') || m.includes('oss')) {
    return 'oss_zeroshot';
  }
  return 'v2';
}

/**
 * Validates `voice_settings` strictly against the resolved model family so
 * unsupported fields fail fast rather than tripping upstream `additionalProperties: false`.
 */
export function validatePolymorphicVoiceSettings(
  modelId: string,
  voiceSettings: unknown,
  explicitFamily?: VoiceSettingsFamily
) {
  const family = explicitFamily ?? inferVoiceSettingsFamily(modelId);
  if (voiceSettings === undefined) {
    switch (family) {
      case 'v2': return V2VoiceSettingsSchema.parse({});
      case 'flash_v2_5': return FlashV25VoiceSettingsSchema.parse({});
      case 'v4': return V4ExpressiveVoiceSettingsSchema.parse({});
      case 'oss_zeroshot': return OssZeroShotVoiceSettingsSchema.parse({});
    }
  }
  switch (family) {
    case 'v2': return V2VoiceSettingsSchema.parse(voiceSettings);
    case 'flash_v2_5': return FlashV25VoiceSettingsSchema.parse(voiceSettings);
    case 'v4': return V4ExpressiveVoiceSettingsSchema.parse(voiceSettings);
    case 'oss_zeroshot': return OssZeroShotVoiceSettingsSchema.parse(voiceSettings);
  }
}

/**
 * Splits long scripts (up to 100,000 chars) on sentence/paragraph boundaries
 * with context windows (`previous_text`, `next_text`) for prosody request stitching.
 */
export function splitTextForProsodyStitching(text: string, maxChunkChars = 2500) {
  const normalized = String(text || '').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChunkChars) {
    return [{ index: 0, text: normalized, previous_text: undefined, next_text: undefined }];
  }

  const sentences = normalized.match(/[^.!?\n]+[.!?\n]+|[^.!?\n]+$/g) || [normalized];
  const rawChunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if ((current + sentence).length > maxChunkChars && current.length > 0) {
      rawChunks.push(current.trim());
      current = sentence;
    } else if (sentence.length > maxChunkChars) {
      if (current) {
        rawChunks.push(current.trim());
        current = '';
      }
      for (let i = 0; i < sentence.length; i += maxChunkChars) {
        rawChunks.push(sentence.slice(i, i + maxChunkChars).trim());
      }
    } else {
      current += sentence;
    }
  }
  if (current.trim()) rawChunks.push(current.trim());

  return rawChunks.map((chunk, idx) => ({
    index: idx,
    text: chunk,
    previous_text: idx > 0 ? rawChunks[idx - 1].slice(-500) : undefined,
    next_text: idx < rawChunks.length - 1 ? rawChunks[idx + 1].slice(0, 500) : undefined,
  }));
}

/**
 * Speechma `tools.js` client cache bypass rule: mutable cloned, AI-designed, or
 * remixed voices (`clone-|ai-|nv-|my-`) must never serve stale browser-cached clips.
 */
export function computeVoiceClipCacheKey(params: {
  voice_id: string;
  model_id: string;
  text: string;
  settingsJson: string;
}): string | null {
  if (/^(clone-|ai-|nv-|my-)/i.test(params.voice_id)) {
    return null;
  }
  return `${params.model_id}::${params.voice_id}::${params.settingsJson}::${params.text}`;
}
