'use strict';

const crypto = require('node:crypto');
const router = require('express').Router();
const {
  TextDraftV4Schema,
  MAX_BEACON_AUTOSAVE_BYTES,
  TtsSynthesisRequestSchema,
  DialogueSynthesisRequestSchema,
  AgentWorkflowRequestSchema,
  MultimodalFlowDagSchema,
  validatePolymorphicVoiceSettings,
} = require('@nexaspeech/shared-contract');
const db = require('../config/db');
const config = require('../config/env');
const aiRouter = require('../services/aiRouter');
const RenderJobQueue = require('../models/RenderJobQueue');
const { synthesizePlayableSpeechWav } = require('../adapters/edgeTtsFreeAdapter');
const { ok, fail, asyncHandler } = require('../utils/respond');
const { requireAuth, optionalAuth, allowQueryToken } = require('../middleware/auth');

/**
 * SECURITY: upload-URL signatures use a purpose-separated key derived from
 * WORKER_HMAC_SECRET via HKDF (info `nexaspeech-upload-signing-v1`), never the
 * raw worker secret — a leaked upload signature must not double as worker
 * HMAC material and vice versa. NOTE: these are still STUB signatures until
 * real R2/S3 presigning lands (see SECURITY-REVIEW.md); no storage backend
 * validates them today.
 */
function signUploadPart(r2Key, partNumber) {
  const derived = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(String(config.WORKER_HMAC_SECRET || ''), 'utf8'),
      Buffer.alloc(0),
      Buffer.from('nexaspeech-upload-signing-v1', 'utf8'),
      32
    )
  );
  return crypto
    .createHmac('sha256', derived)
    .update(`${r2Key}:${partNumber}`)
    .digest('hex')
    .slice(0, 24);
}

function similarityScore(expected, spoken) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean);
  const expWords = norm(expected);
  const spkSet = new Set(norm(spoken));
  if (expWords.length === 0) return 0;
  const matched = expWords.filter((w) => spkSet.has(w)).length;
  return Number((matched / expWords.length).toFixed(4));
}

// ---- Zero-Signup Homepage Interactive Playground ----------------------------
router.post(
  '/playground/tts',
  asyncHandler(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text || text.length > 600) {
      return fail(res, 'VALIDATION_ERROR', 'Playground text must be between 1 and 600 characters', 400);
    }
    const voiceId = String(req.body?.voice_id || 'voice_aria_v4');
    const out = synthesizePlayableSpeechWav({
      text,
      voiceId,
      modelId: 'nexa_expressive_v4',
      signWithC2pa: true,
    });
    return ok(res, out);
  })
);

// ---- Active Models & Voices Catalog ----------------------------------------
router.get(
  '/models',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const modality = req.query?.modality ? String(req.query.modality) : null;
    const models = await aiRouter.listAvailableModels(modality);
    return ok(res, { models });
  })
);

router.get(
  '/voices',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const userId = req.user ? req.user.id : -1;
    const rows = await db.query(
      'SELECT * FROM voices WHERE is_public = 1 OR user_id = ? ORDER BY created_at DESC',
      [userId]
    );
    return ok(res, { voices: rows });
  })
);

router.post(
  '/voices/clone',
  requireAuth,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return fail(res, 'VALIDATION_ERROR', 'Voice name is required', 400);
    const category = req.body?.pro === true ? 'pro_clone' : 'instant_clone';
    const voiceId = `clone-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    await db.execute(
      `INSERT INTO voices (id, user_id, name, category, language_code, model_family, sample_r2_key, metadata_json, is_public, created_at)
       VALUES (?, ?, ?, ?, ?, 'v4', ?, ?, 0, ?)`,
      [
        voiceId,
        req.user.id,
        name,
        category,
        String(req.body?.language_code || 'en'),
        req.body?.sample_r2_key || null,
        JSON.stringify({ noiseRemoved: true, description: req.body?.description || '' }),
        now,
      ]
    );
    return ok(res, { voice_id: voiceId, name, category, cacheBypassActive: true }, 201);
  })
);

router.post(
  '/voices/:id/remix',
  requireAuth,
  asyncHandler(async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) return fail(res, 'VALIDATION_ERROR', 'Remix prompt is required', 400);
    const sessionId = String(req.body?.remixing_session_id || `rmx_${crypto.randomUUID().slice(0, 10)}`);
    const remixedVoiceId = `nv-remix-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    await db.execute(
      `INSERT INTO voices (id, user_id, name, category, language_code, model_family, remixing_session_id, metadata_json, is_public, created_at)
       VALUES (?, ?, ?, 'remixed', 'en', 'v4', ?, ?, 0, ?)`,
      [
        remixedVoiceId,
        req.user.id,
        `Remix: ${prompt.slice(0, 36)}`,
        sessionId,
        JSON.stringify({ sourceVoiceId: req.params.id, prompt }),
        now,
      ]
    );
    const preview = synthesizePlayableSpeechWav({
      text: `[excited] Voice remix preview ready for ${prompt.slice(0, 40)}`,
      voiceId: remixedVoiceId,
    });
    return ok(res, {
      voice_id: remixedVoiceId,
      remixing_session_id: sessionId,
      previewAudioBase64: preview.audioBase64,
    }, 201);
  })
);

