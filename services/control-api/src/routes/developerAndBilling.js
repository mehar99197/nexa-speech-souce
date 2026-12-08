'use strict';

const express = require('express');
const { STAGE3_PLAN_CATALOG, TtsSynthesisRequestSchema } = require('@nexaspeech/shared-contract');
const aiRouter = require('../services/aiRouter');
const RenderJobQueue = require('../models/RenderJobQueue');
const config = require('../config/env');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { ok, fail, asyncHandler } = require('../utils/respond');

// ============================================================================
// PUBLIC DEVELOPER API (`/v1/*` authenticated by `nxs_live_*` / `nxs_test_*`)
// ============================================================================
const developerRouter = express.Router();
developerRouter.use(requireAuth);

developerRouter.get(
  '/models',
  asyncHandler(async (req, res) => {
    const models = await aiRouter.listAvailableModels(req.query?.modality || null);
    return ok(res, { object: 'list', data: models });
  })
);

developerRouter.post(
  '/tts',
  asyncHandler(async (req, res) => {
    const parsed = TtsSynthesisRequestSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'VALIDATION_ERROR', parsed.error.issues[0].message, 400);
    const result = await aiRouter.synthesizeTts(parsed.data);
    return ok(res, result);
  })
);

developerRouter.get(
  '/jobs/:id',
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
      if (toolName === 'nexaspeech.list_models') {
        const models = await aiRouter.listAvailableModels(args.modality || null);
        return res.json({ jsonrpc, id, result: { content: [{ type: 'text', text: JSON.stringify(models) }] } });
      }
      if (toolName === 'nexaspeech.synthesize_tts') {
        const synth = await aiRouter.synthesizeTts({
          voice_id: args.voice_id || 'voice_aria_v4',
          model_id: args.model_id || 'nexa_expressive_v4',
          text: String(args.text || 'Hello from MCP'),
          sign_with_c2pa: true,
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

billingRouter.post(
  '/webhooks/stripe',
  asyncHandler(async (req, res) => {
    if (!config.STRIPE_SECRET_KEY) {
      return fail(res, 'BILLING_DISABLED', 'Stripe webhooks disabled while STRIPE_SECRET_KEY is unset', 503);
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

module.exports = { developerRouter, mcpRouter, billingRouter };
