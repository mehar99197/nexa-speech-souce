# NexaSpeech Wire, Database & Security Contract (`CONTRACT.md`)

## 1. Response Envelope & Exceptions
Standard JSON envelope across `/api/*`:
- Success: `{ "ok": true, "data": { ... } }`
- Error: `{ "ok": false, "error": { "code": "UPPER_SNAKE_CODE", "message": "Human-readable explanation", "details"?: ... } }`

Documented Envelope Exceptions:
1. `GET /api/v1/jobs/:id/events`: `text/event-stream; charset=utf-8` (`X-Accel-Buffering: no`, `Cache-Control: no-store`), emitting `id: <seq>\nevent: <type>\ndata: <json>\n\n` and `: heartbeat\n\n` every `15s`.
2. `/v1/*` Developer Public API (`Authorization: Bearer nxs_live_*`) when returning raw binary audio/media streams (`audio/wav`, `audio/mpeg`) or OpenAI/MCP JSON-RPC 2.0 responses (`/api/mcp`).

## 2. Authentication Realms
| Realm | Secret / Key | Token `typ` | TTL | Allowed Prefix |
|---|---|---|---|---|
| Customer Web/Studio | `JWT_SECRET` (HMAC-SHA256) | `access` | `15m` (+ refresh cookie) | `/api/auth/*`, `/api/user/*`, `/api/v1/*`, `/api/device/approve` |
| Desktop Entitlement | `LICENSE_JWT_PRIVATE_KEY` (Ed25519) | `license` | `15m` (`900s`) | Verified offline in Rust + accepted on `/api/v1/*` |
| Staff Admin | `JWT_ADMIN_SECRET` (HMAC-SHA256) | `admin` | `8h` | `/api/admin/*` (**Denied `403` on `/api/root/*`**) |
| Creator Root | `JWT_ROOT_SECRET` (HMAC-SHA256) | `root` | `4h` | `/api/root/*` AND `/api/admin/*` |
| Developer API Key | SHA-256 in `api_keys` (`nxs_live_*`) | API Key | Until revoked | `/v1/*`, `/api/mcp` |
| GPU Media Worker | `WORKER_HMAC_SECRET` (HMAC-SHA256) | `X-Nexa-Worker-Sig` | `300s` skew cap | `/api/worker/leases/*` |

## 3. Core Endpoint Contract
- `GET /api/health` -> `{ status: "up", dbDriver, poolLimit: 8, uvThreadpoolSize: "2", billing: "disabled" | "mock" | "live" }`
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/onboarding/skip`
- `POST /api/device/code`, `POST /api/device/approve`, `POST /api/device/poll`, `GET /api/device/list`, `DELETE /api/device/:id`
- `POST /api/license/heartbeat` -> mints 15m `EdDSA` token (`iss: "nexaspeech-control"`, `product: "nexaspeech"`)
- `POST /api/v1/media/presign-multipart`, `POST /api/v1/media/ephemeral-ref`
- `POST /api/v1/text_draft.create`, `POST /api/v1/text_draft.save` (`< 48 KiB` unload beacon compatible, rejects `blob:` URLs), `POST /api/v1/text_draft.generate` (`Idempotency-Key` required/supported, `retries: 0`)
- `GET /api/v1/avatars`, `POST /api/v1/avatars/twins`, `POST /api/v1/avatars/:id/consent` (enforces `422 CONSENT_REQUIRED` on render until `status === 'approved'`)
- `GET /api/v1/models`, `POST /api/v1/tts/synthesize`, `POST /api/v1/tts/dialogue`, `POST /api/v1/voices/clone`, `POST /api/v1/voices/:id/remix`
- `POST /api/v1/video_translate/create`, `POST /api/v1/video_translate/:id/proofread`, `POST /api/v1/video_translate/:id/generate`
- `POST /api/v1/video_agent/plan`
- `POST /api/v1/audiobooks/projects` (`auto_assign_voices` + ACX mastering)
- `POST /api/v1/scribe/transcribe` (`keyterms`, diarization, PII `entity_redaction`)
- `POST /api/v1/music/generate` (`composition_plan`, `sign_with_c2pa`)
- `POST /api/v1/flows/execute`, `POST /api/v1/agents/workflows` (`nodes` + `edges`, channels: `web`, `widget`, `livekit`, `sip_uri`, `whatsapp_cloud` — **no Twilio**), `POST /api/v1/agents/:id/evaluate`
- `GET /api/v1/jobs/:id`, `GET /api/v1/jobs/:id/events` (SSE), `POST /api/v1/jobs/:id/resume`, `POST /api/v1/jobs/:id/refund`
- `POST /api/worker/leases/claim`, `POST /api/worker/leases/:id/checkpoint`, `POST /api/worker/leases/:id/fail`
- `GET/POST/PATCH/DELETE /api/root/ai-providers`, `POST /api/root/ai-providers/reorder`, `POST /api/root/ai-providers/:id/test`, `GET/POST /api/root/ai-usage/quotas`
- `GET /api/admin/consents`, `POST /api/admin/consents/:avatarId/{approve,reject}`, `GET /api/admin/jobs`, `POST /api/admin/jobs/:id/refund`, `GET/POST /api/admin/releases`, `GET/POST /api/admin/ads`, `GET /api/admin/users`, `GET /api/admin/audit-logs`
- `GET /api/billing/plans`, `POST /api/billing/checkout`, `POST /api/webhooks/stripe` (Stage 3)

### 3.1 Specified but not yet implemented (as of Milestone 1.1 audit, 2026-12-09)

These endpoints appear in earlier plans but have no route in `services/control-api`. They stay in the contract as intent; implement them before advertising them to Studio clients:

- `POST /api/license/token` — license minting currently happens only inside `POST /api/device/poll` (first pairing) and `POST /api/license/heartbeat` (renewal). No standalone mint endpoint exists.
- `GET /api/device/handoff` — there is no handoff endpoint; the `nexaspeech://app-handoff/callback` deep-link URI is returned in the `POST /api/device/approve` and `POST /api/device/poll` responses instead.
- `POST /api/v1/video_agent/:id/edit_scene` — only `POST /api/v1/video_agent/plan` exists; per-scene `edit_plan` re-execution is not yet wired.
- `POST /api/worker/leases/:id/complete` — only `claim` / `checkpoint` / `fail` exist. Job completion is driven by the final scene `checkpoint` (`RenderJobQueue.checkpointScene` marks the job `completed` when all scenes are done), so a separate `complete` call is redundant unless the worker contract explicitly wants one.
- `POST /api/admin/jobs/:id/cancel` — only `POST /api/admin/jobs/:id/refund` exists; there is no admin cancel path (cancelling a queued job is currently done by refunding its holds).