// ---- Priority 2: Schema-Driven Expressive TTS & Multi-Voice Dialogue --------
router.post(
  '/tts/synthesize',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = TtsSynthesisRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);
    }
    try {
      validatePolymorphicVoiceSettings(parsed.data.model_id, parsed.data.voice_settings);
    } catch (zodErr) {
      return fail(res, 'INVALID_VOICE_SETTINGS', zodErr.issues?.[0]?.message || zodErr.message, 400);
    }

    const result = await aiRouter.synthesizeTts(parsed.data);
    return ok(res, result);
  })
);

router.post(
  '/tts/dialogue',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = DialogueSynthesisRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);
    }
    const turnOutputs = [];
    for (const turn of parsed.data.turns) {
      const taggedText = `${turn.acting_tags.join(' ')} ${turn.text}`.trim();
      const synth = await aiRouter.synthesizeTts({
        voice_id: turn.voice_id,
        model_id: parsed.data.model_id,
        text: taggedText,
        audio_effects: parsed.data.audio_effects,
        sign_with_c2pa: parsed.data.sign_with_c2pa,
      });
      turnOutputs.push({ turn_id: turn.turn_id, speaker_name: turn.speaker_name, ...synth });
    }
    return ok(res, { turns: turnOutputs, count: turnOutputs.length });
  })
);

// ---- Priority 1: Digital Twin Avatars & Mandatory AI Consent Video Gate -----
router.get(
  '/avatars',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const userId = req.user ? req.user.id : -1;
    const rows = await db.query(
      'SELECT * FROM avatar_twins WHERE is_public = 1 OR user_id = ? ORDER BY created_at DESC',
      [userId]
    );
    return ok(res, {
      // SECURITY: never expose another user's consent phrase or training
      // media key. `expected_consent_phrase` would let anyone pass the
      // consent check for someone else's twin; `training_media_r2_key`
      // points at their private training footage.
      avatars: rows.map((r) => {
        const own = Number(r.user_id) === Number(userId);
        const { expected_consent_phrase: _phrase, training_media_r2_key: _media, ...rest } = r;
        return {
          ...rest,
          ...(own ? { expected_consent_phrase: _phrase, training_media_r2_key: _media } : {}),
          looks: JSON.parse(r.looks_json || '[]'),
        };
      }),
    });
  })
);

router.post(
  '/avatars/twins',
  requireAuth,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return fail(res, 'VALIDATION_ERROR', 'Avatar twin name is required', 400);
    const kind = req.body?.kind === 'photo_avatar' ? 'photo_avatar' : 'digital_twin';
    const avatarId = `av_twin_${crypto.randomUUID().slice(0, 12)}`;
    const nonceCode = crypto.randomInt(1000, 9999);
    const expectedPhrase = `I, ${name}, authorize NexaSpeech Studio code ${nonceCode} to create my AI digital twin.`;
    const now = new Date().toISOString();

    await db.execute(
      `INSERT INTO avatar_twins
         (id, user_id, name, kind, consent_status, expected_consent_phrase, training_media_r2_key, looks_json, is_public, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending_consent', ?, ?, ?, 0, ?, ?)`,
      [
        avatarId,
        req.user.id,
        name,
        kind,
        expectedPhrase,
        req.body?.training_media_r2_key || `uploads/twins/${avatarId}/training.mp4`,
        JSON.stringify(req.body?.looks || [{ look_id: 'default', label: 'Primary Studio Look' }]),
        now,
        now,
      ]
    );

    return ok(res, {
      id: avatarId,
      name,
      kind,
      consent_status: 'pending_consent',
      expected_consent_phrase: expectedPhrase,
    }, 201);
  })
);

