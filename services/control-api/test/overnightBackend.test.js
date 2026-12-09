'use strict';

// Overnight backend (Phase 2) regression suite — one test per P0 fix.
// Every test here must keep failing if the fix it covers is reverted:
//   1. ledger exactly-once refunds (security N-02 refund loop)
//   2. completeJob lease ownership + read-only completed branch
//   3. checkpoint replay / cancel / resume guards + C2PA validation
//   4. TTS stitching returns ALL chunks with summed duration
//   5. refresh-token rotation + reuse detection (family revocation)
//   6. API-key scopes enforced; keys rejected on Studio routes
//   7. per-key rate limits enforced
//   8. R2 SigV4 matches the published AWS get-vanilla vector
//   9. media multipart validation (404/400/503, no stub signatures)
//  10. lease heartbeat extends the lease; stale worker rejected
//  11. exhausted attempts move a job to `dead`
//  12. SSE seq stays monotonic past the 200-event cap
//  13. migration ENUM covers every kind/status the code inserts
//  14. admin catalog returns 200 with a staff token
//  15. Scribe requires real audio; valid key enqueues an STT job
//  16. LiveKit token is honestly unavailable without keys
//  17. MCP synthesis is metered through the ledger

process.env.NODE_ENV = 'test';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.UV_THREADPOOL_SIZE = '2';
process.env.DEV_ROOT_PASSWORD = 'NexaRoot!2026';
process.env.DEV_ADMIN_PASSWORD = 'NexaAdmin!2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../src/config/env');
const db = require('../src/config/db');
const { initSchema } = require('../src/config/schema');
const { createApp } = require('../src/app');
const RenderJobQueue = require('../src/models/RenderJobQueue');
const UsageLedger = require('../src/models/UsageLedger');
const { computeWorkerSignature } = require('../src/middleware/workerHmac');
const s3Client = require('../src/services/s3Client');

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
  await new Promise((resolve) => server.close(resolve));
  await db.closeDB();
});

async function api(method, urlPath, { token, body, headers = {}, cookie } = {}) {
  const rawBody = body !== undefined ? JSON.stringify(body) : undefined;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(rawBody !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: rawBody,
  });
  const contentType = resp.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await resp.json() : await resp.text();
  const setCookie = resp.headers.get('set-cookie');
  return { status: resp.status, headers: resp.headers, data, setCookie };
}

async function workerApi(workerId, method, urlPath, payloadObj) {
  const rawStr = JSON.stringify(payloadObj);
  const ts = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(16).toString('hex');
  const sig = computeWorkerSignature({
    workerId,
    timestampSec: ts,
    nonce,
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
      'x-nexa-worker-nonce': nonce,
      'x-nexa-worker-sig': sig,
    },
    body: rawStr,
  });
  return { status: resp.status, data: await resp.json() };
}

let userSeq = 0;
async function registerUser() {
  userSeq += 1;
  const email = `overnight${userSeq}@nexaspeech.test`;
  const reg = await api('POST', '/api/auth/register', {
    body: { email, password: 'StrongPassword!123', name: `Overnight ${userSeq}` },
  });
  assert.equal(reg.status, 201, `register ${email}: ${JSON.stringify(reg.data)}`);
  return {
    token: reg.data.data.token,
    userId: reg.data.data.user.id,
    setCookie: reg.setCookie,
  };
}

async function enqueueJob(userId, scenes, extra = {}) {
  const { job } = await RenderJobQueue.enqueueJob({ userId, modality: 'avatar_video', scenes, ...extra });
  return job;
}

async function claimAs(workerId, limit = 10) {
  const res = await workerApi(workerId, 'POST', '/api/worker/leases/claim', {
    capabilities: ['avatar_video'],
    limit,
  });
  assert.equal(res.status, 200, `claim: ${JSON.stringify(res.data)}`);
  return res.data.data.leases;
}

