# NexaSpeech & NexaSpeech Studio

Sovereign multimodal AI Avatar, 4K Video, Expressive Voice, Lip-Synced Dubbing, and Directed-Graph Conversational Agent platform.

## Monorepo Architecture

| Workspace / Component | Path | Purpose |
|---|---|---|
| **Governance & Contracts** | `.claude/` | `CLAUDE.md`, `PLAN.md`, `CONTRACT.md`, `STRUCTURE.md` |
| **Shared Schemas** | `packages/shared-contract` | Strict polymorphic `VoiceSettings` (`v2`, `flash_v2_5`, `v4`, `oss_zeroshot`), `TextDraftV4Schema` (forbidding `blob:` URLs & enforcing `<48 KiB` unload keepalive cap), `AgentWorkflowRequestSchema` (excluding Twilio), and Stage 3 plan definitions |
| **Hyperframes 60fps Engine** | `packages/hyperframes-engine` | 80+ animated kinetic caption templates & 64+ lower-third templates with deterministic `seekToFrame(frameIdx)` SVG/Canvas 2D rendering up to 4K (`3840x2160`) |
| **Control API & AI Mesh** | `services/control-api` | Hostinger CloudLinux-safe Node.js/Express (`UV_THREADPOOL_SIZE=2`, MariaDB 11.8 `connectionLimit: 8`, `READ COMMITTED`, `FOR UPDATE SKIP LOCKED`, embedded `node:sqlite` local/CI driver), AES-256-GCM `/root/ai-providers` vault, Ed25519 license issuer, RFC 8628 `/activate` pairing, double-entry `ai_usage_ledger`, SSE (`X-Accel-Buffering: no`) + poll fallback, `/v1/*` (`nxs_live_*`) & `/api/mcp` |
| **NexaSpeech Studio** | `apps/studio` | Shared React 19 + TypeScript workspace served at `/app` (Web/PWA) and inside Tauri v2 Desktop (Priority 1 HeyGen v4 Studio/Twins/Translate/Agent -> Priority 2 ElevenLabs Expressive TTS/Voice Lab/Audiobook ACX/Scribe/Music/Flows/Graph Agents -> Priority 3 Speechma Zero-Stall Device AI & IndexedDB Privacy Vault) |
| **Tauri v2 Desktop Core** | `apps/desktop-tauri` | Package slug `nexaspeech`: `ed25519-dalek` offline entitlement guard, local ONNX/DSP draft TTS + VAD + single-stem vocal subtraction, FFmpeg 4K overlay & ACX loudness compositor, and `nexaspeech://app-handoff/callback` deep-link handler |
| **Control Dashboard** | `apps/admin-dashboard` | Separate `/admin` (Staff moderation, render queue, signed releases, ads, skills, audit log) and `/root` (Creator AES-256-GCM AI providers mesh, usage ledger & quotas, Ed25519 keyring) |
| **Public Website** | `apps/public-web` | Static-fast landing page with Zero-Signup Interactive Playground, Product Showcases, 1-Click Skippable Onboarding, `/activate` desktop pairing, User Workspace & Developers Portal |
| **OSS Docker GPU Worker** | `workers/gpu-media-worker` | Outbound HMAC-SHA256 Python/PyTorch GPU worker polling `render_jobs`, streaming presigned R2 media, and running Avatar, TTS/VC, Translate/STT/PII-Redaction, and ACX/C2PA pipelines |
| **Deployment** | `deploy/` | Hostinger CloudLinux `build-and-upload.sh`, `smoke-probe.sh`, `api-proxy.php`, `public_html.htaccess`, and `run-api.sh` |

## Verification Commands

```bash
# 1. All TypeScript/Node Workspace Suites (Contracts, Hyperframes, Control API 50-Worker Concurrency, Studio Vitest)
corepack pnpm test

# 2. Tauri v2 Rust Core Suite (Ed25519 Guard, Local AI DSP, Real FFmpeg 4K Filtergraph & Mux, C2PA)
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml

# 3. Open-Source GPU Media Worker Python Suite (Single-Stem Subtraction, ACX Loudness, PII Redaction, HMAC Leases)
pytest workers/gpu-media-worker/tests -v

# 4. End-to-End Headless Chrome Suite (Website Playground -> Onboarding -> /activate -> Studio P1/P2/P3 -> /admin & /root)
corepack pnpm test:e2e
```