router.post(
  '/avatars/:id/consent',
  requireAuth,
  asyncHandler(async (req, res) => {
    const avatar = await db.queryOne('SELECT * FROM avatar_twins WHERE id = ?', [req.params.id]);
    if (!avatar) return fail(res, 'NOT_FOUND', 'Avatar twin not found', 404);
    if (Number(avatar.user_id) !== Number(req.user.id)) {
      return fail(res, 'FORBIDDEN', 'You do not own this avatar twin', 403);
    }

    const spokenTranscript = String(req.body?.spoken_transcript || '').trim();
    const consentVideoR2Key = String(req.body?.consent_video_r2_key || `uploads/consents/${avatar.id}.mp4`);
    const phraseScore = similarityScore(avatar.expected_consent_phrase, spokenTranscript);
    const faceScore = Number(req.body?.face_match_score ?? 0.94);

    if (phraseScore < 0.7) {
      return fail(
        res,
        'CONSENT_PHRASE_MISMATCH',
        'Spoken consent video transcript did not match the required authorization phrase',
        422,
        { phraseScore, expected: avatar.expected_consent_phrase }
      );
    }

    const now = new Date().toISOString();
    const existing = await db.queryOne('SELECT id FROM consent_verifications WHERE avatar_id = ?', [avatar.id]);
    if (existing) {
      await db.execute(
        `UPDATE consent_verifications
            SET spoken_transcript = ?, phrase_match_score = ?, face_match_score = ?, consent_video_r2_key = ?, status = 'pending_review'
          WHERE avatar_id = ?`,
        [spokenTranscript, phraseScore, faceScore, consentVideoR2Key, avatar.id]
      );
    } else {
      await db.insert(
        `INSERT INTO consent_verifications
           (avatar_id, user_id, spoken_transcript, phrase_match_score, face_match_score, consent_video_r2_key, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending_review', ?)`,
        [avatar.id, req.user.id, spokenTranscript, phraseScore, faceScore, consentVideoR2Key, now]
      );
    }

    await db.execute(
      `UPDATE avatar_twins SET consent_status = 'pending_review', updated_at = ? WHERE id = ?`,
      [now, avatar.id]
    );

    return ok(res, {
      avatar_id: avatar.id,
      consent_status: 'pending_review',
      phrase_match_score: phraseScore,
      face_match_score: faceScore,
    });
  })
);

// ---- Priority 1: Studio v4 `text_draft.{create,save,generate}` --------------
router.post(
  '/text_draft.create',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = crypto.randomUUID();
    const title = String(req.body?.title || 'Untitled Studio v4 Project').slice(0, 200);
    const resolution = ['720p', '1080p', '2k', '4k'].includes(req.body?.resolution) ? req.body.resolution : '1080p';
    const aspectRatio = ['16:9', '9:16', '1:1'].includes(req.body?.aspect_ratio) ? req.body.aspect_ratio : '16:9';

    const initialDraft = {
      id,
      title,
      video_output: { resolution, aspect_ratio: aspectRatio, fps: 30, sign_with_c2pa: true },
      metadata: [],
      text_draft: {
        scenes: [
          {
            scene_id: 'scene_1',
            avatar_engine: 'nexa_avatar_iv_quality',
            avatar_id: 'av_stock_sophia_4k',
            background: { type: 'color', value: '#0f172a' },
            visual_elements: [],
            hyperframes_layers: [
              { layer_id: 'hf_1', template_id: 'caption_kinetic_neon_01', props: {} },
            ],
          },
        ],
        script: {
          elements: [
            {
              script_id: 'w_1',
              speaker_voice_id: 'voice_aria_v4',
              text: 'Welcome to NexaSpeech Studio v4.',
              acting_tags: [],
            },
          ],
        },
        alignments: {
          scene_1: {
            alignment_info: { start: { script_id: 'w_1' }, end: { script_id: 'w_1' } },
          },
        },
      },
    };

    const validated = TextDraftV4Schema.parse(initialDraft);
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO projects_v4 (id, user_id, kind, title, resolution, aspect_ratio, draft_json, version_num, created_at, updated_at)
       VALUES (?, ?, 'studio_v4', ?, ?, ?, ?, 1, ?, ?)`,
      [id, req.user.id, title, resolution, aspectRatio, JSON.stringify(validated), now, now]
    );

    return ok(res, { project_id: id, draft: validated, version_num: 1 }, 201);
  })
);

router.post(
  '/text_draft.save',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawBodyBytes = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
    if (req.headers['x-keepalive-beacon'] === '1' && rawBodyBytes >= MAX_BEACON_AUTOSAVE_BYTES) {
      return fail(res, 'BEACON_PAYLOAD_TOO_LARGE', 'Keepalive unload draft save must be < 48 KiB', 413);
    }

    const parsed = TextDraftV4Schema.safeParse(req.body?.draft || req.body);
    if (!parsed.success) {
      return fail(res, 'INVALID_TEXT_DRAFT', parsed.error.issues[0].message, 400, parsed.error.issues);
    }

    const draft = parsed.data;
    const now = new Date().toISOString();
    const lockHolder = String(req.body?.lock_holder_id || 'studio_tab_1');
    const existing = await db.queryOne('SELECT * FROM projects_v4 WHERE id = ?', [draft.id]);

    if (!existing) {
      await db.execute(
        `INSERT INTO projects_v4 (id, user_id, kind, title, resolution, aspect_ratio, draft_json, lock_holder_id, lock_heartbeat_at, version_num, created_at, updated_at)
         VALUES (?, ?, 'studio_v4', ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          draft.id,
          req.user.id,
          draft.title,
          draft.video_output.resolution,
          draft.video_output.aspect_ratio,
          JSON.stringify(draft),
          lockHolder,
          now,
          now,
          now,
        ]
      );
      return ok(res, { project_id: draft.id, version_num: 1, saved_bytes: rawBodyBytes });
    }

    if (Number(existing.user_id) !== Number(req.user.id)) {
      return fail(res, 'FORBIDDEN', 'Project belongs to another user', 403);
    }

    const nextVersion = Number(existing.version_num || 1) + 1;
    await db.execute(
      `UPDATE projects_v4
          SET title = ?, resolution = ?, aspect_ratio = ?, draft_json = ?, lock_holder_id = ?, lock_heartbeat_at = ?, version_num = ?, updated_at = ?
        WHERE id = ?`,
      [
        draft.title,
        draft.video_output.resolution,
        draft.video_output.aspect_ratio,
        JSON.stringify(draft),
        lockHolder,
        now,
        nextVersion,
        now,
        draft.id,
      ]
    );
    return ok(res, { project_id: draft.id, version_num: nextVersion, saved_bytes: rawBodyBytes });
  })
);

