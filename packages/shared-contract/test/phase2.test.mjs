import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RefreshTokenRowSchema,
  RefreshTokenRequestSchema,
  RefreshTokenResponseSchema,
  LogoutRequestSchema,
  RevokeSessionsResponseSchema,
  SseTokenRequestSchema,
  SseTokenResponseSchema,
  MediaAssetStatusSchema,
  MediaAssetSchema,
  CompleteMultipartRequestSchema,
  CompleteMultipartResponseSchema,
  PresignMultipartV2ResponseSchema,
  VoiceChangerRequestSchema,
  VoiceChangerResponseSchema,
  LiveAvatarTokenRequestSchema,
  LiveAvatarTokenResponseSchema,
  VoiceDesignRequestSchema,
  VoiceDesignResponseSchema,
  AdminCatalogResponseSchema,
  JobEventRowSchema,
  SseJobEventV2Schema,
  RenderJobV2Schema,
  RenderJobLeaseV2Schema,
  LeaseHeartbeatRequestSchema,
  LeaseHeartbeatResponseSchema,
  WorkerRegistrationSchema,
  WorkerHeartbeatRequestSchema,
  WorkerHeartbeatResponseSchema,
  UserBalanceSchema,
  UsageLedgerEntryV2Schema,
  ConsentVerificationV2Schema,
  AvatarVideoRenderRequestSchema,
  AvatarVideoRenderResponseSchema,
  VideoTranslateJobSchema,
  AgentSessionStartRequestSchema,
  AgentSessionSchema,
  AgentRuntimeTurnSchema,
  AgentEvalResultSchema,
} from '../dist/index.js';

const now = '2026-12-09T02:00:00.000Z';

// --- ADR-07: refresh tokens -------------------------------------------------

test('RefreshTokenRowSchema stores only the SHA-256 hash, never the raw token', () => {
  const row = RefreshTokenRowSchema.parse({
    user_id: 42,
    device_fingerprint: 'desktop_fp_0123456789',
    family_id: 'fam_abc123',
    token_hash: 'a'.repeat(64),
    expires_at: '2026-12-16T02:00:00.000Z',
    created_at: now,
  });
  assert.equal(row.token_hash.length, 64);
  assert.throws(() => RefreshTokenRowSchema.parse({ ...row, token_hash: 'short' }));
  assert.throws(() => RefreshTokenRowSchema.parse({ ...row, device_fingerprint: 'tiny' }));
});

test('RefreshTokenResponseSchema is a 15-minute access token with rotation flag', () => {
  const res = RefreshTokenResponseSchema.parse({
    access_token: 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
    token_type: 'Bearer',
    expires_in: 900,
    rotated: true,
  });
  assert.equal(res.expires_in, 900);
  assert.throws(() => RefreshTokenResponseSchema.parse({ ...res, expires_in: 3600 }));
});

test('LogoutRequestSchema defaults to single-family revoke; revoke-all is explicit', () => {
  assert.equal(LogoutRequestSchema.parse({}).revoke_all_devices, false);
  assert.equal(LogoutRequestSchema.parse({ revoke_all_devices: true }).revoke_all_devices, true);
});

test('RevokeSessionsResponseSchema reports the token_version bump and revocation counts', () => {
  const res = RevokeSessionsResponseSchema.parse({
    user_id: 42,
    token_version: 3,
    refresh_families_revoked: 2,
    device_tokens_revoked: 1,
  });
  assert.equal(res.token_version, 3);
});

test('SseTokenResponseSchema is a 60-second single-job token', () => {
  const res = SseTokenResponseSchema.parse({
    sse_token: 'sse_one_time_token',
    job_id: 'job_0123456789abcdef0123',
    expires_in: 60,
  });
  assert.equal(res.expires_in, 60);
  assert.throws(() => SseTokenResponseSchema.parse({ ...res, expires_in: 3600 }));
  assert.throws(() => SseTokenRequestSchema.parse({}));
});

// --- ADR-08: media assets + complete-multipart ------------------------------

