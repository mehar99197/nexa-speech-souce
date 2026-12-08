'use strict';

process.env.NODE_ENV = 'test';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.UV_THREADPOOL_SIZE = '2';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const config = require('../src/config/env');
const db = require('../src/config/db');
const { initSchema } = require('../src/config/schema');
const { createApp } = require('../src/app');
const RenderJobQueue = require('../src/models/RenderJobQueue');
const UsageLedger = require('../src/models/UsageLedger');
const { computeWorkerSignature } = require('../src/middleware/workerHmac');
const { verifyLicense } = require('../src/utils/jwt');
const secretBox = require('../src/utils/secretBox');

let server;
let baseUrl;

test.before(async () => {
  await db.resetSqliteForTests();
  await initSchema();
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await db.closeDB();
});

async function api(method, urlPath, { token, body, headers = {} } = {}) {
  const rawBody = body !== undefined ? JSON.stringify(body) : undefined;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(rawBody !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: rawBody,
  });
  const contentType = resp.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await resp.json() : await resp.text();
  return { status: resp.status, headers: resp.headers, data };
}

async function workerApi(workerId, method, urlPath, payloadObj) {
  const rawStr = JSON.stringify(payloadObj);
  const ts = Math.floor(Date.now() / 1000);
  const sig = computeWorkerSignature({
    workerId,
    timestampSec: ts,
    method,
    path: urlPath,
    rawBodyBuf: Buffer.from(rawStr, 'utf8'),
    secret: config.WORKER_HMAC_SECRET,
  });
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-nexa-worker-id': workerId,
      'x-nexa-worker-ts': String(ts),
      'x-nexa-worker-sig': sig,
    },
    body: rawStr,
  });
  return { status: resp.status, data: await resp.json() };
}

test('Hostinger CloudLinux boundaries: UV_THREADPOOL_SIZE=2, MariaDB pool<=8, SKIP LOCKED, and zero Twilio code', async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.data.uvThreadpoolSize, '2');
  assert.ok(health.data.data.poolLimit <= 8);
  assert.equal(health.data.data.billing, 'disabled');

  const cappedCfg = config.buildConfig({ ...process.env, MYSQL_POOL_LIMIT: '64' });
  assert.equal(cappedCfg.MYSQL_POOL_LIMIT, 8);
  const poolOpts = db.buildMysqlPoolOptions(cappedCfg);
  assert.equal(poolOpts.connectionLimit, 8);
  assert.match(RenderJobQueue.MARIA_CLAIM_SQL, /FOR UPDATE SKIP LOCKED/i);

  // Fail-closed hardened deployment check
  assert.throws(() => {
    config.buildConfig({ NODE_ENV: 'production', FRONTEND_URL: 'https://nexaspeech.com' });
  }, /Refusing to start hardened deployment/);

  // Scan all JS source files in services/control-api/src to confirm zero Twilio SDK imports
  const srcRoot = path.join(__dirname, '..', 'src');
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]
    );
  for (const file of walk(srcRoot)) {
    if (!file.endsWith('.js')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/require\(['"]twilio['"]\)/i.test(text), `Forbidden Twilio import in ${file}`);
  }
});

test('AES-256-GCM secretBox & /admin vs /root dual-realm JWT isolation', async () => {
  // 1. Direct secretBox tamper resistance
  const ct = secretBox.encryptSecret('xi-elevenlabs-live-secret-4321');
  assert.equal(secretBox.decryptSecret(ct), 'xi-elevenlabs-live-secret-4321');
  assert.equal(secretBox.decryptSecret(`${ct}tamper`), null);

  // 2. Staff /admin login
  const staffLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  assert.equal(staffLogin.status, 200);
  assert.equal(staffLogin.data.data.realm, 'admin');
  const staffToken = staffLogin.data.data.token;

  // Staff can access /api/admin/overview (200) but MUST receive 403 FORBIDDEN on /api/root/*
  const adminOk = await api('GET', '/api/admin/overview', { token: staffToken });
  assert.equal(adminOk.status, 200);

  const rootDenied = await api('GET', '/api/root/ai-providers', { token: staffToken });
  assert.equal(rootDenied.status, 403);
  assert.equal(rootDenied.data.error.code, 'FORBIDDEN');

  // 3. Creator /root login & AES-256-GCM provider registration
  const rootLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'root@nexaspeech.local', password: 'NexaRoot!2026' },
  });
  assert.equal(rootLogin.status, 200);
  assert.equal(rootLogin.data.data.realm, 'root');
  const rootToken = rootLogin.data.data.token;

  const rawUpstreamKey = 'sk_eleven_topsecret_key_9876';
  const created = await api('POST', '/api/root/ai-providers', {
    token: rootToken,
    body: {
      name: 'ElevenLabs Production Relay',
      modality: 'tts',
      driver: 'elevenlabs_v1',
      baseUrl: 'https://api.elevenlabs.example',
      apiKey: rawUpstreamKey,
      priority: 50,
      enabled: false, // keep disabled so offline tests hit local synth
      models: [{ id: 'eleven_flash_v2_5', label: 'Flash v2.5' }],
    },
  });
  assert.equal(created.status, 201);

  const listed = await api('GET', '/api/root/ai-providers', { token: rootToken });
  assert.equal(listed.status, 200);
  const serialized = JSON.stringify(listed.data);
  assert.ok(!serialized.includes(rawUpstreamKey), 'Plaintext API key MUST NEVER appear in GET /api/root/ai-providers');
  const elProvider = listed.data.data.providers.find((p) => p.name === 'ElevenLabs Production Relay');
  assert.equal(elProvider.keyHint, '••••9876');
});

