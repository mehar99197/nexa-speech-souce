# P2 interfaces — real avatar video, end-to-end translate, agent runtime

- **Date:** 2026-12-09. **Base:** main HEAD `30c6fa6`.
- **Rule:** schemas + endpoint shapes ONLY. No fake implementations, no
  simulated responses, no sine-wave stand-ins. A P2 endpoint that is not
  built yet answers `501 NOT_IMPLEMENTED` with `simulated: false` — it never
  returns a fabricated artefact. Schemas live in
  `packages/shared-contract/src/phase2Contracts.ts`; this document is the
  endpoint-shape companion.

## P2-1 — Real avatar video

**Goal:** a render that shows a face, lip-synced to real speech, at the
requested resolution. The current worker renders a solid-colour frame
(≤640 px) with an audio track and calls it an avatar scene.

### Contract

- `AvatarVideoRenderRequestSchema` / `AvatarVideoRenderResponseSchema`
  (`phase2Contracts.ts`).
- Engines (the only legal values — `'colour_card'` is rejected by the
  schema): `musetalk_1_5`, `latentsync`, `liveportrait`,
  `heygen_avatar_6`.
- The render runs as a normal queue job (`modality: 'avatar_video'`,
  `executor: 'oss_worker'` for OSS engines, `'heygen_async'` for HeyGen —
  ADR-05). The request's `job_id` is optional: omit it to enqueue a new
  job, pass it to attach to an existing one.

### Endpoint shapes (proposed; backend owns the routes)

| Endpoint | Method | Purpose |
|---|---|---|
| `POST /api/v1/avatar/render` | POST | Enqueue a real avatar render. Body: `AvatarVideoRenderRequestSchema`. Returns `AvatarVideoRenderResponseSchema` (`status: 'queued'`, `output_r2_key: null`). |
| `GET /api/v1/avatar/render/:jobId` | GET | Job + scenes + `scene_r2_keys[]`; `output_r2_key` is set only after the ADR-05 compose stage. |
| `GET /api/v1/avatar/engines` | GET | Which engines the worker fleet actually has loaded (CUDA weights present?). A client must not offer an engine the fleet cannot run. Response: `{ engines: [{ engine, available, vram_required_mb, max_resolution }] }`. |

### Worker contract (v2, extends ADR-05/ADR-08)

- The worker MUST load the real lip-sync model when CUDA weights are
  present and **FAIL the scene** (with `last_error` naming the missing
  weights) when they are absent. Rendering a colour card is a contract
  violation, not a fallback.
- Input: the avatar image / twin training frames are downloaded from R2
  (streamed, ADR-08) — the worker never renders without the source media.
- Output: per-scene video at the requested resolution (a "4K" job must not
  upload a 640×360 file, as today); checkpoint only after R2 confirms the
  bytes; compose produces the single output (ADR-05).
- Honest labelling: `simulated` is `false` in every real response. There is
  no `true` value for this field in a shipped response — a placeholder is a
  501.

### Blocked on

- GPU worker with CUDA + model weights (MuseTalk 1.5 / LatentSync /
  LivePortrait) or a HeyGen key for the relay path.
- The ADR-05 worker poll loop, lease heartbeat, and compose stage.
- Real TTS audio (P2-1 consumes P0 TTS stitching; a truncated first-chunk
  audio track lip-synced perfectly is still a broken video).

## P2-2 — End-to-end video translate

**Goal:** source video in → dubbed video out, one language pair, one
speaker, proofread-first. The current endpoint returns one hardcoded
segment (`"[es] Bienvenidos a NexaSpeech Video Translate v4."`,
`restretch_ratio: 1.04`) and the worker renders an audio-only WAV for a
video job.

### Contract

- `VideoTranslateJobSchema` + `TranslateStageSchema` /
  `TranslateStageStatusSchema` (`phase2Contracts.ts`).
- Five stages, in order, each independently observable and retryable:
  `stt` → `translate` → `tts` → `lipsync` → `compose`. A job's `stages`
  array always has length 5; a stage is `pending` / `running` /
  `completed` / `failed` / `skipped`.
- Segments carry `source_text`, `translated_text`, `start_ms`, `end_ms`,
  and an `approved` flag. **Proofread-first is the default**
  (`proofread_first: true`): translation spends no quota until the user
  approves the segments (the HeyGen proofread-first flow, Oct 2026).
- The v1 hardcoded segment is deleted, not extended.

### Endpoint shapes (proposed; backend owns the routes)

| Endpoint | Method | Purpose |
|---|---|---|
| `POST /api/v1/video_translate/jobs` | POST | Create a translate job from a `staged` source asset (`source_asset_id`, `source_language`, `target_language`, `preserve_voice`, `proofread_first`). Runs STT, returns segments for proofreading. Quota hold is placed only for the STT stage at this point. |
| `GET /api/v1/video_translate/jobs/:id` | GET | Full `VideoTranslateJobSchema`: stages + segments + approvals. |
| `POST /api/v1/video_translate/jobs/:id/proofread` | POST | Overwrite `segments` verbatim (owner-checked) and set `approved` per segment. Replaces the v1 `/video_translate/:id/proofread` semantics: approval is per segment, not whole-project. |
| `POST /api/v1/video_translate/jobs/:id/generate` | POST | Enqueue the dub: TTS in the (cloned) voice → lip-sync → compose. Requires all segments approved (or `proofread_first: false` at creation). Returns the render job id. |
| `GET /api/v1/video_translate/jobs/:id/output` | GET | Signed GET URL for the composed dubbed video (ADR-08, 5-min expiry). 404 until `compose` completes. |

