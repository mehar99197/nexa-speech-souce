'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { STAGE3_PLAN_CATALOG, TtsSynthesisRequestSchema } = require('@nexaspeech/shared-contract');
const aiRouter = require('../services/aiRouter');
const RenderJobQueue = require('../models/RenderJobQueue');
const metering = require('../services/metering');
const config = require('../config/env');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { requireApiKeyScope } = require('../middleware/apiKeyScopes');
const { ok, fail, asyncHandler } = require('../utils/respond');

// ============================================================================
// PUBLIC DEVELOPER API (`/v1/*` authenticated by `nxs_live_*` / `nxs_test_*`)
// API-key scopes are enforced per route (requireScope); customer JWTs pass
// through as full-account auth but are NOT the intended caller here.
// ============================================================================
// SECURITY (round 2, N-09): this router (and /api/mcp below) is the ONLY
// place API keys are accepted — it opts in via `req.allowApiKeyAuth` and
// each route declares its scope. Every other router rejects API keys.
const developerRouter = express.Router();
developerRouter.use((req, _res, next) => {
  req.allowApiKeyAuth = true;
  return next();
});
developerRouter.use(requireAuth);

developerRouter.get(
  '/models',
  requireApiKeyScope('models:read'),
  asyncHandler(async (req, res) => {
    const models = await aiRouter.listAvailableModels(req.query?.modality || null);
    return ok(res, { object: 'list', data: models });
  })
);

developerRouter.post(
  '/tts',
  requireApiKeyScope('tts:synthesize'),
  asyncHandler(async (req, res) => {
    const parsed = TtsSynthesisRequestSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);
    // Metered through the ledger like Studio TTS (hold → settle/refund).
    const result = await metering.chargeForWork({
      userId: req.user.id,
      modality: 'tts',
      units: metering.ttsUnitsForText(parsed.data.text),
      note: `Developer /v1/tts (${parsed.data.text.length} chars)`,
      work: () => aiRouter.synthesizeTts(parsed.data),
    });
    return ok(res, result);
  })
);

developerRouter.get(
  '/jobs/:id',
  requireApiKeyScope('jobs:read'),
  asyncHandler(async (req, res) => {
    const job = await RenderJobQueue.getJobWithScenes(req.params.id);
    if (!job || Number(job.job.user_id) !== Number(req.user.id)) {
      return fail(res, 'NOT_FOUND', 'Job not found', 404);
    }
    return ok(res, job);
  })
);

// ============================================================================
// MCP SERVER (`/api/mcp` JSON-RPC 2.0 Tool Surface for External Coding/AI Agents)
// ============================================================================
const mcpRouter = express.Router();
mcpRouter.use((req, _res, next) => {
  req.allowApiKeyAuth = true;
  return next();
});
mcpRouter.use(requireAuth);

mcpRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { jsonrpc = '2.0', id = null, method, params = {} } = req.body || {};
    if (method === 'tools/list') {
      return res.json({
        jsonrpc,
        id,
        result: {
          tools: [
            {
              name: 'nexaspeech.list_models',
              description: 'List active multimodal TTS, Avatar, Dubbing, and STT models in NexaSpeech Mesh.',
              inputSchema: { type: 'object', properties: { modality: { type: 'string' } } },
            },
            {
              name: 'nexaspeech.synthesize_tts',
              description: 'Synthesize expressive speech with inline acting tags and C2PA provenance.',
              inputSchema: {
                type: 'object',
                required: ['voice_id', 'model_id', 'text'],
                properties: {
                  voice_id: { type: 'string' },
                  model_id: { type: 'string' },
                  text: { type: 'string' },
                },
              },
            },
          ],
        },
      });
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      const args = params.arguments || {};
      // SECURITY (round 2, N-09): MCP tools are scope-gated for API keys,
      // same as the REST developer surface. JWT callers are unaffected.
      if (req.authKind === 'api_key') {
        const { apiKeyHasScope } = require('../middleware/apiKeyScopes');
        const need = toolName === 'nexaspeech.list_models'
          ? 'models:read'
          : toolName === 'nexaspeech.synthesize_tts'
            ? 'tts:synthesize'
            : null;
        if (need && !apiKeyHasScope(req.apiKeyScopes, need)) {
          return res.status(403).json({
            jsonrpc,
            id,
            error: { code: -32003, message: `API key lacks required scope: ${need}` },
          });
        }
      }
      if (toolName === 'nexaspeech.list_models') {
        const models = await aiRouter.listAvailableModels(args.modality || null);
        return res.json({ jsonrpc, id, result: { content: [{ type: 'text', text: JSON.stringify(models) }] } });
      }
      if (toolName === 'nexaspeech.synthesize_tts') {
        // SECURITY: validate MCP tool arguments through the same Zod schema
        // as the REST endpoint. Previously raw `params.arguments` flowed
        // straight into the router (unbounded text, unvalidated settings).
        const parsed = TtsSynthesisRequestSchema.safeParse({
          voice_id: args.voice_id || 'voice_aria_v4',
          model_id: args.model_id || 'nexa_expressive_v4',
          text: String(args.text || 'Hello from MCP'),
          sign_with_c2pa: true,
        });
        if (!parsed.success) {
          return res.status(400).json({
            jsonrpc,
            id,
            error: { code: -32602, message: `Invalid params: ${parsed.error.issues[0]?.message || 'validation failed'}` },
          });
        }
        // MCP synthesis is metered through the ledger like /v1/tts.
        // Scope: MCP callers need `tts:synthesize` (or `*`).
        if (req.authKind === 'api_key') {
          const held = Array.isArray(req.apiKeyScopes) ? req.apiKeyScopes : ['*'];
          if (!held.includes('*') && !held.includes('tts:synthesize')) {
            return res.status(403).json({
              jsonrpc,
              id,
              error: { code: -32003, message: 'API key lacks required scope tts:synthesize' },
            });
          }
        }
        const synth = await metering.chargeForWork({
          userId: req.user.id,
          modality: 'tts',
          units: metering.ttsUnitsForText(parsed.data.text),
          note: `MCP synthesize_tts (${parsed.data.text.length} chars)`,
          work: () => aiRouter.synthesizeTts(parsed.data),
        });
        return res.json({
          jsonrpc,
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ requestId: synth.requestId, durationMs: synth.durationMs, c2pa: synth.c2paManifest }) }],
          },
        });
      }
      return res.status(400).json({ jsonrpc, id, error: { code: -32601, message: `Unknown MCP tool: ${toolName}` } });
    }

    return res.status(400).json({ jsonrpc, id, error: { code: -32601, message: `Unsupported MCP method: ${method}` } });
  })
);

