import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  TextDraftV4Schema,
  prepareKeepaliveDraftPayload,
  MAX_BEACON_AUTOSAVE_BYTES,
  validatePolymorphicVoiceSettings,
  splitTextForProsodyStitching,
  INLINE_ACTING_TAGS,
  computeVoiceClipCacheKey,
  AgentWorkflowRequestSchema,
  canonicalSceneCheckpointInput,
  RenderJobSchema,
  RenderJobSceneSchema,
  RenderJobCreateRequestSchema,
  RenderJobLeaseSchema,
  UsageLedgerEntrySchema,
  LicenseClaimsSchema,
  LicenseTokenClaimsSchema,
  LICENSE_TOKEN_TTL_SECONDS,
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

const validJobRow = {
  id: 'job_0123456789abcdef0123',
  user_id: 42,
  project_id: '550e8400-e29b-41d4-a716-446655440000',
  modality: 'avatar_video',
  status: 'running',
  idempotency_key: 'idem-key-1',
  provider_id: null,
  worker_id: 'worker-gpu-1',
  priority: 10,
  lease_expires_at: '2026-12-09T01:00:00.000Z',
  progress_pct: 40,
  total_scenes: 5,
  completed_scenes: 2,
  payload_json: '{"resolution":"1080p"}',
  output_r2_key: null,
  c2pa_manifest_json: null,
  error_message: null,
  created_at: '2026-12-09T00:58:00.000Z',
  updated_at: '2026-12-09T00:59:00.000Z',
};

test('RenderJobSchema accepts a render_jobs row and rejects unknown status/modality', () => {
  const parsed = RenderJobSchema.parse(validJobRow);
  assert.equal(parsed.status, 'running');
  assert.equal(parsed.progress_pct, 40);
  assert.throws(() => RenderJobSchema.parse({ ...validJobRow, status: 'rendering' }));
  assert.throws(() => RenderJobSchema.parse({ ...validJobRow, modality: 'teleport' }));
  assert.throws(() => RenderJobSchema.parse({ ...validJobRow, progress_pct: 101 }));
});

test('RenderJobSceneSchema validates checkpoint rows (queued/completed/failed/refunded)', () => {
  const scene = RenderJobSceneSchema.parse({
    job_id: validJobRow.id,
    scene_idx: 0,
    scene_id: 'scene_1',
    content_hash: 'a'.repeat(64),
    units: 100,
    status: 'completed',
    r2_key: 'renders/job_0123/scene_0.mp4',
  });
  assert.equal(scene.status, 'completed');
  assert.throws(() => RenderJobSceneSchema.parse({
    job_id: validJobRow.id, scene_idx: 0, scene_id: 'scene_1',
    content_hash: 'tooshort', status: 'queued',
  }));
  assert.throws(() => RenderJobSceneSchema.parse({
    job_id: validJobRow.id, scene_idx: 0, scene_id: 'scene_1',
    content_hash: 'a'.repeat(64), status: 'rendering',
  }));
});

test('RenderJobCreateRequestSchema enforces idempotency key and scene bounds', () => {
  const req = RenderJobCreateRequestSchema.parse({
    modality: 'avatar_video',
    idempotency_key: 'idem-key-1',
    scenes: [{ scene_id: 'scene_1', text: 'Hello', units: 100 }],
  });
  assert.equal(req.priority, 10);
  assert.throws(() => RenderJobCreateRequestSchema.parse({ scenes: [] }));
  assert.throws(() => RenderJobCreateRequestSchema.parse({
    scenes: [{ scene_id: 'scene_1', text: 'x' }],
    idempotency_key: 'k'.repeat(161),
  }));
});

test('RenderJobLeaseSchema matches the worker claim response shape', () => {
  const lease = RenderJobLeaseSchema.parse({
    job_id: validJobRow.id,
    modality: 'avatar_video',
    resolution: '1080p',
    lease_expires_at: '2026-12-09T01:00:00.000Z',
    scenes: [{
      scene_idx: 0,
      scene_id: 'scene_1',
      content_hash: 'b'.repeat(64),
      status: 'queued',
      text: 'Hello',
      voice_id: 'voice_aria_v4',
      avatar_engine: 'musetalk_oss',
      r2_key: 'renders/job_0123/scene_0.mp4',
      presigned_put_url: 'https://r2.nexaspeech.example/upload/renders/job_0123/scene_0.mp4',
    }],
  });
  assert.equal(lease.scenes[0].avatar_engine, 'musetalk_oss');
  assert.throws(() => RenderJobLeaseSchema.parse({
    job_id: validJobRow.id, modality: 'avatar_video',
    lease_expires_at: '2026-12-09T01:00:00.000Z', scenes: [],
  }));
});

