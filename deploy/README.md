# Deploying NexaSpeech & NexaSpeech Studio

## Architecture on Hostinger CloudLinux & Linux VPS
- **Static & SPA Bundles (`public_html/`)**:
  - `/` -> `apps/public-web` (Zero-Signup Playground, Showcases, `/activate`, User Portal)
  - `/app/` -> `apps/studio` (`NexaSpeech Studio` Web/PWA)
  - `/admin/` -> `apps/admin-dashboard` (Dual-realm `/admin` Staff & `/root` Creator Dashboard)
  - `/api/*` & `/v1/*` -> `api-proxy.php` -> `../run/api.sock` (`LISTEN_SOCKET`, `0600`)
- **Control Plane (`nexaspeech-api/`)**:
  - Supervised by `run-api.sh` (1-minute cron with `flock` and closed inherited file descriptors)
  - Enforces `UV_THREADPOOL_SIZE=2`, MariaDB 11.8 `connectionLimit: 8`, `READ COMMITTED`, `utf8mb4_unicode_ci`, and SSE `X-Accel-Buffering: no`.
- **Self-Hosted Open-Source GPU Media Worker (`workers/gpu-media-worker/`)**:
  - Runs on any external CUDA GPU host (`docker build -t nexaspeech-gpu-worker workers/gpu-media-worker`).
  - Zero inbound ports required: polls `POST /api/worker/leases/claim` using outbound `X-Nexa-Worker-Sig` HMAC-SHA256 credentials and streams media directly to/from Cloudflare R2 presigned URLs.
