import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  TextDraftV4Schema,
  prepareKeepaliveDraftPayload,
  MAX_BEACON_AUTOSAVE_BYTES,
  validatePolymorphicVoiceSettings,
  splitTextForProsodyStitching,
  computeVoiceClipCacheKey,
  AgentWorkflowRequestSchema,
  canonicalSceneCheckpointInput,
} from '../dist/index.js';

const validDraft = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  title: 'NexaSpeech 4K Launch Keynote',
  video_output: {
    resolution: '4k',
    aspect_ratio: '16:9',
    fps: 60,
    sign_with_c2pa: true,
  },
  metadata: [
    {
      element_id: 'el_1',
      type: 'tts',
      r2_key: 'renders/el_1.wav',
      url: 'https://cdn.nexaspeech.example/renders/el_1.wav',
      word_timestamps: [
        { word: 'Welcome', script_id: 'w_1', start_ms: 0, end_ms: 420 },
        { word: 'everyone', script_id: 'w_2', start_ms: 420, end_ms: 910 },
      ],
    },
  ],
  text_draft: {
    scenes: [
      {
        scene_id: 'scene_1',
        avatar_engine: 'nexa_avatar_iv_quality',
        avatar_id: 'av_founder_1',
        look_id: 'look_studio_dark',
        background: { type: 'gradient', colors: ['#0b1120', '#1e293b'] },
        visual_elements: [],
        hyperframes_layers: [
          {
            layer_id: 'hf_1',
            template_id: 'caption_kinetic_neon_01',
            props: { highlightColor: '#38bdf8' },
          },
        ],
      },
    ],
    script: {
      elements: [
        {
          script_id: 'w_1',
          speaker_voice_id: 'voice_aria_v4',
          text: '[excited] Welcome everyone to NexaSpeech Studio!',
          acting_tags: ['[excited]'],
        },
      ],
    },
    alignments: {
      scene_1: {
        alignment_info: {
          start: { script_id: 'w_1' },
          end: { script_id: 'w_2' },
        },
      },
    },
    background_audio: {
      r2_key: 'music/ambient_bed.mp3',
      ducking_db: -14,
    },
  },
};

test('TextDraftV4Schema accepts valid 4K multi-scene draft with word alignments', () => {
  const parsed = TextDraftV4Schema.parse(validDraft);
  assert.equal(parsed.video_output.resolution, '4k');
  assert.equal(parsed.video_output.fps, 60);
  assert.equal(parsed.text_draft.scenes[0].hyperframes_layers[0].template_id, 'caption_kinetic_neon_01');
});

test('TextDraftV4Schema strictly rejects blob: URLs in persisted draft metadata', () => {
  const withBlob = structuredClone(validDraft);
  withBlob.metadata[0].url = 'blob:https://app.nexaspeech.com/1234-5678';
  assert.throws(() => TextDraftV4Schema.parse(withBlob), /blob: URLs forbidden/);
});

test('TextDraftV4Schema rejects alignments referencing non-existent script_id', () => {
  const badAlign = structuredClone(validDraft);
  badAlign.text_draft.alignments.scene_1.alignment_info.end.script_id = 'w_missing';
  assert.throws(() => TextDraftV4Schema.parse(badAlign), /Unknown end script_id/);
});

test('prepareKeepaliveDraftPayload strips transient blob: items and checks <48 KiB budget', () => {
  const draft = structuredClone(validDraft);
  draft.metadata.push({
    element_id: 'el_blob',
    type: 'audio',
    url: 'blob:http://localhost:5173/temp-preview',
    word_timestamps: [],
  });
  const prepared = prepareKeepaliveDraftPayload(draft);
  assert.equal(prepared.withinKeepaliveLimit, true);
  assert.ok(prepared.byteLength < MAX_BEACON_AUTOSAVE_BYTES);
  assert.ok(!prepared.json.includes('blob:'));
});