test('MediaAssetSchema gates render inputs on staged status', () => {
  const staged = MediaAssetSchema.parse({
    id: 'asset_abc123',
    user_id: 42,
    r2_key: 'uploads/u_42/asset_abc123_source.mp4',
    size_bytes: 123456,
    sha256: 'b'.repeat(64),
    status: 'staged',
    created_at: now,
    updated_at: now,
  });
  assert.equal(staged.status, 'staged');
  assert.equal(MediaAssetStatusSchema.parse('uploading'), 'uploading');
  assert.throws(() => MediaAssetSchema.parse({ ...staged, status: 'ready' }));
});

test('CompleteMultipartRequestSchema requires upload_id and real part ETags', () => {
  const req = CompleteMultipartRequestSchema.parse({
    asset_id: 'asset_abc123',
    r2_key: 'uploads/u_42/asset_abc123_source.mp4',
    upload_id: 'upload_xyz_789',
    parts: [
      { partNumber: 1, etag: '"etag-part-1"' },
      { partNumber: 2, etag: '"etag-part-2"' },
    ],
  });
  assert.equal(req.parts.length, 2);
  assert.throws(() => CompleteMultipartRequestSchema.parse({ ...req, upload_id: '' }));
  assert.throws(() => CompleteMultipartRequestSchema.parse({ ...req, parts: [] }));
  assert.throws(() => CompleteMultipartRequestSchema.parse({ ...req, parts: [{ partNumber: 0, etag: 'x' }] }));
});

test('CompleteMultipartResponseSchema only ever reports staged', () => {
  const res = CompleteMultipartResponseSchema.parse({
    asset_id: 'asset_abc123',
    r2_key: 'uploads/u_42/asset_abc123_source.mp4',
    status: 'staged',
    size_bytes: 123456,
    sha256: null,
  });
  assert.equal(res.status, 'staged');
  assert.throws(() => CompleteMultipartResponseSchema.parse({ ...res, status: 'uploading' }));
});

test('PresignMultipartV2ResponseSchema requires the upload_id v1 omits', () => {
  assert.throws(() =>
    PresignMultipartV2ResponseSchema.parse({
      asset_id: 'asset_abc123',
      r2_key: 'uploads/u_42/asset_abc123_source.mp4',
      bucket: 'nexaspeech-media',
      parts: [{ partNumber: 1, putUrl: 'https://r2.example/part1' }],
    })
  );
  const ok = PresignMultipartV2ResponseSchema.parse({
    asset_id: 'asset_abc123',
    r2_key: 'uploads/u_42/asset_abc123_source.mp4',
    bucket: 'nexaspeech-media',
    upload_id: 'upload_xyz_789',
    parts: [{ partNumber: 1, putUrl: 'https://r2.example/part1' }],
  });
  assert.equal(ok.upload_id, 'upload_xyz_789');
});

// --- Endpoint decisions: voice-changer / live-avatar / design / catalog ----

test('VoiceChangerRequestSchema requires a staged source asset and a target voice', () => {
  const req = VoiceChangerRequestSchema.parse({
    source_asset_id: 'asset_abc123',
    target_voice_id: 'voice_aria_v4',
  });
  assert.equal(req.stability, 0.5);
  assert.equal(req.remove_background_noise, false);
  assert.throws(() => VoiceChangerRequestSchema.parse({ target_voice_id: 'voice_aria_v4' }));
  assert.throws(() => VoiceChangerRequestSchema.parse({ ...req, stability: 1.5 }));
  const res = VoiceChangerResponseSchema.parse({
    job_id: 'job_0123456789abcdef0123',
    status: 'queued',
    modality: 'voice_clone',
    output_asset_id: null,
  });
  assert.equal(res.deduplicated, false);
});

test('LiveAvatarTokenRequestSchema accepts avatar or workflow targeting', () => {
  const req = LiveAvatarTokenRequestSchema.parse({ avatar_id: 'av_stock_sophia_4k' });
  assert.equal(req.avatar_id, 'av_stock_sophia_4k');
  assert.throws(() => LiveAvatarTokenRequestSchema.parse({ room_name: '' }));
  const res = LiveAvatarTokenResponseSchema.parse({
    token: 'livekit.jwt.token',
    ws_url: 'wss://livekit.nexaspeech.example',
    room_name: 'room_abc',
    participant_name: 'user_42',
    expires_in: 3600,
  });
  assert.ok(res.ws_url.startsWith('wss://'));
});