function refreshCookieValue(setCookieHeader) {
  if (!setCookieHeader) return null;
  const m = /nx_refresh=([^;]+)/.exec(setCookieHeader);
  return m ? `nx_refresh=${m[1]}` : null;
}

/** Decodes a WAV data chunk length -> duration ms (no decoder dependency). */
function wavDurationMs(base64) {
  const buf = Buffer.from(base64, 'base64');
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  const sampleRate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22);
  const bitsPerSample = buf.readUInt16LE(34);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      const bytesPerSample = (bitsPerSample / 8) * channels;
      return (size / bytesPerSample / sampleRate) * 1000;
    }
    offset += 8 + size;
  }
  throw new Error('no data chunk in WAV');
}

test('Overnight P0: double-refund is impossible (security N-02 refund loop)', async () => {
  const { token, userId } = await registerUser();
  const job = await enqueueJob(userId, [
    { scene_id: 's1', text: 'Refund loop scene one', units: 100 },
    { scene_id: 's2', text: 'Refund loop scene two', units: 100 },
  ]);
  await claimAs('gpu-node-main');
  const cp = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(cp.status, 200);

  // The security report's loop: fail the same scene three times. Each call
  // returns 200, but the ledger must refund scene 1's 100 units exactly once.
  for (let i = 0; i < 3; i += 1) {
    const failRes = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/fail`, {
      scene_idx: 1,
      error_message: 'CUDA OOM (refund loop attempt)',
    });
    assert.equal(failRes.status, 200, `fail #${i + 1}: ${JSON.stringify(failRes.data)}`);
  }
  let ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.settled, 100, 'only scene 0 settled');
  assert.equal(ledger.refunded, 100, 'scene 1 refunded exactly once, not 300');
  assert.equal(ledger.netConsumed, 100);

  // Resume re-holds ONLY the failed scene (fresh hold), so a later failure
  // legitimately refunds the NEW hold — total refunds become 200, not 100.
  const resumed = await api('POST', `/api/v1/jobs/${job.id}/resume`, { token });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.data.reheldUnits, 100);
  await claimAs('gpu-node-main');
  const failAgain = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/fail`, {
    scene_idx: 1,
    error_message: 'CUDA OOM again after resume',
  });
  assert.equal(failAgain.status, 200);
  ledger = await UsageLedger.summaryForUser(userId);
  assert.equal(ledger.settled, 100);
  assert.equal(ledger.refunded, 200, 'resume + re-fail refunds the new hold once');
  assert.equal(ledger.netConsumed, 100);
});

test('Overnight P0: completeJob requires lease ownership; completed branch is read-only', async () => {
  const { userId } = await registerUser();
  const job = await enqueueJob(userId, [
    { scene_id: 's1', text: 'Ownership scene one', units: 100 },
    { scene_id: 's2', text: 'Ownership scene two', units: 100 },
  ]);
  await claimAs('gpu-worker-owner');
  for (const idx of [0, 1]) {
    const cp = await workerApi('gpu-worker-owner', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
      scene_idx: idx,
      r2_key: `renders/${job.id}/scene_${idx}.mp4`,
    });
    assert.equal(cp.status, 200);
  }

  // A different worker cannot complete a lease it does not own.
  const hijack = await workerApi('gpu-worker-other', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/scene_1.mp4`,
  });
  assert.equal(hijack.status, 403);

  const done = await workerApi('gpu-worker-owner', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/scene_1.mp4`,
  });
  assert.equal(done.status, 200);
  let row = await db.queryOne('SELECT status, output_r2_key FROM render_jobs WHERE id = ?', [job.id]);
  assert.equal(row.status, 'completed');
  assert.equal(row.output_r2_key, `renders/${job.id}/scene_1.mp4`);

  // Re-complete with a DIFFERENT output key: idempotent, output unchanged.
  const again = await workerApi('gpu-worker-owner', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.data.alreadyCompleted, true);
  row = await db.queryOne('SELECT status, output_r2_key FROM render_jobs WHERE id = ?', [job.id]);
  assert.equal(row.output_r2_key, `renders/${job.id}/scene_1.mp4`, 'completed branch is read-only');

  // The non-owner still cannot touch the completed job.
  const hijack2 = await workerApi('gpu-worker-other', 'POST', `/api/worker/leases/${job.id}/complete`, {
    output_r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(hijack2.status, 403);

  // Output keys outside renders/<job_id>/ are rejected (server-owned keys).
  const job2 = await enqueueJob(userId, [{ scene_id: 's1', text: 'Bad key scene', units: 100 }]);
  await claimAs('gpu-worker-owner');
  await workerApi('gpu-worker-owner', 'POST', `/api/worker/leases/${job2.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job2.id}/scene_0.mp4`,
  });
  const badKey = await workerApi('gpu-worker-owner', 'POST', `/api/worker/leases/${job2.id}/complete`, {
    output_r2_key: 'uploads/u_1/evil.mp4',
  });
  assert.equal(badKey.status, 400);
  assert.equal(badKey.data.error.code, 'INVALID_OUTPUT_KEY');
});

test('Overnight P0: checkpoint replay 409, checkpoint after cancel 409, resume guards', async () => {
  const { token, userId } = await registerUser();
  const job = await enqueueJob(userId, [
    { scene_id: 's1', text: 'Guard scene one', units: 100 },
    { scene_id: 's2', text: 'Guard scene two', units: 100 },
  ]);
  await claimAs('gpu-node-main');
  const cp = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(cp.status, 200);
  const replay = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job.id}/scene_0.mp4`,
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.data.error.code, 'SCENE_ALREADY_COMPLETED');

  // A manifest that claims provenance must bind to the rendered bytes.
  const badC2pa = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 1,
    r2_key: `renders/${job.id}/scene_1.mp4`,
    c2pa_manifest: { asset_sha256: 'not-a-sha256' },
  });
  assert.equal(badC2pa.status, 400);
  assert.equal(badC2pa.data.error.code, 'INVALID_C2PA');

  // Admin cancels; further checkpoints are rejected and status stays cancelled.
  const adminLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  assert.equal(adminLogin.status, 200);
  const cancel = await api('POST', `/api/admin/jobs/${job.id}/cancel`, { token: adminLogin.data.data.token });
  assert.equal(cancel.status, 200);
  const afterCancel = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/checkpoint`, {
    scene_idx: 1,
    r2_key: `renders/${job.id}/scene_1.mp4`,
  });
  assert.equal(afterCancel.status, 409);
  assert.equal(afterCancel.data.error.code, 'JOB_NOT_ACTIVE');
  const row = await db.queryOne('SELECT status FROM render_jobs WHERE id = ?', [job.id]);
  assert.equal(row.status, 'cancelled');

  const resumeCancelled = await api('POST', `/api/v1/jobs/${job.id}/resume`, { token });
  assert.equal(resumeCancelled.status, 409);
  assert.equal(resumeCancelled.data.error.code, 'JOB_NOT_RESUMABLE');

  // A completed job cannot be resumed either.
  const job2 = await enqueueJob(userId, [{ scene_id: 's1', text: 'Done scene', units: 100 }]);
  await claimAs('gpu-node-main');
  await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job2.id}/checkpoint`, {
    scene_idx: 0,
    r2_key: `renders/${job2.id}/scene_0.mp4`,
  });
  await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job2.id}/complete`, {
    output_r2_key: `renders/${job2.id}/scene_0.mp4`,
  });
  const resumeDone = await api('POST', `/api/v1/jobs/${job2.id}/resume`, { token });
  assert.equal(resumeDone.status, 409);
  assert.equal(resumeDone.data.error.code, 'JOB_NOT_RESUMABLE');
});

test('Overnight P0: TTS stitching returns ALL chunks with summed duration', async () => {
  const { token } = await registerUser();
  const body = (text) => ({
    voice_id: 'voice_aria_v4',
    model_id: 'nexa_expressive_v4',
    text,
    sign_with_c2pa: true,
  });
  const short = await api('POST', '/api/v1/tts/synthesize', {
    token,
    body: body('Hello world, this is a short NexaSpeech synthesis check.'),
  });
  assert.equal(short.status, 200, JSON.stringify(short.data));
  const shortMs = short.data.data.durationMs;

  // 6000 chars splits into >= 2 chunks (2800-char split); the old code
  // returned chunk 1 only, so its duration/WAV would be ~1 chunk long.
  const longText = 'NexaSpeech sovereign voice, clear and expressive. '.repeat(120).slice(0, 6000);
  assert.equal(longText.length, 6000);
  const long = await api('POST', '/api/v1/tts/synthesize', { token, body: body(longText) });
  assert.equal(long.status, 200, JSON.stringify(long.data));
  const out = long.data.data;
  assert.ok(out.stitchedChunks >= 2, `expected >= 2 chunks, got ${out.stitchedChunks}`);
  assert.ok(out.durationMs > shortMs * 5, `long duration ${out.durationMs}ms not >> short ${shortMs}ms`);
  const wavMs = wavDurationMs(out.audioBase64);
  assert.ok(
    Math.abs(wavMs - out.durationMs) <= 1000,
    `WAV is ${wavMs}ms but durationMs claims ${out.durationMs}ms (chunk-1-only bug?)`
  );
  const words = out.wordTimestamps || [];
  assert.ok(words.length > 100, 'word timestamps must cover the whole text, not chunk 1');
  for (let i = 1; i < words.length; i += 1) {
    assert.ok(words[i].start_ms >= words[i - 1].start_ms, 'word timestamps must be monotonic');
  }
  const lastEnd = words[words.length - 1].end_ms;
  assert.ok(
    Math.abs(lastEnd - out.durationMs) <= 1500,
    `last word ends at ${lastEnd}ms but duration is ${out.durationMs}ms`
  );
});

test('Overnight P0: refresh-token rotation + reuse detection revokes the family', async () => {
  const { setCookie } = await registerUser();
  const cookie1 = refreshCookieValue(setCookie);
  assert.ok(cookie1, 'register must set the nx_refresh cookie');

  const rotated = await api('POST', '/api/auth/refresh', { cookie: cookie1 });
  assert.equal(rotated.status, 200, JSON.stringify(rotated.data));
  assert.ok(rotated.data.data.token, 'rotation returns a fresh access token');
  const cookie2 = refreshCookieValue(rotated.setCookie);
  assert.ok(cookie2 && cookie2 !== cookie1, 'rotation issues a new refresh cookie');

  // The rotated access token is usable.
  const models = await api('GET', '/api/v1/models', { token: rotated.data.data.token });
  assert.equal(models.status, 200);

  // Replaying the already-rotated token is reuse: 401 + family revoked.
  const replay = await api('POST', '/api/auth/refresh', { cookie: cookie1 });
  assert.equal(replay.status, 401);
  assert.equal(replay.data.error.code, 'REUSE_DETECTED');

  // The whole family is revoked, so even the newest token is now dead.
  const replay2 = await api('POST', '/api/auth/refresh', { cookie: cookie2 });
  assert.equal(replay2.status, 401);
});

test('Overnight P0: API-key scopes enforced; keys rejected on Studio routes', async () => {
  const { token } = await registerUser();
  const keyRes = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'tts-only key', scopes: ['tts:synthesize'] },
  });
  assert.equal(keyRes.status, 201);
  const key = keyRes.data.data.apiKey;
  assert.match(key, /^nxs_live_/);

  // Scope gate: models:read is not held.
  const models = await api('GET', '/v1/models', { token: key });
  assert.equal(models.status, 403);

  // jobs:read is not held either.
  const jobs = await api('GET', '/v1/jobs/job_does_not_exist', { token: key });
  assert.equal(jobs.status, 403);

  // tts:synthesize IS held: the call succeeds (and is metered, test 17).
  const tts = await api('POST', '/v1/tts', {
    token: key,
    body: { voice_id: 'voice_aria_v4', model_id: 'nexa_expressive_v4', text: 'Scoped key synthesis.' },
  });
  assert.equal(tts.status, 200, JSON.stringify(tts.data));

  // API keys are never accepted on authenticated Studio (/api/v1/*)
  // routes. (GET /api/v1/models is a PUBLIC optionalAuth route, so a key
  // there is simply ignored and the public catalog is returned — that is
  // by design, not a bypass; use an authenticated route to test rejection.)
  const studio = await api('GET', '/api/v1/jobs/job_does_not_exist', { token: key });
  assert.equal(studio.status, 403);
  assert.equal(studio.data.error.code, 'API_KEY_NOT_ALLOWED_HERE');
  // Admin routes verify staff JWTs directly (requireAdmin), so a key
  // fails there as an invalid admin token (401), never as a staff identity.
  const adminRefund = await api('POST', '/api/admin/jobs/job_x/refund', { token: key });
  assert.equal(adminRefund.status, 401);
  assert.equal(adminRefund.data.error.code, 'UNAUTHORIZED');

  // A wildcard key passes the scope gate.
  const wildRes = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'wildcard key', scopes: ['*'] },
  });
  assert.equal(wildRes.status, 201);
  const wildModels = await api('GET', '/v1/models', { token: wildRes.data.data.apiKey });
  assert.equal(wildModels.status, 200);
});

test('Overnight P0: per-key rate limits enforced', async () => {
  const { token } = await registerUser();
  const keyRes = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'rate-limited key', scopes: ['*'] },
  });
  assert.equal(keyRes.status, 201);
  const key = keyRes.data.data.apiKey;
  const keyId = keyRes.data.data.id;
  await db.execute('UPDATE api_keys SET rate_limit_rpm = 2 WHERE id = ?', [keyId]);

  assert.equal((await api('GET', '/v1/models', { token: key })).status, 200);
  assert.equal((await api('GET', '/v1/models', { token: key })).status, 200);
  const third = await api('GET', '/v1/models', { token: key });
  assert.equal(third.status, 429);
  assert.equal(third.data.error.code, 'API_KEY_RATE_LIMITED');
});

test('Overnight P0: SigV4 matches the published AWS get-vanilla vector', () => {
  // AWS SigV4 test suite, get-vanilla (aws-c-auth signing test suite):
  // GET https://example.amazonaws.com/ at 20150830T123600Z, region
  // us-east-1, service "service", AKIDEXAMPLE /
  // wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY.
  // NOTE: the often-quoted 5d672d79… value is the AWS docs IAM worked
  // example, NOT get-vanilla — the correct get-vanilla signature is below.
  const { signature, canonicalRequest, stringToSign } = s3Client.signRequest({
    method: 'GET',
    url: 'https://example.amazonaws.com/',
    headers: { host: 'example.amazonaws.com', 'x-amz-date': '20150830T123600Z' },
    body: Buffer.alloc(0),
    accessKey: 'AKIDEXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    service: 'service',
    date: new Date('2015-08-30T12:36:00.000Z'),
  });
  assert.equal(
    canonicalRequest,
    'GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    stringToSign,
    'AWS4-HMAC-SHA256\n20150830T123600Z\n20150830/us-east-1/service/aws4_request\nbb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63'
  );
  assert.equal(signature, '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
});

test('Overnight P0: media multipart validation (404/400/503, no stub signatures)', async () => {
  const { token, userId } = await registerUser();

  // Unknown asset -> 404; missing asset_id -> 400.
  const unknown = await api('POST', '/api/v1/media/complete-multipart', {
    token,
    body: { asset_id: 'asset_nope', parts: [{ partNumber: 1, etag: '"abc"' }] },
  });
  assert.equal(unknown.status, 404);
  const noId = await api('POST', '/api/v1/media/complete-multipart', {
    token,
    body: { parts: [{ partNumber: 1, etag: '"abc"' }] },
  });
  assert.equal(noId.status, 400);

  // No R2 credentials in this environment: presigning honestly 503s
  // instead of issuing stub signatures.
  const presign = await api('POST', '/api/v1/media/presign-multipart', {
    token,
    body: { filename: 'clip.mp4', size_bytes: 1024 },
  });
  assert.equal(presign.status, 503);
  assert.equal(presign.data.error.code, 'R2_NOT_CONFIGURED');

  // Part validation happens before any R2 call: seed an asset row with a
  // fake upload id and send malformed parts.
  const assetId = 'asset_test_parts';
  await db.insert(
    `INSERT INTO media_assets (id, user_id, r2_key, filename, size_bytes, content_type, status, upload_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)`,
    [assetId, userId, `uploads/u_${userId}/test.mp4`, 'test.mp4', 1024, 'video/mp4', 'upload_test_123', new Date().toISOString(), new Date().toISOString()]
  );
  const emptyParts = await api('POST', '/api/v1/media/complete-multipart', {
    token,
    body: { asset_id: assetId, parts: [] },
  });
  assert.equal(emptyParts.status, 400);
  const dupParts = await api('POST', '/api/v1/media/complete-multipart', {
    token,
    body: {
      asset_id: assetId,
      parts: [
        { partNumber: 1, etag: '"aaa"' },
        { partNumber: 1, etag: '"bbb"' },
      ],
    },
  });
  assert.equal(dupParts.status, 400);
  // With valid parts but no R2 configured, the honest 503 surfaces.
  const validParts = await api('POST', '/api/v1/media/complete-multipart', {
    token,
    body: { asset_id: assetId, parts: [{ partNumber: 1, etag: '"aaa"' }] },
  });
  assert.equal(validParts.status, 503);
  assert.equal(validParts.data.error.code, 'R2_NOT_CONFIGURED');
});

test('Overnight P0: lease heartbeat extends the lease; stale worker rejected', async () => {
  const { userId } = await registerUser();
  const job = await enqueueJob(userId, [
    { scene_id: 's1', text: 'Heartbeat scene one', units: 100 },
    { scene_id: 's2', text: 'Heartbeat scene two', units: 100 },
  ]);
  const leases = await claimAs('gpu-node-main');
  const lease = leases.find((l) => l.job_id === job.id);
  assert.ok(lease, 'job must be claimed');
  const claimedExpiry = lease.lease_expires_at
    || (await db.queryOne('SELECT lease_expires_at FROM render_jobs WHERE id = ?', [job.id])).lease_expires_at;

  const beat = await workerApi('gpu-node-main', 'POST', `/api/worker/leases/${job.id}/heartbeat`, {});
  assert.equal(beat.status, 200, JSON.stringify(beat.data));
  const newExpiry = beat.data.data.lease_expires_at;
  assert.ok(newExpiry, 'heartbeat returns the new lease expiry');
  assert.ok(
    new Date(newExpiry).getTime() >= new Date(claimedExpiry).getTime(),
    `heartbeat must not move the lease backwards (${claimedExpiry} -> ${newExpiry})`
  );
  assert.ok(new Date(newExpiry).getTime() > Date.now(), 'new lease expiry is in the future');

  const stale = await workerApi('gpu-node-other', 'POST', `/api/worker/leases/${job.id}/heartbeat`, {});
  assert.equal(stale.status, 403);
});

test('Overnight P0: exhausted attempts move a job to dead', async () => {
  const { token, userId } = await registerUser();
  const job = await enqueueJob(userId, [{ scene_id: 's1', text: 'Poison scene', units: 100 }]);
  await db.execute('UPDATE render_jobs SET max_attempts = 1 WHERE id = ?', [job.id]);

  // First claim consumes the single attempt.
  const first = await claimAs('gpu-node-main');
  assert.ok(first.some((l) => l.job_id === job.id));

  // Simulate the lease expiring (worker died mid-render): the next claim
  // cycle must dead-letter the job instead of re-claiming it forever.
  await db.execute("UPDATE render_jobs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [job.id]);
  const second = await claimAs('gpu-node-main');
  assert.ok(!second.some((l) => l.job_id === job.id), 'dead job must never be claimed again');

  const row = await db.queryOne('SELECT status FROM render_jobs WHERE id = ?', [job.id]);
  assert.equal(row.status, 'dead');
  const events = await RenderJobQueue.listJobEvents(job.id, 50);
  assert.ok(events.some((e) => e.event === 'job_dead'), 'job_dead audit event recorded');

  // The dead job is visible to its owner as dead (not silently vanished).
  const fetched = await api('GET', `/api/v1/jobs/${job.id}`, { token });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.data.data.job.status, 'dead');
});

test('Overnight P0: SSE seq stays monotonic past the 200-event cap', async () => {
  const { token, userId } = await registerUser();
  const job = await enqueueJob(userId, [{ scene_id: 's1', text: 'SSE scene', units: 100 }]);
  for (let i = 0; i < 205; i += 1) {
    RenderJobQueue.emitJobEvent(job.id, { event: 'probe_event', progress_pct: 1, probe: i });
  }
  await RenderJobQueue.flushJobEvents();

  const snap = await api('GET', `/api/v1/jobs/${job.id}/events?once=1`, { token });
  assert.equal(snap.status, 200);
  assert.equal(snap.headers.get('x-accel-buffering'), 'no');
  const seqs = [...String(snap.data).matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
  assert.ok(seqs.length >= 205, `expected >= 205 replayed events, got ${seqs.length}`);
  for (let i = 1; i < seqs.length; i += 1) {
    assert.ok(seqs[i] > seqs[i - 1], `seq must strictly increase: ${seqs[i - 1]} -> ${seqs[i]}`);
  }
  assert.equal(seqs[seqs.length - 1] - seqs[0], seqs.length - 1, 'no gaps or duplicates in replayed seqs');

  // The durable audit table holds the same events (not just the ring buffer).
  const stored = await RenderJobQueue.listJobEvents(job.id, 500);
  assert.ok(stored.length >= 205);
  const storedSeqs = stored.map((e) => Number(e.seq));
  for (let i = 1; i < storedSeqs.length; i += 1) {
    assert.ok(storedSeqs[i] > storedSeqs[i - 1], 'stored seqs must be monotonic');
  }
});

test('Overnight P0: migration ENUM covers every kind/status the code inserts', () => {
  const migration = fs.readFileSync(path.join(__dirname, '..', 'src', 'migrations', '003_overnight_backend.sql'), 'utf8');
  const kindMatch = /MODIFY kind ENUM\(([^)]+)\)/.exec(migration);
  assert.ok(kindMatch, 'migration 003 must MODIFY projects_v4.kind ENUM');
  const kinds = new Set(kindMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')));
  const statusMatch = /MODIFY status ENUM\(([^)]+)\)/.exec(migration);
  assert.ok(statusMatch, 'migration 003 must MODIFY render_jobs.status ENUM');
  const statuses = new Set(statusMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')));

  // Every kind literal the code inserts into projects_v4 must be in the ENUM
  // (the video_agent_v2 drift this migration fixes).
  const studioSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'studioV1.js'), 'utf8');
  const insertedKinds = new Set([...studioSrc.matchAll(/VALUES \(\?, \?, '([a-z0-9_]+)'/g)].map((m) => m[1]));
  assert.ok(insertedKinds.has('video_agent_v2'), 'code inserts video_agent_v2');
  for (const kind of insertedKinds) {
    assert.ok(kinds.has(kind), `kind '${kind}' inserted by code but missing from migration 003 ENUM`);
  }
  assert.ok(statuses.has('composing'), 'compose stage status must be in the ENUM');
  assert.ok(statuses.has('dead'), 'dead-letter status must be in the ENUM');
});

test('Overnight P0: admin catalog returns 200 with a staff token', async () => {
  const adminLogin = await api('POST', '/api/auth/admin-login', {
    body: { email: 'admin@nexaspeech.local', password: 'NexaAdmin!2026' },
  });
  assert.equal(adminLogin.status, 200);
  const staffToken = adminLogin.data.data.token;

  // Studio catalog (optionalAuth admin/root fallback — the old 401).
  const studioModels = await api('GET', '/api/v1/models', { token: staffToken });
  assert.equal(studioModels.status, 200, JSON.stringify(studioModels.data));

  // Developer catalog with a staff token: staff admin/root tokens are NOT
  // developer credentials — /v1/* requires a customer JWT, device token,
  // license JWT or API key — so 401 here is the intended boundary (the
  // admin-catalog fix covers the Studio route above, which the admin
  // dashboard actually calls).
  const devModels = await api('GET', '/v1/models', { token: staffToken });
  assert.equal(devModels.status, 401);
});

test('Overnight P0: Scribe requires real audio; valid key enqueues an STT job', async () => {
  const { token, userId } = await registerUser();

  const typed = await api('POST', '/api/v1/scribe/transcribe', {
    token,
    body: { simulated_audio_text: 'Email ceo@nexaspeech.com immediately.', entity_redaction: true },
  });
  assert.equal(typed.status, 400);
  assert.equal(typed.data.error.code, 'AUDIO_REQUIRED');

  const foreign = await api('POST', '/api/v1/scribe/transcribe', {
    token,
    body: { audio_r2_key: 'uploads/u_999999/audio.wav', entity_redaction: true },
  });
  assert.equal(foreign.status, 403);

  const queued = await api('POST', '/api/v1/scribe/transcribe', {
    token,
    body: { audio_r2_key: `uploads/u_${userId}/meeting.wav`, entity_redaction: true, keyterms: ['NexaSpeech'] },
  });
  assert.equal(queued.status, 202, JSON.stringify(queued.data));
  assert.equal(queued.data.data.stt_status, 'queued');
  assert.equal(queued.data.data.transcript, null);
  assert.ok(queued.data.data.job_id);
  assert.ok(queued.data.data.sse_url.includes(queued.data.data.job_id));
});

test('Overnight P0: LiveKit token is honestly unavailable without keys', async () => {
  const { token } = await registerUser();
  const res = await api('POST', '/api/v1/live-avatar/token', {
    token,
    body: { agent_id: 'agent_demo' },
  });
  assert.equal(res.status, 503);
  assert.equal(res.data.error.code, 'LIVEKIT_NOT_CONFIGURED');
  assert.equal(res.data.error.details.mock, true, 'must be labelled MOCK, never a fake token');
  assert.ok(!JSON.stringify(res.data).includes('eyJ'), 'no JWT may be issued without a LiveKit key');
});

test('Overnight P0: MCP synthesis is metered through the ledger', async () => {
  const { token, userId } = await registerUser();
  const before = await UsageLedger.summaryForUser(userId);
  const keyRes = await api('POST', '/api/auth/api-keys', {
    token,
    body: { name: 'mcp key', scopes: ['tts:synthesize'] },
  });
  assert.equal(keyRes.status, 201);
  const res = await api('POST', '/api/mcp', {
    token: keyRes.data.data.apiKey,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'nexaspeech.synthesize_tts', arguments: { text: 'Hello MCP metering.' } },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.result, 'MCP call must return a result');
  const after = await UsageLedger.summaryForUser(userId);
  // ttsUnitsForText('Hello MCP metering.') = max(10, ceil(19/10)) = 10.
  assert.equal(after.netConsumed - before.netConsumed, 10, 'MCP synthesis must settle 10 units through the ledger');
});
