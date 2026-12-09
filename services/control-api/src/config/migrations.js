'use strict';

/**
 * Ordered migration runner (overnight backend, Phase 2).
 *
 * - MariaDB: applies `src/migrations/*.sql` in filename order via the TEXT
 *   protocol (`db.executeDDL` — never prepared statements; MariaDB rejects
 *   DDL through COM_STMT_PREPARE, error 1295), tracking each file in
 *   `schema_migrations` so re-runs are no-ops.
 * - SQLite: the full current DDL lives in `src/config/schema.js`
 *   (SQLITE_SCHEMA_DDL + ensureSqliteColumns) and is applied by
 *   `initSchema()`; the runner only records the migration ids as applied.
 *
 * Idempotency: a migration is recorded only after ALL of its statements
 * succeed. Re-running a half-applied migration tolerates "already exists"
 * errors (MySQL 1060 duplicate column, 1061 duplicate key, 1091 can't-drop)
 * so a crashed run can resume safely.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');
const { splitSqlStatements } = require('./schema');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

// MySQL error codes that mean "this statement already took effect".
const TOLERATED_MYSQL_ERRNOS = new Set([1060, 1061, 1091]);

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort();
}

async function ensureMigrationsTable() {
  await db.executeDDL(
    db.getDriver() === 'mysql'
      ? `CREATE TABLE IF NOT EXISTS schema_migrations (
           migration_id VARCHAR(80) NOT NULL PRIMARY KEY,
           applied_at VARCHAR(40) NOT NULL
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      : `CREATE TABLE IF NOT EXISTS schema_migrations (
           migration_id TEXT PRIMARY KEY,
           applied_at TEXT NOT NULL
         )`
  );
}

async function appliedMigrationIds() {
  await ensureMigrationsTable();
  const rows = await db.query('SELECT migration_id FROM schema_migrations ORDER BY migration_id');
  return new Set(rows.map((r) => r.migration_id));
}

async function applyMigrationFile(file) {
  const migrationId = file.replace(/\.sql$/, '');
  const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
  const statements = splitSqlStatements(raw);
  for (const stmt of statements) {
    try {
      await db.executeDDL(stmt);
    } catch (err) {
      const errno = Number(err.errno || err.code || 0);
      if (db.getDriver() === 'mysql' && TOLERATED_MYSQL_ERRNOS.has(errno)) {
        continue; // already applied (e.g. re-run after a crash)
      }
      err.migration = migrationId;
      err.statement = stmt.slice(0, 200);
      throw err;
    }
  }
  await db.execute(
    'INSERT INTO schema_migrations (migration_id, applied_at) VALUES (?, ?)',
    [migrationId, new Date().toISOString()]
  );
  return statements.length;
}

/**
 * Runs `initSchema()` (001 + seeds) then applies any unapplied migrations
 * in order. Returns the list of migration ids applied by this run.
 */
async function runMigrations({ initSchema } = {}) {
  const applied = await appliedMigrationIds();
  const newlyApplied = [];

  if (initSchema) {
    await initSchema();
    // initSchema() owns 001 (MariaDB file / SQLite DDL); record it.
    if (!applied.has('001_initial_mariadb118')) {
      await db.execute(
        'INSERT INTO schema_migrations (migration_id, applied_at) VALUES (?, ?)',
        ['001_initial_mariadb118', new Date().toISOString()]
      );
      applied.add('001_initial_mariadb118');
      newlyApplied.push('001_initial_mariadb118');
    }
  }

  for (const file of listMigrationFiles()) {
    const migrationId = file.replace(/\.sql$/, '');
    if (applied.has(migrationId)) continue;
    if (migrationId === '001_initial_mariadb118') continue; // owned by initSchema
    if (db.getDriver() === 'sqlite') {
      // SQLite DDL is the full current schema; just record the migration.
      await db.execute(
        'INSERT INTO schema_migrations (migration_id, applied_at) VALUES (?, ?)',
        [migrationId, new Date().toISOString()]
      );
      newlyApplied.push(migrationId);
      continue;
    }
    await applyMigrationFile(file);
    newlyApplied.push(migrationId);
  }
  return newlyApplied;
}

module.exports = { runMigrations, listMigrationFiles, appliedMigrationIds };
