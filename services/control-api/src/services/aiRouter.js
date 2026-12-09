'use strict';

const {
  validatePolymorphicVoiceSettings,
  splitTextForProsodyStitching,
} = require('@nexaspeech/shared-contract');
const AiProvider = require('../models/AiProvider');
const RenderJobQueue = require('../models/RenderJobQueue');
const UsageLedger = require('../models/UsageLedger');
const db = require('../config/db');
const { synthesizePlayableSpeechWav } = require('../adapters/edgeTtsFreeAdapter');
const { dispatchElevenLabsTts } = require('../adapters/elevenlabsAdapter');
const {
  dispatchHeygenV3Video,
  getHeygenVideoStatus,
  dispatchServerlessGpu,
  dispatchOpenAiOrCliBridgeLlm,
} = require('../adapters/multimodalAdapters');
const {
  concatWavBase64,
  concatMp3Base64,
  mp3DurationMs,
  mergeWordTimestamps,
} = require('./audioConcat');

/**
 * Sovereign Polymorphic AI Router (`services/aiRouter.js`):
 * - Reads priority-ordered `ai_providers` within a 10-second hot-swap TTL
 * - Validates strict per-model `VoiceSettings` schemas before upstream dispatch
 * - Supports automatic prosody request stitching up to 100,000 chars
 * - Fails over pre-first-byte across providers and trips 60s circuit breakers on repeated errors
 */
