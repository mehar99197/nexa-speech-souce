'use strict';

/**
 * Unified Single-Origin Production-Topology E2E Server:
 * Mounts `services/control-api` (`/api/*`, `/v1/*`) alongside the staged Hostinger
 * webroot (`/` -> public-web, `/app/*` -> studio, `/admin/*` -> admin-dashboard)
 * so Playwright exercises the exact production routing topology in real Chrome.
 */

process.env.UV_THREADPOOL_SIZE = '2';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.RATE_LIMIT_DISABLED = '1';
// SECURITY (round 2, N-01): the seeded dev-admin passwords no longer have
// in-repo defaults — schema.js requires DEV_*_PASSWORD from the environment.
// The E2E server is a LOCAL TEST HARNESS ONLY: these are test-fixture
// passwords (same values as services/control-api/test/*.test.js), never
// deployment credentials. SEED_DEV_ADMINS=1 + NODE_ENV=test make the
// schema seed the root/admin accounts the Playwright spec logs in with
// (previously the spec's admin login could never succeed — P0-12).
process.env.NODE_ENV = 'test';
process.env.SEED_DEV_ADMINS = '1';
process.env.DEV_ROOT_PASSWORD = 'NexaRoot!2026';
process.env.DEV_ADMIN_PASSWORD = 'NexaAdmin!2026';

const path = require('node:path');
const express = require('express');
const { initSchema } = require('../config/schema');
const { createApp } = require('../app');

const PORT = Number(process.env.E2E_PORT || 4173);
const stagePublicHtml = path.resolve(__dirname, '..', '..', '..', '..', 'dist', 'hostinger-stage', 'public_html');

async function boot() {
  await initSchema();
  const apiApp = createApp();
  const host = express();

  host.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/api' || req.path.startsWith('/v1/') || req.path === '/v1') {
      return apiApp(req, res, next);
    }
    return next();
  });

  host.use(express.static(stagePublicHtml));

  host.get('/app/*', (_req, res) => {
    res.sendFile(path.join(stagePublicHtml, 'app', 'index.html'));
  });
  host.get('/admin/*', (_req, res) => {
    res.sendFile(path.join(stagePublicHtml, 'admin', 'index.html'));
  });
  host.get('*', (_req, res) => {
    res.sendFile(path.join(stagePublicHtml, 'index.html'));
  });

  host.listen(PORT, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(`[e2e-server] NexaSpeech unified stack ready on http://127.0.0.1:${PORT}`);
  });
}

boot().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