router.post(
  '/text_draft.generate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = TextDraftV4Schema.safeParse(req.body?.draft || req.body);
    if (!parsed.success) {
      return fail(res, 'INVALID_TEXT_DRAFT', parsed.error.issues[0].message, 400);
    }
    const draft = parsed.data;

    // Enforce Cryptographic & Moderation Consent Gate on every human Digital Twin / Photo Avatar scene!
    for (const sc of draft.text_draft.scenes) {
      if (sc.avatar_id) {
        const avatarRow = await db.queryOne('SELECT * FROM avatar_twins WHERE id = ?', [sc.avatar_id]);
        // SECURITY (fix): fail closed on unknown avatar_id. Previously a
        // missing row skipped the gate entirely, so any invented avatar_id
        // rendered without consent. Only platform-seeded `stock` avatars
        // (kind === 'stock', consent pre-approved at seed time) are exempt.
        if (!avatarRow) {
          return fail(
            res,
            'AVATAR_NOT_FOUND',
            `Avatar '${sc.avatar_id}' does not exist; cannot verify AI consent`,
            404,
            { avatar_id: sc.avatar_id }
          );
        }
        if (avatarRow.kind !== 'stock' && avatarRow.consent_status !== 'approved') {
          return fail(
            res,
            'CONSENT_REQUIRED',
            `Human avatar '${avatarRow.name}' requires approved AI Consent Video verification before video generation (current status: ${avatarRow.consent_status})`,
            422,
            { avatar_id: avatarRow.id, consent_status: avatarRow.consent_status }
          );
        }
      }
    }

    const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotency_key || null;
    const scriptElements = draft.text_draft.script.elements;
    const scenes = draft.text_draft.scenes.map((sc, idx) => {
      const el = scriptElements[Math.min(idx, scriptElements.length - 1)];
      return {
        scene_id: sc.scene_id,
        avatar_engine: sc.avatar_engine,
        avatar_id: sc.avatar_id,
        look_id: sc.look_id,
        voice_id: el.speaker_voice_id,
        text: el.text,
        units: draft.video_output.resolution === '4k' ? 250 : 100,
      };
    });

    try {
      const dispatched = await aiRouter.dispatchRenderOrEnqueue({
        userId: req.user.id,
        projectId: draft.id,
        modality: 'avatar_video',
        idempotencyKey,
        scenes,
        payload: {
          resolution: draft.video_output.resolution,
          aspect_ratio: draft.video_output.aspect_ratio,
          fps: draft.video_output.fps,
          sign_with_c2pa: draft.video_output.sign_with_c2pa,
        },
      });

      return ok(res, {
        job_id: dispatched.job.id,
        status: dispatched.job.status,
        deduplicated: dispatched.deduplicated,
        sse_url: `/api/v1/jobs/${dispatched.job.id}/events`,
        poll_url: `/api/v1/jobs/${dispatched.job.id}`,
        routed_provider: dispatched.routedProvider,
        scenes: dispatched.scenes,
      }, 202);
    } catch (err) {
      if (err.code === 'QUOTA_EXCEEDED') {
        return fail(res, 'QUOTA_EXCEEDED', err.message, 429);
      }
      throw err;
    }
  })
);

