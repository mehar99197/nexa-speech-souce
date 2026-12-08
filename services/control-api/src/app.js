'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const config = require('./config/env');
const db = require('./config/db');
const { ok, fail } = require('./utils/respond');

const authRoutes = require('./routes/auth');
const deviceAndLicenseRoutes = require('./routes/deviceAndLicense');
const studioV1Routes = require('./routes/studioV1');
const workerLeaseRoutes = require('./routes/workerLeases');
const { adminRouter, rootRouter } = require('./routes/adminAndRoot');
const { developerRouter, mcpRouter, billingRouter, stripeWebhookRouter } = require('./routes/developerAndBilling');

function createApp() {
  const app = express();

  app.set('trust proxy', config.TRUST_PROXY || false);
  if (config.LISTEN_SOCKET) {
    const trustConfigured = app.get('trust proxy fn');
    app.set('trust proxy', (addr, i) => (i === 0 && !addr) || trustConfigured(addr, i));
  }
  app.set('query parser', 'simple');

  app.use(
    helmet({
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'frame-ancestors': ["'none'"],
        },
      },
    })
  );

  app.use(
    cors({
      origin: config.CORS_ORIGINS.includes('*') ? true : config.CORS_ORIGINS,
      credentials: true,
    })
  );
  app.use(cookieParser());

  if (config.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Capture rawBody on worker HMAC routes for exact SHA-256 verification
  app.use(
    '/api/worker',
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    })
  );
  // Capture rawBody on Stripe webhook route: signature verification must run
  // over the exact bytes Stripe signed, not a re-serialized JSON object.
  // Mounted on '/api/webhooks' (Backend): the webhook lives at canonical
  // POST /api/webhooks/stripe per CONTRACT.md §3, not under /api/billing.
  app.use(
    '/api/webhooks',
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    })
  );
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  if (process.env.RATE_LIMIT_DISABLED !== '1' && config.NODE_ENV !== 'test') {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60 * 1000,
        limit: 300,
        standardHeaders: true,
        legacyHeaders: false,
      })
    );
  }

  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) =>
    ok(res, {
      status: 'up',
      product: 'nexaspeech',
      dbDriver: db.getDriver(),
      poolLimit: config.MYSQL_POOL_LIMIT,
      uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE,
      billing: config.stripeMode,
    })
  );

  app.use('/api/auth', authRoutes);
  app.use('/api', deviceAndLicenseRoutes);
  app.use('/api/v1', studioV1Routes);
  app.use('/api/worker', workerLeaseRoutes);
  app.use('/api/admin', adminRouter);
  app.use('/api/root', rootRouter);
  app.use('/api/mcp', mcpRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/webhooks', stripeWebhookRouter);
  app.use('/v1', developerRouter);

  app.use((_req, res) => fail(res, 'NOT_FOUND', 'Endpoint not found', 404));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = Number(err.status) || 500;
    const message = config.isHardened && status === 500 ? 'Internal server error' : err.message;
    return fail(res, err.code || 'INTERNAL_ERROR', message, status);
  });

  return app;
}

module.exports = { createApp };
