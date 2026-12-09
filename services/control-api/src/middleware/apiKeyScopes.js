'use strict';

// API-key scope enforcement (round 2, N-09).
//
// Developer API keys (`nxs_*`) used to be god-mode: `requireAuth` treated
// them as full user auth on EVERY route, `req.apiKeyScopes` was set but
// never read, and `rate_limit_rpm` was stored but never enforced. A leaked
// read-only key could refund jobs, mint licences, revoke devices, and
// create more keys.
//
// New rules:
// 1. API keys are accepted ONLY on the developer surface (`/v1/*` and
//    `/api/mcp`) — `requireAuth` rejects them everywhere else unless the
//    router opts in via `req.allowApiKeyAuth` (see middleware/auth.js).
// 2. On the developer surface, each route declares the scopes it needs via
//    `requireApiKeyScope(...)`. A key with scope `*` passes everywhere;
//    anything else must list the exact scope. JWT-authenticated callers
//    (access JWT / licence / device token) are unaffected — scopes only
//    constrain API keys.
// 3. Per-key rate limits (`api_keys.rate_limit_rpm`, default 120/min) are
//    enforced in middleware/auth.js with an in-memory windowed counter
//    (single-process deployment; see ADR-02).
//
// Canonical scopes:
//   '*'               — full developer access (default when a key is minted
//                       without explicit scopes; prefer narrow scopes)
//   'models:read'     — GET /v1/models, MCP list_models
//   'tts:synthesize'  — POST /v1/tts, MCP synthesize_tts
//   'jobs:read'       — GET /v1/jobs/:id

const { fail } = require('../utils/respond');

function apiKeyHasScope(scopes, required) {
  if (!Array.isArray(scopes)) return false;
  if (scopes.includes('*')) return true;
  return scopes.includes(required);
}

function requireApiKeyScope(...requiredScopes) {
  return (req, res, next) => {
    if (req.authKind !== 'api_key') return next();
    const scopes = req.apiKeyScopes || [];
    const ok = requiredScopes.some((s) => apiKeyHasScope(scopes, s));
    if (!ok) {
      return fail(
        res,
        'SCOPE_FORBIDDEN',
        `API key lacks required scope (needs one of: ${requiredScopes.join(', ')})`,
        403
      );
    }
    return next();
  };
}

// Reject API-key callers outright (key management, licence minting, device
// pairing — these need a fresh user session, never a long-lived key).
function rejectApiKeys(req, res, next) {
  if (req.authKind === 'api_key') {
    return fail(res, 'API_KEY_NOT_ALLOWED', 'Developer API keys cannot perform this action; use a user session', 403);
  }
  return next();
}

module.exports = { requireApiKeyScope, rejectApiKeys, apiKeyHasScope };