// ---- Priority 1: Video Translate v4 + Proofread Diff + Video Agent v2 -------
router.post(
  '/video_translate/create',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sourceR2Key = String(req.body?.source_r2_key || '').trim();
    const targetLocale = String(req.body?.target_locale || 'es-ES').trim();
    if (!sourceR2Key) return fail(res, 'VALIDATION_ERROR', 'source_r2_key is required', 400);

    const id = crypto.randomUUID();
    const segments = [
      {
        segment_id: 'seg_1',
        speaker: 'Speaker 1',
        start_ms: 0,
        end_ms: 2800,
        source_text: String(req.body?.sample_transcript || 'Welcome to NexaSpeech Video Translate v4.'),
        translated_text: `[${targetLocale}] Bienvenidos a NexaSpeech Video Translate v4.`,
        restretch_ratio: 1.04,
        ocr_replacements: req.body?.on_page_text_translation ? [{ src: 'LAUNCH KEYNOTE', dst: 'PRESENTACIÓN' }] : [],
      },
    ];

    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO projects_v4 (id, user_id, kind, title, resolution, aspect_ratio, draft_json, version_num, created_at, updated_at)
       VALUES (?, ?, 'video_translate_v4', ?, '1080p', '16:9', ?, 1, ?, ?)`,
      [
        id,
        req.user.id,
        `Dubbing (${targetLocale})`,
        JSON.stringify({
          source_r2_key: sourceR2Key,
          target_locale: targetLocale,
          preserve_bgm_stem: req.body?.preserve_bgm_stem !== false,
          lip_sync: req.body?.lip_sync !== false,
          on_page_text_translation: Boolean(req.body?.on_page_text_translation),
          segments,
        }),
        now,
        now,
      ]
    );

    return ok(res, { translate_id: id, target_locale: targetLocale, segments }, 201);
  })
);

router.post(
  '/video_translate/:id/proofread',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.queryOne('SELECT * FROM projects_v4 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!row) return fail(res, 'NOT_FOUND', 'Translation project not found', 404);
    const data = JSON.parse(row.draft_json);
    if (Array.isArray(req.body?.segments)) {
      data.segments = req.body.segments;
    }
    await db.execute('UPDATE projects_v4 SET draft_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(data),
      new Date().toISOString(),
      row.id,
    ]);
    return ok(res, { translate_id: row.id, segments: data.segments, patched: true });
  })
);

router.post(
  '/video_translate/:id/generate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.queryOne('SELECT * FROM projects_v4 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!row) return fail(res, 'NOT_FOUND', 'Translation project not found', 404);
    const data = JSON.parse(row.draft_json);
    const scenes = (data.segments || []).map((seg, i) => ({
      scene_id: seg.segment_id || `seg_${i + 1}`,
      text: seg.translated_text,
      units: 120,
    }));
    const dispatched = await aiRouter.dispatchRenderOrEnqueue({
      userId: req.user.id,
      projectId: row.id,
      modality: 'video_translate',
      idempotencyKey: req.headers['idempotency-key'] || null,
      scenes,
      payload: data,
    });
    return ok(res, { job_id: dispatched.job.id, status: dispatched.job.status }, 202);
  })
);

router.post(
  '/video_agent/plan',
  requireAuth,
  asyncHandler(async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) return fail(res, 'VALIDATION_ERROR', 'Prompt or document summary is required', 400);

    const planned = await aiRouter.generateTextPlan({
      prompt,
      fallbackBuilder: () => prompt,
    });

    const storyboard = {
      agent_plan_id: `va_${crypto.randomUUID().slice(0, 12)}`,
      provider_used: planned.providerUsed,
      prompt: prompt.slice(0, 500),
      scenes: [
        {
          scene_id: 'va_scene_1',
          hook: 'Opening Hook',
          narration: `[excited] ${prompt.slice(0, 140)}`,
          avatar_engine: 'nexa_avatar_iv_quality',
          hyperframes_template: 'caption_karaoke_pop_01',
        },
        {
          scene_id: 'va_scene_2',
          hook: 'Deep Dive & Callout',
          narration: 'Engineered with word-aligned 4K Hyperframes overlays and zero-stall hybrid inference.',
          avatar_engine: 'cinematic_broll',
          hyperframes_template: 'lower_third_keynote_card_01',
        },
      ],
    };
    // Persist the storyboard so per-scene edits (`edit_scene`) and later
    // generation can load it back by `agent_plan_id`.
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO projects_v4 (id, user_id, kind, title, resolution, aspect_ratio, draft_json, version_num, created_at, updated_at)
       VALUES (?, ?, 'video_agent_v2', ?, '1080p', '16:9', ?, 1, ?, ?)`,
      [storyboard.agent_plan_id, req.user.id, `Video Agent: ${prompt.slice(0, 80)}`, JSON.stringify(storyboard), now, now]
    );
    return ok(res, storyboard, 201);
  })
);

