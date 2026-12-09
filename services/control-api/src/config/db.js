'use strict';

/**
 * Hostinger-safe MariaDB 11.8 (`mysql2/promise`, `connectionLimit: 8`,
 * `READ COMMITTED`, `utf8mb4_unicode_ci`) + built-in `node:sqlite` (`DatabaseSync`)
 * relational engine for zero-daemon local development and automated integration tests.
 */

const mysql = require('mysql2/promise');
const config = require('./env');

const MAX_HOSTINGER_POOL_LIMIT = 8;

const MARIA_CONNECTION_INIT_SQL = [
  'SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci',
  "SET time_zone = '+00:00'",
  'SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED',
];

let mysqlPool = null;
let sqliteDb = null;
let txMutex = Promise.resolve();

function normalizeParam(val) {
  if (val === undefined) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  return val;
}

function normalizeParams(params = []) {
  return params.map(normalizeParam);
}

function buildMysqlPoolOptions(cfg = config) {
  const connectionLimit = Math.min(MAX_HOSTINGER_POOL_LIMIT, Math.max(1, Number(cfg.MYSQL_POOL_LIMIT) || 8));
  return {
    host: cfg.MYSQL_HOST,
    port: cfg.MYSQL_PORT,
    user: cfg.MYSQL_USER,
    password: cfg.MYSQL_PASS,
    database: cfg.MYSQL_DB,
    waitForConnections: true,
    connectionLimit,
    queueLimit: 0,
    timezone: '+00:00',
    dateStrings: true,
  };
}

function getDriver() {
  return process.env.DB_DRIVER || config.DB_DRIVER || 'sqlite';
}

function getSqlite() {
  if (!sqliteDb) {
    // Node 22.5+ / Node 24 built-in synchronous SQLite engine
    const { DatabaseSync } = require('node:sqlite');
    const dbPath = process.env.SQLITE_PATH || config.SQLITE_PATH || ':memory:';
    sqliteDb = new DatabaseSync(dbPath);
    sqliteDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  }
  return sqliteDb;
}

async function getMysqlPool() {
  if (!mysqlPool) {
    const opts = buildMysqlPoolOptions(config);
    mysqlPool = mysql.createPool(opts);
    mysqlPool.on('connection', (connection) => {
      for (const stmt of MARIA_CONNECTION_INIT_SQL) {
        connection.query(stmt);
      }
    });
  }
  return mysqlPool;
}

function runSqliteStatement(db, sql, params = []) {
  const cleanParams = normalizeParams(params);
  const trimmed = sql.trim();
  // Strip FOR UPDATE SKIP LOCKED when running inside serialized SQLite BEGIN IMMEDIATE
  const compatSql = trimmed.replace(/\s+FOR\s+UPDATE\s+SKIP\s+LOCKED/gi, '');
  const stmt = db.prepare(compatSql);
  if (/^(SELECT|PRAGMA|WITH)\b/i.test(compatSql)) {
    return { rows: stmt.all(...cleanParams), result: { affectedRows: 0, insertId: 0 } };
  }
  const info = stmt.run(...cleanParams);
  return {
    rows: [],
    result: {
      affectedRows: Number(info.changes || 0),
      insertId: Number(info.lastInsertRowid || 0),
    },
  };
}

async function query(sql, params = []) {
  if (getDriver() === 'mysql') {
    const p = await getMysqlPool();
    const [rows] = await p.execute(sql, normalizeParams(params));
    return rows;
  }
  const db = getSqlite();
  return runSqliteStatement(db, sql, params).rows;
}

async function queryOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

async function insert(sql, params = []) {
  if (getDriver() === 'mysql') {
    const p = await getMysqlPool();
    const [result] = await p.execute(sql, normalizeParams(params));
    return Number(result.insertId);
  }
  const db = getSqlite();
  return runSqliteStatement(db, sql, params).result.insertId;
}

async function execute(sql, params = []) {
  if (getDriver() === 'mysql') {
    const p = await getMysqlPool();
    const [result] = await p.execute(sql, normalizeParams(params));
    return result;
  }
  const db = getSqlite();
  return runSqliteStatement(db, sql, params).result;
}

/**
 * Executes DDL (CREATE/ALTER) via the TEXT protocol on MariaDB.
 * `mysql2 pool.execute` uses server-side prepared statements, which
 * MariaDB rejects for most DDL ("not supported in the prepared statement
 * protocol yet", error 1295) — so migrations must go through `pool.query`.
 */
async function executeDDL(sql) {
  if (getDriver() === 'mysql') {
    const p = await getMysqlPool();
    const [result] = await p.query(sql);
    return result;
  }
  const db = getSqlite();
  return db.exec(sql);
}

async function withTransaction(work) {
  if (getDriver() === 'mysql') {
    const p = await getMysqlPool();
    const conn = await p.getConnection();
    try {
      await conn.beginTransaction();
      const txConn = {
        async query(sql, params = []) {
          const [rows] = await conn.execute(sql, normalizeParams(params));
          return rows;
        },
        async queryOne(sql, params = []) {
          const [rows] = await conn.execute(sql, normalizeParams(params));
          return rows.length > 0 ? rows[0] : null;
        },
        async execute(sql, params = []) {
          const [result] = await conn.execute(sql, normalizeParams(params));
          return result;
        },
        async insert(sql, params = []) {
          const [result] = await conn.execute(sql, normalizeParams(params));
          return Number(result.insertId);
        },
      };
      const out = await work(txConn);
      await conn.commit();
      return out;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  // Serialized async mutex + BEGIN IMMEDIATE guarantees strict ACID isolation
  // across concurrent Promise.all worker lease claims on embedded node:sqlite.
  const runNext = txMutex.then(async () => {
    const db = getSqlite();
    db.exec('BEGIN IMMEDIATE');
    try {
      const txConn = {
        async query(sql, params = []) {
          return runSqliteStatement(db, sql, params).rows;
        },
        async queryOne(sql, params = []) {
          const rows = runSqliteStatement(db, sql, params).rows;
          return rows.length > 0 ? rows[0] : null;
        },
        async execute(sql, params = []) {
          return runSqliteStatement(db, sql, params).result;
        },
        async insert(sql, params = []) {
          return runSqliteStatement(db, sql, params).result.insertId;
        },
      };
      const out = await work(txConn);
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  });
  txMutex = runNext.catch(() => {});
  return runNext;
}

async function closeDB() {
  if (mysqlPool) {
    await mysqlPool.end();
    mysqlPool = null;
  }
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
}

async function resetSqliteForTests() {
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
}

module.exports = {
  MAX_HOSTINGER_POOL_LIMIT,
  MARIA_CONNECTION_INIT_SQL,
  buildMysqlPoolOptions,
  getDriver,
  getSqlite,
  getMysqlPool,
  query,
  queryOne,
  insert,
  execute,
  executeDDL,
  withTransaction,
  closeDB,
  resetSqliteForTests,
};
