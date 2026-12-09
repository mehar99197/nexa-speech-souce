'use strict';

// NexaSpeech security round-2 attack-regression tests (feat/overnight-security).
// Each test reproduces a round-2 finding (N-01…N-13) as an ATTACK and asserts
// the hardened behaviour. These run against the same in-process server as
// controlApi.test.js (fresh :memory: SQLite per file).

process.env.NODE_ENV = 'test';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.UV_THREADPOOL_SIZE = '2';
process.env.DEV_ROOT_PASSWORD = 'NexaRoot!2026';
process.env.DEV_ADMIN_PASSWORD = 'NexaAdmin!2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const config = require('../src/config/env');
const db = require('../src/config/db');
const { initSchema } = require('../src/config/schema');
const { createApp } = require('../src/app');
const RenderJobQueue = require('../src/models/RenderJobQueue');
const UsageLedger = require('../src/models/UsageLedger');
const DeviceAuth = require('../src/models/DeviceAuth');
const { computeWorkerSignature } = require('../src/middleware/workerHmac');
const { verifyLicense } = require('../src/utils/jwt');
const c2pa = require('../src/utils/c2pa');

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

async function workerApi(workerId, method, urlPath, payloadObj, { nonce, ts, secret } = {}) {
  const rawStr = JSON.stringify(payloadObj);
  const tsSec = ts ?? Math.floor(Date.now() / 1000);
  const nonceValue = nonce ?? crypto.randomBytes(16).toString('hex');
  const sig = computeWorkerSignature({
    workerId,
    nonce: nonceValue,
    timestampSec: tsSec,
    method,
    path: urlPath,
    rawBodyBuf: Buffer.from(rawStr, 'utf8'),
    secret: secret ?? config.WORKER_HMAC_SECRET,
  });
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-nexa-worker-id': workerId,
      'x-nexa-worker-ts': String(tsSec),
      'x-nexa-worker-nonce': nonceValue,
      'x-nexa-worker-sig': sig,
    },
    body: rawStr,
  });
  return { status: resp.status, data: await resp.json(), sentNonce: nonceValue, sentTs: tsSec };
}

async function register(email, password = 'StrongPassword!123') {
  const reg = await api('POST', '/api/auth/register', { body: { email, password, name: email.split('@')[0] } });
  assert.equal(reg.status, 201, `register ${email}: ${JSON.stringify(reg.data)}`);
  return { token: reg.data.data.token, userId: reg.data.data.user.id };
}

async function staffToken() {
  const login = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  assert.equal(login.status, 200);
  return login.data.data.token;
}

function draftWithAvatar(avatarId, voiceId = 'voice_aria_v4') {
  return {
    id: crypto.randomUUID(),
    title: 'Round-2 regression draft',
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
      script: { elements: [{ script_id: 'w_1', speaker_voice_id: voiceId, text: 'Hello round two.', acting_tags: [] }] },
      alignments: { scene_1: { alignment_info: { start: { script_id: 'w_1' }, end: { script_id: 'w_1' } } } },
    },
  };
}

test('N-02 refund loop is dead: repeat refund / cancel / fail refund exactly once, resume cannot resurrect a cancelled job', async () => {
  const { token, userId } = await register('refund_loop@nexaspeech.test');
  const admin = await staffToken();

  const { job } = await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [
      { scene_id: 's1', text: 'Refund loop scene one', units: 100 },
      { scene_id: 's2', text: 'Refund loop scene two', units: 100 },
    ],
  });
  let ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.held, 200);
  assert.equal(ledger.available, 24800); // 25,000 starter grant - 200 held

  const claim = await workerApi('gpu-refund', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 5,
  });
  assert.ok(claim.data.data.leases.some((l) => l.job_id === job.id));

  await workerApi('gpu-refund', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  const fail1 = await workerApi('gpu-refund', 'POST', `/api/worker/leases/${job.id}/fail`, {
    scene_idx: 1,
    error_message: 'CUDA OOM',
  });
  assert.equal(fail1.status, 200);
  assert.equal(fail1.data.data.refundedUnits, 100);

  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.settled, 100);
  assert.equal(ledger.refunded, 100);
  assert.equal(ledger.netConsumed, 100);

  // Attack 1: same worker fails the job again — must refund 0 more units.
  const fail2 = await workerApi('gpu-refund', 'POST', `/api/worker/leases/${job.id}/fail`, {
    scene_idx: 1,
    error_message: 'CUDA OOM again',
  });
  assert.equal(fail2.status, 200);
  assert.equal(fail2.data.data.refundedUnits, 0);

  // Attack 2: user refund endpoint, twice.
  const userRefund1 = await api('POST', `/api/v1/jobs/${job.id}/refund`, { token });
  assert.equal(userRefund1.status, 200);
  assert.equal(userRefund1.data.data.refundedUnits, 0);
  const userRefund2 = await api('POST', `/api/v1/jobs/${job.id}/refund`, { token });
  assert.equal(userRefund2.status, 200);
  assert.equal(userRefund2.data.data.refundedUnits, 0);

  // Attack 3: admin refund endpoint.
  const adminRefund = await api('POST', `/api/admin/jobs/${job.id}/refund`, { token: admin, body: {} });
  assert.equal(adminRefund.status, 200);
  assert.equal(adminRefund.data.data.refundedUnits, 0);

  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.refunded, 100, 'refunds must total exactly one refund of scene 1');
  assert.equal(ledger.available, 24900);

  // Attack 4: admin cancel after the fail — must refund 0 more, then the
  // job is terminal: resume is 409 and a further refund is 409.
  const cancelled = await api('POST', `/api/admin/jobs/${job.id}/cancel`, { token: admin, body: {} });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.data.refundedUnits, 0);

  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.refunded, 100);

  const resume = await api('POST', `/api/v1/jobs/${job.id}/resume`, { token });
  assert.equal(resume.status, 409);
  assert.equal(resume.data.error.code, 'JOB_NOT_RESUMABLE');

  const refundAfterCancel = await api('POST', `/api/v1/jobs/${job.id}/refund`, { token });
  assert.equal(refundAfterCancel.status, 409);
  assert.equal(refundAfterCancel.data.error.code, 'JOB_NOT_ACTIVE');

  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.refunded, 100);
  assert.equal(ledger.available, 24900);
});

