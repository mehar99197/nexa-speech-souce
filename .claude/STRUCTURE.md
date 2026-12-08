# NexaSpeech Repository Structure (`STRUCTURE.md`)

```
nexaspeechsouce/
├── .claude/                          # Project instructions, architecture & live contracts
│   ├── CLAUDE.md
│   ├── PLAN.md
│   ├── CONTRACT.md
│   └── STRUCTURE.md
├── packaging/
│   └── license-public-key.txt        # Ed25519 32-byte hex public key compiled into desktop builds
├── packages/
│   ├── shared-contract/              # @nexaspeech/shared-contract (Zod schemas + TypeScript types)
│   └── hyperframes-engine/           # @nexaspeech/hyperframes-engine (60fps caption/overlay player + frame renderer)
├── services/
│   └── control-api/                  # @nexaspeech/control-api (Hostinger-safe Node/Express + MariaDB 11.8 + AI Mesh)
├── apps/
│   ├── studio/                       # @nexaspeech/studio (Phase 1 Shared React 19 + TS Studio for /app & Tauri)
│   ├── desktop-tauri/                # Phase 1 Tauri v2 Rust Shell (Ed25519 verifier, ONNX/DSP local AI, FFmpeg 4K)
│   ├── admin-dashboard/              # @nexaspeech/admin-dashboard (Phase 2 /admin Staff & /root Creator Dashboard)
│   └── public-web/                   # @nexaspeech/public-web (Phase 2 Website, Zero-Signup Playground, /activate, Portal)
├── workers/
│   └── gpu-media-worker/             # Phase 1C Self-Hosted Open-Source Docker Python/PyTorch GPU Media Worker
└── deploy/                           # Hostinger CloudLinux + R2 + Smoke Probe deployment scripts
```