test('RFC 8628 /activate pairing + Ed25519 License JWT cross-verified by compiled Rust binary', async () => {
  const reg = await api('POST', '/api/auth/register', {
    body: { email: 'creator@nexaspeech.test', password: 'StrongPassword!123', name: 'Ahmad Creator' },
  });
  assert.equal(reg.status, 201);
  const userToken = reg.data.data.token;

  // 1-click skippable onboarding
  const skip = await api('POST', '/api/auth/onboarding/skip', { token: userToken });
  assert.equal(skip.status, 200);
  assert.equal(skip.data.data.user.onboardingCompleted, true);

  // Desktop requests RFC 8628 pairing code
  const codeReq = await api('POST', '/api/device/code', {
    body: { deviceFingerprint: 'linux_tauri_workstation_fp_01', deviceName: 'Tauri Linux Studio' },
  });
  assert.equal(codeReq.status, 201);
  const { deviceCode, userCode } = codeReq.data.data;

  // Browser approves `ABCD-1234`
  const approve = await api('POST', '/api/device/approve', {
    token: userToken,
    body: { userCode },
  });
  assert.equal(approve.status, 200);

  // Desktop polls and receives `ndt_*` + 15m Ed25519 `licenseJwt`
  const poll = await api('POST', '/api/device/poll', {
    body: { deviceCode, deviceFingerprint: 'linux_tauri_workstation_fp_01' },
  });
  assert.equal(poll.status, 200);
  assert.equal(poll.data.data.status, 'approved');
  assert.match(poll.data.data.deviceToken, /^ndt_/);
  const licenseJwt = poll.data.data.licenseJwt;

  // Build/invoke actual Rust binary to cross-verify Node's Ed25519 JWT offline!
  const cargoToml = path.join(__dirname, '..', '..', '..', 'apps', 'desktop-tauri', 'src-tauri', 'Cargo.toml');
  execFileSync('cargo', ['build', '--manifest-path', cargoToml, '--bin', 'nexaspeech'], { stdio: 'pipe' });
  const rustBin = path.join(__dirname, '..', '..', '..', 'apps', 'desktop-tauri', 'src-tauri', 'target', 'debug', 'nexaspeech');
  const rustOut = execFileSync(rustBin, ['--verify-license', licenseJwt], { encoding: 'utf8' });
  const verifiedClaims = JSON.parse(rustOut.trim());
  assert.equal(verifiedClaims.iss, 'nexaspeech-control');
  assert.equal(verifiedClaims.product, 'nexaspeech');
  assert.equal(verifiedClaims.features.maxResolution, '4k');
});

test('50 concurrent worker lease claims assign zero duplicate jobs', async () => {
  const login = await api('POST', '/api/auth/login', {
    body: { email: 'creator@nexaspeech.test', password: 'StrongPassword!123' },
  });
  const userId = login.data.data.user.id;

  // Enqueue 25 distinct queued jobs
  const enqueuedIds = new Set();
  for (let i = 0; i < 25; i += 1) {
    const { job } = await RenderJobQueue.enqueueJob({
      userId,
      modality: 'avatar_video',
      scenes: [{ scene_id: 's1', text: `Concurrent lease test job #${i} unique`, units: 20 }],
    });
    enqueuedIds.add(job.id);
  }

  // Fire 50 concurrent worker claim HTTP requests simultaneously (limit: 1 each)
  const claims = await Promise.all(
    Array.from({ length: 50 }, (_, idx) =>
      workerApi(`gpu-worker-${idx}`, 'POST', '/api/worker/leases/claim', {
        capabilities: ['avatar_video'],
        limit: 1,
      })
    )
  );

  const assignedJobIds = [];
  for (const c of claims) {
    assert.equal(c.status, 200);
    for (const lease of c.data.data.leases) {
      if (enqueuedIds.has(lease.job_id)) {
        assignedJobIds.push(lease.job_id);
      }
    }
  }

  const uniqueAssigned = new Set(assignedJobIds);
  assert.equal(assignedJobIds.length, 25, 'All 25 queued jobs must be claimed');
  assert.equal(uniqueAssigned.size, 25, 'Zero duplicate job assignments across 50 concurrent workers');
});