test('N-05 consent ownership: cross-user twin render, private voice use/remix, and foreign R2 keys are all rejected', async () => {
  const owner = await register('twin_owner@nexaspeech.test');
  const attacker = await register('twin_attacker@nexaspeech.test');
  const admin = await staffToken();

  // Owner creates a twin, submits consent, gets it approved.
  const twinRes = await api('POST', '/api/v1/avatars/twins', {
    token: owner.token,
    body: { name: 'Victim Twin', kind: 'digital_twin' },
  });
  assert.equal(twinRes.status, 201);
  const twinId = twinRes.data.data.id;
  const phrase = twinRes.data.data.expected_consent_phrase;

  const consent = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token: owner.token,
    body: {
      spoken_transcript: phrase,
      face_match_score: 0.97,
      consent_video_r2_key: `uploads/u_${owner.userId}/consents/${twinId}.mp4`,
    },
  });
  assert.equal(consent.status, 200);
  assert.equal(consent.data.data.verification, 'self_attested_unverified');
  const approve = await api('POST', `/api/admin/consents/${twinId}/approve`, {
    token: admin,
    body: { reason: 'round-2 fixture' },
  });
  assert.equal(approve.status, 200);

  // Attack 1: render the victim's APPROVED twin.
  const crossRender = await api('POST', '/api/v1/text_draft.generate', {
    token: attacker.token,
    body: { draft: draftWithAvatar(twinId) },
  });
  assert.equal(crossRender.status, 403);
  assert.equal(crossRender.data.error.code, 'CONSENT_NOT_OWNER');

  // The owner can still render their own twin.
  const ownRender = await api('POST', '/api/v1/text_draft.generate', {
    token: owner.token,
    body: { draft: draftWithAvatar(twinId) },
  });
  assert.equal(ownRender.status, 202);

  // Attack 2: use the victim's private cloned voice for TTS.
  const clone = await api('POST', '/api/v1/voices/clone', {
    token: owner.token,
    body: { name: 'Victim Voice', sample_r2_key: `uploads/u_${owner.userId}/samples/v1.wav` },
  });
  assert.equal(clone.status, 201);
  const privateVoiceId = clone.data.data.voice_id;

  const crossTts = await api('POST', '/api/v1/tts/synthesize', {
    token: attacker.token,
    body: { voice_id: privateVoiceId, model_id: 'nexa_expressive_v4', text: 'Say anything.' },
  });
  assert.equal(crossTts.status, 403);
  assert.equal(crossTts.data.error.code, 'VOICE_NOT_OWNER');

  // Attack 3: remix the victim's private voice.
  const crossRemix = await api('POST', `/api/v1/voices/${privateVoiceId}/remix`, {
    token: attacker.token,
    body: { prompt: 'Make it sound older' },
  });
  assert.equal(crossRemix.status, 403);
  assert.equal(crossRemix.data.error.code, 'VOICE_NOT_OWNER');

  // Attack 4: clone with the victim's sample key.
  const foreignClone = await api('POST', '/api/v1/voices/clone', {
    token: attacker.token,
    body: { name: 'Stolen Sample', sample_r2_key: `uploads/u_${owner.userId}/samples/v1.wav` },
  });
  assert.equal(foreignClone.status, 403);
  assert.equal(foreignClone.data.error.code, 'R2_KEY_NOT_OWNED');

  // Attack 5: submit consent on the victim's twin.
  const foreignConsent = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token: attacker.token,
    body: { spoken_transcript: phrase, face_match_score: 0.99 },
  });
  assert.equal(foreignConsent.status, 403);

  // Attack 6: video-translate with the victim's source key.
  const foreignTranslate = await api('POST', '/api/v1/video_translate/create', {
    token: attacker.token,
    body: { source_r2_key: `uploads/u_${owner.userId}/videos/victim.mp4`, target_locale: 'es-ES' },
  });
  assert.equal(foreignTranslate.status, 403);
  assert.equal(foreignTranslate.data.error.code, 'R2_KEY_NOT_OWNED');

  // Attack 7: agent workflow binding the victim's twin.
  const foreignAgent = await api('POST', '/api/v1/agents/workflows', {
    token: attacker.token,
    body: {
      name: 'Hijacked Twin Agent',
      nodes: [
        { id: 'n1', type: 'start', label: 'Entry' },
        { id: 'n2', type: 'persona', label: 'Twin', avatar_id: twinId, voice_id: privateVoiceId },
      ],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
      channels: ['web'],
    },
  });
  assert.equal(foreignAgent.status, 403);
  assert.equal(foreignAgent.data.error.code, 'CONSENT_NOT_OWNER');
});

