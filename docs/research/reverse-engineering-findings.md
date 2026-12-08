# Reverse-Engineering Findings: HeyGen, ElevenLabs, Speechma

Research report behind [the implementation plan](../architecture/implementation_plan.md).
Collected 2026-12-08 from the owner's logged-in Chrome sessions (Playwright MCP extension), REA v6.8.0 static analysis of the shipped JS bundles, ElevenLabs' public OpenAPI spec, and HeyGen's public developer docs.

> [!NOTE]
> **Provenance.** This was produced by an automated investigation pass (DeepInvestigator) and saved here verbatim in substance. The workspace baseline and the sibling-repo claims (multi-product backend, `AiProvider` vault, Hostinger limits) were spot-checked against `nexadownloadmanager-skills`. The bundle-level and wire-level claims (chunk names, byte sizes, endpoint shapes, evidence IDs) were **not** independently re-verified and should be re-checked against the live sites before being treated as a contract. The raw HAR captures were deleted after the run, so those figures cannot be re-hashed.

## 1. Summary

1. **Workspace baseline.** `nexaspeechsouce` was an empty greenfield directory when this started.
2. **An earlier pass was corrected.** An earlier pass captured valid baseline `GET` traffic for all three sites. This pass found 10 material errors in it (section 2).
3. **POST wire contracts are now closed.** HeyGen's Studio v4 and Translate v4 request shapes come from its v4 chunks plus `developers.heygen.com/llms.txt`. ElevenLabs' come from its OpenAPI 3.1.0 spec.

## 2. Corrections to the earlier pass