test('VoiceDesignRequestSchema requires a prompt and a name; design is never a clone row', () => {
  const req = VoiceDesignRequestSchema.parse({
    prompt: 'A warm documentary narrator, mid-40s, calm authority',
    name: 'Documentary Warm',
  });
  assert.equal(req.language_code, 'en');
  assert.throws(() => VoiceDesignRequestSchema.parse({ prompt: '', name: 'x' }));
  const res = VoiceDesignResponseSchema.parse({
    voice_id: 'voice_designed_01',
    name: 'Documentary Warm',
    category: 'designed',
    model_family: 'v4',
    provider_voice_id: 'el_voice_123',
    status: 'ready',
  });
  assert.equal(res.category, 'designed');
  assert.throws(() => VoiceDesignResponseSchema.parse({ ...res, category: 'instant_clone' }));
});

test('AdminCatalogResponseSchema projects models/voices/avatars without leaking keys', () => {
  const catalog = AdminCatalogResponseSchema.parse({
    models: [{ id: 'nexa_expressive_v4', label: 'Nexa Expressive v4', modality: 'tts', enabled: true }],
    voices: [{ id: 'voice_aria_v4', name: 'Aria', category: 'stock', language_code: 'en', is_public: true }],
    avatars: [{ id: 'av_stock_sophia_4k', name: 'Sophia', kind: 'stock', consent_status: 'approved' }],
  });
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.voices[0].category, 'stock');
  // No sample_r2_key / api key material in the projection.
  assert.ok(!('sample_r2_key' in catalog.voices[0]));
});

// --- ADR-05/ADR-06: job_events, lease v2, workers, balances, ledger --------

test('JobEventRowSchema requires a monotonic positive seq and a known event', () => {
  const row = JobEventRowSchema.parse({
    job_id: 'job_0123456789abcdef0123',
    seq: 201,
    event: 'scene_completed',
    progress_pct: 40,
    actor: 'worker',
    created_at: now,
  });
  assert.equal(row.seq, 201);
  assert.throws(() => JobEventRowSchema.parse({ ...row, seq: 0 }));
  assert.throws(() => JobEventRowSchema.parse({ ...row, event: 'job_rendering' }));
});

test('SseJobEventV2Schema adds the job_cancelled event v1 omits', () => {
  const ev = SseJobEventV2Schema.parse({
    seq: 5,
    job_id: 'job_0123456789abcdef0123',
    event: 'job_cancelled',
    progress_pct: 40,
    timestamp: now,
  });
  assert.equal(ev.event, 'job_cancelled');
  const dead = SseJobEventV2Schema.parse({ ...ev, event: 'job_dead' });
  assert.equal(dead.event, 'job_dead');
  const compose = SseJobEventV2Schema.parse({ ...ev, event: 'job_compose_completed' });
  assert.equal(compose.event, 'job_compose_completed');
});

test('RenderJobV2Schema defaults one executor, 3 attempts, pending compose', () => {
  const base = {
    id: 'job_0123456789abcdef0123',
    user_id: 42,
    modality: 'avatar_video',
    created_at: now,
    updated_at: now,
  };
  const job = RenderJobV2Schema.parse(base);
  assert.equal(job.executor, 'oss_worker');
  assert.equal(job.max_attempts, 3);
  assert.equal(job.compose_status, 'pending');
  assert.deepEqual(job.scene_r2_keys, []);
  assert.equal(RenderJobV2Schema.parse({ ...base, status: 'dead' }).status, 'dead');
  assert.throws(() => RenderJobV2Schema.parse({ ...base, executor: 'both' }));
  const heygen = RenderJobV2Schema.parse({ ...base, executor: 'heygen_async', provider_job_id: 'hg_123' });
  assert.equal(heygen.provider_job_id, 'hg_123');
});

test('RenderJobLeaseV2Schema requires a lease token and a >= 5-minute TTL', () => {
  const lease = RenderJobLeaseV2Schema.parse({
    job_id: 'job_0123456789abcdef0123',
    modality: 'avatar_video',
    lease_expires_at: '2026-12-09T02:10:00.000Z',
    scenes: [{
      scene_idx: 0,
      scene_id: 'scene_1',
      content_hash: 'b'.repeat(64),
      status: 'queued',
      r2_key: 'renders/job_0123/scene_0.mp4',
      presigned_put_url: 'https://r2.example/upload/renders/job_0123/scene_0.mp4',
    }],
    lease_token: 'lease_tok_abcdef',
    ttl_seconds: 600,
    attempt_count: 0,
    max_attempts: 3,
  });
  assert.equal(lease.ttl_seconds, 600);
  assert.throws(() => RenderJobLeaseV2Schema.parse({ ...lease, ttl_seconds: 120 }));
  assert.throws(() => RenderJobLeaseV2Schema.parse({ ...lease, lease_token: '' }));
});

