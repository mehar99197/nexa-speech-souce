# NexaSpeech & NexaSpeech Studio — Approved Master Execution Plan

## Phase & Milestone Roadmap

1. **Milestone 1.1 — Governance, Shared Contracts & Headless Control Foundation**
   - `.claude/` contracts (`CLAUDE.md`, `CONTRACT.md`, `PLAN.md`, `STRUCTURE.md`)
   - `packages/shared-contract`: Polymorphic `VoiceSettings` (`v2`, `flash_v2_5`, `v4`, `oss_zeroshot`), `TextDraftV4Schema` (forbidding `blob:` URLs, `<48 KiB` unload payload check), `AgentWorkflowRequestSchema` (`nodes` + `edges`, no Twilio), `RenderJobSchema` (+ `RenderJobSceneSchema`, `RenderJobLeaseSchema`, `RenderJobCreateRequestSchema`, `UsageLedgerEntrySchema`), and `LicenseClaimsSchema` (alias of `LicenseTokenClaimsSchema`, 15-minute Ed25519 JWT).
   - `services/control-api`: Hostinger-safe Node.js + MariaDB 11.8 (`pool <= 8`, `UV_THREADPOOL_SIZE=2`, `READ COMMITTED`) + embedded relational `node:sqlite` driver for zero-daemon local/CI verification; Ed25519 license minting; RFC 8628 `/activate` pairing; AES-256-GCM `/root/ai-providers` router; transactional `render_jobs` lease queue (`FOR UPDATE SKIP LOCKED`); double-entry `ai_usage_ledger` holds/settlements/refunds; SSE (`X-Accel-Buffering: no`) + HTTP poll fallback.

2. **Milestone 1.2 — Phase 1 Priority 1 (HeyGen v4 Parity & Advances)**
   - `apps/desktop-tauri`: Tauri v2 Rust core (`nexaspeech`), `ed25519-dalek` offline license guard, local AI DSP/ONNX engine (`Kokoro-82M` phoneme timing, `Silero VAD`, single-stem iSTFT vocal subtraction), and `ffmpeg` 4K overlay + ACX audio compositor.
   - `packages/hyperframes-engine`: 60fps kinetic caption & motion-overlay player (`75+` caption styles, `63+` lower-thirds, deterministic `seekToFrame`).
   - `apps/studio`: Multi-scene `StudioV4Editor` (`text_draft` word-timestamp alignment, 10 avatar engines, `720p`–`4K`, `<48 KiB` `keepalive` autosave, `Idempotency-Key`), `DigitalTwinStudio` (mandatory AI Consent Video gate -> `422 CONSENT_REQUIRED` until approved), `VideoTranslateV4` (`5 GiB` R2 multipart, stem preservation, lip-timing warp, OCR text translation, Proofread diff editor), `VideoAgentV2` (storyboard + per-scene `edit_plan`), `LiveAvatarRoom` + embeddable widget.

3. **Milestone 1.3 — Phase 1 Priority 2 (ElevenLabs Parity & Advances)**
   - Schema-driven `ExpressiveTtsPanel` & `DialogueEditor` (polymorphic sliders, inline acting tags `[whispers]`, `[laughs]`, prosody prompts, `100,000`-char request stitching, DSP `audio_effects`, IPA dictionaries, instant language ID).
   - `VoiceLab` (Instant & Pro Cloning, Voice Design, stateful Voice Remixing, STS Voice Changer).
   - `LongFormAudiobookStudio` (`auto_assign_voices` + ACX loudness mastering).
   - `ScribeWorkspace` (diarized STT, `keyterms`, PII/PHI transcript & audio redaction).
   - `MusicAndSfxStudio` (`composition_plan` + C2PA provenance badge).
   - `NodeFlowsCanvas` (multimodal DAG + batch runner) & `AgentGraphBuilder` (`nodes` + `edges`, subagents, RAG, MCP/webhook tools, evaluation suites, Web/Widget/LiveKit/SIP/WhatsApp — zero Twilio).

4. **Milestone 1.4 — Phase 1 Priority 3 (Speechma Device AI) & Open-Source Docker GPU Worker**
   - `deviceAiRuntime.ts` (Run #1 instant cloud + `requestIdleCallback` `CacheStorage` prefetch, `600s` OOM cap, `4,000 ms` benchmark fallback, 25%-compute single-stem iSTFT vocal subtraction, `clone-|ai-|nv-|my-` cache bypass) & `PrivacyVault.ts` (`IndexedDB`, WAV/MP3/ZIP export, Resume/Refund banner).
   - `workers/gpu-media-worker`: Outbound HMAC-SHA256 Docker Python/PyTorch worker with `avatar_pipeline.py`, `tts_vc_pipeline.py`, `translate_stt_pipeline.py`, and `audio_music_pipeline.py`.

5. **Milestone 2.1–2.3 — Phase 2 Sovereign `/admin` & `/root` Web Dashboard + Public `NexaSpeech` Website**
   - `apps/admin-dashboard`: `/root` (`AiProvidersMesh`, `AiUsageAndQuotas`, `SecurityAndAdmins`) + `/admin` (`ConsentModerationQueue`, `RenderQueueMonitor`, `ReleasesManager`, `UsersAndEntitlements`, `CatalogAndVoices`, `PromoAdsAndPopups`, `RemoteSkills`, `AuditTrail`).
   - `apps/public-web`: CDN-ready `LandingPage` with Zero-Signup Interactive Playground (Expressive TTS, WebGPU Stem Isolator, Sample Lip-Sync), `ProductShowcases`, `AuthAndOnboarding` (1-click skippable onboarding), `ActivateDevicePage` (`/activate`), `UserWorkspacePortal` (`nxs_live_*` keys + MCP quickstart), and `deploy/` Hostinger CloudLinux scripts.

6. **Milestone 3.1 — Stage 3 Commercial Billing & Subscription Plans (Post-Verification)**
   - Commercial plan tiers (`Free`, `Creator`, `Pro`, `Team`, `Enterprise`), per-modality `ui_price`/`api_price` credit multipliers, Stripe Checkout/Portal/Webhook deduplication (`stripe_webhook_events`), PAYG top-ups, and clean `disabled` fallback when `STRIPE_SECRET_KEY` is blank.

## Full architecture & implementation plan

The complete Antigravity plan (reverse-engineering baseline, ADRs, data model, milestones, verification) is in [docs/architecture/implementation_plan.md](../docs/architecture/implementation_plan.md).
