'use strict';

const db = require('../config/db');
const { MODALITIES, PROVIDER_DRIVERS } = require('@nexaspeech/shared-contract');
const { encryptSecret, decryptSecret } = require('../utils/secretBox');

const CACHE_MS = 10_000; // 10s hot-swap TTL per architecture contract
const CIRCUIT_COOLDOWN_MS = 60_000;

let relayCache = null;
let cachedAt = 0;

function dropCache() {
  relayCache = null;
  cachedAt = 0;
}

function parseModelsJson(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toPublic(row) {
  if (!row) return null;
  const hasKey = Boolean(row.api_key_enc);
  const decrypted = hasKey ? decryptSecret(row.api_key_enc) : '';
  const keyUnreadable = hasKey && decrypted === null;
  const keyHint = hasKey && !keyUnreadable ? `••••${row.api_key_last4 || ''}` : null;

  return {
    id: Number(row.id),
    name: row.name,
    modality: row.modality,
    driver: row.driver,
    baseUrl: row.base_url,
    hasKey,
    keyReadable: !keyUnreadable,
    keyUnreadable,
    keyHint,
    models: parseModelsJson(row.models_json),
    priority: Number(row.priority),
    circuitState: row.circuit_state || 'closed',
    failureCount: Number(row.failure_count || 0),
    enabled: Boolean(row.enabled),
    uiPrice: Number(row.ui_price ?? 1.0),
    apiPrice: Number(row.api_price ?? 1.0),
    lastTestAt: row.last_test_at || null,
    lastTestOk: row.last_test_ok === null || row.last_test_ok === undefined ? null : Boolean(row.last_test_ok),
    lastTestMessage: row.last_test_message || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const AiProvider = {
  CACHE_MS,
  dropCache,

  async list(modality = null) {
    const rows = modality
      ? await db.query('SELECT * FROM ai_providers WHERE modality = ? ORDER BY priority ASC, id ASC', [modality])
      : await db.query('SELECT * FROM ai_providers ORDER BY modality ASC, priority ASC, id ASC');
    return rows.map(toPublic);
  },

  async get(id) {
    const row = await db.queryOne('SELECT * FROM ai_providers WHERE id = ?', [Number(id)]);
    return toPublic(row);
  },

  async create({
    name,
    modality,
    driver,
    baseUrl,
    apiKey = '',
    models = [],
    priority = 10,
    enabled = true,
    uiPrice = 1.0,
    apiPrice = 1.0,
  }) {
    const now = new Date().toISOString();
    const hasKey = typeof apiKey === 'string' && apiKey.length > 0;
    const keyEnc = hasKey ? encryptSecret(apiKey) : null;
    const keyLast4 = hasKey ? apiKey.slice(-4) : null;

    const id = await db.insert(
      `INSERT INTO ai_providers
         (name, modality, driver, base_url, api_key_enc, api_key_last4, models_json, priority, enabled, ui_price, api_price, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(name).trim(),
        modality,
        driver,
        String(baseUrl || '').trim().replace(/\/+$/, ''),
        keyEnc,
        keyLast4,
        JSON.stringify(models),
        Number(priority),
        enabled ? 1 : 0,
        Number(uiPrice),
        Number(apiPrice),
        now,
        now,
      ]
    );
    dropCache();
    return AiProvider.get(id);
  },

  async update(id, patch) {
    const existing = await db.queryOne('SELECT * FROM ai_providers WHERE id = ?', [Number(id)]);
    if (!existing) return null;

    // SECURITY: validate enum fields on update exactly as on create — an
    // unvalidated modality/driver could otherwise be stored and later
    // dispatched to an unintended adapter path.
    if (patch.modality !== undefined && !MODALITIES.includes(patch.modality)) {
      const err = new Error(`Invalid modality: ${patch.modality}`);
      err.code = 'VALIDATION_ERROR';
      err.status = 400;
      throw err;
    }
    if (patch.driver !== undefined && !PROVIDER_DRIVERS.includes(patch.driver)) {
      const err = new Error(`Invalid driver: ${patch.driver}`);
      err.code = 'VALIDATION_ERROR';
      err.status = 400;
      throw err;
    }

    const sets = ['updated_at = ?'];
    const params = [new Date().toISOString()];

    if (patch.name !== undefined) { sets.push('name = ?'); params.push(String(patch.name).trim()); }
    if (patch.modality !== undefined) { sets.push('modality = ?'); params.push(patch.modality); }
    if (patch.driver !== undefined) { sets.push('driver = ?'); params.push(patch.driver); }
    if (patch.baseUrl !== undefined) { sets.push('base_url = ?'); params.push(String(patch.baseUrl).trim().replace(/\/+$/, '')); }
    if (patch.clearKey === true) {
      sets.push('api_key_enc = NULL', 'api_key_last4 = NULL');
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.length > 0) {
      sets.push('api_key_enc = ?', 'api_key_last4 = ?');
      params.push(encryptSecret(patch.apiKey), patch.apiKey.slice(-4));
    }
    if (patch.models !== undefined) { sets.push('models_json = ?'); params.push(JSON.stringify(patch.models)); }
    if (patch.priority !== undefined) { sets.push('priority = ?'); params.push(Number(patch.priority)); }
    if (patch.enabled !== undefined) { sets.push('enabled = ?'); params.push(patch.enabled ? 1 : 0); }
    if (patch.uiPrice !== undefined) { sets.push('ui_price = ?'); params.push(Number(patch.uiPrice)); }
    if (patch.apiPrice !== undefined) { sets.push('api_price = ?'); params.push(Number(patch.apiPrice)); }
    if (patch.circuitState !== undefined) { sets.push('circuit_state = ?'); params.push(patch.circuitState); }

    params.push(Number(id));
    await db.execute(`UPDATE ai_providers SET ${sets.join(', ')} WHERE id = ?`, params);
    dropCache();
    return AiProvider.get(id);
  },

  async remove(id) {
    const res = await db.execute('DELETE FROM ai_providers WHERE id = ?', [Number(id)]);
    dropCache();
    return res.affectedRows > 0;
  },

  async reorder(ids) {
    await db.withTransaction(async (tx) => {
      for (let i = 0; i < ids.length; i += 1) {
        await tx.execute('UPDATE ai_providers SET priority = ? WHERE id = ?', [(i + 1) * 10, Number(ids[i])]);
      }
    });
    dropCache();
    return AiProvider.list();
  },

  async recordOutcome(id, ok, message = '') {
    const now = new Date().toISOString();
    if (ok) {
      await db.execute(
        `UPDATE ai_providers
            SET circuit_state = 'closed', failure_count = 0, last_test_at = ?, last_test_ok = 1, last_test_message = ?
          WHERE id = ?`,
        [now, String(message || 'OK').slice(0, 250), Number(id)]
      );
    } else {
      const row = await db.queryOne('SELECT failure_count FROM ai_providers WHERE id = ?', [Number(id)]);
      const nextFailures = Number(row?.failure_count || 0) + 1;
      const nextState = nextFailures >= 3 ? 'open' : 'closed';
      await db.execute(
        `UPDATE ai_providers
            SET failure_count = ?, circuit_state = ?, circuit_opened_at = ?, last_test_at = ?, last_test_ok = 0, last_test_message = ?
          WHERE id = ?`,
        [nextFailures, nextState, nextState === 'open' ? now : null, now, String(message || 'Upstream failed').slice(0, 250), Number(id)]
      );
    }
    dropCache();
  },

  /**
   * Internal decrypted lookup for AI Router dispatch (10s TTL cache).
   * NEVER return objects from this method to HTTP responses.
   */
  async enabledForModality(modality) {
    const nowMs = Date.now();
    if (!relayCache || nowMs - cachedAt >= CACHE_MS) {
      relayCache = await db.query('SELECT * FROM ai_providers WHERE enabled = 1 ORDER BY priority ASC, id ASC');
      cachedAt = nowMs;
    }

    const candidates = [];
    for (const row of relayCache) {
      if (modality && row.modality !== modality) continue;
      if (row.circuit_state === 'open' && row.circuit_opened_at) {
        const elapsed = nowMs - new Date(row.circuit_opened_at).getTime();
        if (elapsed < CIRCUIT_COOLDOWN_MS) continue;
      }
      let apiKey = '';
      if (row.api_key_enc) {
        const plain = decryptSecret(row.api_key_enc);
        if (plain === null) continue;
        apiKey = plain;
      }
      candidates.push({
        id: Number(row.id),
        name: row.name,
        modality: row.modality,
        driver: row.driver,
        baseUrl: row.base_url,
        apiKey,
        models: parseModelsJson(row.models_json),
        priority: Number(row.priority),
        uiPrice: Number(row.ui_price ?? 1.0),
        apiPrice: Number(row.api_price ?? 1.0),
      });
    }
    return candidates;
  },
};

module.exports = AiProvider;