test('N-13 consent evidence floor: missing/low face score and foreign consent video are rejected', async () => {
  const { token, userId } = await register('consent_floor@nexaspeech.test');
  const twinRes = await api('POST', '/api/v1/avatars/twins', {
    token,
    body: { name: 'Floor Twin', kind: 'digital_twin' },
  });
  const twinId = twinRes.data.data.id;
  const phrase = twinRes.data.data.expected_consent_phrase;

  const noScore = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token,
    body: { spoken_transcript: phrase },
  });
  assert.equal(noScore.status, 400);

  const zeroScore = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token,
    body: { spoken_transcript: phrase, face_match_score: 0 },
  });
  assert.equal(zeroScore.status, 422);
  assert.equal(zeroScore.data.error.code, 'CONSENT_FACE_MATCH_LOW');

  const foreignVideo = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token,
    body: {
      spoken_transcript: phrase,
      face_match_score: 0.97,
      consent_video_r2_key: 'uploads/u_99999/consents/stolen.mp4',
    },
  });
  assert.equal(foreignVideo.status, 403);
  assert.equal(foreignVideo.data.error.code, 'R2_KEY_NOT_OWNED');

  const good = await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token,
    body: {
      spoken_transcript: phrase,
      face_match_score: 0.97,
      consent_video_r2_key: `uploads/u_${userId}/consents/${twinId}.mp4`,
    },
  });
  assert.equal(good.status, 200);
});

test('N-06 admin reject mirrors approve: no submission -> 422, already reviewed -> 409', async () => {
  const { token } = await register('reject_guard@nexaspeech.test');
  const admin = await staffToken();
  const twinRes = await api('POST', '/api/v1/avatars/twins', {
    token,
    body: { name: 'Reject Guard Twin', kind: 'digital_twin' },
  });
  const twinId = twinRes.data.data.id;

  const rejectNoConsent = await api('POST', `/api/admin/consents/${twinId}/reject`, {
    token: admin,
    body: { reason: 'nothing submitted' },
  });
  assert.equal(rejectNoConsent.status, 422);
  assert.equal(rejectNoConsent.data.error.code, 'CONSENT_NOT_SUBMITTED');

  const phrase = twinRes.data.data.expected_consent_phrase;
  await api('POST', `/api/v1/avatars/${twinId}/consent`, {
    token,
    body: { spoken_transcript: phrase, face_match_score: 0.95 },
  });
  const approve = await api('POST', `/api/admin/consents/${twinId}/approve`, {
    token: admin,
    body: { reason: 'ok' },
  });
  assert.equal(approve.status, 200);

  // Rejecting an already-approved twin is now a 409, not a silent un-approve.
  const rejectAfterApprove = await api('POST', `/api/admin/consents/${twinId}/reject`, {
    token: admin,
    body: { reason: 'changed my mind' },
  });
  assert.equal(rejectAfterApprove.status, 409);
  assert.equal(rejectAfterApprove.data.error.code, 'CONSENT_ALREADY_REVIEWED');
});