test('LeaseHeartbeatRequestSchema requires the lease token; progress is optional', () => {
  const req = LeaseHeartbeatRequestSchema.parse({ lease_token: 'lease_tok_abcdef' });
  assert.equal(req.lease_token, 'lease_tok_abcdef');
  assert.throws(() => LeaseHeartbeatRequestSchema.parse({}));
  assert.throws(() =>
    LeaseHeartbeatRequestSchema.parse({ lease_token: 'lease_tok_abcdef', progress_pct: 101 })
  );
  const res = LeaseHeartbeatResponseSchema.parse({
    job_id: 'job_0123456789abcdef0123',
    lease_expires_at: '2026-12-09T02:10:00.000Z',
    ttl_seconds: 600,
  });
  assert.equal(res.ttl_seconds, 600);
});

test('WorkerRegistrationSchema requires a hashed per-worker secret and capabilities', () => {
  const worker = WorkerRegistrationSchema.parse({
    worker_id: 'worker-gpu-1',
    secret_hash: 'c'.repeat(64),
    capabilities: ['avatar_video', 'tts'],
  });
  assert.equal(worker.enabled, true);
  assert.throws(() => WorkerRegistrationSchema.parse({ ...worker, secret_hash: 'plaintext-secret' }));
  assert.throws(() => WorkerRegistrationSchema.parse({ ...worker, capabilities: [] }));
  assert.throws(() => WorkerRegistrationSchema.parse({ ...worker, capabilities: ['teleport'] }));
});

test('WorkerHeartbeatRequestSchema reports liveness and active jobs', () => {
  const hb = WorkerHeartbeatRequestSchema.parse({
    worker_id: 'worker-gpu-1',
    capabilities: ['avatar_video'],
    active_job_ids: ['job_0123456789abcdef0123'],
    gpu_free_vram_mb: 12288,
  });
  assert.equal(hb.active_job_ids.length, 1);
  const res = WorkerHeartbeatResponseSchema.parse({
    worker_id: 'worker-gpu-1',
    accepted: true,
    server_time: now,
  });
  assert.equal(res.accepted, true);
});

test('UserBalanceSchema is the atomic admission gate row', () => {
  const bal = UserBalanceSchema.parse({
    user_id: 42,
    granted: 500000,
    held: 1000,
    settled: 800,
    refunded: 200,
    version: 7,
    updated_at: now,
  });
  assert.equal(bal.granted - bal.held, 499000);
  assert.throws(() => UserBalanceSchema.parse({ ...bal, held: -1 }));
});

test('UsageLedgerEntryV2Schema accepts the all-modality grant rows v1 rejects', () => {
  const grant = UsageLedgerEntryV2Schema.parse({
    user_id: 42,
    entry_type: 'admin_grant',
    modality: 'all',
    units: 500000,
    created_at: now,
  });
  assert.equal(grant.modality, 'all');
  const refund = UsageLedgerEntryV2Schema.parse({
    user_id: 42,
    entry_type: 'refund',
    modality: 'avatar_video',
    units: 100,
    job_id: 'job_0123456789abcdef0123',
    scene_idx: 2,
    refund_id: 'refund_job_0123456789abcdef0123_s2_failed',
    created_at: now,
  });
  assert.equal(refund.refund_id, 'refund_job_0123456789abcdef0123_s2_failed');
});

// --- Consent ownership --------------------------------------------------------