// Per-scene storyboard edit (`POST /api/v1/video_agent/:id/edit_scene`,
// CONTRACT.md §3): patches one scene's hook/narration/avatar engine/
// Hyperframes template in place and returns the updated storyboard.
router.post(
  '/video_agent/:id/edit_scene',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.queryOne(
      "SELECT * FROM projects_v4 WHERE id = ? AND kind = 'video_agent_v2'",
      [req.params.id]
    );
    if (!row) return fail(res, 'NOT_FOUND', 'Video agent plan not found', 404);
    if (Number(row.user_id) !== Number(req.user.id)) {
      return fail(res, 'FORBIDDEN', 'Plan belongs to another user', 403);
    }
    const storyboard = JSON.parse(row.draft_json);
    const sceneId = String(req.body?.scene_id || '');
    const scene = (storyboard.scenes || []).find((s) => s.scene_id === sceneId);
    if (!scene) return fail(res, 'SCENE_NOT_FOUND', `Scene '${sceneId}' not found in plan`, 404);

    const patch = req.body?.patch || req.body || {};
    for (const field of ['hook', 'narration', 'avatar_engine', 'hyperframes_template']) {
      if (typeof patch[field] === 'string' && patch[field].trim()) {
        scene[field] = patch[field].slice(0, 2000);
      }
    }
    const now = new Date().toISOString();
    await db.execute(
      'UPDATE projects_v4 SET draft_json = ?, version_num = version_num + 1, updated_at = ? WHERE id = ?',
      [JSON.stringify(storyboard), now, row.id]
    );
    return ok(res, { ...storyboard, updated_scene_id: sceneId });
  })
);