### Pipeline mapping (which real component does each stage)

| Stage | OSS path (sovereign) | Keyed path (quality) |
|---|---|---|
| `stt` | Faster-Whisper Large-v3-Turbo in the GPU worker | ElevenLabs Scribe v3 |
| `translate` | OSS LLM (OpenAI-compatible local model) | OpenAI-compatible LLM provider |
| `tts` | Kokoro-82M / Fish-Speech zero-shot in the worker | ElevenLabs TTS v4 (cloned voice) |
| `lipsync` | MuseTalk / LatentSync (P2-1) | HeyGen Video Translate API v4 |
| `compose` | Worker ffmpeg compositor (ADR-05 compose stage) | Same (compose is provider-agnostic) |

### Blocked on

- Real STT (P0 gap #6 in the competitor review) — without it, Translate,
  Scribe, consent verification, and dubbing are all blocked.
- Real TTS stitching (P0) and real avatar lip-sync (P2-1).
- Consent: dubbing a speaker's voice in another language requires the
  same consent ownership checks as cloning (ADR-07 consent v2) — the
  source speaker must be the requester or a consented twin.

## P2-3 — Agent runtime

**Goal:** an agent workflow that actually runs — a live session in a
LiveKit room (or HTTP fallback) doing STT → LLM → TTS with tool calls,
RAG lookup, and turn-taking. Today `POST /agents/workflows` stores a graph
and `POST /agents/:id/evaluate` returns hardcoded `passed: true`,
`latency_ms: 142`.

### Contract

- The graph (`AgentWorkflowRequestSchema` — nodes + edges + tools +
  channels) is the **config**. These schemas are the **runtime**:
  `AgentSessionStartRequestSchema`, `AgentSessionSchema`,
  `AgentRuntimeTurnSchema`, `AgentEvalResultSchema`
  (`phase2Contracts.ts`).
- Eval is scored against `AgentEvalScenarioSchema`
  (`expected_must_contain` / `forbidden_phrases`) — `passed` is computed
  from hits/misses, never hardcoded. `AgentEvalResultSchema` requires the
  scoring fields; a result without them fails validation.
- Channels stay exactly `web` / `widget` / `livekit` / `sip_uri` /
  `whatsapp_cloud` — **no Twilio** (locked decision). `sip_uri` and
  `whatsapp_cloud` need a real SIP provider (via LiveKit) and a Meta WABA
  app respectively; until then those channels are 501 at session start,
  not stored strings that pretend to work.

### Endpoint shapes (proposed; backend owns the routes)

| Endpoint | Method | Purpose |
|---|---|---|
| `POST /api/v1/agents/sessions` | POST | Start a runtime session for a workflow. Body: `AgentSessionStartRequestSchema`. Returns `AgentSessionSchema` (`livekit_token` for `livekit`/`web` channels; `room_name`). |
| `GET /api/v1/agents/sessions/:id` | GET | Session status + turn count + current turn. |
| `GET /api/v1/agents/sessions/:id/turns` | GET | `AgentRuntimeTurnSchema[]` in order — the transcript with tool calls and latencies. Never typed-in text presented as transcribed audio: a user turn's `text` is the STT transcript and its `audio_asset_id` is set. |
| `POST /api/v1/agents/sessions/:id/end` | POST | End the session; returns the final turn list + usage (metered through ADR-06 `metering.charge`). |
| `POST /api/v1/agents/:id/evaluate` | POST | **Replaces** the hardcoded eval. Runs each scenario in `evaluation_suite` through the runtime (or a headless turn loop) and returns `AgentEvalResultSchema[]` with real scoring. |

### Runtime design (do not hand-roll turn-taking)

- Use the **LiveKit Agents framework** (Python) as the runtime and keep
  NexaSpeech's graph as the config layer. STT → LLM → TTS loop, tool calls
  (webhook / MCP / RAG tools from `AgentToolSchema`), and turn-taking come
  from the framework.
- LLM: OpenAI-compatible provider (or OSS LLM for sovereign mode).
  TTS: ElevenLabs v4 Turbo (~100 ms) or the OSS worker voice.
  STT: Faster-Whisper or Scribe v3 Live.
- Metering: every session minute and every LLM/TTS call goes through
  ADR-06 `metering.charge` — agent sessions are the most expensive
  unmetered surface after sync TTS (F11 family).
- The embed `<script>` tag returned by `/agents/workflows` must point at a
  script file that exists and opens a real session via
  `POST /api/v1/agents/sessions` — today the file does not exist.

### Blocked on

- LiveKit credentials + `POST /api/v1/live-avatar/token` (CONTRACT.md
  §3.2) — the token endpoint is the shared primitive for P2-1's engines
  list and P2-3's sessions.
- A real STT and a real LLM provider (or OSS equivalents on the GPU
  worker).
- ADR-06 metering for sessions; ADR-07 SSE/session auth for the live
  transcript feed.