test('Polymorphic VoiceSettings enforces strict per-model fields (v2 vs flash_v2_5 vs v4)', () => {
  // v2 accepts all 5 fields
  const v2 = validatePolymorphicVoiceSettings('eleven_multilingual_v2', {
    stability: 0.4,
    similarity_boost: 0.8,
    style: 0.2,
    use_speaker_boost: true,
    speed: 1.05,
  });
  assert.equal(v2.style, 0.2);

  // flash_v2_5 rejects `style` and `use_speaker_boost`
  assert.throws(() => {
    validatePolymorphicVoiceSettings('eleven_flash_v2_5', {
      stability: 0.5,
      similarity_boost: 0.75,
      style: 0.3,
    });
  }, /Unrecognized key/);

  // v4 accepts stability + prosody_prompt, rejects similarity_boost
  const v4 = validatePolymorphicVoiceSettings('nexa_expressive_v4', {
    stability: 0.45,
    prosody_prompt: 'Deliver with warm keynote authority',
  });
  assert.equal(v4.prosody_prompt, 'Deliver with warm keynote authority');

  assert.throws(() => {
    validatePolymorphicVoiceSettings('nexa_expressive_v4', {
      stability: 0.5,
      similarity_boost: 0.8,
    });
  }, /Unrecognized key/);
});

test('splitTextForProsodyStitching handles 100,000-char scripts with context stitching windows', () => {
  const sentence = 'NexaSpeech synthesizes expressive neural speech with seamless prosody continuity. ';
  const huge = sentence.repeat(1200); // ~98,400 chars
  assert.ok(huge.length <= 100_000 && huge.length > 90_000);
  const chunks = splitTextForProsodyStitching(huge, 3000);
  assert.ok(chunks.length > 30);
  assert.equal(chunks[0].previous_text, undefined);
  assert.ok(chunks[0].next_text && chunks[0].next_text.length > 0);
  assert.ok(chunks[1].previous_text && chunks[1].previous_text.length > 0);
});

test('computeVoiceClipCacheKey bypasses client cache for clone-|ai-|nv-|my- voices', () => {
  for (const mutableId of ['clone-founder', 'ai-designed-01', 'nv-remix-9', 'my-custom']) {
    assert.equal(
      computeVoiceClipCacheKey({
        voice_id: mutableId,
        model_id: 'nexa_v4',
        text: 'Hello',
        settingsJson: '{}',
      }),
      null
    );
  }
  assert.ok(
    computeVoiceClipCacheKey({
      voice_id: 'stock-aria',
      model_id: 'nexa_v4',
      text: 'Hello',
      settingsJson: '{}',
    }) !== null
  );
});

test('AgentWorkflowRequestSchema supports Web/Widget/LiveKit/SIP/WhatsApp and rejects Twilio', () => {
  const validAgent = AgentWorkflowRequestSchema.parse({
    name: 'Support Concierge',
    nodes: [{ id: 'n1', type: 'start', label: 'Greeting' }],
    edges: [],
    channels: ['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud'],
    sip_trunk_uri: 'sips:concierge@sip.nexaspeech.example',
  });
  assert.equal(validAgent.channels.length, 5);

  assert.throws(() => {
    AgentWorkflowRequestSchema.parse({
      name: 'Twilio Forbidden Agent',
      nodes: [{ id: 'n1', type: 'start', label: 'Greeting' }],
      channels: ['twilio'],
    });
  });
});

test('canonicalSceneCheckpointInput produces key-order-independent deterministic hashes', () => {
  const a = canonicalSceneCheckpointInput({
    model: 'nexa_v4',
    voice: 'v_1',
    settings: { b: 2, a: 1 },
    text: 'Scene one',
    avatar_look: 'look_1',
  });
  const b = canonicalSceneCheckpointInput({
    model: 'nexa_v4',
    voice: 'v_1',
    settings: { a: 1, b: 2 },
    text: 'Scene one',
    avatar_look: 'look_1',
  });
  const hashA = crypto.createHash('sha256').update(a).digest('hex');
  const hashB = crypto.createHash('sha256').update(b).digest('hex');
  assert.equal(hashA, hashB);
});