test('N-03/N-04 worker output integrity: foreign worker cannot complete/overwrite any job; checkpoint replays and foreign keys are rejected', async () => {
  const { token, userId } = await register('worker_hijack@nexaspeech.test');

  const { job } = await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [
      { scene_id: 's1', text: 'Hijack scene one', units: 100 },
      { scene_id: 's2', text: 'Hijack scene two', units: 100 },
    ],
  });

  const claim = await workerApi('gpu-legit', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 5,
  });
  assert.ok(claim.data.data.leases.some((l) => l.job_id === job.id));

  // Attack 1: foreign worker checkpoints with an attacker-chosen key.
  const foreignCp = await workerApi('gpu-evil', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(foreignCp.status, 403);
  assert.equal(foreignCp.data.error.code, 'FORBIDDEN');

  // Attack 2: foreign key outside the job's renders/ namespace.
  const foreignKey = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: 'uploads/u_99999/evil.mp4',
  });
  assert.equal(foreignKey.status, 400);
  assert.equal(foreignKey.data.error.code, 'INVALID_R2_KEY');

  // Attack 3: worker-supplied content_hash is ignored (server hash stands).
  const cp0 = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
    content_hash: '00'.repeat(32),
    c2pa_manifest: { asset_sha256: 'ab'.repeat(32), signed: true },
  });
  assert.equal(cp0.status, 200);
  const sceneRow = await db.queryOne(
    'SELECT content_hash, c2pa_manifest_json FROM render_job_scenes WHERE job_id = ? AND scene_idx = 0',
    [job.id]
  );
  assert.notEqual(sceneRow.content_hash, '00'.repeat(32), 'worker content_hash must not overwrite the server hash');
  const storedManifest = JSON.parse(sceneRow.c2pa_manifest_json);
  assert.equal(storedManifest.signed, false, 'a claimed-signed manifest with no signature is re-labelled unsigned');

  // Attack 4: replay the same checkpoint — rejected, output untouched.
  const replay = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/evil2.mp4`,
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.data.error.code, 'SCENE_ALREADY_COMPLETED');

  await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 1,
    r2_key: `renders/${job.id}/scene_1.mp4`,
  });
  // MERGE FIX (merge 4): the backend state machine lands the job in
  // 'composing' after the last checkpoint; only /complete finishes it.
  const composingJob = await api('GET', `/api/v1/jobs/${job.id}`, { token });
  assert.equal(composingJob.data.data.job.status, 'composing');
  const done = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/scene_1.mp4`,
  });
  assert.equal(done.status, 200);
  const completedJob = await api('GET', `/api/v1/jobs/${job.id}`, { token });
  assert.equal(completedJob.data.data.job.status, 'completed');
  assert.equal(completedJob.data.data.job.output_r2_key, `renders/${job.id}/scene_1.mp4`);

  // Attack 5: foreign worker completes the finished job with an evil key.
  const evilComplete = await workerApi('gpu-evil', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/evil.mp4`,
    c2pa_manifest: { asset_sha256: 'cd'.repeat(32), forged: true },
  });
  assert.equal(evilComplete.status, 403);
  assert.equal(evilComplete.data.error.code, 'FORBIDDEN');

  // MERGE FIX (merge 4): the merged completeJob is READ-ONLY after
  // completion (backend rule, pinned by overnightBackend.test.js) — the
  // security branch's compositor-once overwrite exception was dropped.
  // A second /complete is an idempotent no-op and the output never moves.
  const finalComplete = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/final.mp4`,
  });
  assert.equal(finalComplete.status, 200);
  assert.equal(finalComplete.data.data.alreadyCompleted, true);
  assert.equal(finalComplete.data.data.job.output_r2_key, `renders/${job.id}/scene_1.mp4`);

  // Attack 6: the SAME worker tries to overwrite the final output afterwards.
  const overwrite = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/evil2.mp4`,
  });
  assert.equal(overwrite.status, 200);
  assert.equal(overwrite.data.data.alreadyCompleted, true);
  const afterJob = await api('GET', `/api/v1/jobs/${job.id}`, { token });
  assert.equal(afterJob.data.data.job.output_r2_key, `renders/${job.id}/scene_1.mp4`);

  // Attack 7: complete with a foreign-namespace key is rejected even by the owner.
  // MERGE FIX (merge 4): the merged completeJob validates the output key
  // BEFORE the already-completed branch, so a foreign key is 400
  // INVALID_OUTPUT_KEY (not a 200 no-op) — the output still never moves.
  const foreignFinal = await workerApi('gpu-legit', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: 'uploads/u_99999/evil.mp4',
  });
  assert.equal(foreignFinal.status, 400);
  assert.equal(foreignFinal.data.error.code, 'INVALID_OUTPUT_KEY');
  const afterJob2 = await api('GET', `/api/v1/jobs/${job.id}`, { token });
  assert.equal(afterJob2.data.data.job.output_r2_key, `renders/${job.id}/scene_1.mp4`);
});

test('N-12 worker HMAC replay: identical request twice -> second is 401 WORKER_REPLAYED; missing nonce -> 401; per-worker secret enforced', async () => {
  const { userId } = await register('hmac_replay@nexaspeech.test');
  await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [{ scene_id: 's1', text: 'Replay probe', units: 20 }],
  });

  const first = await workerApi('gpu-replay', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 1,
  });
  assert.equal(first.status, 200);

  // Replay the EXACT same signed request (same nonce, ts, signature).
  const replayed = await workerApi('gpu-replay', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 1,
  }, { nonce: first.sentNonce, ts: first.sentTs });
  assert.equal(replayed.status, 401);
  assert.equal(replayed.data.error.code, 'WORKER_REPLAYED');

  // Same nonce, different body — still a replay (nonce is single-use).
  const replayedOtherBody = await workerApi('gpu-replay', 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit: 2,
  }, { nonce: first.sentNonce, ts: Math.floor(Date.now() / 1000) });
  assert.equal(replayedOtherBody.status, 401);
  assert.equal(replayedOtherBody.data.error.code, 'WORKER_REPLAYED');

  // No nonce at all.
  const rawStr = JSON.stringify({ capabilities: ['avatar_video'], limit: 1 });
  const ts = Math.floor(Date.now() / 1000);
  const sigNoNonce = computeWorkerSignature({
    workerId: 'gpu-replay',
    nonce: '',
    timestampSec: ts,
    method: 'POST',
    path: '/api/worker/leases/claim',
    rawBodyBuf: Buffer.from(rawStr, 'utf8'),
    secret: config.WORKER_HMAC_SECRET,
  });
  const noNonceResp = await fetch(`${baseUrl}/api/worker/leases/claim`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-nexa-worker-id': 'gpu-replay',
      'x-nexa-worker-ts': String(ts),
      'x-nexa-worker-sig': sigNoNonce,
    },
    body: rawStr,
  });
  assert.equal(noNonceResp.status, 401);
  assert.equal((await noNonceResp.json()).error.code, 'WORKER_NONCE_MISSING');

  // Per-worker secret: a listed worker must sign with its own secret.
  const prevSecrets = config.WORKER_HMAC_SECRETS;
  config.WORKER_HMAC_SECRETS = { 'gpu-perworker': 'per-worker-secret-0123456789abcdef' };
  try {
    const wrongSecret = await workerApi('gpu-perworker', 'POST', '/api/worker/leases/claim', {
      capabilities: ['avatar_video'],
      limit: 1,
    });
    assert.equal(wrongSecret.status, 401);
    assert.equal(wrongSecret.data.error.code, 'WORKER_BAD_SIGNATURE');

    const rightSecret = await workerApi('gpu-perworker', 'POST', '/api/worker/leases/claim', {
      capabilities: ['avatar_video'],
      limit: 1,
    }, { secret: 'per-worker-secret-0123456789abcdef' });
    assert.equal(rightSecret.status, 200);
  } finally {
    config.WORKER_HMAC_SECRETS = prevSecrets;
  }
});

test('N-09 god-mode API key is dead: narrow scopes enforced, keys rejected outside the developer surface', async () => {
  const { token } = await register('god_key@nexaspeech.test');

  const narrow = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'TTS only', mode: 'live', scopes: ['tts:synthesize'] },
  });
  assert.equal(narrow.status, 201);
  const ttsKey = narrow.data.data.apiKey;

  // Allowed: the one scope it has.
  const okTts = await api('POST', '/v1/tts', {
    token: ttsKey,
    body: { voice_id: 'voice_aria_v4', model_id: 'nexa_expressive_v4', text: 'Hello scope.' },
  });
  assert.equal(okTts.status, 200);

  // Denied: every other developer route.
  const modelsDenied = await api('GET', '/v1/models', { token: ttsKey });
  assert.equal(modelsDenied.status, 403);
  assert.equal(modelsDenied.data.error.code, 'SCOPE_FORBIDDEN');

  const mcpDenied = await api('POST', '/api/mcp', {
    token: ttsKey,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nexaspeech.list_models', arguments: {} } },
  });
  assert.equal(mcpDenied.status, 403);

  // Denied: key management, licence minting, device actions, studio routes.
  const mintKey = await api('POST', '/api/auth/api-keys', {
    token: ttsKey,
    body: { name: 'Escalation attempt', mode: 'live' },
  });
  assert.equal(mintKey.status, 403);
  assert.equal(mintKey.data.error.code, 'API_KEY_NOT_ALLOWED_HERE'); // MERGE FIX (merge 4): merged auth gating (CONTRACT.md) reports API_KEY_NOT_ALLOWED_HERE

  const mintLicence = await api('POST', '/api/license/token', {
    token: ttsKey,
    body: { deviceFingerprint: 'evil_fp' },
  });
  assert.equal(mintLicence.status, 403);

  const studioUse = await api('POST', '/api/v1/tts/synthesize', {
    token: ttsKey,
    body: { voice_id: 'voice_aria_v4', model_id: 'nexa_expressive_v4', text: 'Studio via key.' },
  });
  assert.equal(studioUse.status, 403);
  assert.equal(studioUse.data.error.code, 'API_KEY_NOT_ALLOWED_HERE'); // MERGE FIX (merge 4): see above

  // A '*' key keeps full developer access.
  const god = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'Full dev key', mode: 'live', scopes: ['*'] },
  });
  assert.equal(god.status, 201);
  const modelsOk = await api('GET', '/v1/models', { token: god.data.data.apiKey });
  assert.equal(modelsOk.status, 200);

  // Invented scopes are rejected at creation time.
  const badScope = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'Bad scope', mode: 'live', scopes: ['admin:everything'] },
  });
  assert.equal(badScope.status, 400);
});

test('N-11 session revocation: logout, password change, and admin revoke all kill live tokens (JWT + licence)', async () => {
  const { token, userId } = await register('revoke_me@nexaspeech.test');
  const admin = await staffToken();

  // Logout kills the access JWT.
  const logout = await api('POST', '/api/auth/logout', { token });
  assert.equal(logout.status, 200);
  const meAfterLogout = await api('GET', '/api/auth/me', { token });
  assert.equal(meAfterLogout.status, 401);
  assert.equal(meAfterLogout.data.error.code, 'SESSION_REVOKED');

  // Fresh login -> change password kills the new session too.
  const login2 = await api('POST', '/api/auth/login', {
    body: { email: 'revoke_me@nexaspeech.test', password: 'StrongPassword!123' },
  });
  assert.equal(login2.status, 200);
  const token2 = login2.data.data.token;

  // A licence minted before the password change must die with the session.
  // MERGE FIX (merge 4): licence minting via an access JWT requires a
  // PAIRED device fingerprint (backend control), so pair 'revoke_test_fp'
  // first — the password-change revocation under test is unchanged.
  const pairCode = await api('POST', '/api/device/code', {
    body: { deviceFingerprint: 'revoke_test_fp', deviceName: 'Revoke Test Desktop' },
  });
  assert.equal(pairCode.status, 201);
  const pairApprove = await api('POST', '/api/device/approve', {
    token: token2,
    body: { userCode: pairCode.data.data.userCode },
  });
  assert.equal(pairApprove.status, 200);
  const pairPoll = await api('POST', '/api/device/poll', {
    body: { deviceCode: pairCode.data.data.deviceCode, deviceFingerprint: 'revoke_test_fp' },
  });
  assert.equal(pairPoll.status, 200);
  const licBefore = await api('POST', '/api/license/token', {
    token: token2,
    body: { deviceFingerprint: 'revoke_test_fp' },
  });
  assert.equal(licBefore.status, 200);
  const licenceJwt = licBefore.data.data.licenseJwt;
  const licClaims = verifyLicense(licenceJwt);
  assert.equal(licClaims.acct, userId);
  const licWorks = await api('GET', '/api/v1/models', { token: licenceJwt });
  assert.equal(licWorks.status, 200);

  const changed = await api('POST', '/api/auth/change-password', {
    token: token2,
    body: { current_password: 'StrongPassword!123', new_password: 'NewStrongPassword!456' },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.data.changed, true);

  const meAfterChange = await api('GET', '/api/auth/me', { token: token2 });
  assert.equal(meAfterChange.status, 401);
  const licAfterChange = await api('GET', '/api/v1/models', { token: licenceJwt });
  assert.equal(licAfterChange.status, 401);
  assert.equal(licAfterChange.data.error.code, 'SESSION_REVOKED');

  const oldPassLogin = await api('POST', '/api/auth/login', {
    body: { email: 'revoke_me@nexaspeech.test', password: 'StrongPassword!123' },
  });
  assert.equal(oldPassLogin.status, 401);
  const newPassLogin = await api('POST', '/api/auth/login', {
    body: { email: 'revoke_me@nexaspeech.test', password: 'NewStrongPassword!456' },
  });
  assert.equal(newPassLogin.status, 200);
  const token3 = newPassLogin.data.data.token;

  // Admin-forced revoke kills the newest session as well.
  const adminRevoke = await api('POST', `/api/admin/users/${userId}/revoke-sessions`, {
    token: admin,
    body: {},
  });
  assert.equal(adminRevoke.status, 200);
  const meAfterAdminRevoke = await api('GET', '/api/auth/me', { token: token3 });
  assert.equal(meAfterAdminRevoke.status, 401);
});

test('N-11 device tokens expire and last_seen_at updates on use', async () => {
  const { token, userId } = await register('device_expiry@nexaspeech.test');

  const codeReq = await api('POST', '/api/device/code', {
    body: { deviceFingerprint: 'expiry_test_fp_01', deviceName: 'Expiry Test Desktop' },
  });
  assert.equal(codeReq.status, 201);
  const { deviceCode, userCode } = codeReq.data.data;
  await api('POST', '/api/device/approve', { token, body: { userCode } });
  const poll = await api('POST', '/api/device/poll', {
    body: { deviceCode, deviceFingerprint: 'expiry_test_fp_01' },
  });
  assert.equal(poll.status, 200);
  const deviceToken = poll.data.data.deviceToken;

  // Token has a 90-day expiry recorded at issue.
  const row = await db.queryOne('SELECT * FROM device_tokens WHERE user_id = ?', [userId]);
  assert.ok(row.expires_at, 'expires_at must be set at mint time');
  assert.ok(new Date(row.expires_at).getTime() > Date.now());
  assert.ok(new Date(row.expires_at).getTime() - Date.now() < 91 * 24 * 3600 * 1000);

  // last_seen_at advances on authenticated use.
  const oldSeen = '2020-01-01T00:00:00.000Z';
  await db.execute('UPDATE device_tokens SET last_seen_at = ? WHERE id = ?', [oldSeen, row.id]);
  const list = await api('GET', '/api/device/list', { token: deviceToken });
  assert.equal(list.status, 200);
  const touched = await db.queryOne('SELECT last_seen_at FROM device_tokens WHERE id = ?', [row.id]);
  assert.ok(new Date(touched.last_seen_at).getTime() > new Date(oldSeen).getTime());

  // Expired token is rejected.
  await db.execute('UPDATE device_tokens SET expires_at = ? WHERE id = ?', ['2020-01-02T00:00:00.000Z', row.id]);
  const expiredList = await api('GET', '/api/device/list', { token: deviceToken });
  assert.equal(expiredList.status, 401);
  assert.equal(expiredList.data.error.code, 'INVALID_DEVICE_TOKEN');
});

test('N-01 hardened mode is explicit and secret-free: no literals in src, ephemeral dev secrets, TTL clamp', async () => {
  // No literal dev secrets anywhere under services/control-api/src.
  // EXCEPTION: src/scripts/e2eServer.js is a LOCAL TEST HARNESS (never
  // deployed — it boots the in-memory API for Playwright) and sets the same
  // test-fixture passwords the Playwright spec logs in with, mirroring
  // test/*.test.js. It is scanned here only for the dev_nexaspeech_ prefix.
  const srcRoot = path.join(__dirname, '..', 'src');
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]
    );
  for (const file of walk(srcRoot)) {
    if (!file.endsWith('.js')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('dev_nexaspeech_'), `literal dev secret in ${file}`);
    if (file.endsWith(path.join('scripts', 'e2eServer.js'))) continue;
    assert.ok(!text.includes('NexaRoot!2026'), `literal dev password in ${file}`);
    assert.ok(!text.includes('NexaAdmin!2026'), `literal dev password in ${file}`);
  }

  // Hardened boot refuses without real secrets — and FRONTEND_URL no longer
  // decides hardened-ness: a public FRONTEND_URL with no secrets refuses,
  // and a localhost FRONTEND_URL with NODE_ENV=production also refuses.
  assert.throws(
    () => config.buildConfig({ NODE_ENV: 'production', FRONTEND_URL: 'https://nexaspeech.com' }),
    /Refusing to start hardened deployment/
  );
  assert.throws(
    () => config.buildConfig({ NODE_ENV: 'production', FRONTEND_URL: 'http://localhost:5173' }),
    /Refusing to start hardened deployment/
  );
  assert.throws(
    () => config.buildConfig({ HARDENED: '1', FRONTEND_URL: 'http://localhost:5173' }),
    /Refusing to start hardened deployment/
  );

  // Non-hardened boot gets EPHEMERAL secrets — different on every build,
  // never the old literals.
  const devA = config.buildConfig({ NODE_ENV: 'development', FRONTEND_URL: 'http://localhost:5173' });
  const devB = config.buildConfig({ NODE_ENV: 'development', FRONTEND_URL: 'http://localhost:5173' });
  assert.ok(devA.JWT_SECRET && devA.JWT_SECRET.length >= 32);
  assert.notEqual(devA.JWT_SECRET, devB.JWT_SECRET, 'dev secrets must be ephemeral per boot');
  assert.ok(!devA.JWT_SECRET.startsWith('dev_'));
  assert.equal(devA.isHardened, false);

  // ACCESS_TOKEN_TTL clamps to 1h (N-38).
  const clamped = config.buildConfig({ ...process.env, ACCESS_TOKEN_TTL: '365d' });
  assert.equal(clamped.ACCESS_TOKEN_TTL, '1h');
});

test('C2PA honesty: unsigned manifests are labelled unsigned; the cert-gated signing structure signs when a key exists', async () => {
  const { token } = await register('c2pa_honest@nexaspeech.test');
  const tts = await api('POST', '/api/v1/tts/synthesize', {
    token,
    body: {
      voice_id: 'voice_aria_v4',
      model_id: 'nexa_expressive_v4',
      text: 'Hello C2PA.',
      sign_with_c2pa: true,
    },
  });
  assert.equal(tts.status, 200);
  const manifest = tts.data.data.c2paManifest;
  assert.ok(manifest, 'manifest present');
  assert.equal(manifest.signed, false);
  assert.equal(manifest.signature_status, 'unsigned');
  assert.equal(manifest.alg, null);
  assert.equal(manifest.signature, null);
  assert.match(manifest.asset_sha256, /^[0-9a-f]{64}$/);

  // The signing structure: unsigned without a key, genuinely signed with one.
  const unsigned = c2pa.buildUnsignedManifest({ assetSha256: 'a'.repeat(64) });
  assert.equal(c2pa.signManifest(unsigned).signed, false);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const signed = c2pa.signManifest(unsigned, { keyPem });
  assert.equal(signed.signed, true);
  assert.equal(signed.signature.alg, 'Ed25519');
  assert.ok(signed.signature.value);
  const claim = c2pa.canonicalClaimJson(signed);
  assert.equal(
    crypto.verify(null, Buffer.from(claim, 'utf8'), publicKey, Buffer.from(signed.signature.value, 'base64')),
    true
  );
});

test('H3 regression (forged webhook still rejected) + N-19 voices projection: sample keys hidden from non-owners', async () => {
  const owner = await register('voice_leak@nexaspeech.test');
  const other = await register('voice_leak_b@nexaspeech.test');
  const clone = await api('POST', '/api/v1/voices/clone', {
    token: owner.token,
    body: { name: 'Leak Probe', sample_r2_key: `uploads/u_${owner.userId}/samples/secret.wav` },
  });
  assert.equal(clone.status, 201);
  const voiceId = clone.data.data.voice_id;
  await db.execute('UPDATE voices SET is_public = 1 WHERE id = ?', [voiceId]);

  const asOther = await api('GET', '/api/v1/voices', { token: other.token });
  assert.equal(asOther.status, 200);
  const pub = asOther.data.data.voices.find((v) => v.id === voiceId);
  assert.ok(pub, 'public voice visible');
  assert.equal(pub.sample_r2_key, undefined, 'sample key must not leak to non-owners');
  const asOwner = await api('GET', '/api/v1/voices', { token: owner.token });
  const own = asOwner.data.data.voices.find((v) => v.id === voiceId);
  assert.equal(own.sample_r2_key, `uploads/u_${owner.userId}/samples/secret.wav`);

  // Forged webhook: unsigned event rejected even with Stripe configured.
  const prevSecret = config.STRIPE_SECRET_KEY;
  const prevWebhook = config.STRIPE_WEBHOOK_SECRET;
  config.STRIPE_SECRET_KEY = 'sk_test_round2';
  config.STRIPE_WEBHOOK_SECRET = 'whsec_test_round2';
  try {
    const forged = await api('POST', '/api/webhooks/stripe', {
      body: { id: 'evt_forged_r2', type: 'checkout.session.completed' },
    });
    assert.equal(forged.status, 400);
    assert.equal(forged.data.error.code, 'INVALID_WEBHOOK_SIGNATURE');
  } finally {
    config.STRIPE_SECRET_KEY = prevSecret;
    config.STRIPE_WEBHOOK_SECRET = prevWebhook;
  }
});

test('N-10 grant is capped honestly: 25,000 starter units, hard limit equals granted', async () => {
  const { token, userId } = await register('grant_cap@nexaspeech.test');
  const usage = await UsageLedger.summaryForUser(userId);
  assert.equal(usage.granted, 25000);
  assert.equal(usage.hardLimit, 25000);
  assert.equal(usage.available, 25000);

  // A hold above the grant is refused (no 500k floor any more).
  const { job } = await RenderJobQueue.enqueueJob({
    userId,
    modality: 'avatar_video',
    scenes: [{ scene_id: 's1', text: 'Within grant', units: 100 }],
  });
  assert.ok(job.id);
  await assert.rejects(
    RenderJobQueue.enqueueJob({
      userId,
      modality: 'avatar_video',
      scenes: [{ scene_id: 's1', text: 'Over grant', units: 30000 }],
    }),
    (err) => err.code === 'QUOTA_EXCEEDED'
  );
  const me = await api('GET', '/api/auth/me', { token });
  assert.equal(me.data.data.usage.available, 24900);
});