test('ConsentVerificationV2Schema requires server verification and owner match', () => {
  const base = {
    avatar_id: 'av_founder_1',
    user_id: 42,
    avatar_owner_user_id: 42,
    consent_video_asset_id: 'asset_consent_01',
    spoken_transcript: 'I consent to NexaSpeech creating my digital twin.',
    expected_phrase: 'I consent to NexaSpeech creating my digital twin.',
    phrase_match_score: 0.98,
    face_match_score: 0.91,
    verification_method: 'server_stt_face_match',
    status: 'pending_review',
    created_at: now,
  };
  const row = ConsentVerificationV2Schema.parse(base);
  assert.equal(row.verification_method, 'server_stt_face_match');
  // No client-supplied default score: scores must be present and in range.
  assert.throws(() => ConsentVerificationV2Schema.parse({ ...base, face_match_score: 1.2 }));
  const { face_match_score, ...noScore } = base;
  assert.throws(() => ConsentVerificationV2Schema.parse(noScore));
  // An unverified row must say so honestly.
  const pending = ConsentVerificationV2Schema.parse({
    ...base,
    phrase_match_score: 0,
    face_match_score: 0,
    verification_method: 'pending',
  });
  assert.equal(pending.verification_method, 'pending');
});

// --- P2 interfaces ------------------------------------------------------------

test('AvatarVideoRenderRequestSchema allows only real engines; response never claims simulated', () => {
  const req = AvatarVideoRenderRequestSchema.parse({
    avatar_id: 'av_stock_sophia_4k',
    voice_id: 'voice_aria_v4',
    text: 'Welcome to NexaSpeech.',
    engine: 'musetalk_1_5',
  });
  assert.equal(req.resolution, '1080p');
  assert.throws(() => AvatarVideoRenderRequestSchema.parse({ ...req, engine: 'colour_card' }));
  const res = AvatarVideoRenderResponseSchema.parse({
    job_id: 'job_0123456789abcdef0123',
    status: 'queued',
    engine: 'musetalk_1_5',
    output_r2_key: null,
    simulated: false,
  });
  assert.equal(res.simulated, false);
  assert.throws(() => AvatarVideoRenderResponseSchema.parse({ ...res, simulated: true }));
});

test('VideoTranslateJobSchema has exactly the five pipeline stages', () => {
  const stages = ['stt', 'translate', 'tts', 'lipsync', 'compose'].map((stage) => ({
    stage,
    status: 'pending',
  }));
  const job = VideoTranslateJobSchema.parse({
    id: 'vt_abc123',
    user_id: 42,
    source_asset_id: 'asset_src_01',
    source_language: 'en',
    target_language: 'es',
    stages,
    segments: [],
    created_at: now,
  });
  assert.equal(job.stages.length, 5);
  assert.equal(job.stages[0].stage, 'stt');
  assert.equal(job.preserve_voice, true);
  assert.throws(() => VideoTranslateJobSchema.parse({ ...job, stages: stages.slice(0, 4) }));
});

test('AgentSessionStartRequestSchema rejects Twilio; session and turn shapes are runtime-only', () => {
  assert.throws(() =>
    AgentSessionStartRequestSchema.parse({ workflow_id: 'wf_1', channel: 'twilio' })
  );
  const session = AgentSessionSchema.parse({
    session_id: 'sess_abc123',
    workflow_id: 'wf_1',
    channel: 'livekit',
    room_name: 'room_abc',
    livekit_token: 'livekit.jwt.token',
    status: 'active',
    started_at: now,
    ended_at: null,
  });
  assert.equal(session.status, 'active');
  const turn = AgentRuntimeTurnSchema.parse({
    session_id: 'sess_abc123',
    turn_idx: 0,
    speaker: 'user',
    text: 'Hello, can you help me?',
    tool_calls: [],
    created_at: now,
  });
  assert.equal(turn.speaker, 'user');
  assert.deepEqual(turn.tool_calls, []);
});

test('AgentEvalResultSchema scores against must-contain/forbidden lists — never hardcoded pass', () => {
  const result = AgentEvalResultSchema.parse({
    workflow_id: 'wf_1',
    scenario_id: 'sc_greeting',
    passed: false,
    must_contain_hits: ['hello'],
    must_contain_misses: ['order number'],
    forbidden_hits: [],
    reply: 'Hello! How can I help?',
    latency_ms: 812,
    evaluated_at: now,
  });
  assert.equal(result.passed, false);
  assert.deepEqual(result.must_contain_misses, ['order number']);
  assert.throws(() =>
    AgentEvalResultSchema.parse({
      workflow_id: 'wf_1',
      scenario_id: 'sc_greeting',
      latency_ms: 142,
      evaluated_at: now,
    })
  );
});