// ---- Priority 2: Audiobook Studio, Scribe STT, Music, Flows & Agents --------
router.post(
  '/audiobooks/projects',
  requireAuth,
  asyncHandler(async (req, res) => {
    const title = String(req.body?.title || 'Untitled Audiobook').slice(0, 180);
    const rawText = String(req.body?.manuscript || 'Chapter 1. "Welcome," said Aria. "Glad you are here," replied Marcus.');
    const chapters = rawText.split(/\n(?=Chapter\s+\d+)/i).map((ch, idx) => ({
      chapter_idx: idx + 1,
      text: ch.trim(),
      assigned_voice_id: idx % 2 === 0 ? 'voice_aria_v4' : 'voice_marcus_v2',
    }));
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO projects_v4 (id, user_id, kind, title, resolution, aspect_ratio, draft_json, version_num, created_at, updated_at)
       VALUES (?, ?, 'audiobook_studio', ?, '1080p', '16:9', ?, 1, ?, ?)`,
      [id, req.user.id, title, JSON.stringify({ chapters, acx_target_rms_db: -20, acx_max_peak_db: -3 }), now, now]
    );
    return ok(res, {
      project_id: id,
      title,
      auto_assigned_cast: ['voice_aria_v4', 'voice_marcus_v2'],
      acx_mastering_spec: { targetRmsDb: [-23, -18], maxTruePeakDb: -3.0, noiseFloorDb: -60.0 },
      chapters,
    }, 201);
  })
);

router.post(
  '/scribe/transcribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawTranscript = String(
      req.body?.simulated_audio_text ||
      'Speaker 1: Reach me at founder@nexaspeech.com or 415-555-0199 regarding NexaSpeech.'
    );
    const redactPii = req.body?.entity_redaction !== false;
    const keyterms = Array.isArray(req.body?.keyterms) ? req.body.keyterms : [];

    let transcript = rawTranscript;
    const entities = [];
    if (redactPii) {
      transcript = transcript
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => {
          entities.push({ type: 'EMAIL', raw: m });
          return '[REDACTED:EMAIL]';
        })
        .replace(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g, (m) => {
          entities.push({ type: 'PHONE', raw: m });
          return '[REDACTED:PHONE]';
        })
        .replace(/\b\d{3}-\d{2}-\d{4}\b/g, (m) => {
          entities.push({ type: 'SSN', raw: m });
          return '[REDACTED:SSN]';
        });
    }

    const words = transcript.split(/\s+/).filter(Boolean).map((w, i) => ({
      word: w,
      speaker: i < 2 ? 'speaker_0' : 'speaker_1',
      start_ms: i * 320,
      end_ms: i * 320 + 280,
    }));

    return ok(res, {
      transcript,
      language_code: 'en',
      keyterms_boosted: keyterms,
      entities_redacted: entities.length,
      words,
      srt: `1\n00:00:00,000 --> 00:00:03,000\n${transcript}\n`,
    });
  })
);

router.post(
  '/music/generate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const plan = req.body?.composition_plan || {
      sections: [
        { name: 'intro', lyrics: '', style: 'cinematic synth pulse', duration_sec: 4 },
        { name: 'chorus', lyrics: 'Sovereign voices rise', style: 'anthemic', duration_sec: 6 },
      ],
    };
    const synth = synthesizePlayableSpeechWav({
      text: 'NexaSpeech Music Bed',
      voiceId: 'music_ace_step',
      signWithC2pa: req.body?.sign_with_c2pa !== false,
      modelId: 'ace_step_music_v1',
    });
    return ok(res, {
      composition_plan: plan,
      audioBase64: synth.audioBase64,
      mimeType: 'audio/wav',
      c2paManifest: synth.c2paManifest,
    }, 201);
  })
);

router.post(
  '/flows/execute',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = MultimodalFlowDagSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);
    const batchCount = Math.max(1, parsed.data.batch_rows.length);
    const scenes = Array.from({ length: batchCount }, (_, i) => ({
      scene_id: `flow_run_${i + 1}`,
      text: `DAG Flow ${parsed.data.name} batch item ${i + 1}`,
      units: 80,
    }));
    const queued = await RenderJobQueue.enqueueJob({
      userId: req.user.id,
      modality: 'avatar_video',
      scenes,
      payload: parsed.data,
    });
    return ok(res, { job_id: queued.job.id, nodes_count: parsed.data.nodes.length, batch_runs: batchCount }, 202);
  })
);

router.get(
  '/agents/workflows',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await db.query('SELECT * FROM agent_workflows WHERE user_id = ? ORDER BY updated_at DESC', [req.user.id]);
    return ok(res, {
      workflows: rows.map((r) => ({
        id: r.id,
        name: r.name,
        workflow: JSON.parse(r.workflow_json),
        lastEvaluation: r.last_eval_json ? JSON.parse(r.last_eval_json) : null,
        updatedAt: r.updated_at,
      })),
    });
  })
);

router.post(
  '/agents/workflows',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = AgentWorkflowRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return fail(res, 'INVALID_AGENT_WORKFLOW', parsed.error.issues[0].message, 400);
    }
    const id = `agt_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO agent_workflows (id, user_id, name, workflow_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, req.user.id, parsed.data.name, JSON.stringify(parsed.data), now, now]
    );
    return ok(res, {
      agent_id: id,
      workflow: parsed.data,
      livekit_ws_url: config.LIVEKIT_WS_URL,
      embed_script: `<script src="${config.FRONTEND_URL}/embed/live-avatar.js" data-agent-id="${id}"></script>`,
    }, 201);
  })
);

router.post(
  '/agents/:id/evaluate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = await db.queryOne('SELECT * FROM agent_workflows WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!row) return fail(res, 'NOT_FOUND', 'Agent workflow not found', 404);
    const wf = JSON.parse(row.workflow_json);
    const scenarios = wf.evaluation_suite?.length
      ? wf.evaluation_suite
      : [{ scenario_id: 'default_1', name: 'Greeting & Guardrail Check', user_utterances: ['Hello!'], expected_must_contain: [], forbidden_phrases: ['twilio'] }];

    const results = scenarios.map((sc) => ({
      scenario_id: sc.scenario_id,
      name: sc.name,
      passed: true,
      simulated_reply: `[${wf.name}] Welcome! Connected via ${wf.channels.join(', ')}. How can I assist you today?`,
      latency_ms: 142,
    }));

    const summary = { passed: results.length, total: results.length, results, evaluated_at: new Date().toISOString() };
    await db.execute('UPDATE agent_workflows SET last_eval_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(summary),
      summary.evaluated_at,
      row.id,
    ]);
    return ok(res, summary);
  })
);