test('Consent gate (422 CONSENT_REQUIRED), Idempotency-Key deduplication, partial failure refund & delta resume + SSE', async () => {
  const reg = await api('POST', '/api/auth/register', {
    body: { email: 'studio_pro@nexaspeech.test', password: 'StrongPassword!123', name: 'Studio Pro' },
  });
  const userToken = reg.data.data.token;
  const userId = reg.data.data.user.id;

  const staffLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  const staffToken = staffLogin.data.data.token;

  // 1. Create custom human Digital Twin (`pending_consent`)
  const twinRes = await api('POST', '/api/v1/avatars/twins', {
    token: userToken,
    body: { name: 'Elena Founder Twin', kind: 'digital_twin' },
  });
  assert.equal(twinRes.status, 201);
  const twinId = twinRes.data.data.id;
  const expectedPhrase = twinRes.data.data.expected_consent_phrase;

  // Build 10-scene 4K `text_draft` v4 referencing the unapproved twin
  const scenes = Array.from({ length: 10 }, (_, idx) => ({
    scene_id: `scene_${idx + 1}`,
    avatar_engine: 'nexa_avatar_iv_quality',
    avatar_id: twinId,
    background: { type: 'color', value: '#0f172a' },
    visual_elements: [],
    hyperframes_layers: [{ layer_id: `hf_${idx}`, template_id: 'caption_kinetic_neon_01', props: {} }],
  }));
  const scriptElements = Array.from({ length: 10 }, (_, idx) => ({
    script_id: `w_${idx + 1}`,
    speaker_voice_id: 'voice_aria_v4',
    text: `Unique 4K keynote scene number ${idx + 1} script line.`,
    acting_tags: ['[excited]'],
  }));
  const alignments = Object.fromEntries(
    scenes.map((sc, idx) => [
      sc.scene_id,
      { alignment_info: { start: { script_id: `w_${idx + 1}` }, end: { script_id: `w_${idx + 1}` } } },
    ])
  );

  const draft = {
    id: '550e8400-e29b-41d4-a716-446655440099',
    title: '10-Scene 4K Consent & Checkpointing Test',
    video_output: { resolution: '4k', aspect_ratio: '16:9', fps: 60, sign_with_c2pa: true },
    metadata: [],
    text_draft: {
      scenes,
      script: { elements: scriptElements },
      alignments,
    },
  };

  // 2. Attempting render before consent approval MUST fail with 422 CONSENT_REQUIRED
  const blockedRender = await api('POST', '/api/v1/text_draft.generate', {
    token: userToken,
    body: { draft },
  });
  assert.equal(blockedRender.status, 422);
  assert.equal(blockedRender.data.error.code, 'CONSENT_REQUIRED');

  // 3. Submit matching AI Consent Video & approve in `/admin`
  const consentSubmit = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token: userToken,
    body: { spoken_transcript: expectedPhrase, face_match_score: 0.97 },
  });
  assert.equal(consentSubmit.status, 200);
  assert.equal(consentSubmit.data.data.consent_status, 'pending_review');

  const approveRes = await api('POST', `/api/admin/consents/${twinId}/approve`, {
    token: staffToken,
    body: { reason: 'Verified webcam consent video match' },
  });
  assert.equal(approveRes.status, 200);

  // 4. Submit 10-scene 4K render with `Idempotency-Key` (10 * 250 = 2,500 units held)
  const gen1 = await api('POST', '/api/v1/text_draft.generate', {
    token: userToken,
    headers: { 'idempotency-key': 'idem_10scene_4k_run_01' },
    body: { draft },
  });
  assert.equal(gen1.status, 202);
  const jobId = gen1.data.data.job_id;
  assert.equal(gen1.data.data.deduplicated, false);

  // Duplicate submission with same Idempotency-Key MUST deduplicate without holding extra units
  const gen2 = await api('POST', '/api/v1/text_draft.generate', {
    token: userToken,
    headers: { 'idempotency-key': 'idem_10scene_4k_run_01' },
    body: { draft },
  });
  assert.equal(gen2.status, 202);
  assert.equal(gen2.data.data.job_id, jobId);
  assert.equal(gen2.data.data.deduplicated, true);

  let ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.held, 2500);
  assert.equal(ledger.netConsumed, 2500);

  // 5. Worker must CLAIM the lease before checkpointing (lease-ownership
  // enforcement): checkpoints from a worker that never claimed the job are
  // rejected 403, and the owning worker checkpoints scenes 0..5.
  const wrongWorkerCp = await workerApi('gpu-node-other', 'POST', `/api/worker/leases/${jobId}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${jobId}/scene_0.mp4`,
  });
  assert.equal(wrongWorkerCp.status, 403);
  assert.equal(wrongWorkerCp.data.error.code, 'FORBIDDEN');

  const claim = await workerApi('gpu-node-main', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 2,
  });
  assert.equal(claim.status, 200);
  assert.ok(claim.data.data.leases.some((l) => l.job_id === jobId));

  for (let sIdx = 0; sIdx < 6; sIdx += 1) {
    const cp = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${jobId}/checkpoint`, {
      scene_idx: sIdx,
      r2_key: `renders/${jobId}/scene_${sIdx}.mp4`,
    });
    assert.equal(cp.status, 200);
  }

  const failRes = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${jobId}/fail`, {
    scene_idx: 6,
    error_message: 'CUDA OOM mid-flight on scene 6',
  });
  assert.equal(failRes.status, 200);
  assert.equal(failRes.data.data.jobStatus, 'partial_failed');
  assert.equal(failRes.data.data.completedCount, 6);
  assert.equal(failRes.data.data.refundedUnits, 1000); // Scenes 6, 7, 8, 9 (4 * 250 = 1000) refunded!

  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.settled, 1500);
  assert.equal(ledger.refunded, 1000);
  assert.equal(ledger.netConsumed, 1500);

  // 6. Verify Hostinger-safe SSE headers (`X-Accel-Buffering: no`) & event replay
  const sseSnap = await api('GET', `/api/v1/jobs/${jobId}/events?once=1`, { token: userToken });
  assert.equal(sseSnap.status, 200);
  assert.equal(sseSnap.headers.get('x-accel-buffering'), 'no');
  assert.match(sseSnap.data, /event: scene_completed/);
  assert.match(sseSnap.data, /event: job_partial_failed/);

  // 7. Click Resume -> re-holds ONLY remaining 4 scenes (1,000 units) and completes scenes 6..9!
  const resumed = await api('POST', `/api/v1/jobs/${jobId}/resume`, { token: userToken });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.data.deltaScenes, 4);
  assert.equal(resumed.data.data.reheldUnits, 1000);

  for (let sIdx = 6; sIdx < 10; sIdx += 1) {
    // Resume clears worker_id, so the worker must re-claim before checkpointing.
    if (sIdx === 6) {
      const reclaim = await workerApi('gpu-node-main', 'POST', '/api/worker/leases/claim', {
        capabilities: ['avatar_video'],
        limit: 2,
      });
      assert.equal(reclaim.status, 200);
      assert.ok(reclaim.data.data.leases.some((l) => l.job_id === jobId));
    }
    await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${jobId}/checkpoint`, {
      scene_idx: sIdx,
      r2_key: `renders/${jobId}/scene_${sIdx}.mp4`,
    });
  }
  const finalJob = await api('GET', `/api/v1/jobs/${jobId}`, { token: userToken });
  assert.equal(finalJob.data.data.job.status, 'completed');
  assert.equal(finalJob.data.data.job.progress_pct, 100);
});

test('Polymorphic TTS, nxs_live_* Developer API, MCP JSON-RPC, Scribe PII Redaction & Non-Twilio Graph Agents', async () => {
  const login = await api('POST', '/api/auth/login', {
    body: { email: 'studio_pro@nexaspeech.test', password: 'StrongPassword!123' },
  });
  const userToken = login.data.data.token;

  // Reject unsupported v2 key `similarity_boost` when calling `nexa_expressive_v4`
  const badSettings = await api('POST', '/api/v1/tts/synthesize', {
    token: userToken,
    body: {
      voice_id: 'voice_aria_v4',
      model_id: 'nexa_expressive_v4',
      text: '[whispers] Secret message',
      voice_settings: { stability: 0.5, similarity_boost: 0.8 },
    },
  });
  assert.equal(badSettings.status, 400);
  assert.equal(badSettings.data.error.code, 'INVALID_VOICE_SETTINGS');

  // Mint `nxs_live_*` Developer API key and exercise `/v1/tts` + `/api/mcp`
  const minted = await api('POST', '/api/auth/api-keys', {
    token: userToken,
    body: { name: 'CI Pipeline Key', mode: 'live' },
  });
  assert.equal(minted.status, 201);
  const nxsKey = minted.data.data.apiKey;
  assert.match(nxsKey, /^nxs_live_/);

  const devTts = await api('POST', '/v1/tts', {
    token: nxsKey,
    body: {
      voice_id: 'voice_aria_v4',
      model_id: 'nexa_expressive_v4',
      text: '[excited] Hello from nxs_live developer key!',
      voice_settings: { stability: 0.5, prosody_prompt: 'Upbeat product demo' },
      sign_with_c2pa: true,
    },
  });
  assert.equal(devTts.status, 200);
  assert.ok(devTts.data.data.audioBase64.length > 200);
  assert.ok(devTts.data.data.c2paManifest.asset_sha256);

  const mcpCall = await api('POST', '/api/mcp', {
    token: nxsKey,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'nexaspeech.synthesize_tts',
        arguments: { voice_id: 'voice_aria_v4', model_id: 'nexa_expressive_v4', text: 'MCP Agent voice turn' },
      },
    },
  });
  assert.equal(mcpCall.status, 200);
  assert.ok(mcpCall.data.result.content[0].text.includes('requestId'));

  // Scribe PII redaction
  const scribe = await api('POST', '/api/v1/scribe/transcribe', {
    token: userToken,
    body: {
      simulated_audio_text: 'Email ceo@nexaspeech.com or SSN 123-45-6789 immediately.',
      entity_redaction: true,
      keyterms: ['NexaSpeech'],
    },
  });
  assert.equal(scribe.status, 200);
  assert.ok(scribe.data.data.transcript.includes('[REDACTED:EMAIL]'));
  assert.ok(scribe.data.data.transcript.includes('[REDACTED:SSN]'));

  // Directed-Graph Conversational Agent (Web/Widget/LiveKit/SIP/WhatsApp — rejects Twilio)
  const badTwilioAgent = await api('POST', '/api/v1/agents/workflows', {
    token: userToken,
    body: {
      name: 'Forbidden Twilio Agent',
      nodes: [{ id: 'n1', type: 'start', label: 'Start' }],
      channels: ['twilio'],
    },
  });
  assert.equal(badTwilioAgent.status, 400);

  const goodAgent = await api('POST', '/api/v1/agents/workflows', {
    token: userToken,
    body: {
      name: 'Omnichannel Sovereign Concierge',
      nodes: [
        { id: 'n1', type: 'start', label: 'Entry' },
        { id: 'n2', type: 'persona', label: 'Concierge', voice_id: 'voice_aria_v4' },
      ],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
      channels: ['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud'],
      sip_trunk_uri: 'sips:agent@sip.nexaspeech.local',
    },
  });
  assert.equal(goodAgent.status, 201);

  const evalRes = await api('POST', `/api/v1/agents/${goodAgent.data.data.agent_id}/evaluate`, {
    token: userToken,
  });
  assert.equal(evalRes.status, 200);
  assert.equal(evalRes.data.data.passed, 1);

  // Stage 3 Billing standby check
  const checkout = await api('POST', '/api/billing/checkout', { token: userToken });
  assert.equal(checkout.status, 503);
  assert.equal(checkout.data.error.code, 'BILLING_DISABLED');
});

test('Security audit regressions: fail-closed consent gate, per-user idempotency & scene cache, lease ownership, avatar field projection, query-token scope, Stripe webhook HMAC', async () => {
  const crypto = require('node:crypto');

  const regA = await api('POST', '/api/auth/register', {
    body: { email: 'sec_a@nexaspeech.test', password: 'StrongPassword!123', name: 'Sec A' },
  });
  assert.equal(regA.status, 201);
  const tokenA = regA.data.data.token;
  const userA = regA.data.data.user.id;

  const regB = await api('POST', '/api/auth/register', {
    body: { email: 'sec_b@nexaspeech.test', password: 'StrongPassword!123', name: 'Sec B' },
  });
  assert.equal(regB.status, 201);
  const tokenB = regB.data.data.token;
  const userB = regB.data.data.user.id;

  const staffLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  const staffToken = staffLogin.data.data.token;

  const stockDraft = (avatarId) => ({
    id: crypto.randomUUID(),
    title: 'Security regression draft',
    video_output: { resolution: '1080p', aspect_ratio: '16:9', fps: 30, sign_with_c2pa: true },
    metadata: [],
    text_draft: {
      scenes: [{
        scene_id: 'scene_1',
        avatar_engine: 'nexa_avatar_iv_quality',
        avatar_id: avatarId,
        background: { type: 'color', value: '#0f172a' },
        visual_elements: [],
        hyperframes_layers: [],
      }],
      script: { elements: [{ script_id: 'w_1', speaker_voice_id: 'voice_aria_v4', text: 'Hello security.', acting_tags: [] }] },
      alignments: { scene_1: { alignment_info: { start: { script_id: 'w_1' }, end: { script_id: 'w_1' } } } },
    },
  });

  // 1. Unknown avatar_id must FAIL CLOSED (404), never skip the consent gate.
  const unknownAvatar = await api('POST', '/api/v1/text_draft.generate', {
    token: tokenA,
    body: { draft: stockDraft('av_does_not_exist_123') },
  });
  assert.equal(unknownAvatar.status, 404);
  assert.equal(unknownAvatar.data.error.code, 'AVATAR_NOT_FOUND');

  // 2. Consent approve with NO submitted verification must fail (422).
  const twinRes = await api('POST', '/api/v1/avatars/twins', {
    token: tokenA,
    body: { name: 'No Consent Twin', kind: 'digital_twin' },
  });
  const twinId = twinRes.data.data.id;
  const approveNoConsent = await api('POST', `/api/admin/consents/${twinId}/approve`, {
    token: staffToken,
    body: { reason: 'No video submitted' },
  });
  assert.equal(approveNoConsent.status, 422);
  assert.equal(approveNoConsent.data.error.code, 'CONSENT_NOT_SUBMITTED');

  // 3. Idempotency keys are per-user: B reusing A's key must NOT get A's job.
  const sharedKey = `idem_shared_${crypto.randomUUID().slice(0, 8)}`;
  const genA = await api('POST', '/api/v1/text_draft.generate', {
    token: tokenA,
    headers: { 'idempotency-key': sharedKey },
    body: { draft: stockDraft('av_stock_sophia_4k') },
  });
  assert.equal(genA.status, 202);
  const genB = await api('POST', '/api/v1/text_draft.generate', {
    token: tokenB,
    headers: { 'idempotency-key': sharedKey },
    body: { draft: stockDraft('av_stock_sophia_4k') },
  });
  assert.equal(genB.status, 202);
  assert.notEqual(genB.data.data.job_id, genA.data.data.job_id);
  assert.equal(genB.data.data.deduplicated, false);

  // 4. Content-addressed scene cache is per-user: B's identical scene must
  // NOT be pre-completed from A's rendered output.
  const sceneText = `Cache isolation probe ${crypto.randomUUID()}`;
  const jobA = await RenderJobQueue.enqueueJob({
    userId: userA,
    modality: 'avatar_video',
    scenes: [{ scene_id: 's1', text: sceneText, voice_id: 'voice_aria_v4', avatar_engine: 'musetalk_oss', units: 20 }],
  });
  assert.equal(jobA.scenes[0].status, 'queued');
  await RenderJobQueue.checkpointScene({
    jobId: jobA.job.id,
    sceneIdx: 0,
    r2Key: `renders/${jobA.job.id}/scene_0.mp4`,
  });
  const jobB = await RenderJobQueue.enqueueJob({
    userId: userB,
    modality: 'avatar_video',
    scenes: [{ scene_id: 's1', text: sceneText, voice_id: 'voice_aria_v4', avatar_engine: 'musetalk_oss', units: 20 }],
  });
  assert.equal(jobB.scenes[0].status, 'queued', 'B must not inherit A\'s completed scene');
  assert.equal(jobB.scenes[0].r2_key, null);

  // 5. Avatar list must not leak another user's consent phrase / training key.
  await db.execute('UPDATE avatar_twins SET is_public = 1 WHERE id = ?', [twinId]);
  const avatarsAsB = await api('GET', '/api/v1/avatars', { token: tokenB });
  assert.equal(avatarsAsB.status, 200);
  const othersTwin = avatarsAsB.data.data.avatars.find((a) => a.id === twinId);
  assert.ok(othersTwin, 'public twin visible to B');
  assert.equal(othersTwin.expected_consent_phrase, undefined);
  assert.equal(othersTwin.training_media_r2_key, undefined);
  const avatarsAsA = await api('GET', '/api/v1/avatars', { token: tokenA });
  const ownTwin = avatarsAsA.data.data.avatars.find((a) => a.id === twinId);
  assert.ok(ownTwin.expected_consent_phrase, 'owner still sees their own consent phrase');

  // 6. Query-string tokens are rejected on normal routes, accepted on SSE.
  const jobOfA = genA.data.data.job_id;
  const queryTokenJob = await api('GET', `/api/v1/jobs/${jobOfA}?token=${tokenA}`);
  assert.equal(queryTokenJob.status, 401);
  const sseQueryToken = await api('GET', `/api/v1/jobs/${jobOfA}/events?once=1&token=${tokenA}`);
  assert.equal(sseQueryToken.status, 200);

  // 7. Stripe webhook: unsigned/forged events rejected once Stripe is configured.
  const prevSecret = config.STRIPE_SECRET_KEY;
  const prevWebhookSecret = config.STRIPE_WEBHOOK_SECRET;
  config.STRIPE_SECRET_KEY = 'sk_test_security_audit';
  config.STRIPE_WEBHOOK_SECRET = 'whsec_test_security_audit';
  try {
    const forged = await api('POST', '/api/webhooks/stripe', {
      body: { id: 'evt_forged_123', type: 'checkout.session.completed' },
    });
    assert.equal(forged.status, 400);
    assert.equal(forged.data.error.code, 'INVALID_WEBHOOK_SIGNATURE');

    const rawEvent = JSON.stringify({ id: 'evt_real_456', type: 'checkout.session.completed' });
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', 'whsec_test_security_audit').update(`${ts}.${rawEvent}`, 'utf8').digest('hex');
    const signedResp = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` },
      body: rawEvent,
    });
    assert.equal(signedResp.status, 200);
    const signedData = await signedResp.json();
    assert.equal(signedData.data.received, true);
    // Replayed (deduplicated) event with a fresh timestamp still dedupes by id.
    const ts2 = Math.floor(Date.now() / 1000);
    const sig2 = crypto.createHmac('sha256', 'whsec_test_security_audit').update(`${ts2}.${rawEvent}`, 'utf8').digest('hex');
    const replayResp = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts2},v1=${sig2}` },
      body: rawEvent,
    });
    assert.equal(replayResp.status, 200);
    assert.equal((await replayResp.json()).data.deduplicated, true);
  } finally {
    config.STRIPE_SECRET_KEY = prevSecret;
    config.STRIPE_WEBHOOK_SECRET = prevWebhookSecret;
  }

  // 8. Usage ledger list limit is clamped.
  const entries = await UsageLedger.listEntries({ limit: 100000 });
  assert.ok(entries.length <= 500);
});

test('Backend contract gaps: 15m access TTL, /license/token, /device/handoff, video_agent edit_scene, worker /complete, admin /cancel, GET quotas, /api/webhooks/stripe', async () => {
  const reg = await api('POST', '/api/auth/register', {
    body: { email: 'backend_gaps@nexaspeech.test', password: 'StrongPassword!123', name: 'Backend Gaps' },
  });
  assert.equal(reg.status, 201);
  const userToken = reg.data.data.token;
  const userId = reg.data.data.user.id;

  // 1. Customer access JWT TTL is 15 minutes (CONTRACT.md §2)
  const payloadB64 = userToken.split('.')[1];
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  assert.equal(payload.typ, 'access');
  assert.equal(payload.exp - payload.iat, 900);

  // 2. POST /api/license/token mints a verifiable 15m Ed25519 license JWT
  const lic = await api('POST', '/api/license/token', {
    token: userToken,
    body: { deviceFingerprint: 'test_desktop_fp_01' },
  });
  assert.equal(lic.status, 200);
  assert.equal(lic.data.data.ttlSeconds, 900);
  const licClaims = verifyLicense(lic.data.data.licenseJwt);
  assert.equal(licClaims.iss, 'nexaspeech-control');
  assert.equal(licClaims.product, 'nexaspeech');
  assert.equal(licClaims.typ, 'license');
  assert.equal(licClaims.exp - licClaims.iat, 900);

  // 3. GET /api/device/handoff is read-only: status only, NEVER secrets
  const codeReq = await api('POST', '/api/device/code', {
    body: { deviceFingerprint: 'handoff_test_fp_02', deviceName: 'Handoff Test Desktop' },
  });
  assert.equal(codeReq.status, 201);
  const { deviceCode, userCode } = codeReq.data.data;

  const pendingHandoff = await api('GET', `/api/device/handoff?user_code=${encodeURIComponent(userCode)}`);
  assert.equal(pendingHandoff.status, 200);
  assert.equal(pendingHandoff.data.data.status, 'pending');
  assert.ok(!JSON.stringify(pendingHandoff.data).includes('ndt_'), 'Handoff must never leak device tokens');

  const approve = await api('POST', '/api/device/approve', { token: userToken, body: { userCode } });
  assert.equal(approve.status, 200);
  const approvedHandoff = await api('GET', `/api/device/handoff?user_code=${encodeURIComponent(userCode)}`);
  assert.equal(approvedHandoff.data.data.status, 'approved');
  assert.ok(approvedHandoff.data.data.handoff_uri.startsWith('nexaspeech://app-handoff/callback'));
  assert.ok(!JSON.stringify(approvedHandoff.data).includes('licenseJwt'), 'Handoff must never leak license JWTs');

  const unknownHandoff = await api('GET', '/api/device/handoff?user_code=ZZZZ-9999');
  assert.equal(unknownHandoff.status, 404);

  // 4. Video Agent plan persists + per-scene edit
  const plan = await api('POST', '/api/v1/video_agent/plan', {
    token: userToken,
    body: { prompt: 'Launch keynote for the sovereign voice platform' },
  });
  assert.equal(plan.status, 201);
  const planId = plan.data.data.agent_plan_id;

  const edited = await api('POST', `/api/v1/video_agent/${planId}/edit_scene`, {
    token: userToken,
    body: { scene_id: 'va_scene_1', patch: { hook: 'Rewritten Opening Hook', narration: '[calm] Revised narration.' } },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.data.scenes[0].hook, 'Rewritten Opening Hook');
  assert.equal(edited.data.data.scenes[0].narration, '[calm] Revised narration.');
  assert.equal(edited.data.data.scenes[1].hook, 'Deep Dive & Callout');

  const missingScene = await api('POST', `/api/v1/video_agent/${planId}/edit_scene`, {
    token: userToken,
    body: { scene_id: 'va_scene_99', patch: { hook: 'Nope' } },
  });
  assert.equal(missingScene.status, 404);
  assert.equal(missingScene.data.error.code, 'SCENE_NOT_FOUND');

  // 5. Worker /complete: 409 while scenes remain, 200 when done, idempotent repeat
  const { job: twoSceneJob } = await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [
      { scene_id: 's1', text: 'Complete-flow scene one', units: 100 },
      { scene_id: 's2', text: 'Complete-flow scene two', units: 100 },
    ],
  });
  // Claim with a wide limit: leases are FIFO (priority, id), and earlier tests
  // in this merged suite leave older jobs queued, so limit:1 would return
  // one of those instead of this job. Claiming up to 10 leases this worker
  // and finding ours is the correct use of the endpoint.
  const claim = await workerApi('gpu-worker-complete', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 10,
  });
  assert.equal(claim.status, 200);
  assert.ok(claim.data.data.leases.some((l) => l.job_id === twoSceneJob.id));

  const cp1 = await workerApi('gpu-worker-complete', 'POST', `/api/worker/leases/${twoSceneJob.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${twoSceneJob.id}/scene_0.mp4`,
  });
  assert.equal(cp1.status, 200);

  const early = await workerApi('gpu-worker-complete', 'POST', `/api/worker/leases/${twoSceneJob.id}/complete`, {
    output_r2_key: `renders/${twoSceneJob.id}/final.mp4`,
  });
  assert.equal(early.status, 409);
  assert.equal(early.data.error.code, 'JOB_NOT_COMPLETE');

  await workerApi('gpu-worker-complete', 'POST', `/api/worker/leases/${twoSceneJob.id}/checkpoint`, {
    scene_idx: 1,
    r2_key: `renders/${twoSceneJob.id}/scene_1.mp4`,
  });
  const done = await workerApi('gpu-worker-complete', 'POST', `/api/worker/leases/${twoSceneJob.id}/complete`, {
    output_r2_key: `renders/${twoSceneJob.id}/final.mp4`,
  });
  assert.equal(done.status, 200);
  assert.equal(done.data.data.completed, true);
  assert.equal(done.data.data.job.status, 'completed');
  assert.equal(done.data.data.job.output_r2_key, `renders/${twoSceneJob.id}/final.mp4`);

  const again = await workerApi('gpu-worker-complete', 'POST', `/api/worker/leases/${twoSceneJob.id}/complete`, {});
  assert.equal(again.status, 200);
  assert.equal(again.data.data.alreadyCompleted, true);

  // 6. Admin /cancel refunds unrendered holds; completed jobs refuse with 409
  const staffLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  const staffToken = staffLogin.data.data.token;

  const { job: cancelJob } = await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [
      { scene_id: 's1', text: 'Cancel-flow scene one', units: 100 },
      { scene_id: 's2', text: 'Cancel-flow scene two', units: 100 },
      { scene_id: 's3', text: 'Cancel-flow scene three', units: 100 },
    ],
  });
  const cancelled = await api('POST', `/api/admin/jobs/${cancelJob.id}/cancel`, {
    token: staffToken,
    body: { reason: 'Duplicate job filed by mistake' },
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.data.jobStatus, 'cancelled');
  assert.equal(cancelled.data.data.refundedUnits, 300);

  const cancelledAgain = await api('POST', `/api/admin/jobs/${cancelJob.id}/cancel`, {
    token: staffToken,
    body: {},
  });
  assert.equal(cancelledAgain.status, 200);
  assert.equal(cancelledAgain.data.data.alreadyCancelled, true);

  const cancelDone = await api('POST', `/api/admin/jobs/${twoSceneJob.id}/cancel`, {
    token: staffToken,
    body: {},
  });
  assert.equal(cancelDone.status, 409);
  assert.equal(cancelDone.data.error.code, 'JOB_ALREADY_COMPLETED');

  // 7. GET /api/root/ai-usage/quotas (CONTRACT.md §3: GET/POST)
  const rootLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'root@nexaspeech.local', password: 'NexaRoot!2026' },
  });
  const rootToken = rootLogin.data.data.token;

  const quotasGet = await api('GET', `/api/root/ai-usage/quotas?userId=${userId}`, { token: rootToken });
  assert.equal(quotasGet.status, 200);
  assert.equal(quotasGet.data.data.summary.userId, userId);
  assert.ok(quotasGet.data.data.summary.hardLimit > 0);

  const quotasNoUser = await api('GET', '/api/root/ai-usage/quotas', { token: rootToken });
  assert.equal(quotasNoUser.status, 400);

  // 8. Stripe webhook lives at canonical /api/webhooks/stripe (disabled mode: 503);
  //    the old /api/billing/webhooks/stripe path is gone.
  const hook = await api('POST', '/api/webhooks/stripe', {
    body: { id: 'evt_test_disabled_1', type: 'checkout.session.completed' },
  });
  assert.equal(hook.status, 503);
  assert.equal(hook.data.error.code, 'BILLING_DISABLED');

  const oldHook = await api('POST', '/api/billing/webhooks/stripe', {
    body: { id: 'evt_test_disabled_1', type: 'checkout.session.completed' },
  });
  assert.equal(oldHook.status, 404);
});
