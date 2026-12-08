'use strict';

// Applies the Control API schema for the configured driver and seeds defaults.
// - sqlite (local/CI, node:sqlite): applies the SQLite DDL in src/config/schema.js
// - mysql (MariaDB 11.8, Hostinger/VPS): applies src/migrations/001_initial_mariadb118.sql
// Both paths converge on the same 20 tables; see src/config/schema.js `initSchema`.
// Usage: `corepack pnpm --filter @nexaspeech/control-api migrate`
//   DB_DRIVER=mysql MYSQL_HOST=... MYSQL_USER=... MYSQL_PASS=... MYSQL_DB=... node src/scripts/migrate.js

process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '2';

const db = require('../config/db');
const { initSchema } = require('../config/schema');

async function main() {
  await initSchema();
  const tables = await db.query(
    db.getDriver() === 'mysql'
      ? 'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME'
      : "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  // eslint-disable-next-line no-console
  console.log(
    `[migrate] driver=${db.getDriver()} tables=${tables.length}: ${tables.map((t) => t.name).join(', ')}`
  );
  await db.closeDB();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[migrate] failed:', err);
  process.exit(1);
});