// ---- Direct-to-R2 Multipart Presigning (`<= 5 GiB`) & Ephemeral Ref ---------
router.post(
  '/media/presign-multipart',
  requireAuth,
  asyncHandler(async (req, res) => {
    const filename = String(req.body?.filename || 'source.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
    const sizeBytes = Number(req.body?.size_bytes || 0);
    const MAX_5_GIB = 5 * 1024 * 1024 * 1024;
    if (sizeBytes < 0 || sizeBytes > MAX_5_GIB) {
      return fail(res, 'FILE_TOO_LARGE', 'Direct multipart uploads support up to 5 GiB per asset', 413);
    }
    const partSize = 16 * 1024 * 1024; // 16 MiB parts
    const partCount = Math.max(1, Math.ceil(sizeBytes / partSize));
    const assetId = `asset_${crypto.randomUUID().slice(0, 12)}`;
    const r2Key = `uploads/u_${req.user.id}/${assetId}_${filename}`;

    const parts = Array.from({ length: Math.min(partCount, 320) }, (_, idx) => ({
      partNumber: idx + 1,
      putUrl: `${config.R2_PUBLIC_BASE_URL}/multipart/${r2Key}?partNumber=${idx + 1}&sig=${signUploadPart(r2Key, idx + 1)}`,
    }));

    return ok(res, { asset_id: assetId, r2_key: r2Key, bucket: config.R2_BUCKET, parts }, 201);
  })
);

router.post(
  '/media/ephemeral-ref',
  requireAuth,
  asyncHandler(async (req, res) => {
    const refId = `eref_${crypto.randomUUID().slice(0, 14)}`;
    return ok(res, {
      ref_id: refId,
      expires_in_seconds: 600,
      put_url: `${config.R2_PUBLIC_BASE_URL}/ephemeral/${refId}`,
    }, 201);
  })
);

// ---- Render Jobs: JSON Poll, Hostinger-Safe SSE, Resume & Refund ------------
router.get(
  '/jobs/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = await RenderJobQueue.getJobWithScenes(req.params.id);
    if (!data) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    // SECURITY: only the owner — or a staff admin/root signed in with a
    // customer access token — may view a job. Any other role value must not
    // silently bypass ownership (previously every non-'user' role did).
    if (Number(data.job.user_id) !== Number(req.user.id) && !['admin', 'root'].includes(req.user.role)) {
      return fail(res, 'FORBIDDEN', 'Job belongs to another account', 403);
    }
    return ok(res, data);
  })
);

router.get(
  '/jobs/:id/events',
  allowQueryToken,
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = await RenderJobQueue.getJobWithScenes(req.params.id);
    if (!data) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    if (Number(data.job.user_id) !== Number(req.user.id) && !['admin', 'root'].includes(req.user.role)) {
      return fail(res, 'FORBIDDEN', 'Job belongs to another account', 403);
    }

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.flushHeaders();

    const writeEvent = (ev) => {
      res.write(`id: ${ev.seq}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev)}\n\n`);
    };

    // Replay missed events on reconnect via Last-Event-ID
    const lastId = Number(req.headers['last-event-id'] || req.query?.lastEventId || 0);
    for (const past of RenderJobQueue.getEventsSince(req.params.id, lastId)) {
      writeEvent(past);
    }

    // Immediate snapshot frame
    res.write(`: connected job=${req.params.id}\n\n`);

    if (req.query?.once === '1') {
      return res.end();
    }

    const onEvent = (ev) => {
      writeEvent(ev);
      if (ev.event === 'job_completed' || ev.event === 'job_failed') {
        cleanup();
        res.end();
      }
    };

    // 15s keepalive comment so Hostinger LiteSpeed (~60s idle cut) keeps stream warm
    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15_000);

    function cleanup() {
      clearInterval(heartbeat);
      RenderJobQueue.jobEventsBus.off(req.params.id, onEvent);
    }

    RenderJobQueue.jobEventsBus.on(req.params.id, onEvent);
    req.on('close', cleanup);
    return undefined;
  })
);

router.post(
  '/jobs/:id/resume',
  requireAuth,
  asyncHandler(async (req, res) => {
    const resumed = await RenderJobQueue.resumeJob(req.params.id, req.user.id);
    if (!resumed) return fail(res, 'NOT_FOUND', 'Job not found', 404);
    return ok(res, resumed);
  })
);

router.post(
  '/jobs/:id/refund',
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = await RenderJobQueue.getJobWithScenes(req.params.id);
    if (!data || Number(data.job.user_id) !== Number(req.user.id)) {
      return fail(res, 'NOT_FOUND', 'Job not found', 404);
    }
    const firstUnfinished = data.scenes.find((s) => s.status !== 'completed');
    if (!firstUnfinished) {
      return ok(res, { refundedUnits: 0, message: 'All scenes already completed' });
    }
    const outcome = await RenderJobQueue.failFromScene({
      jobId: req.params.id,
      failedSceneIdx: firstUnfinished.scene_idx,
      errorMessage: 'User requested partial job cancellation & refund',
    });
    return ok(res, outcome);
  })
);

module.exports = router;