| # | Earlier claim | What the evidence shows | Consequence for the design |
|---|---|---|---|
| 1 | The local Nexa backend only handles users, subscriptions, releases, ads and admins, and AI routing must be built from scratch. Cited the Oct 18 `nexadownloadmanager`. | The active Dec 4 `nexadownloadmanager-skills/ndm-website` already ships: multi-product support (`['ndm','assistant']`), `/root/ai-providers`, AES-256-GCM key storage via HKDF-SHA256 (`secretBox.js`), CLI subscription bridges on `:20129`-`:20131`, pre-first-byte SSE failover, atomic quota take/give-back, remote skills, and RFC 8628 device auth. | Reuse and extend that codebase instead of rebuilding it. Upgrade `AiProvider` and usage tracking from LLM tokens to multimodal adapters. |
| 2 | Proposed MySQL/PostgreSQL, local Redis + BullMQ, incoming WebSockets, and 5 GB gateway uploads. | The owner's production is Hostinger CloudLinux: no root, no systemd, no Docker, no local Redis, no incoming WebSockets, about 100 OS threads across apps, MariaDB 11.8 with a 75-connection cap, LiteSpeed to `api-proxy.php` to a Unix/loopback socket. | Control plane on MariaDB 11.8 (pool of 10 or fewer, `UV_THREADPOOL_SIZE=2`, `utf8mb4_unicode_ci`, `READ COMMITTED`), a MariaDB lease queue instead of Redis/BullMQ, SSE plus polling instead of WebSockets, presigned direct-to-R2/S3 multipart uploads, and an external GPU/LiveKit data plane. |
| 3 | `editor-B4LQDF14.js` is HeyGen's video editor and `/v1/pacific/draft/*` is Studio v4. | `editor-B4LQDF14.js` (1,375 B) is a feedback-modal adapter. `/v1/pacific/draft/*` is the legacy v3 API. Studio v4 uses `POST /v1/text_draft.{create,save,generate}` (`retries: 0`) in `draft_v4-CD--YzZ6.js`, `draft-DeetvR21.js`, `draft-HI9vZQ1g.js` and `convert_v4_draft_to_canvas_data-B7B1iA3k.js`. | Studio v4 schema and the tab-close autosave rule (`keepalive: true`, 48 KiB cap) are now known. |
| 4 | HeyGen has no inline-tag expressive TTS, and avatars render at 4K. | `HeyGen Voice 1` (`POST /v3/models/audio/tts`, WebSocket input streaming) supports inline acting tags (`[excited]`, `[whispers]`, `[laughs]`), IPA pronunciation, prosody prompts and incremental `word_timestamps`. Max resolution enum is `_720p`, `_1080p`, `_2k`, with `_2k` only on `avatar_vi`, and a 180 s clip cap on non-exempt Avatar IV renders. | Nexa's advantage is unifying inline-tag TTS with word-aligned multi-track timelines, and exporting true 4K above HeyGen's 2K cap. |
| 5 | Conflated the workspace co-pilot "Orby" with realtime streaming avatars, and assumed HeyGen is pure web SaaS. | `<hyperframes-player sandbox-origin="opaque">` renders 60 fps HTML/CSS/SVG overlays without GPU re-renders. Live Avatar was spun out to `liveavatar.com`. `developers.heygen.com/llms.txt` lists 5 v3 foundation models (Avatar 6, Video 1, Voice 1, Image 1, Decision 1). `/app-handoff/callback` implements browser handoff for CLI, MCP and desktop auth. | Add a sandboxed HTML/SVG motion layer, an `/app-handoff/callback` flow, and decoupled LiveKit WebRTC avatar streaming. |
| 6 | Treated Video Translate as v2. | v4 uses `POST /v4/video_translate/create`, `/proofread/{save,copy,restore_version,restretch_sentence}` and `/generate_video`. It adds `on_page_text_translation` (OCR text replacement), `enable_video_stretching`, `disable_music_track`, `enable_speech_enhancement` and `brand_voice_id`. | Include stem-preserved music, sentence duration warping and visual text translation. |
| 7 | ElevenLabs TTS has 5 uniform sliders across models, and the POST schema was an open gap. | The live OpenAPI 3.1.0 spec (3,083,844 B, 438 paths) defines model-specific `VoiceSettings` with `additionalProperties: false`: v2 has 5 fields, Flash v2.5 has `stability`, `similarity_boost`, `speed`, and v3/v4 have `stability` only. It also defines request stitching (`previous_request_ids`, `next_request_ids`, `previous_text`, `next_text`), `POST /v1/text-to-dialogue`, `POST /v1/voice-changer/{voice_id}` and `audio_effects`. | Drive voice controls from per-model JSON parameter schemas, and implement chunk stitching for long-form synthesis. |
| 8 | Listed only `music_v2`, prompt-only Voice Design, basic Studio/Scribe, and Twilio/SIP-only Agents. | The spec also has `music_v2_5` (`composition_plan`, `store_for_inpainting`, `sign_with_c2pa`), `/v1/text-to-voice/design` (`reference_audio_base64`), `/v1/text-to-voice/{voice_id}/remix` (`remixing_session_id`), Studio `auto_assign_voices`, speech-to-text `keyterms` and `entity_redaction`, and `/v1/convai/agents/create` with `AgentWorkflowRequestModel` (`nodes` and `edges`), subagents, Agent Avatars and WhatsApp/Exotel/outbound campaigns. | Add C2PA signing, Voice Remixing, automatic multi-character casting, PII/PHI redaction and graph-based agents. |
| 9 | Speechma TTS prefix routing and caching live in `site-core.js`, and `voices-v2.js` is a voice catalog. | `site-core.js` only calls `/com.api/beacon.php`, `/api/v1/free` and `/com.api/newsletter.php`. Prefix routing (`clone-`, `ai-`, `nv-`, `my-` go to `/com.api/studio-tts.php` with `cacheKey = null`, bypassing `PremiumUI._clipCache`) is in `tools.js`. `voices-v2.js` (7,574 B) is a feature-flagged UI script for speaking styles and `[laugh]`/`[sigh]` tags. | Cache only deterministic standard/HD voices. Bypass the cache for cloned and ephemeral voices. |
| 10 | `device-ai.js` is 398 lines and `speechmapro.com` was not inspected. | `device-ai.js` is 578 lines (`wrap(net)` at 521-552). It has four guards the earlier pass missed: idle-time prefetch after first use, a `MAX_SECONDS = 600` cap, a 25%-compute single-stem iSTFT (`vocals = source 3`, `music = mix - vocals`), and a server fallback for remote URLs. SpeechmaPRO reuses `tools.js` over CDN-cached HTML hydrated via `/com.api/pro-me.php`. | Never block first use on a model download. Serve run #1 from the cloud while idle-prefetching ONNX weights into `CacheStorage`. |

## 3. Evidence ledger

