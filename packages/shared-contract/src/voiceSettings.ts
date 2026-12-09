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
 * Splits a single over-long sentence (no usable sentence boundary inside
 * `maxChunkChars`) into chunks WITHOUT cutting a word in two and WITHOUT
 * splitting an inline acting tag (`[whispers]`, `[laughs]`, …).
 *
 * The old code hard-sliced every `maxChunkChars` chars: measured 36/36
 * chunk boundaries cutting a word in two, and a `[whispers]` tag placed
 * across the cut split into `"[whis"` / `"pers]"` (overnight performance
 * exploration C4). Atoms here are either one bracketed tag (kept whole)
 * or one word with its trailing whitespace; chunks are packed greedily
 * from atoms, so every boundary falls on whitespace. Only a single atom
 * longer than the limit itself can be cut — a giant word (unavoidable,
 * there is no boundary inside it) — while an over-long tag is kept whole
 * in its own chunk (integrity over the size limit).
 */
function splitLongSentenceAtWordBoundaries(sentence: string, maxChunkChars: number): string[] {
  const atoms = sentence.match(/\[[^\]\n]*\]|[^\s\[]+\s*/g) || [sentence];
  const chunks: string[] = [];
  let current = '';
  for (const atom of atoms) {
    if (atom.length > maxChunkChars) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
      }
      if (atom.trimStart().startsWith('[')) {
        // Over-long tag: keep it whole rather than splitting it.
        chunks.push(atom.trim());
      } else {
        // Single giant word: no boundary exists inside it; hard-slice is
        // the only option (and the only place slicing is still allowed).
        for (let i = 0; i < atom.length; i += maxChunkChars) {
          chunks.push(atom.slice(i, i + maxChunkChars).trim());
        }
      }
      continue;
    }
    if (current.length + atom.length > maxChunkChars && current.trim()) {
      chunks.push(current.trim());
      current = atom;
    } else {
      current += atom;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

/**
 * Trims a context window (`previous_text` / `next_text`) to a word/tag
 * boundary. The old code sliced a flat 500 chars, so the context handed to
 * the provider could open mid-word (`"abcdef abcdef a"`) or mid-tag.
 * No-ops when the window was not truncated.
 */
function contextWindowStart(full: string, maxLen = 500): string {
  if (full.length <= maxLen) return full;
  let w = full.slice(-maxLen);
  const firstSpace = w.search(/\s/);
  if (firstSpace > 0) w = w.slice(firstSpace + 1);
  // Window opened inside a tag ("pers] ..."): drop the tag remainder.
  const firstClose = w.indexOf(']');
  const firstOpen = w.indexOf('[');
  if (firstClose !== -1 && (firstOpen === -1 || firstClose < firstOpen)) {
    w = w.slice(firstClose + 1).trimStart();
  }
  return w;
}

function contextWindowEnd(full: string, maxLen = 500): string {
  if (full.length <= maxLen) return full;
  let w = full.slice(0, maxLen);
  const lastSpace = Math.max(w.lastIndexOf(' '), w.lastIndexOf('\n'), w.lastIndexOf('\t'));
  if (lastSpace > 0) w = w.slice(0, lastSpace);
  // Window ends inside a tag ("... [whis"): drop the partial tag.
  const lastOpen = w.lastIndexOf('[');
  const lastClose = w.lastIndexOf(']');
  if (lastOpen > lastClose) w = w.slice(0, lastOpen).trimEnd();
  return w;
}

/**
 * Splits long scripts (up to 100,000 chars) on sentence/paragraph boundaries
 * with context windows (`previous_text`, `next_text`) for prosody request stitching.
 *
 * Guarantees: no chunk boundary falls inside a word, and no inline acting
 * tag (`[...]`) is ever split across chunks — each tag lives intact in
 * exactly one chunk. Context windows are likewise trimmed to word/tag
 * boundaries.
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
    if (sentence.length > maxChunkChars) {
      // Over-long sentence is split immediately (the old branch order let
      // one hide in `current` and get pushed whole, over the limit).
      if (current.trim()) {
        rawChunks.push(current.trim());
        current = '';
      }
      rawChunks.push(...splitLongSentenceAtWordBoundaries(sentence, maxChunkChars));
    } else if ((current + sentence).length > maxChunkChars && current.length > 0) {
      rawChunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) rawChunks.push(current.trim());

  return rawChunks.map((chunk, idx) => ({
    index: idx,
    text: chunk,
    previous_text: idx > 0 ? contextWindowStart(rawChunks[idx - 1]) : undefined,
    next_text: idx < rawChunks.length - 1 ? contextWindowEnd(rawChunks[idx + 1]) : undefined,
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
