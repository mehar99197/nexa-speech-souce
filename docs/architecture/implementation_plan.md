# NexaSpeech & NexaSpeech Studio — Master Architecture & Implementation Plan

## Goal Description

Design and build **NexaSpeech** (`nexaspeechsouce`), a sovereign multimodal AI Avatar, Video, Voice, Dubbing, and Conversational Agent platform engineered across **two core phases** (plus a deferred post-verification billing stage):

1. **Phase 1 — `NexaSpeech Studio` ("Its Software")**: A shared React/TypeScript Studio application delivered both as a native **Tauri v2 Desktop App** (package slug `nexaspeech`, Rust-compiled Ed25519 license verification, bundled `ort` ONNX Runtime & `ffmpeg` 4K sidecars, RFC 8628 `/activate` device pairing) and an installable **Web/PWA Studio (`/app`)**—remotely governed in real time by your Web Dashboard. Feature priority strictly follows:
   - **1st Priority — HeyGen Parity & Advances (`app.heygen.com`, `developers.heygen.com`, `liveavatar.com`)**: Multi-scene Studio v4 (`text_draft` word-timestamp script-to-scene alignment, 10 avatar engine modes, `720p`–`4K` compositing, `<nexa-hyperframes>` 60fps HTML/SVG kinetic captions & lower-thirds, Brand Kits), Digital Twin & Photo Avatar Studio (with mandatory AI Consent Video verification), Video Translate v4 (`5 GiB` staged upload, stem-preserved background music, lip-timing duration warp, visual OCR on-page text replacement, Proofread diff editor), Autonomous Video Agent v2 (Prompt/PPT/PDF-to-storyboard + per-scene `edit_plan`), and LiveKit WebRTC Streaming Avatars.
   - **2nd Priority — ElevenLabs Parity & Advances (`elevenlabs.io/app`, OpenAPI 3.1.0)**: Schema-driven Expressive TTS (inline acting tags `[whispers]`, `[laughs]`, `[excited]`, natural-language prosody prompts, request stitching up to `100,000` chars, polymorphic per-model `VoiceSettings`, DSP `audio_effects`, IPA dictionaries), Multi-Voice Dialogue, Voice Lab (Instant & Pro Voice Cloning, Voice Changer STS, audio-guided Voice Design, stateful Voice Remixing), Long-Form Audiobook/Podcast Studio (`auto_assign_voices` + ACX loudness mastering), Scribe STT (`keyterms`, speaker diarization, PII/PHI `entity_redaction`), Music (`composition_plan` + C2PA provenance signing) & SFX, Visual Node `Flows`, and Directed-Graph Conversational `Agents` (`nodes` + `edges`, subagents, RAG, MCP/webhook tools, evaluation suites, Web/Widget/SIP/WhatsApp channels — **excluding Twilio**).
   - **3rd Priority — Speechma & SpeechmaPRO Patterns (`speechma.com`, `speechmapro.com`)**: Non-blocking On-Device AI (Run #1 served instantly via cloud while `requestIdleCallback` prefetches ONNX weights into `CacheStorage`; `600s` OOM guard; `4,000 ms` benchmark auto-fallback; 25%-compute single-stem iSTFT vocal subtraction; local `Kokoro-82M` draft TTS; `<1.4 MB` `fastText.wasm` language ID), client `IndexedDB` Privacy Vault (`lamejs` MP3 + `jszip` bulk ZIP + ephemeral `ref` clone relay), and partial-job checkpointing with instant quota/credit rollback & resume.
2. **Phase 2 — Sovereign `/admin` & `/root` Control Web Dashboard + Public `NexaSpeech` Website**: A standalone, Hostinger CloudLinux-safe (`Node.js + MariaDB 11.8 + SSE + Cloudflare R2/S3`) and VPS-ready control plane adapted from your proven [ndm-website](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website) security architecture, featuring `/root/ai-providers` (AES-256-GCM key vault + CLI subscription bridges `:20129–:20131` + self-hosted Docker GPU workers), `/admin` moderation/releases/ads/users/audit controls, a CDN-cached Public Website with an embedded **Zero-Signup Interactive Playground**, `/activate` device pairing, User Portal, and `/v1/*` Developer API (`nxs_live_*`) + MCP server.
3. **Stage 3 (Final Post-Verification Stage) — Commercial Billing & Subscription Plans**: Deferred until every Phase 1 and Phase 2 capability is implemented and verified end-to-end.

### Empirical Reverse-Engineering Baseline (`[VERIFIED]`)

| Reference Target | Verified Evidence & Digest | Extracted Wire & Runtime Architecture |
|---|---|---|
| **HeyGen v4 & v3** | REA v6.8.0 `ev_80b8fb54af556a6fd66cb02c309e8332bb99367895b447d0548719eb14a153c1` (`19` chunks, `56,459` AST nodes), `fastText.wasm` SHA-256 `eaaba448...`, `developers.heygen.com/llms.txt` (`67.3 KB`), live Chrome Playwright | `POST /v1/text_draft.{create,save,generate}` (`retries: 0`, `<48 KiB` `keepalive` unload beacon), `<hyperframes-player sandbox-origin="opaque">`, `POST /v4/video_translate/{create,proofread/*,generate_video}`, `POST /v3/avatars/{group_id}/consent`, `/app-handoff/callback`, `liveavatar.com` WebRTC split. |
| **ElevenLabs** | Live OpenAPI 3.1.0 `api.elevenlabs.io/openapi.json` (`3.08 MB`, `438` paths) + live Chrome Playwright (`11` voice + `93` multimodal models) | Polymorphic `*VoiceSettings` (`additionalProperties: false` across v2, Flash v2.5, v3/v4), `previous_request_ids`/`next_request_ids` stitching, `/v1/text-to-dialogue`, `/v1/text-to-voice/{voice_id}/remix`, `/v1/studio/projects` (`auto_assign_voices`), `/v1/music` (`sign_with_c2pa`), `/v1/convai/agents/create` (`AgentWorkflowRequestModel` `nodes`+`edges`). |
| **Speechma & PRO** | REA v6.8.0 `ev_30cd5858bdbb2248ba2cde3d601844f923447de1588b135aa11500e7cd9e043e` (`9` artifacts, `94,326` AST nodes: `device-ai.js` `578` L, `tools.js`, `pro.js`, `voices-v2.js`) + live Chrome `pro-me.php` | `device-ai.js` `wrap(net)` (`L521-552`) post-first-use idle prefetch + `source 3` vocal-only iSTFT subtraction; `tools.js` `clone-\|ai-\|nv-\|my-` cache bypass (`cacheKey = null`); `dialogue-pass.php` `{ action: "refund" \| "resume" }`; `pro-me.php` static HTML hydration. |
| **Existing Nexa Baseline** | [products.js](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/backend/src/config/products.js), [AiProvider.js](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/backend/src/models/AiProvider.js), [deploy/README.md](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/ndm-website/deploy/README.md) | Proven dual-realm `/admin` + `/root` JWT separation, `secretBox.js` AES-256-GCM HKDF vault, `subscriptionBridge.js` (`:20129–:20131`), `DeviceAuth.js` RFC 8628 pairing, Ed25519 offline license tokens, Hostinger CloudLinux `api-proxy.php` deploy pipeline. |

### Locked `/grill-me` Design Decisions

| # | Decision Branch | Confirmed Choice |
|---|---|---|
| 1 | **Phase 1 Form Factor** | **Hybrid Desktop App + Web/PWA Studio (`/app`)** sharing one React/TypeScript Studio codebase |
| 2 | **Desktop Runtime** | **Tauri v2** (Rust core + Rust Ed25519 license guard + native `ort` ONNX Runtime & `ffmpeg` sidecars; Web/PWA uses browser WebGPU) |
| 3 | **Control Plane & Hosting** | **Standalone platform in `nexaspeechsouce`** (own domain, own `/admin` & `/root`, own MariaDB 11.8), **Hostinger-safe** (`Node.js + MariaDB + SSE + R2/S3`) & VPS-ready |
| 4 | **AI & GPU Execution** | **Sovereign Hybrid Mesh**: ship **BOTH** hot-swappable API/Serverless adapters in `/root/ai-providers` **AND** the self-hosted **Open-Source Docker GPU Worker** + **Local Tauri/WebGPU** engine |
| 5 | **Feature Scope** | **Implement ALL modules** (HeyGen v4 Studio/Translate/Video Agent/LiveAvatar + ElevenLabs Voice Lab/Studio/Scribe/Music/Flows/Graph Agents + Speechma On-Device AI) — **SKIP Twilio** |
| 6 | **Brand & Slug** | **`NexaSpeech`** (website) + **`NexaSpeech Studio`** (app), package slug: **`nexaspeech`**, API keys: **`nxs_live_*`** |
| 7 | **Billing & Plans** | **Deferred to Stage 3 (very last)** — implement commercial plans & Stripe billing only after all core features are verified |
| 8 | **Execution Order** | **Contract & Headless Control API Foundation -> Phase 1 (`NexaSpeech Studio`: P1 HeyGen -> P2 ElevenLabs -> P3 Speechma) -> Phase 2 (`/admin` & `/root` Dashboard + Public Website w/ Zero-Signup Playground) -> Stage 3 (Billing & Plans)** |

---

## User Review Required

> [!IMPORTANT]
> **Hostinger CloudLinux Boundaries Enforced Across All Backend Designs**: `[VERIFIED]` Per [deploy/README.md](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/deploy/README.md), Hostinger shared hosting provides no Docker, no PostgreSQL, no local Redis, no incoming WebSockets, a 75-connection MariaDB 11.8 cap, and a ~100 OS thread limit behind LiteSpeed + `api-proxy.php`. Accordingly, `services/control-api` enforces `UV_THREADPOOL_SIZE=2`, `connectionLimit: 8`, MariaDB `READ COMMITTED` transactional job leasing (`render_jobs`), SSE (`X-Accel-Buffering: no`) + HTTP polling fallback, direct-to-R2/S3 presigned multipart uploads (zero multi-GB buffering through PHP/Node), external LiveKit WebRTC SFU for streaming avatars/agents, and external GPU workers pulling/receiving signed jobs over HTTPS.

Please verify these two scope boundaries confirmed during `/grill-me` before we begin scaffolding [nexaspeechsouce](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce):

1. **Twilio Excluded, All Other Agent Channels Included**: Conversational Voice & Avatar Agents (`Milestone 1.4`) will ship with Web SDK, Embeddable Website Widget, LiveKit WebRTC room transport, WhatsApp Business Cloud webhook adapter, generic SIP trunk URI handoff, MCP tool calling, webhook tools, and RAG knowledge bases, with zero Twilio SDK/PSTN dependencies.
2. **Usage Ledger Active Now, Commercial Billing Plans Last**: Phases 1 and 2 include the atomic `ai_usage_ledger` (tracking per-user, per-provider, and per-modality token/character/second consumption and admin-configurable soft/hard quota caps in `/root/ai-usage` so your upstream keys are protected), while commercial subscription pricing tiers and Stripe Checkout/PAYG flows remain cleanly isolated in **Stage 3 (`Milestone 3.1`)**.

> [!NOTE]
> **Project Instructions Convention**: Following your workspace conventions, project-level architectural contracts and operational documentation for `nexaspeechsouce` will be authored inside `.claude/` (`CLAUDE.md`, `PLAN.md`, `CONTRACT.md`, `STRUCTURE.md`) at Milestone 1.1 kickoff.

---

## Architecture & Engineering Design (`/architect` & `/boost`)

### Five `/boost` Engineering Advances Beyond Reference Platforms

1. **Unified Script-Aligned Avatar + Expressive Voice + 4K Hyperframes Timeline**: Combines HeyGen Studio v4's word-timestamp `text_draft` scene alignment and 60fps `<nexa-hyperframes>` HTML/SVG kinetic overlays with ElevenLabs v4's `100,000`-char request-stitched inline-tag TTS (`[whispers]`, `[laughs]`), natural-language prosody prompts, Multi-Voice Dialogue, and DSP `audio_effects` inside a single multi-track timeline exporting up to **true 4K (`3840x2160`)** (surpassing HeyGen's `_2k` Avatar 6 ceiling).
2. **Dual-Target Zero-Stall Device AI (`ort` Rust + `onnxruntime-web` WebGPU)**: Abstracts local inference behind `DeviceAiRuntime`. In `NexaSpeech Studio` Desktop (Tauri v2), Rust executes native `ort` (CUDA/DirectML/CoreML/CPU) + native `ffmpeg` 4K muxing even on Linux systems where WebKitGTK lacks browser WebGPU; in `/app` Web/PWA, `onnxruntime-web` WebGPU runs post-first-use `requestIdleCallback` model prefetching and Speechma's 25%-compute single-stem iSTFT vocal subtraction—plus local `Kokoro-82M` draft TTS so script timing previews cost `$0` in cloud GPU usage.
3. **Scene- & Turn-Level Checkpointing with Atomic Rollback**: Every multi-scene avatar render, dubbing job, or multi-turn dialogue job hashes each scene/turn (`SHA-256(model + voice + settings + text + avatar_look)`). If scene 7 of 10 fails mid-flight, scenes 1–6 remain cached in R2/IndexedDB, unrendered scene holds roll back automatically in `ai_usage_ledger`, and clicking **Resume** renders only scenes 7–10.
4. **Schema-Driven Polymorphic `/root/ai-providers` Mesh**: Because ElevenLabs v2 accepts 5 `VoiceSettings` fields, Flash v2.5 accepts 3, and v3/v4 accept only `stability` (`additionalProperties: false`), every model registered in `/root/ai-providers` carries a JSON `param_schema` and `capabilities` descriptor. `NexaSpeech Studio` auto-renders exact valid sliders/tags dynamically and hot-swaps between Commercial APIs, CLI Subscription Bridges (`:20129–:20131`), Serverless GPUs (`Fal`/`Replicate`/`RunPod`), and your Self-Hosted Docker GPU Worker within a `10s` cache TTL.
5. **Cryptographic Consent & Provenance Guardrails**: Enforces webcam/upload **AI Consent Video verification** (matching script phrase via STT + face match + `/admin` moderation queue) before unlocking custom human Digital Twins, paired with **C2PA cryptographic provenance signing** (`c2pa-rs` / `c2patool`) on generated audio, music, and avatar video exports.

### High-Level System Architecture (ASCII)

```
+-----------------------------------------------------------------------------------------+
|                              CLIENT & CONTROL SURFACES                                  |
|                                                                                         |
|  +---------------------------+  +----------------------------+  +--------------------+  |
|  | Public Website (Phase 2)  |  | NexaSpeech Studio (Phase 1)|  | Control Dashboards |  |
|  | * CDN HTML + /me Hydrate  |  | * Shared React/TS Workspace|  | (/admin & /root)   |  |
|  | * Zero-Signup Playground  |  | * Tauri v2 Desktop Shell:  |  | * AES-256-GCM Key  |  |
|  |   (TTS/Stem/LipSync Demo) |  |   - Rust Ed25519 Verifier  |  |   & Worker Router  |  |
|  | * /activate Device Link   |  |   - Rust ort ONNX + FFmpeg |  | * Consent Queue    |  |
|  | * User & API Key Portal   |  | * /app Web PWA (WebGPU)    |  | * Releases/Ads/Log |  |
|  +-------------+-------------+  +------+--------------+------+  +---------+----------+  |
+----------------|-----------------------|--------------|-------------------|-------------+
                 | HTTPS REST            | HTTPS + SSE  | Presigned R2 PUT  | Separate
                 v                       v + Ed25519    | & LiveKit WebRTC  v Admin/Root
+---------------------------------------------------+   |   +--------------------------+
| NEXASPEECH CONTROL API (Hostinger-Safe Node/Zod)  |   +-->| DIRECT MEDIA & SFU PLANE |
| * LiteSpeed -> api-proxy.php -> run/api.sock      |       | * Cloudflare R2 / S3 CDN |
| * Dual-Realm JWT + RFC 8628 DeviceAuth (ndt_*)    |       |   (5 GiB multipart media)|
| * Ed25519 15m License Mint & Signed Release Feed  |   +-->| * LiveKit Cloud WebRTC   |
| * Polymorphic AI Router + Health Circuit Breakers |   |   |   (LiveAvatars & Agents) |
| * Atomic Usage Hold/Checkpoint/Rollback Ledger    |   |   +-------------+------------+
| * SSE Push (X-Accel-Buffering: no) + Poll Fallback|   |                 ^
+----------+------------------------------+---------+   |                 |
           | 127.0.0.1:3306 (pool <= 8)   | Signed HTTPS| Worker Leases   | Direct R2/SFU
           v                              v             +-----------------+
+------------------------+   +------------------------------------------------------------+
| MariaDB 11.8 (InnoDB)  |   |            SOVEREIGN HYBRID AI & GPU WORKER MESH           |
| * users, devices, keys |   | * Tier A (Upstream/Serverless): HeyGen v3, ElevenLabs,     |
| * ai_providers (GCM)   |   |   Fal.ai, Replicate, RunPod, OpenAI, Edge-TTS, CLI Bridges |
| * ai_usage_ledger      |   | * Tier B (Self-Hosted Docker GPU Worker): MuseTalk 1.5,    |
| * projects_v4, voices  |   |   LivePortrait, LatentSync, Fish-Speech 1.5, CosyVoice 2,  |
| * render_jobs (leases) |   |   F5-TTS, Faster-Whisper, HTDemucs, ACE-Step, FFmpeg 4K    |
+------------------------+   +------------------------------------------------------------+
```

### Container & Job-Lease Execution Flow

```mermaid
sequenceDiagram
    participant Studio as "NexaSpeech Studio (Tauri / PWA)"
    participant API as "Control API (Node.js + MariaDB)"
    participant R2 as "Cloudflare R2 / S3"
    participant Mesh as "Hybrid AI Mesh (API Relay / OSS GPU Worker)"

    Studio->>API: "POST /api/v1/media/presign-multipart (source video/audio)"
    API-->>Studio: "Presigned PUT URLs + asset_id"
    Studio->>R2: "Direct Multipart PUT (up to 5 GiB, bypasses Hostinger)"
    Studio->>API: "POST /api/v1/text_draft.generate (Idempotency-Key, retries: 0)"
    API->>API: "Verify Ed25519/Session + Atomic Usage Hold + Enqueue render_jobs"
    API-->>Studio: "202 Accepted { job_id, sse_url }"
    Studio->>API: "GET /api/v1/jobs/:id/events (SSE + Poll fallback)"
    alt "Direct API / Serverless Adapter"
        API->>Mesh: "Dispatch via decrypted AES-256-GCM key + model param_schema"
    else "Self-Hosted Docker GPU Worker"
        Mesh->>API: "POST /api/worker/leases/claim (HMAC-SHA256 worker token)"
        API-->>Mesh: "Leased scene tasks + presigned R2 GET/PUT URLs"
    end
    Mesh->>R2: "Upload rendered scene MP4/WAV + C2PA manifest"
    Mesh->>API: "POST /api/worker/leases/:id/checkpoint (scene_idx, r2_key)"
    API-->>Studio: "SSE event: scene_completed (live preview unlocked)"
    API->>API: "Settle completed scenes / Auto-refund any failed scenes"
```

### Architecture Decision Records (ADRs)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Architecture Decision Record (ADR-01)                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ Title:        Shared React/TS Studio with Tauri v2 Rust Shell & /app Web PWA │
│ Context:      Phase 1 requires an installable desktop app ("nexaspeech")     │
│               controlled remotely by the web dashboard PLUS a web Studio,    │
│               running reliably on Linux (WebKitGTK), Windows, and macOS.     │
│ Decision:     Build one React 19 + TypeScript + Vite Studio workspace with a │
│               pluggable PlatformBridge: Tauri v2 provides Rust-compiled      │
│               Ed25519 license verification, native `ort` ONNX inference, and │
│               sidecar `ffmpeg` 4K muxing; `/app` PWA uses browser WebGPU.    │
│ Consequences: ~15 MB desktop binary, tamper-resistant licensing in compiled  │
│               Rust, and full local GPU/CPU AI on Linux without Chromium RAM. │
│ Trade-offs:   Requires dual `DeviceAiRuntime` adapter (Tauri IPC vs WebGPU)  │
│               and deterministic SVG/Canvas->FFmpeg overlay rasterization.    │
│ Revisit when: Browser WebCodecs + WebGPU reach 100% parity on Linux WebViews.│
└──────────────────────────────────────────────────────────────────────────────┘
```

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Architecture Decision Record (ADR-02)                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ Title:        Hostinger-Safe Control Plane Split from R2/LiveKit/GPU Plane   │
│ Context:      Hostinger CloudLinux caps MariaDB at 75 connections and OS     │
│               threads at ~100, with no Docker, Redis, Postgres, or incoming  │
│               WebSockets behind LiteSpeed -> api-proxy.php -> Unix socket.   │
│ Decision:     Keep Control API stateless and low-thread (UV_THREADPOOL_SIZE=2│
│               pool<=8), using a MariaDB `render_jobs` lease queue (`FOR      │
│               UPDATE SKIP LOCKED`), SSE + HTTP poll fallback, presigned R2   │
│               multipart media I/O, and LiveKit Cloud SFU for WebRTC rooms.   │
│ Consequences: Zero PHP/LiteSpeed upload timeouts or EAGAIN thread crashes;   │
│               deploys cleanly to Hostinger OR any Linux VPS unchanged.       │
│ Trade-offs:   SSE reconnects every ~55s through LiteSpeed (`Last-Event-ID`). │
│ Revisit when: Concurrent SSE listeners exceed shared-hosting socket limits.  │
└──────────────────────────────────────────────────────────────────────────────┘
```

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Architecture Decision Record (ADR-03)                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ Title:        Polymorphic /root/ai-providers Router + OSS Docker GPU Worker  │
│ Context:      Models have incompatible parameter schemas (e.g., ElevenLabs   │
│               v2 vs Flash v2.5 vs v4 `VoiceSettings`), and the owner wants   │
│               both upstream API relays/bridges and self-hosted open models.  │
│ Decision:     Extend `ai_providers` (AES-256-GCM `secretBox`) with `modality`│
│               (`avatar`, `tts`, `vc`, `dub`, `stt`, `music`, `llm`, `agent`),│
│               JSON `param_schema`, health circuit breakers, and a Python     │
│               FastAPI/PyTorch GPU worker container polling `render_jobs`.    │
│ Consequences: Instant zero-deploy switching between commercial APIs, local   │
│               CLI bridges (:20129+), serverless GPUs, and self-hosted GPUs.  │
│ Trade-offs:   Adapter normalization layer required across 8 modalities.      │
│ Revisit when: Custom fine-tuned NexaSpeech weights supersede external APIs.  │
└──────────────────────────────────────────────────────────────────────────────┘
```

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Architecture Decision Record (ADR-04)                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ Title:        Unified `text_draft` v4 Timeline + Hyperframes + Checkpointing │
│ Context:      HeyGen v4 binds scene cuts to word `script_id`s and renders    │
│               overlays via `<hyperframes-player>`; Speechma avoids 170 MB    │
│               first-run stalls via idle prefetch and refunds failed turns.   │
│ Decision:     Store all video/dubbing projects as versioned `text_draft` v4  │
│               JSON, preview kinetic captions/lower-thirds in a 60fps         │
│               sandboxed HTML/SVG/Canvas layer, prefetch ONNX models after    │
│               Run #1, and checkpoint/settle usage at per-scene granularity.  │
│ Consequences: Zero cold-start friction, instant 60fps editing without GPU    │
│               re-renders, and automatic partial-failure recovery/resume.     │
│ Trade-offs:   Export pipeline must render identical HTML/SVG frames into MP4.│
│ Revisit when: Real-time neural avatar synthesis drops below 30ms/frame @ 4K. │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Core MariaDB 11.8 Data Model (`utf8mb4_unicode_ci`, `READ COMMITTED`)

```mermaid
erDiagram
    USERS ||--o{ DEVICES : "pairs via RFC 8628"
    USERS ||--o{ API_KEYS : "mints nxs_live_*"
    USERS ||--o{ PROJECTS_V4 : "authors"
    USERS ||--o{ VOICES : "clones / designs"
    USERS ||--o{ AVATAR_TWINS : "submits consent"
    USERS ||--o{ AI_USAGE_LEDGER : "consumes / refunds"
    AVATAR_TWINS ||--o| CONSENT_VERIFICATIONS : "gated by"
    PROJECTS_V4 ||--o{ RENDER_JOBS : "spawns"
    RENDER_JOBS ||--o{ RENDER_JOB_SCENES : "checkpoints"
    AI_PROVIDERS ||--o{ RENDER_JOBS : "routes"
    USERS ||--o{ AGENT_WORKFLOWS : "builds nodes+edges"
```

Key table contracts in `services/control-api/src/migrations/`:
- `users`, `device_codes`, `device_tokens`, `api_keys`, `audit_logs`, `admin_ip_rules`, `releases`, `ads`, `skills`: Adapted directly from [ndm-website/backend](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/backend) with strict User vs `/admin` vs `/root` JWT realm isolation. There are deliberately **no** separate `sessions` or `admins` tables in migration `001_initial_mariadb118.sql` — staff/root are `users.role` (`'admin'` / `'root'`), and sessions are stateless JWTs (customer `access` + refresh cookie; staff `admin` 8h; creator `root` 4h). Full table inventory, including `ai_providers`, `projects_v4`, `voices`, `avatar_twins`, `consent_verifications`, `render_jobs`, `render_job_scenes`, `ai_usage_ledger`, `ai_usage_quotas`, `agent_workflows`, and `stripe_webhook_events`, is documented in [docs/architecture/data-model.md](data-model.md).
- `devices` & `device_auth_codes`: RFC 8628 `/activate` pairing (`ABCD-1234` user code -> `ndt_*` opaque device token -> 15-minute Ed25519-signed license/entitlement JWT verified offline by Tauri Rust `ed25519-dalek`).
- `ai_providers`: `id`, `name`, `modality` (`ENUM('tts','voice_clone','stt','avatar_video','video_translate','music_sfx','image_broll','llm','live_avatar')`), `driver` (`heygen_v3`, `elevenlabs_v1`, `fal`, `replicate`, `runpod`, `openai_compat`, `cli_bridge`, `edge_tts`, `oss_gpu_worker`), `base_url`, `api_key_enc` (AES-256-GCM), `api_key_last4`, `models_json` (with per-model `param_schema`, `max_chars`, `supports_inline_tags`, `supports_request_stitching`), `priority`, `circuit_state`, `enabled`.
- `projects_v4`: `id` (UUID), `user_id`, `kind` (`studio_v4`, `video_translate_v4`, `audiobook_studio`, `node_flow`), `title`, `resolution` (`720p`, `1080p`, `2k`, `4k`), `aspect_ratio` (`16:9`, `9:16`, `1:1`), `draft_json` (`LONGTEXT` holding `text_draft` v4 structure, word alignments, Hyperframes tracks, Brand Kit refs), `lock_holder_id`, `lock_heartbeat_at`, `version_num`.
- `avatar_twins` & `consent_verifications`: Enforces `status ENUM('pending_consent','pending_review','approved','rejected')`; human video avatar generation returns `422 CONSENT_REQUIRED` until the recorded consent phrase passes automated STT/face-match precheck and (when required by policy) `/admin` moderation approval.
- `render_jobs` & `render_job_scenes`: MariaDB 11.8 transactional lease queue (`status ENUM('queued','leased','running','completed','partial_failed','failed','cancelled')`, `idempotency_key UNIQUE`, `worker_id`, `lease_expires_at`, `progress_pct`, `c2pa_manifest_r2_key`). Workers claim batches via `SELECT ... WHERE status = 'queued' OR (status = 'leased' AND lease_expires_at < NOW()) ORDER BY priority ASC, id ASC LIMIT ? FOR UPDATE SKIP LOCKED`.
- `ai_usage_ledger`: Double-entry append-only usage & quota table (`entry_type ENUM('hold','settle','refund','admin_grant','admin_adjust')`, `modality`, `units`, `provider_id`, `job_id`, `scene_id`)—ready to plug straight into Stage 3 commercial credit packs without schema rewrites.

### Failure Modes, Scaling & Trade-Off Summary

| Failure Mode / Bottleneck | Mitigation & Recovery Design | Epistemic Status |
|---|---|---|
| **Upstream provider outage / `429` quota exhaustion** | Pre-first-byte failover across priority-ordered `ai_providers` + 60s sliding-window health circuit breaker (`open` -> `half_open` probe). | `[VERIFIED]` (pattern proven in `routes/assistant.js`) |
| **Mid-render crash on 10-scene 4K video or 30-turn dialogue** | Idempotent `retries: 0` submission + `render_job_scenes` content-addressed R2 cache; completed scenes persist, failed scene holds auto-refund, `Resume` runs remaining delta. | `[REASONED]` |
| **170 MB ONNX model download stalling first-time Web/PWA user** | Run #1 executes on server API while `requestIdleCallback` prefetches weights into `CacheStorage`; `>600s` audio or `>4,000 ms` chunk-1 benchmark auto-falls back to server for 30 days. | `[VERIFIED]` (proven in Speechma `device-ai.js:1-578`) |
| **Linux Tauri WebKitGTK lacking browser `navigator.gpu` WebGPU** | Shared Studio delegates `DeviceAiRuntime` to Tauri Rust IPC (`ort` native ONNX Runtime + native `ffmpeg` binary) on Desktop, reserving `onnxruntime-web` for browser `/app`. | `[REASONED]` |
| **LiteSpeed closing idle SSE streams after ~60s on Hostinger** | Control API sends `: heartbeat\n\n` every `15s` with `X-Accel-Buffering: no`, and client `EventSource` auto-resumes via `Last-Event-ID` with seamlessly degraded 3s HTTP polling fallback. | `[REASONED]` |

---

## Proposed Changes

Target workspace `/home/muslimhackers/Desktop/Work/nexaspeechsouce` is currently an empty greenfield directory (`[VERIFIED]`). All files below are `[NEW]` and organized as a clean `pnpm` + Rust Cargo + Python monorepo.

```
nexaspeechsouce/
├── .claude/                          # Project instructions, architecture & live contracts
│   ├── CLAUDE.md
│   ├── PLAN.md
│   ├── CONTRACT.md
│   └── STRUCTURE.md
├── pnpm-workspace.yaml
├── package.json
├── packages/
│   ├── shared-contract/              # Shared Zod schemas (text_draft v4, polymorphic VoiceSettings, SSE, entitlements)
│   └── hyperframes-engine/           # Sandboxed 60fps HTML/CSS/SVG kinetic caption & motion-overlay player + frame renderer
├── services/
│   └── control-api/                  # Hostinger-safe Node.js + Express + MariaDB 11.8 Control Plane & AI Router
├── apps/
│   ├── studio/                       # Phase 1: Shared React 19 + TypeScript NexaSpeech Studio (/app PWA + Tauri UI)
│   ├── desktop-tauri/                # Phase 1: Tauri v2 Rust shell (Ed25519 guard, ort ONNX, FFmpeg 4K sidecar, updater)
│   ├── admin-dashboard/              # Phase 2: /admin (Staff) & /root (Creator) React Control Dashboard
│   └── public-web/                   # Phase 2: Public NexaSpeech Website, Zero-Signup Playground, /activate & User Portal
├── workers/
│   └── gpu-media-worker/             # Phase 1: Docker Python/PyTorch Open-Source GPU Worker polling render_jobs
└── deploy/                           # Hostinger CloudLinux + R2 + GPU Worker deployment & smoke scripts
```

---

### Component 0: Project Governance, Shared Contracts & Headless Control Skeleton (`Milestone 1.1`)

Establishes the single source of truth (`CONTRACT.md` + `packages/shared-contract`) and headless Control API endpoints so Phase 1 `NexaSpeech Studio` runs against real Ed25519 entitlements, `/root/ai-providers` routing, and MariaDB `render_jobs` leases from Day 1.

#### [NEW] [.claude/CLAUDE.md](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/.claude/CLAUDE.md), [.claude/CONTRACT.md](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/.claude/CONTRACT.md), [.claude/PLAN.md](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/.claude/PLAN.md)
- Documents Hostinger constraints (`UV_THREADPOOL_SIZE=2`, MariaDB 11.8 `utf8mb4_unicode_ci`, `READ COMMITTED`, `pool <= 8`), dual-realm JWTs, Ed25519 public-key pinning, Twilio exclusion, and Stage 3 billing deferral.

#### [NEW] [packages/shared-contract/src/voiceSettings.ts](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/packages/shared-contract/src/voiceSettings.ts)
- Encodes polymorphic model-specific `VoiceSettings` (`strict()` / `additionalProperties: false`), prosody request stitching, inline acting tags, and DSP `audio_effects`. Four families exist in `packages/shared-contract/src/voiceSettings.ts`: `v2`, `flash_v2_5`, `v4`, plus `oss_zeroshot` (`temperature` / `top_p` / `repetition_penalty` / `speed` for Fish-Speech / CosyVoice / F5-TTS); `validatePolymorphicVoiceSettings(modelId, settings)` resolves the family from `model_id` and rejects unsupported keys:

```typescript
import { z } from 'zod';

export const V2VoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.75),
  style: z.number().min(0).max(1).default(0),
  use_speaker_boost: z.boolean().default(true),
  speed: z.number().min(0.7).max(1.2).default(1.0),
}).strict();

export const FlashV25VoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.75),
  speed: z.number().min(0.7).max(1.2).default(1.0),
}).strict();

export const V4ExpressiveVoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  prosody_prompt: z.string().max(500).optional(), // Natural-language delivery cue
}).strict();

export const TtsSynthesisRequestSchema = z.object({
  voice_id: z.string().min(1),
  model_id: z.string().min(1),
  text: z.string().min(1).max(100_000),
  language_code: z.string().optional(),
  voice_settings: z.union([
    V2VoiceSettingsSchema,
    FlashV25VoiceSettingsSchema,
    V4ExpressiveVoiceSettingsSchema,
  ]).optional(),
  previous_request_ids: z.array(z.string()).max(3).optional(),
  next_request_ids: z.array(z.string()).max(3).optional(),
  previous_text: z.string().max(5_000).optional(),
  next_text: z.string().max(5_000).optional(),
  pronunciation_dictionary_Ids: z.array(z.string()).optional(),
  audio_effects: z.object({
    filter_preset: z.enum(['none', 'telephone', 'radio', 'podcast_warm', 'megaphone']).default('none'),
    environment: z.enum(['dry', 'studio', 'room', 'hall', 'cathedral']).default('dry'),
    background_noise: z.enum(['none', 'cafe', 'rain', 'office', 'vinyl']).default('none'),
    noise_level: z.number().min(0).max(0.5).default(0),
  }).optional(),
  sign_with_c2pa: z.boolean().default(false),
});
```

#### [NEW] [packages/shared-contract/src/textDraftV4.ts](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/packages/shared-contract/src/textDraftV4.ts)
- Formalizes HeyGen Studio v4's `text_draft` schema extended for 4K export, multi-track audio DSP, and `<nexa-hyperframes>` kinetic layers:

```typescript
import { z } from 'zod';

export const WordTimestampSchema = z.object({
  word: z.string(),
  script_id: z.string(),
  start_ms: z.number().nonnegative(),
  end_ms: z.number().nonnegative(),
});

export const SceneAlignmentSchema = z.object({
  alignment_info: z.object({
    start: z.object({ script_id: z.string() }),
    end: z.object({ script_id: z.string() }),
  }),
});

export const TextDraftV4Schema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  video_output: z.object({
    resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
    aspect_ratio: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
    fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30),
    sign_with_c2pa: z.boolean().default(true),
  }),
  metadata: z.array(z.object({
    element_id: z.string(),
    type: z.enum(['tts', 'audio', 'dialogue', 'music']),
    r2_key: z.string().optional(),
    url: z.string().url().refine((u) => !u.startsWith('blob:'), 'blob: URLs forbidden in persisted drafts'),
    word_timestamps: z.array(WordTimestampSchema).default([]),
  })),
  text_draft: z.object({
    scenes: z.array(z.object({
      scene_id: z.string(),
      avatar_engine: z.enum([
        'nexa_avatar_6_2k', 'nexa_avatar_iv_quality', 'nexa_avatar_iv_turbo',
        'expressive_full_body', 'talking_photo', 'video_ref', 'musetalk_oss',
        'liveportrait_oss', 'latentsync_oss', 'cinematic_broll',
      ]),
      avatar_id: z.string().optional(),
      look_id: z.string().optional(),
      background: z.record(z.unknown()),
      visual_elements: z.array(z.record(z.unknown())),
      hyperframes_layers: z.array(z.object({
        layer_id: z.string(),
        template_id: z.string(), // 75+ caption styles & 63+ lower-thirds
        props: z.record(z.unknown()),
      })),
    })),
    script: z.object({
      elements: z.array(z.object({
        script_id: z.string(),
        speaker_voice_id: z.string(),
        text: z.string(),
        acting_tags: z.array(z.string()).default([]),
      })),
      brand_kit_id: z.string().optional(),
      brand_voice_id: z.string().optional(),
    }),
    alignments: z.record(SceneAlignmentSchema),
    background_audio: z.object({
      r2_key: z.string().optional(),
      ducking_db: z.number().min(-36).max(0).default(-14),
    }).optional(),
  }),
});
```

---

### Component 1: Phase 1A — Tauri v2 Desktop Shell (`nexaspeech`) & Local AI/FFmpeg Core (`apps/desktop-tauri/`)

#### [NEW] [apps/desktop-tauri/src-tauri/Cargo.toml](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/apps/desktop-tauri/src-tauri/Cargo.toml) & [apps/desktop-tauri/src-tauri/src/main.rs](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/apps/desktop-tauri/src-tauri/src/main.rs)
- Configures package slug `nexaspeech` (`.deb`, `.AppImage`, Windows NSIS `.exe`, macOS `.dmg`), deep-link protocol `nexaspeech://app-handoff/callback`, OS keychain storage for `ndt_*` device tokens, and Ed25519-signed release feed auto-updates (`/api/releases/feed?product=nexaspeech`).

#### [NEW] [apps/desktop-tauri/src-tauri/src/license_guard.rs](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/apps/desktop-tauri/src-tauri/src/license_guard.rs)
- Pins the compiled-in Ed25519 public key (`packaging/license-public-key.txt`) using `ed25519-dalek`. Rejects `alg != "EdDSA"`, verifies `iss == "nexaspeech-control"`, enforces `exp` + offline grace window, and exposes validated entitlements to Rust IPC commands before unlocking local 4K FFmpeg exports or cloud relay calls.

#### [NEW] [apps/desktop-tauri/src-tauri/src/local_ai.rs](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/apps/desktop-tauri/src-tauri/src/local_ai.rs) & [apps/desktop-tauri/src-tauri/src/ffmpeg_compositor.rs](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/apps/desktop-tauri/src-tauri/src/ffmpeg_compositor.rs)
- `local_ai.rs`: Wraps `ort` (ONNX Runtime) for local `Kokoro-82M` zero-cost draft TTS (with word-level phoneme durations), `Silero VAD` silence trimming, and `HTDemucs` single-stem vocal extraction (`music = mix - vocals`).
- `ffmpeg_compositor.rs`: Composites rendered avatar/B-roll clips, multi-track stitched dialogue, ducked background music, rasterized `<nexa-hyperframes>` RGBA overlay streams, and optional C2PA metadata into hardware-accelerated `720p` / `1080p` / `2K` / `4K` MP4 (`libx264` / `libx265` / NVENC / VAAPI) and ACX-compliant WAV/FLAC/MP3.

---

### Component 2: Phase 1B — `NexaSpeech Studio` Shared Application (`apps/studio/` & `packages/hyperframes-engine/`)

#### [NEW] [packages/hyperframes-engine/src/HyperframesPlayer.tsx](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/packages/hyperframes-engine/src/HyperframesPlayer.tsx)
- Sandboxed `<iframe sandbox="allow-scripts">` / `<canvas>` 60fps motion overlay engine supporting **75+ animated word-by-word caption templates**, **63+ lower-thirds & title cards**, kinetic callouts, and deterministic frame stepping (`seekToFrame(frameIdx)`) so headless/desktop export produces pixel-identical overlays to live Studio preview.

#### [NEW] Priority 1 Modules — HeyGen-Grade Video & Avatar Studio (`apps/studio/src/features/avatar-studio/`, `video-translate/`, `video-agent/`, `live-avatar/`)
- `StudioV4Editor.tsx`: Script-left / Scene-canvas-right + bottom multi-track timeline (`16:9`, `9:16`, `1:1`, `720p`–`4K`). Snaps scene boundaries to `word_timestamps` (`script_id`), runs `<48 KiB` `navigator.sendBeacon` / `fetch(..., { keepalive: true })` unload autosave (stripping transient `blob:` URLs), enforces tab heartbeat locking, and submits renders with `Idempotency-Key` (`retries: 0`).
- `DigitalTwinStudio.tsx`: Webcam/upload `15–600s` training capture, Photo Avatar generator (`1–5` identity photos + prompt), Outfit/Pose Look Packs, and mandatory **AI Consent Video Recorder** (displays randomized consent script -> verifies spoken phrase + face match -> submits to `POST /api/v1/avatars/:id/consent`).
- `VideoTranslateV4.tsx`: Direct-to-R2 `5 GiB` chunked uploader + URL importer -> HTDemucs music stem preservation -> diarized Scribe STT -> Brand-Glossary LLM translation (`230+` locales) -> `restretch_sentence` lip-timing duration warp + `on_page_text_translation` OCR visual sign/slide replacement -> per-speaker voice clone + lip-sync re-render -> **Proofread Diff Editor** & single-sentence "Perfect Take" patcher.
- `VideoAgentV2.tsx`: Autonomous Prompt / PPTX / PDF / URL-to-multi-scene storyboard generator with avatar selection, B-roll synthesis, Hyperframes graphics, and targeted single-scene `edit_plan` re-execution (leaving untouched scenes cached).
- `LiveAvatarRoom.tsx` & `embed-widget/`: Low-latency LiveKit WebRTC interactive talking avatar console + `<script src="/embed/live-avatar.js">` website widget + Studio Co-Pilot assistant.

#### [NEW] Priority 2 Modules — ElevenLabs-Grade Voice Lab, Long-Form Studio, `Flows` & `Agents` (`apps/studio/src/features/voice-lab/`, `audiobook-studio/`, `scribe-stt/`, `music-sfx/`, `node-flows/`, `conv-agents/`)
- `ExpressiveTtsPanel.tsx` & `DialogueEditor.tsx`: Dynamic `param_schema`-driven controls (auto-switching sliders between v2, Flash v2.5, v4, and OSS Fish/CosyVoice models), inline acting tag palette (`[whispers]`, `[laughs]`, `[sighs]`, `[excited]`), natural-language prosody prompt input, automatic chunk splitting with **`previous_request_ids`/`next_request_ids` prosody stitching** up to `100,000` chars, DSP `audio_effects` rack, IPA/CMU Pronunciation Dictionary manager, and instant `<1.4 MB` `fastText.wasm` language detection.
- `VoiceLab.tsx`: Instant Voice Cloning (with automatic browser/Rust noise removal), Professional Voice Cloning dataset curator, prompt + reference-audio **Voice Design**, stateful multi-turn **Voice Remixing** (`remixing_session_id`), and Speech-to-Speech **Voice Changer**.
- `LongFormAudiobookStudio.tsx`: EPUB / PDF / DOCX / URL chapter importer, LLM **`auto_assign_voices`** multi-character casting, chapter timeline with locked pronunciation dictionaries, and one-click **ACX Audiobook Mastering** (`-23` to `-18 dB` RMS, `-3 dB` true peak, `<-60 dB` noise floor).
- `ScribeWorkspace.tsx`: `99+` language diarized transcription, word-level timestamps, custom `keyterms` boosting, PII/PHI **`entity_detection` & `entity_redaction`** (audio bleep/mute + transcript mask), and SRT/VTT/JSON export.
- `MusicAndSfxStudio.tsx`: Structured `composition_plan` (intro/verse/chorus/bridge sections + lyrics), stem inpainting/extension, sound-effect foley generator, and **C2PA provenance signing** badge.
- `NodeFlowsCanvas.tsx`: ReactFlow multimodal DAG canvas chaining Prompt -> Image/Look -> TTS/Voice Clone -> Lip-Sync Avatar -> Music/SFX -> FFmpeg 4K Upscale with batch CSV/JSON runner.
- `AgentGraphBuilder.tsx`: Visual directed-graph conversational agent editor (`nodes` + `edges`, subagent handoffs, RAG document indexing, MCP client + custom webhook tools, automated persona evaluation test suites, Agent Avatars, and live deployment to **Web, Embeddable Widget, SIP Trunk URI, and WhatsApp Business Cloud** — **no Twilio**).

#### [NEW] Priority 3 Modules — Speechma-Grade Device AI, Privacy Vault & Resumable Jobs (`apps/studio/src/features/device-ai/`, `privacy-vault/`)
- `deviceAiRuntime.ts`: Hardware capability probe (`>=8 GB` RAM, `>=4` cores, WebGPU `maxBufferSize >= 256 MB` on Web; native `ort` on Tauri). Executes Run #1 on server with zero wait, triggers `requestIdleCallback` `CacheStorage` prefetch of ONNX weights on `goodConnection()`, enforces `MAX_SECONDS = 600` OOM cap and `4,000 ms` chunk-1 benchmark (setting 30-day cloud fallback on slow GPUs), and performs 25%-compute single-stem iSTFT vocal subtraction. Bypass client clip cache automatically on mutable cloned/remixed voices (`clone-|ai-|my-`).
- `PrivacyVault.ts`: `IndexedDB` local project/clip history with client-side `lamejs` MP3 transcoding, `jszip` batch archive download, and Resume/Refund recovery banner for interrupted multi-scene or multi-turn jobs.

---

### Component 3: Phase 1C — Self-Hosted Open-Source Docker GPU Worker (`workers/gpu-media-worker/`)

#### [NEW] [workers/gpu-media-worker/Dockerfile](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/workers/gpu-media-worker/Dockerfile) & [workers/gpu-media-worker/app/worker.py](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/workers/gpu-media-worker/app/worker.py)
- Deployable on any CUDA GPU host (RunPod, Vast.ai, Lambda, or local workstation) with zero inbound ports required: authenticates outbound to `services/control-api` via HMAC-SHA256 worker credentials (`POST /api/worker/leases/claim`), downloads source stems directly from presigned R2 URLs, uploads scene checkpoints + C2PA-signed outputs back to R2, and reports per-scene progress.
- Modular lazy-loaded model pipelines (`workers/gpu-media-worker/app/pipelines/`):
  - `avatar_pipeline.py`: `MuseTalk 1.5` + `LivePortrait` expression retargeting + `LatentSync` diffusion lip-sync + `GFPGAN`/`CodeFormer` face restoration + `Real-ESRGAN` 4K upscale.
  - `tts_vc_pipeline.py`: `Fish-Speech 1.5` / `CosyVoice 2` / `F5-TTS` zero-shot voice cloning & inline-tag expressive synthesis + phoneme/word alignment (`WhisperX` / `MMS` forced aligner).
  - `translate_stt_pipeline.py`: `Faster-Whisper Large-v3-Turbo` + `pyannote`/VAD speaker diarization + PII entity redactor + `EasyOCR` + inpainting for `on_page_text_translation` + rubberband `restretch_sentence` duration alignment.
  - `audio_music_pipeline.py`: `HTDemucs` 4-stem/2-stem separator, `ACE-Step` / `AudioCraft` music & SFX generator, FFmpeg DSP filter rack + ACX loudness normalizer, and `c2patool` signer.

---

### Component 4: Phase 2A — Hostinger-Safe Control API & Multimodal AI Router (`services/control-api/`)

#### [NEW] [services/control-api/src/server.js](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/services/control-api/src/server.js) & [services/control-api/src/config/db.js](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/services/control-api/src/config/db.js)
- Enforces `process.env.UV_THREADPOOL_SIZE = '2'`, MariaDB 11.8 pool (`connectionLimit: 8`, `SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci`, `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED`), Unix socket (`run/api.sock`) + loopback listener compatibility with Hostinger `api-proxy.php`, strict fail-closed production secret validation (`JWT_SECRET`, `JWT_ADMIN_SECRET`, `JWT_ROOT_SECRET`, `LICENSE_JWT_PRIVATE_KEY`, `SECRET_BOX_KEY`), and `TRUST_PROXY` + `ADMIN_ALLOWED_IPS` guards.

#### [NEW] [services/control-api/src/services/aiRouter.js](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/services/control-api/src/services/aiRouter.js) & `src/adapters/*`
- Extends [AiProvider.js](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/backend/src/models/AiProvider.js) (`10s` in-memory cache + `secretBox.js` AES-256-GCM decryption + `subscriptionBridge.js` `:20129–:20131` CLI bridge support) across all 9 modalities with concrete adapters:
  - `heygenV3Adapter.js` (`/v3/models/{avatars,videos,audio/tts,images}`, `/v3/video-agents`)
  - `elevenlabsAdapter.js` (`/v1/text-to-speech/:id` w/ strict polymorphic `VoiceSettings`, `/v1/text-to-dialogue`, `/v1/voices/*`, `/v1/speech-to-text`, `/v1/music`)
  - `serverlessGpuAdapter.js` (`Fal.ai`, `Replicate`, `RunPod Serverless` async webhook/poll drivers)
  - `openaiCompatAdapter.js` & `cliBridgeAdapter.js` (OpenAI/Azure/Gemini/Claude + `:20129/:20130` local bridges for script generation, Video Agent planning, translation glossaries, and Agent LLM turns)
  - `edgeTtsFreeAdapter.js` (zero-cost standard voice fallback for anonymous Homepage Playground)
  - `ossGpuLeaseAdapter.js` (enqueues into MariaDB `render_jobs` for self-hosted `gpu-media-worker` pickup)

#### [NEW] `services/control-api/src/routes/*`
- `auth.js`, `deviceAuth.js` (RFC 8628 `/activate` + `/app-handoff/callback`), `license.js` (15m Ed25519 JWT minting).
- `studioDrafts.js` (`/api/v1/text_draft.{create,save,scene_avatar_preview,generate}`), `voices.js`, `avatars.js` (with consent gate), `videoTranslate.js`, `agents.js` (Web/Widget/LiveKit/SIP/WhatsApp webhooks — no Twilio), `mediaR2.js` (presigned S3/R2 multipart upload/download + ephemeral `ref` media relay).
- `jobsSse.js` (`GET /api/v1/jobs/:id/events` with `X-Accel-Buffering: no`, `15s` keepalive comments, `Last-Event-ID` replay, and JSON poll endpoint), `workerLeases.js` (HMAC-authenticated worker claim/checkpoint/complete).
- `publicDeveloperApi.js` (`/v1/*` authenticated by hashed `nxs_live_*` / `nxs_test_*` keys with per-key modality scopes & rate limits) + `mcpServer.js` (OAuth/API-key MCP tool surface for external AI coding/workflow agents).

---

### Component 5: Phase 2B — Sovereign `/admin` & `/root` Control Web Dashboard (`apps/admin-dashboard/`)

#### [NEW] `apps/admin-dashboard/src/pages/root/*` (Creator-Only `/root` Realm)
- `AiProvidersMesh.jsx`: Add/edit/test/prioritize providers across all modalities; AES-256-GCM write-only keys (`••••last4` hint only); register Self-Hosted GPU Worker nodes & CLI Subscription Bridges; edit per-model JSON `param_schema`; inspect live circuit-breaker latency/error rates; instant 1-click provider hot-swap.
- `AiUsageAndQuotas.jsx`: Real-time double-entry ledger explorer (`holds`, `settled`, `refunded`), per-modality/per-user daily & monthly soft/hard quota governors, and upstream cost estimator.
- `SecurityAndAdmins.jsx`: Manage staff `/admin` accounts, IP allowlists, Ed25519 public-key rotation staging, C2PA signing keys, and Danger Zone maintenance switches.

#### [NEW] `apps/admin-dashboard/src/pages/admin/*` (Staff `/admin` Realm)
- `ConsentModerationQueue.jsx`: Side-by-side review of submitted Digital Twin training video vs AI Consent Video + automated STT/face-similarity score, with Approve / Reject + audited reason.
- `RenderQueueMonitor.jsx`: Live MariaDB `render_jobs` & worker lease inspector (retry/cancel stuck jobs, inspect partial scene checkpoints, trigger manual usage refund).
- `ReleasesManager.jsx`: Upload & Ed25519-sign `nexaspeech` Tauri desktop releases (`.deb`, `.AppImage`, `.exe`, `.dmg`) with SHA-256 verification and staged rollout percentages.
- `UsersAndEntitlements.jsx`, `CatalogAndVoices.jsx` (curate public stock avatars, Hyperframes templates, and voice library), `PromoAdsAndPopups.jsx` (`/admin/ads` + `proPopup` timers + geo-fencing rules), `RemoteSkills.jsx`, and `AuditTrail.jsx`.

---

### Component 6: Phase 2C — Public `NexaSpeech` Website, Zero-Signup Playground & User Portal (`apps/public-web/` & `deploy/`)

#### [NEW] `apps/public-web/src/pages/*`
- `LandingPage.tsx`: Fast CDN-cached HTML shell hydrated asynchronously via `GET /api/auth/me` (SpeechmaPRO pattern) with **Embedded Zero-Signup Interactive Playground**:
  1. *Instant Expressive TTS Tab* (acting tags + 1-click MP3 download + IndexedDB history)
  2. *On-Device WebGPU Vocal/Music Stem Isolator Tab* (zero server GPU cost after idle prefetch)
  3. *Interactive Sample Avatar Lip-Sync Preview Tab*
  Protected by optional Cloudflare Turnstile (`VITE_TURNSTILE_SITE_KEY`) + IP rate limiter.
- `ProductShowcases.tsx`: Dedicated deep-dive pages for AI Avatar Studio, Video Translator, Voice Lab & Cloning, Audiobook Studio, Scribe STT, Conversational Agents, and Desktop App Download (auto-detecting Linux/Windows/macOS).
- `AuthAndOnboarding.tsx` & `ActivateDevicePage.tsx`: Register -> Email Verify -> Login / Google OAuth / TOTP 2FA -> **1-Click Skippable Onboarding** -> `/activate` (`ABCD-1234` RFC 8628 code pairing Tauri Desktop `NexaSpeech Studio`) & `/app-handoff/callback`.
- `UserWorkspacePortal.tsx`: Account overview, Usage & Refund Ledger, Paired Desktop Devices (with 1-click revoke), Team Roster & Shared Brand Kits/Pronunciation Dictionaries, and **Developers Portal** (`nxs_live_*` API key minting, webhook logs, interactive REST/CLI/MCP quickstarts).

#### [NEW] [deploy/build-and-upload.sh](file:///home/muslimhackers/Desktop/Work/nexaspeechsouce/deploy/build-and-upload.sh) & `deploy/hostinger/*`
- Adapted from [ndm-website/deploy](file:///home/muslimhackers/Desktop/Work/nexadownloadmanager-skills/ndm-website/deploy): builds `public-web`, `studio` (`/app`), `admin-dashboard` (`/admin`), and `control-api` locally; verifies `VITE_GOOGLE_CLIENT_ID` / Turnstile parity; uploads via `rsync` without touching `nexaspeech-api/.env` or disconnecting `.htaccess` -> `api-proxy.php` -> `run/api.sock`; runs post-deploy SHA-256 asset check, `/api/health` DB check, and SSE streaming probe.

---

### Component 7: Stage 3 (Final Post-Verification Stage) — Commercial Billing & Subscription Plans (`Milestone 3.1`)

> [!WARNING]
> **Strictly Gated on Full Phase 1 + Phase 2 Verification**: Per `/grill-me` Decision #7, zero Stripe or paid-tier paywall code blocks development or testing in Phases 1–2. Stage 3 begins only after you verify all Studio, AI Mesh, Dashboard, and Website workflows live.

#### [NEW] `services/control-api/src/billing/*` & `apps/public-web/src/pages/PricingAndBilling.tsx`
- Formalizes commercial plan tiers (`Free`, `Creator`, `Pro`, `Team`, `Enterprise`) mapped onto `packages/shared-contract` entitlements (`maxResolution: '4k'`, `customDigitalTwins`, `pvcCloning`, `c2paSigning`, `removeWatermark`, `monthlyCredits`, `seats`).
- Adds `ui_price` vs `api_price` per-modality credit multipliers in `/root/ai-providers`, Stripe Subscription Checkout + Customer Portal + idempotent Webhook processor (`stripe_webhook_events` deduplication table), PAYG credit top-up packs with optional auto-top-up & monthly spend caps, and graceful "billing disabled / admin-managed grants" fallback whenever `STRIPE_SECRET_KEY` is blank.

---

## Verification Plan

### Automated Tests

1. **Shared Contract & Polymorphic Schema Suite (`Milestone 1.1`)**
   ```bash
   pnpm --filter @nexaspeech/shared-contract test
   ```
   - Verifies `TextDraftV4Schema` rejects `blob:` URLs, validates word-timestamp `alignments`, and confirms strict polymorphic `VoiceSettings` (`v2` vs `flash_v2_5` vs `v4` rejecting unsupported keys).

2. **Tauri v2 Rust License Guard & Local Compositor Tests (`Milestone 1.1–1.2`)**
   ```bash
   cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
   ```
   - Tests `ed25519-dalek` acceptance of valid `EdDSA` tokens, rejection of tampered payloads / wrong `alg` / expired grace windows, `ort` ONNX smoke inference, and `ffmpeg` 4K overlay filtergraph generation.

3. **Control API, MariaDB Concurrency Lease & Ledger Rollback Suite (`Milestone 1.1 & 2.1`)**
   ```bash
   UV_THREADPOOL_SIZE=2 pnpm --filter @nexaspeech/control-api test
   ```
   - Runs 50 concurrent worker lease claims (`FOR UPDATE SKIP LOCKED`) asserting zero duplicate job assignments; tests AES-256-GCM `secretBox` round-trips ensuring plaintext API keys never appear in `GET /api/root/ai-providers`; tests `Idempotency-Key` (`retries: 0`) deduplication; verifies partial scene failure settles scenes `1..k` and refunds scenes `k+1..N`; asserts zero Twilio imports and DB pool `<= 8`.

4. **Open-Source GPU Worker Pipeline Unit & Integration Tests (`Milestone 1.2–1.4`)**
   ```bash
   pytest workers/gpu-media-worker/tests -v
   ```
   - Verifies HMAC lease claiming, R2 multipart download/upload mocks, scene checkpoint callbacks, stem subtraction math, PII transcript/audio redaction, ACX loudness compliance (`-23..-18 LUFS/RMS`), and C2PA manifest attachment.

5. **End-to-End Playwright Browser & Studio Suite (`Milestone 1.2–2.3`)**
   ```bash
   pnpm test:e2e
   ```
   - **P1 HeyGen Flow**: Create multi-scene `text_draft` v4 -> snap scene cuts to TTS word timestamps -> preview 60fps `<nexa-hyperframes>` kinetic captions -> assert `<48 KiB` unload `keepalive` save -> verify `422 CONSENT_REQUIRED` blocks unapproved human avatar video -> approve consent in `/admin` -> complete multi-scene render.
   - **P2 ElevenLabs Flow**: Switch model from `v2` to `v4` verifying dynamic UI slider reconfiguration -> synthesize stitched multi-chunk expressive dialogue with `[whispers]`/`[laughs]` -> run Voice Clone & Remix -> build multi-node Conversational Agent graph (Web/Widget/SIP/WhatsApp) and run evaluation suite.
   - **P3 Speechma Flow**: Verify Run #1 uses server without blocking on ONNX weight download while populating `CacheStorage`, Run #2 executes locally via WebGPU 25%-compute single-stem iSTFT, and interrupted multi-turn job refunds & resumes cleanly.
   - **Phase 2 Funnel & Control Flow**: Anonymous visitor runs Homepage Zero-Signup Playground -> registers -> skips onboarding in 1 click -> pairs desktop client via `/activate` `ABCD-1234` code -> hot-swaps active TTS/Avatar provider in `/root/ai-providers` and verifies Studio reroutes within `10s` -> verifies staff `/admin` JWT is denied (`403`) on `/api/root/*`.

### Manual Verification

1. **Live Chrome / Desktop Studio Inspection**: Launch `NexaSpeech Studio` via `pnpm dev:desktop` (Tauri v2 on Linux) and `https://localhost:5173/app` (Chrome WebGPU), pair via `/activate`, connect your live upstream keys / local CLI bridges (`:20129`/`:20130`) or GPU worker in `/root/ai-providers`, and render a 4K word-aligned avatar + expressive multi-voice scene with Hyperframes captions.
2. **Hostinger / R2 / LiveKit Smoke Probe (`Milestone 2.1`)**: Execute `./deploy/smoke-probe.sh` against the deployed domain to verify `X-Accel-Buffering: no` 15-minute SSE streaming through LiteSpeed + `api-proxy.php`, direct browser-to-R2 multipart `PUT` CORS (`ETag` exposure), and LiveKit sub-500ms WebRTC avatar loopback before unlocking **Stage 3 (Billing & Plans)**.
