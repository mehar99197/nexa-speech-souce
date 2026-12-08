'use strict';

const bcrypt = require('bcryptjs');
const db = require('../config/db');

function toPublicUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    email: row.email,
    name: row.name,
    role: row.role,
    plan: row.plan,
    emailVerified: Boolean(row.email_verified),
    onboardingCompleted: Boolean(row.onboarding_completed),
    totpEnabled: Boolean(row.totp_enabled),
    banned: Boolean(row.banned),
    token_version: Number(row.token_version) || 0,
    createdAt: row.created_at,
  };
}

const User = {
  toPublicUser,

  async findById(id) {
    const row = await db.queryOne('SELECT * FROM users WHERE id = ?', [Number(id)]);
    return row || null;
  },

  async findByEmail(email) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    return db.queryOne('SELECT * FROM users WHERE email = ?', [clean]);
  },

  async create({ email, password, name, role = 'user', plan = 'pro' }) {
    const cleanEmail = String(email).trim().toLowerCase();
    const now = new Date().toISOString();
    const passwordHash = await bcrypt.hash(String(password), 10);
    const id = await db.insert(
      `INSERT INTO users (email, password_hash, name, role, plan, email_verified, onboarding_completed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      [cleanEmail, passwordHash, String(name || cleanEmail.split('@')[0]).trim(), role, plan, now, now]
    );
    // Grant initial starter ledger balance so Phases 1 & 2 work out of the box without Stripe paywalls
    await db.insert(
      `INSERT INTO ai_usage_ledger (user_id, entry_type, modality, units, note, created_at)
       VALUES (?, 'admin_grant', 'all', 250000, 'Initial NexaSpeech Studio workspace grant', ?)`,
      [id, now]
    );
    return User.findById(id);
  },

  async verifyPassword(userRow, plainPassword) {
    if (!userRow || !userRow.password_hash) return false;
    return bcrypt.compare(String(plainPassword || ''), userRow.password_hash);
  },

  async completeOnboarding(userId) {
    const now = new Date().toISOString();
    await db.execute('UPDATE users SET onboarding_completed = 1, updated_at = ? WHERE id = ?', [now, Number(userId)]);
    return User.findById(userId);
  },

  async revokeSessions(userId) {
    const now = new Date().toISOString();
    await db.execute('UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?', [now, Number(userId)]);
  },
};

module.exports = User;