// ============================================================================
// STAGE 3 COMMERCIAL BILLING & SUBSCRIPTION PLANS (`/api/billing/*`)
// Runs in graceful `disabled` (Admin-Managed Grants) mode when STRIPE_SECRET_KEY is blank!
// ============================================================================
const billingRouter = express.Router();

billingRouter.get('/plans', (req, res) => {
  return ok(res, {
    billingMode: config.stripeMode,
    plans: Object.values(STAGE3_PLAN_CATALOG),
    paygPacks: [
      { id: 'pack_100k', credits: 100_000, usd: 15 },
      { id: 'pack_500k', credits: 500_000, usd: 60 },
      { id: 'pack_2m', credits: 2_000_000, usd: 200 },
    ],
  });
});

billingRouter.post(
  '/checkout',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!config.STRIPE_SECRET_KEY) {
      return fail(
        res,
        'BILLING_DISABLED',
        'Commercial Stripe checkout is currently in standby (Stage 3 post-verification mode); workspace quotas are managed via /root/ai-usage grants.',
        503
      );
    }
    return ok(res, { checkoutUrl: `${config.FRONTEND_URL}/portal?checkout=ready` });
  })
);

// ============================================================================
// STRIPE WEBHOOK (`POST /api/webhooks/stripe`, CONTRACT.md §3, Stage 3)
// Canonical path per CONTRACT.md. Signature-verified with HMAC-SHA256 against
// STRIPE_WEBHOOK_SECRET using the RAW request body (captured in app.js) —
// no Stripe SDK dependency. Events are deduplicated via stripe_webhook_events.
// ============================================================================
/**
 * Verifies a Stripe `Stripe-Signature` header (`t=<ts>,v1=<hex>`) against
 * `HMAC-SHA256(webhookSecret, "<ts>.<rawBody>")` with a 300s replay window.
 * Returns false on any missing/malformed header, stale timestamp, or bad MAC.
 * SECURITY version kept over Backend's: requires the raw body Buffer (no
 * re-serialized JSON fallback) and compares hex buffers with timingSafeEqual.
 */
function verifyStripeSignature(req) {
  const secret = config.STRIPE_WEBHOOK_SECRET;
  const rawBody = req.rawBody;
  const header = String(req.headers['stripe-signature'] || '');
  if (!secret || !Buffer.isBuffer(rawBody) || !header) return false;
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const [k, ...rest] = kv.split('=');
      return [k.trim(), rest.join('=').trim()];
    })
  );
  const ts = Number(parts.t);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  if (!parts.v1) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${ts}.${rawBody.toString('utf8')}`, 'utf8')
    .digest('hex');
  try {
    const sigBuf = Buffer.from(parts.v1, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

const stripeWebhookRouter = express.Router();

stripeWebhookRouter.post(
  '/stripe',
  asyncHandler(async (req, res) => {
    if (!config.STRIPE_SECRET_KEY) {
      return fail(res, 'BILLING_DISABLED', 'Stripe webhooks disabled while STRIPE_SECRET_KEY is unset', 503);
    }
    // SECURITY (fix): verify the Stripe-Signature HMAC-SHA256 over the RAW
    // request bytes before trusting any event. Previously any unauthenticated
    // POST with a fresh `id` was recorded as a genuine Stripe event — once
    // fulfillment logic is added here, forged events could grant credits or
    // plans. Uses the same `t,v1` scheme as Stripe's own SDK so no extra
    // dependency is needed. 300s timestamp tolerance matches the worker HMAC.
    if (!verifyStripeSignature(req)) {
      return fail(res, 'INVALID_WEBHOOK_SIGNATURE', 'Stripe webhook signature verification failed', 400);
    }
    const eventId = String(req.body?.id || '');
    const eventType = String(req.body?.type || 'unknown');
    if (!eventId) return fail(res, 'INVALID_WEBHOOK', 'Missing event id', 400);

    const seen = await db.queryOne('SELECT event_id FROM stripe_webhook_events WHERE event_id = ?', [eventId]);
    if (seen) {
      return ok(res, { received: true, deduplicated: true });
    }
    await db.execute(
      'INSERT INTO stripe_webhook_events (event_id, event_type, processed_at) VALUES (?, ?, ?)',
      [eventId, eventType, new Date().toISOString()]
    );
    return ok(res, { received: true, deduplicated: false });
  })
);

module.exports = { developerRouter, mcpRouter, billingRouter, stripeWebhookRouter };
