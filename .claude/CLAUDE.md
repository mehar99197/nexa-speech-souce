# NexaSpeech & NexaSpeech Studio — Project Instructions

## 1. Identity & Brand
- **Public Platform**: `NexaSpeech` (`apps/public-web`)
- **Application**: `NexaSpeech Studio` (`apps/studio` Web/PWA at `/app` + `apps/desktop-tauri` Tauri v2 Desktop App)
- **Control Plane**: `/admin` (Staff realm) and `/root` (Creator realm) in `apps/admin-dashboard` backed by `services/control-api`
- **Package Slug**: `nexaspeech`
- **Developer API Keys**: `nxs_live_*` and `nxs_test_*` (SHA-256 hashed at rest)
- **Device Tokens**: `ndt_*` (RFC 8628 `/activate` pairing, SHA-256 hashed at rest)

## 2. Non-Negotiable Architectural & Hosting Boundaries
1. **Hostinger CloudLinux Compatibility**:
   - `services/control-api` MUST set `process.env.UV_THREADPOOL_SIZE = '2'` before I/O initialization.
   - MariaDB 11.8 (`utf8mb4_unicode_ci`, `READ COMMITTED`, `SET time_zone = '+00:00'`) with `connectionLimit: 8` (`<= 8`).
   - Supports Unix socket binding (`LISTEN_SOCKET=run/api.sock`, `chmod 0600`) behind LiteSpeed + `deploy/hostinger/api-proxy.php`, as well as loopback TCP (`127.0.0.1:3001`) for VPS/local deployments.
   - No local Redis, no PostgreSQL, no incoming WebSockets on Control API. Live progress uses SSE (`X-Accel-Buffering: no`, `15s` `: heartbeat\n\n`, `Last-Event-ID` replay) with automatic 3s HTTP polling fallback.
   - Multi-GB media uploads (`<= 5 GiB`) go directly from browser/desktop to Cloudflare R2 / S3 via presigned multipart URLs.
   - Streaming Avatars & Real-Time Voice Agents use external LiveKit WebRTC SFU rooms.
2. **Feature Scope & Twilio Exclusion**:
   - All Priority 1 (HeyGen v4 Studio, Digital Twin + Mandatory AI Consent Gate, Video Translate v4, Autonomous Video Agent v2, LiveKit Streaming Avatar), Priority 2 (ElevenLabs schema-driven Expressive TTS, Multi-Voice Dialogue, Voice Lab Cloning/Design/Remix, Long-Form Audiobook Studio + ACX Mastering, Scribe STT + PII Redaction, Music/SFX + C2PA, Visual Node Flows, Directed-Graph Conversational Agents), and Priority 3 (Speechma zero-stall idle ONNX prefetch, 25%-compute single-stem iSTFT vocal subtraction, IndexedDB Privacy Vault, scene/turn checkpointing with atomic refund & resume) are implemented.
   - **Twilio is strictly excluded**: zero Twilio SDKs, zero Twilio webhooks, zero Twilio PSTN imports anywhere in the repository. Conversational Agents support Web SDK, Embeddable Widget, LiveKit WebRTC, generic SIP Trunk URI, and WhatsApp Business Cloud.
3. **Realm & Secret Security**:
   - Separate secrets for `JWT_SECRET` (customer access), `JWT_ADMIN_SECRET` (staff `/admin`), and `JWT_ROOT_SECRET` (creator `/root`). Staff `/admin` tokens MUST always be rejected (`403 FORBIDDEN`) on `/api/root/*`.
   - Upstream provider API keys in `ai_providers` are encrypted at rest via `secretBox.js` (AES-256-GCM + HKDF-SHA256) and never returned in plaintext (`••••last4` hint only).
   - Desktop entitlement tokens are 15-minute `EdDSA` (Ed25519) JWTs verified offline in Tauri Rust via `ed25519-dalek` (`alg == "EdDSA"`, `iss == "nexaspeech-control"`).
4. **Billing Gate (Stage 3)**:
   - Phases 1 and 2 enforce atomic usage accounting in `ai_usage_ledger` (`hold`, `settle`, `refund`, `admin_grant`, `admin_adjust`) without gating user workflows behind paid Stripe paywalls.
   - Commercial plan pricing (`Free`, `Creator`, `Pro`, `Team`, `Enterprise`) and Stripe Checkout/Webhooks live cleanly in `services/control-api/src/billing/` and run in graceful `disabled` (admin-managed grants) mode whenever `STRIPE_SECRET_KEY` is unset.

## 3. Browser Support & Modern Web Policy
- **Browser Support**: Baseline Widely Available across `public-web`, `studio` (`/app`), and `admin-dashboard`, with progressive enhancement for WebGPU (`navigator.gpu`) in `deviceAiRuntime.ts` and Tauri v2 Linux WebKitGTK / Windows WebView2 / macOS WKWebView compatibility via `PlatformBridge`.
- **Theming**: `<meta name="color-scheme" content="light dark">` in every HTML shell and `color-scheme: light dark` on `:root` with `@media (prefers-color-scheme: dark)` custom-property fallbacks alongside `light-dark()`.
- **Canvas Overlay Export**: `<nexa-hyperframes>` uses deterministic cross-browser SVG + Canvas 2D frame rendering (`seekToFrame(frameIdx)`) rather than single-engine volatile `canvas-html` features.
