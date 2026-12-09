'use strict';

/**
 * Metering for synchronous synthesis (overnight backend, Phase 2).
 *
 * Every metered operation goes through one primitive — hold → execute →
 * settle/refund — with units derived SERVER-SIDE from input size, never
 * from the client. The same hold/settle/refund ledger rows the render
 * queue uses, so quota accounting is unified across render jobs and
 * synchronous TTS / dialogue / music / Scribe / MCP calls.
 *
 * Unit schedule (documented, server-side):
 * - TTS / dialogue turn: 1 unit per 10 chars, minimum 10 units.
 * - Music: 2 units per second of composed audio, minimum 10 units.
 * - Scribe (STT job): 5 units per second of audio, minimum 50 units.
 * - Playground: NOT ledger-metered — it is unauthenticated by design, so
 *   it is capped instead by a strict per-IP rate limit (see
 *   middleware/rateLimits.js playgroundLimiter) and a 600-char cap. This
 *   is the only unmetered synthesis surface and it is documented here
 *   rather than silently free.
 */

const crypto = require('node:crypto');
const db = require('../config/db');
const UsageLedger = require('../models/UsageLedger');

function ttsUnitsForText(text) {
  const chars = String(text || '').length;
  return Math.max(10, Math.ceil(chars / 10));
}

function musicUnitsForSeconds(seconds) {
  return Math.max(10, Math.ceil(Number(seconds || 0) * 2));
}

function scribeUnitsForMs(durationMs) {
  if (!durationMs) return 50;
  return Math.max(50, Math.ceil(Number(durationMs) / 1000) * 5);
}

async function chargeForWork({ userId, modality, units, note, work }) {
  const safeUnits = Math.max(0, Math.round(Number(units) || 0));
  const ref = `sync_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  try {
    await db.withTransaction(async (tx) => {
      await UsageLedger.holdUnitsInTx(tx, {
        userId,
        modality,
        units: safeUnits,
        jobId: ref,
        note: note || `Hold for ${modality}`,
      });
    });
  } catch (err) {
    if (err.code === 'QUOTA_EXCEEDED') err.status = 429;
    throw err;
  }
  try {
    const result = await work();
    await db.withTransaction(async (tx) => {
      await UsageLedger.settleInTx(tx, {
        userId,
        modality,
        units: safeUnits,
        jobId: ref,
        note: `Settled ${modality} (${note || ''})`.slice(0, 240),
      });
    });
    return result;
  } catch (err) {
    await db.withTransaction(async (tx) => {
      await UsageLedger.refundInTx(tx, {
        userId,
        modality,
        units: safeUnits,
        jobId: ref,
        reason: `Refund ${modality}: ${String(err.message || 'upstream failure').slice(0, 200)}`,
      });
    });
    throw err;
  }
}

module.exports = { chargeForWork, ttsUnitsForText, musicUnitsForSeconds, scribeUnitsForMs };