| Target | Scope | Method | Evidence |
|---|---|---|---|
| HeyGen v4 Studio and Translate | 19 ESM chunks (218,032 B, 56,459 AST nodes): `draft_v4`, `draft`, `convert_v4_draft_to_canvas_data`, `video-translate`, `hyperframes_live_preview`, `avatar_engine`, `avatar_i_v_utils`, `tts_streaming`, `video_tts_delivery_presets`, `show_live_avatar_redirect_modal`, `editor` | `rea@6.8.0 analyze-javascript-application` | Parent `ev_80b8fb54af556a6fd66cb02c309e8332bb99367895b447d0548719eb14a153c1`; root SHA-256 `e2521b6f0263810f52762cd0d8d4d89e6a9337510e8215b1a54929801126dda6` |
| HeyGen WASM, v3 spec, live Chrome | `fastText.common-DhPKb6CL.wasm` (432,293 B), `lid.176-DatQ9Job.bin` (938,013 B), `developers.heygen.com/llms.txt` (67,344 B), live `/v1/video_agent/free_quota` | SHA-256 plus Playwright MCP | WASM SHA-256 `eaaba4481d3bc9763a82de0600da4b17c527ad9e247456986c805ae9ba40eb41` |
| ElevenLabs OpenAPI 3.1.0 | `api.elevenlabs.io/openapi.json` (3,083,844 B, 438 paths) and `elevenlabs.io/app` (95,560 B HTML) | Live schema read | All endpoints and component schemas |
| Speechma and SpeechmaPRO | 9 artifacts (763,684 B, 94,326 AST nodes): `device-ai.js`, `tools.js`, `site-core.js`, `voices-v2.js`, `recorder.js`, `limit-offer.js`, `pro.js`, `pwa.js`, `speechmapro.html`, plus live `pro-me.php` and catalogs | `rea@6.8.0 analyze-javascript-application` plus Playwright MCP | Parent `ev_30cd5858bdbb2248ba2cde3d601844f923447de1588b135aa11500e7cd9e043e`; root SHA-256 `b1cf11d31ed39414ae28f5a72a4634479e011f9ac55943a5565aaca15d8fb7d8` |
| Earlier HAR captures | HeyGen (507 and 185 records), ElevenLabs (171 and 342), Speechma (40) | `inspect-web-network-capture` | Evidence IDs recorded by the run; the raw HARs were deleted, so these are reasoned, not re-verified |

## 4. Platform deep dives

### 4.1 HeyGen (priority 1): `app.heygen.com`, `developers.heygen.com`, `liveavatar.com`

- **Shell.** Vite React SPA (`main.app-DFEPyZCL.js`, 1.31 MB, 1,748 chunks), Tailwind, Zod, AWS AppSync (`/v1/appsync/token`), PostHog flags, in-browser `fastText.wasm` + `lid.176.bin` language ID (under 1.4 MB), and `/app-handoff/callback` for CLI, MCP and desktop auth.
- **Five v3 foundation models.**
  - Avatar 6: `POST /v3/models/avatars`, with a 422 `realistic_human_reference_not_allowed` consent check on human reference video.
  - Video 1: `POST /v3/models/videos`, 5-30 s generative B-roll.
  - Voice 1: `POST /v3/models/audio/tts`, plus `/tts/stream`, WebSocket input streaming, inline acting tags and IPA.
  - Image 1: `POST /v3/models/images`, 1-5 identity images and a 16K-char prompt.
  - Decision 1: `POST /v3/models/decisions`, multimodal moderation and scoring.
- **Ten Studio avatar engines.** `avatar_vi` (Avatar 6, the only `_2k` engine), `cross_ref`, `video_ref`, `avatar_iv_turbo`, `avatar_iv_quality`, `expressive_avatar`, `avatar_iii` (720p free, 1080p paid), `avatar_artifact`, `legacy_talking_photo`, `third_party` (Seedance 2, Veo).
- **Studio v4 `text_draft`.** Shape: `{ id, title, has_faceswap, video_output: { resolution }, metadata: [{ element_id, type, url, word_timestamps }], text_draft: { structure, visual: { layout, elements }, script: { timeline, elements, brand_kit_id, brand_voice_id }, alignments: { [sceneId]: { alignment_info: { start: { script_id }, end: { script_id } } } }, background_audio, captions } }`.
  - Endpoints: `POST /v1/text_draft.{create,save}` (unload save via `keepalive: true`, capped at 48 KiB, strips `blob:` URLs), `/v1/text_draft.scene_avatar_preview`, `POST /v1/text_draft.generate` (`retries: 0`).
  - Hyperframes: `<hyperframes-player sandbox-origin="opaque" data-transparent>` with 75 animated caption styles and 63 lower-thirds.
- **Video Translate v4.** `POST /v4/video_translate/create` (230 locales, 5 GiB staged upload, stretching, on-page text translation, music-track control, speech enhancement, brand voice, vocabulary), then `/proofread/{save,copy,restore_version,restretch_sentence}`, then `/generate_video`.
- **Digital Twin, Video Agent, LiveAvatar.** Digital Twin takes 15-600 s of video plus a mandatory consent video (`POST /v3/avatars/{group_id}/consent`). Look packs use `POST /v3/avatars/looks`. Video Agent v2 uses `POST /v3/video-agents` with per-scene `edit_plan`. Orby is the workspace co-pilot (`/v2/atlas/profile`). Realtime conversational avatars live at `liveavatar.com` (LiveKit/Daily).
- **Monetization.** Six tiers (free, creator, pro, team, business_plus, enterprise), 15 feature credit pools, WorkOS SAML SSO, audit logs.