const aiRouter = {
  async listAvailableModels(modality = null) {
    const providers = modality
      ? await AiProvider.enabledForModality(modality)
      : await AiProvider.list();
    const models = [];
    for (const p of providers) {
      if (p.enabled === false) continue;
      for (const m of p.models || []) {
        models.push({
          ...m,
          providerId: p.id,
          providerName: p.name,
          modality: p.modality,
          driver: p.driver,
        });
      }
    }
    return models;
  },

  async synthesizeTts(payload) {
    // Enforce polymorphic VoiceSettings validation immediately on entry
    validatePolymorphicVoiceSettings(payload.model_id, payload.voice_settings);

    const chunks = splitTextForProsodyStitching(payload.text, 2800);
    const candidates = await AiProvider.enabledForModality('tts');

    if (candidates.length === 0) {
      // Built-in sovereign local synth fallback so zero-key installs still render real audio.
      // Stitch ALL chunks: decode each chunk's WAV, concatenate the PCM,
      // re-encode one header, and merge word timestamps with offsets.
      const chunkResults = [];
      for (const ch of chunks) {
        chunkResults.push(
          synthesizePlayableSpeechWav({
            text: ch.text,
            voiceId: payload.voice_id,
            audioEffects: payload.audio_effects,
            signWithC2pa: payload.sign_with_c2pa,
            modelId: payload.model_id,
          })
        );
      }
      const stitchedBase64 = concatWavBase64(chunkResults.map((r) => r.audioBase64));
      const chunkDurations = chunkResults.map((r) => r.durationMs);
      return {
        ...chunkResults[0],
        audioBase64: stitchedBase64,
        durationMs: chunkResults.reduce((sum, r) => sum + r.durationMs, 0),
        wordTimestamps: mergeWordTimestamps(
          chunkResults.map((r) => r.wordTimestamps),
          chunkDurations
        ),
        providerUsed: 'builtin_edge_synth',
        stitchedChunks: chunks.length,
        stitchedRequestIds: chunkResults.map((r) => r.requestId),
      };
    }

    let lastErr = null;
    for (const provider of candidates) {
      try {
        if (provider.driver === 'edge_tts' || provider.baseUrl.startsWith('local://')) {
          const chunkResults = [];
          for (const ch of chunks) {
            chunkResults.push(
              synthesizePlayableSpeechWav({
                text: ch.text,
                voiceId: payload.voice_id,
                audioEffects: payload.audio_effects,
                signWithC2pa: payload.sign_with_c2pa,
                modelId: payload.model_id,
              })
            );
          }
          const stitchedBase64 = concatWavBase64(chunkResults.map((r) => r.audioBase64));
          const chunkDurations = chunkResults.map((r) => r.durationMs);
          await AiProvider.recordOutcome(provider.id, true, 'Synthesized OK');
          return {
            ...chunkResults[0],
            audioBase64: stitchedBase64,
            durationMs: chunkResults.reduce((sum, r) => sum + r.durationMs, 0),
            wordTimestamps: mergeWordTimestamps(
              chunkResults.map((r) => r.wordTimestamps),
              chunkDurations
            ),
            providerId: provider.id,
            providerUsed: provider.name,
            driver: provider.driver,
            stitchedChunks: chunks.length,
            stitchedRequestIds: chunkResults.map((r) => r.requestId),
          };
        }

        if (provider.driver === 'elevenlabs_v1') {
          const requestIds = [...(payload.previous_request_ids || [])];
          const chunkResults = [];
          for (const ch of chunks) {
            const lastRes = await dispatchElevenLabsTts(provider, {
              ...payload,
              text: ch.text,
              previous_text: ch.previous_text || payload.previous_text,
              next_text: ch.next_text || payload.next_text,
              previous_request_ids: requestIds.slice(-3),
            });
            requestIds.push(lastRes.requestId);
            chunkResults.push(lastRes);
          }
          // MP3 frames concatenate byte-wise into one valid stream.
          const stitchedBase64 = concatMp3Base64(chunkResults.map((r) => r.audioBase64));
          const chunkDurations = chunkResults.map((r) => {
            const est = mp3DurationMs(Buffer.from(r.audioBase64, 'base64'));
            return est === null ? 0 : est;
          });
          const totalDuration = chunkDurations.reduce((a, b) => a + b, 0);
          await AiProvider.recordOutcome(provider.id, true, 'ElevenLabs OK');
          return {
            ...chunkResults[chunkResults.length - 1],
            audioBase64: stitchedBase64,
            // Duration is the sum of parsed MP3 frame durations; when a
            // chunk is unparseable its frames contribute 0 and the field is
            // still honest (never the first chunk's duration).
            durationMs: totalDuration,
            wordTimestamps: mergeWordTimestamps(
              chunkResults.map((r) => r.wordTimestamps),
              chunkDurations
            ),
            providerId: provider.id,
            providerUsed: provider.name,
            driver: provider.driver,
            stitchedChunks: chunks.length,
            stitchedRequestIds: requestIds,
          };
        }

        if (['fal', 'replicate', 'runpod'].includes(provider.driver)) {
          const res = await dispatchServerlessGpu(provider, payload);
          await AiProvider.recordOutcome(provider.id, true, 'Serverless GPU OK');
          return { ...res, providerId: provider.id, providerUsed: provider.name, driver: provider.driver };
        }
      } catch (err) {
        lastErr = err;
        await AiProvider.recordOutcome(provider.id, false, err.message);
      }
    }

    throw lastErr || new Error('All configured TTS providers failed');
  },

  async generateTextPlan({ prompt, fallbackBuilder }) {
    const llmProviders = await AiProvider.enabledForModality('llm');
    for (const provider of llmProviders) {
      try {
        if (['openai_compat', 'cli_bridge'].includes(provider.driver)) {
          const reply = await dispatchOpenAiOrCliBridgeLlm(provider, [
            { role: 'system', content: 'You are NexaSpeech Autonomous Multimodal Planner. Reply concisely.' },
            { role: 'user', content: prompt },
          ]);
          await AiProvider.recordOutcome(provider.id, true, 'LLM OK');
          if (reply) return { text: reply, providerUsed: provider.name };
        }
      } catch (err) {
        await AiProvider.recordOutcome(provider.id, false, err.message);
      }
    }
    return { text: fallbackBuilder(), providerUsed: 'sovereign_deterministic_planner' };
  },

  async dispatchRenderOrEnqueue({ userId, projectId, modality, idempotencyKey, scenes, payload }) {
    const providers = await AiProvider.enabledForModality(modality);
    const primary = providers[0] || { id: null, driver: 'oss_gpu_worker', name: 'OSS GPU Queue' };

    // One execution path per job, recorded at enqueue time (executor).
    // HeyGen-accepted jobs are excluded from worker claims so the same job
    // is never rendered twice (once by HeyGen, once by the GPU worker).
    const executor = primary.driver === 'heygen_v3' && String(primary.baseUrl || '').startsWith('http')
      ? 'heygen_async'
      : 'oss_worker';

    // Enqueue into MariaDB transactional lease queue (supports OSS GPU Worker, HeyGen v3 async poll, and partial resume)
    const queued = await RenderJobQueue.enqueueJob({
      userId,
      projectId,
      modality,
      idempotencyKey,
      scenes,
      payload: { ...payload, routedDriver: primary.driver, routedProviderName: primary.name },
      executor,
    });

    // HeyGen path: await the dispatch (it is part of enqueue, not
    // fire-and-forget), record the upstream job id + spend on the job, and
    // reconcile later via reconcileHeygenJob. On dispatch failure the job
    // falls back to the OSS worker (executor flips back) instead of
    // sitting queued forever with no executor.
    if (executor === 'heygen_async' && !queued.deduplicated) {
      try {
        const heygenRes = await dispatchHeygenV3Video(primary, {
          ...payload,
          job_id: queued.job.id,
          callback_id: queued.job.id,
        });
        const providerJobId = String(
          heygenRes?.video_id || heygenRes?.data?.video_id || heygenRes?.id || ''
        );
        await db.execute(
          `UPDATE render_jobs SET provider_job_id = ?, updated_at = ? WHERE id = ?`,
          [providerJobId || null, new Date().toISOString(), queued.job.id]
        );
        // Upstream-spend accounting: an audit marker on the ledger so the
        // HeyGen dispatch is reconstructable from the same trail as holds.
        await db.withTransaction(async (tx) => {
          await UsageLedger.settleInTx(tx, {
            userId,
            modality,
            units: 0,
            jobId: queued.job.id,
            note: `HeyGen dispatch accepted (provider_job_id=${providerJobId || 'unknown'})`.slice(0, 240),
          });
        });
        RenderJobQueue.emitJobEvent(queued.job.id, {
          event: 'heygen_dispatched',
          provider_job_id: providerJobId || null,
          progress_pct: 5,
        });
        await AiProvider.recordOutcome(primary.id, true, 'HeyGen dispatch accepted');
      } catch (err) {
        await AiProvider.recordOutcome(primary.id, false, err.message);
        await db.execute(
          `UPDATE render_jobs SET executor = 'oss_worker', provider_job_id = NULL, updated_at = ? WHERE id = ?`,
          [new Date().toISOString(), queued.job.id]
        );
      }
    }

    return {
      ...queued,
      routedProvider: { id: primary.id, name: primary.name, driver: primary.driver },
    };
  },

  /**
   * Reconciles one HeyGen-dispatched job: polls HeyGen for the upstream
   * video status and, on completion, checkpoints the scenes + completes
   * the job (as the owning worker would); on upstream failure it fails
   * the job so holds refund exactly once. Called by the root reconcile
   * route (and by any future server-side ticker).
   */
  async reconcileHeygenJob(jobId) {
    const data = await RenderJobQueue.getJobWithScenes(jobId);
    if (!data) return null;
    const { job, scenes } = data;
    if (job.executor !== 'heygen_async' || !job.provider_job_id) {
      return { jobId, reconciled: false, reason: 'not a heygen_async job' };
    }
    if (['completed', 'failed', 'partial_failed', 'cancelled', 'dead'].includes(job.status)) {
      return { jobId, reconciled: false, reason: `job already ${job.status}` };
    }
    const providers = await AiProvider.enabledForModality(job.modality);
    const heygen = providers.find((p) => p.driver === 'heygen_v3');
    if (!heygen) return { jobId, reconciled: false, reason: 'no heygen provider configured' };
    const status = await getHeygenVideoStatus(heygen, job.provider_job_id);
    const upstream = String(status?.data?.status || status?.status || '').toLowerCase();
    if (upstream === 'completed') {
      const videoUrl = status?.data?.video_url || status?.video_url || null;
      // A HeyGen job was never leased, so move it to `running` first —
      // checkpointScene only accepts leased/running jobs (state machine).
      await db.execute(
        `UPDATE render_jobs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'`,
        [new Date().toISOString(), jobId]
      );
      for (const scene of scenes) {
        if (scene.status !== 'completed') {
          // Trusted in-process call (workerId null): the HeyGen job was
          // never leased to a worker, so there is no lease to check.
          await RenderJobQueue.checkpointScene({
            jobId,
            sceneIdx: scene.scene_idx,
            r2Key: `renders/${jobId}/scene_${scene.scene_idx}.mp4`,
            workerId: null,
          });
        }
      }
      const completed = await RenderJobQueue.completeJob({
        jobId,
        outputR2Key: videoUrl && videoUrl.startsWith(`renders/${jobId}/`) ? videoUrl : null,
        workerId: null,
      });
      return { jobId, reconciled: true, upstream, completed: Boolean(completed?.complete) };
    }
    if (upstream === 'failed' || upstream === 'error') {
      const failed = await RenderJobQueue.failFromScene({
        jobId,
        failedSceneIdx: 0,
        errorMessage: `HeyGen upstream reported ${upstream}`,
      });
      return { jobId, reconciled: true, upstream, jobStatus: failed?.jobStatus };
    }
    return { jobId, reconciled: false, upstream: upstream || 'unknown' };
  },
};

module.exports = aiRouter;