test('UsageLedgerEntrySchema covers hold/settle/refund/admin_grant/admin_adjust', () => {
  for (const entry_type of ['hold', 'settle', 'refund', 'admin_grant', 'admin_adjust']) {
    const entry = UsageLedgerEntrySchema.parse({
      user_id: 42,
      entry_type,
      modality: 'tts',
      units: entry_type === 'refund' ? -100 : 100,
      job_id: validJobRow.id,
      scene_idx: 0,
      created_at: '2026-12-09T00:58:00.000Z',
    });
    assert.equal(entry.entry_type, entry_type);
  }
  assert.throws(() => UsageLedgerEntrySchema.parse({
    user_id: 42, entry_type: 'charge', modality: 'tts', units: 100,
    created_at: '2026-12-09T00:58:00.000Z',
  }));
});

test('LicenseClaimsSchema is the canonical name for license tokens (15m Ed25519 TTL)', () => {
  assert.equal(LicenseClaimsSchema, LicenseTokenClaimsSchema);
  assert.equal(LICENSE_TOKEN_TTL_SECONDS, 900);
  const now = Math.floor(Date.now() / 1000);
  const claims = LicenseClaimsSchema.parse({
    iss: 'nexaspeech-control',
    typ: 'license',
    product: 'nexaspeech',
    sub: 'user_42',
    acct: 42,
    device: 'desktop_studio_fp',
    plan: 'pro',
    features: {
      maxResolution: '4k',
      customDigitalTwins: true,
      pvcCloning: true,
      c2paSigning: true,
      removeWatermark: true,
      monthlyCredits: 500_000,
      seats: 3,
    },
    iat: now,
    exp: now + LICENSE_TOKEN_TTL_SECONDS,
  });
  assert.equal(claims.exp - claims.iat, 900);
  assert.throws(() => LicenseClaimsSchema.parse({ ...claims, iss: 'other-issuer' }));
  assert.throws(() => LicenseClaimsSchema.parse({ ...claims, plan: 'unlimited' }));
});

test('splitTextForProsodyStitching never cuts a word: 7-letter words, 36-boundary case', () => {
  // Overnight performance exploration C4: the old hard slice cut a word at
  // 36/36 chunk boundaries on 7-letter-word text. Same shape, fixed code.
  const text = 'abcdefg '.repeat(11250).trim(); // ~90,000 chars, no terminators
  const chunks = splitTextForProsodyStitching(text, 2500);
  assert.ok(chunks.length >= 30, `expected ~36 chunks, got ${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 2500, `chunk over the limit: ${chunk.text.length}`);
    // Every token in every chunk must be a whole word.
    for (const token of chunk.text.split(/\s+/)) {
      assert.equal(token, 'abcdefg', `partial word in chunk: "${token}"`);
    }
  }
  // Boundaries fall on whitespace: rejoining with single spaces is lossless.
  assert.equal(chunks.map((c) => c.text).join(' '), text);
  // Context windows also open/end on whole words.
  for (const chunk of chunks.slice(1)) {
    assert.ok(chunk.previous_text, 'previous_text present past chunk 0');
    assert.equal(chunk.previous_text.split(/\s+/)[0], 'abcdefg', 'previous_text opens mid-word');
  }
  for (const chunk of chunks.slice(0, -1)) {
    assert.ok(chunk.next_text, 'next_text present before the last chunk');
    const lastToken = chunk.next_text.trim().split(/\s+/).pop();
    assert.equal(lastToken, 'abcdefg', 'next_text ends mid-word');
  }
});

test('splitTextForProsodyStitching never splits an acting tag, for every inline tag', () => {
  for (const tag of INLINE_ACTING_TAGS) {
    // Place the tag so it straddles the 2500-char cut: 'word ' is 5 chars,
    // so 499 repeats end at 2495 and the tag spans 2495..2495+len.
    const text = `${'word '.repeat(499)}${tag} secret words here. ${'word '.repeat(3000)}`.trim();
    const chunks = splitTextForProsodyStitching(text, 2500);
    const intact = chunks.filter((c) => c.text.includes(tag)).length;
    assert.equal(intact, 1, `tag ${tag} must appear intact in exactly one chunk, found in ${intact}`);
    for (const c of chunks) {
      // No chunk may contain a fragment of the tag.
      const stripped = c.text.split(tag).join('');
      assert.ok(!stripped.includes(tag.slice(0, 4)) || c.text.includes(tag), `partial tag ${tag} in chunk`);
      assert.ok(!/\[[a-z]*$/.test(c.text) || c.text.includes(tag), `chunk ends inside a tag: ...${c.text.slice(-20)}`);
    }
    // The tag survives in the joined text exactly once.
    assert.equal(chunks.map((c) => c.text).join(' ').split(tag).length - 1, 1);
  }
});

test('splitTextForProsodyStitching splits a long sentence at word boundaries, not mid-word', () => {
  const sentence = `${'lorem ipsum dolor sit amet '.repeat(400)}fin.`;
  const chunks = splitTextForProsodyStitching(sentence, 500);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 500, `chunk over the limit: ${chunk.text.length}`);
    for (const token of chunk.text.split(/\s+/)) {
      assert.ok(['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'fin.'].includes(token), `partial word: "${token}"`);
    }
  }
});