### 4.2 ElevenLabs (priority 2): `elevenlabs.io/app`, `api.elevenlabs.io/openapi.json`

- **Shell.** Next.js App Router with Turbopack and MobX, Firebase Auth plus Firestore listen channels for job push, 438 OpenAPI paths across ElevenCreative and ElevenAgents.
- **Voice models.**
  - `eleven_v4` and `eleven_v4_turbo`: 94 languages, 100,000 chars per request, inline tags such as `[whispers]`, `[eerie]`, `[laughs]`.
  - `eleven_v3` and `v3_conversational`: 74 languages, 5K chars.
  - `eleven_flash_v2_5` (about 75 ms) and `turbo_v2_5`: 32 languages, 40K chars.
  - `eleven_multilingual_v2`: 29 languages, 10K chars.
- **TTS request.** `POST /v1/text-to-speech/{voice_id}` takes `{ text, model_id, language_code, voice_settings, pronunciation_dictionary_locators, seed, previous_text, next_text, previous_request_ids, next_request_ids, use_pvc_as_ivc, apply_text_normalization, apply_language_text_normalization, audio_effects }`.
- **Capabilities.**
  - Dialogue and effects: multi-voice dialogue (`/v1/text-to-dialogue`), and DSP `audio_effects` (`filter_presets`, `environments`, `background_noises`).
  - Voice lab: Voice Changer, IVC (`/v1/voices/add`), PVC (`/v1/voices/pvc`), Voice Design, and Voice Remixing.
  - Studio, dubbing and transcription: `POST /v1/studio/projects` (EPUB/PDF/URL import, `auto_assign_voices`, `acx_volume_normalization`), 19 `/v1/dubbing/resource/...` routes, and Scribe v2 speech-to-text (diarization, `keyterms`, PII/PHI redaction, 99+ languages).
  - Music and audio: `POST /v1/music` (`composition_plan`, `lyrics_text`, `sign_with_c2pa`), `/v1/sound-generation`, `/v1/audio-isolation/stream`.
  - Multimodal hub: 93 aggregated models (Veo 3.1, Seedance, OmniHuman, Flux Kontext), `/v1/content/model-health` circuit breakers, and visual node "Flows".
  - Agents: ElevenAgents (`/v1/convai/*`) with graph workflows, subagents, MCP/webhook tools, RAG, evaluation suites, Agent Avatars, and Web, SIP, WhatsApp and Exotel channels.
- **Metering.** Separate `ui_price` and `api_price` across 11 metered dimensions, plus pay-as-you-go auto top-up with spend caps.

### 4.3 Speechma and SpeechmaPRO (priority 3)

- **Funnel.** Free `speechma.com` has about 2,336 voices (about 1,050 standard, 304 HD, 982 Studio), 2,000 chars per request, CAPTCHA and ads. It converts users to `speechmapro.com` (10,000 chars per request, 50M chars per month, 3 concurrent, no ads, PWA) and a $9/mo `/api/v1/tts`. Pro pages are CDN-cached HTML hydrated from `/com.api/pro-me.php`.
- **Patterns worth absorbing.**
  1. Non-blocking on-device WebGPU: `onnxruntime-web` HTDemucs (`sep-v1.bin`, about 170 MB) on capable desktop GPUs (at least 8 GB RAM, 4 cores, 256 MB max buffer). Run #1 always uses the server while idle-time prefetch fills `CacheStorage`. A 600 s cap applies, and a first segment over 4000 ms marks the device slow for 30 days.
  2. Deterministic vs ephemeral voice routing: cache standard/HD voices by `voice|pitch|rate|text|style`, never cache `clone-`/`ai-`/`nv-`/`my-` voices, which use short-lived `media-relay.php` `ref` tokens.
  3. Client IndexedDB vault (`SpeechmaVault`): free history and samples stored locally, with `lamejs` MP3 and `jszip` export.
  4. Resumable dialogue (`dialogue-pass.php`): on mid-dialogue failure, `{ action: "refund", dialogue, made }` returns credits and `can_resume: true`; `{ action: "resume" }` continues.

## 5. Open items

1. The raw HAR files from the earlier pass were deleted, so they can't be re-hashed. Live re-checks of the authenticated Chrome sessions, fresh REA bundles and the OpenAPI spec cover the same ground.
2. `liveavatar.com`'s standalone SDK schema is not captured. Scrape `docs.liveavatar.com` before building the LiveAvatar milestone if wire compatibility matters.
3. Run a 15-minute SSE heartbeat probe through LiteSpeed and `api-proxy.php`, and check R2 multipart `PUT` and `ETag` CORS on the target domain, before depending on them (`deploy/smoke-probe.sh` is meant for this).
