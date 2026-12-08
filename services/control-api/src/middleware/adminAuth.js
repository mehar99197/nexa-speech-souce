'use strict';

const { verifyAdmin, verifyRoot } = require('../utils/jwt');
const { fail } = require('../utils/respond');
const { extractBearer } = require('./auth');
const config = require('../config/env');
const User = require('../models/User');
const db = require('../config/db');

function ipAllowed(allowlist, clientIp) {
  if (!allowlist || allowlist.length === 0) return !config.isHardened;
  if (allowlist.includes('*')) return true;
  const cleanClient = String(clientIp || '').replace(/^::ffff:/, '');
  if (cleanClient === '127.0.0.1' || cleanClient === '::1') return true;
  return allowlist.some((entry) => entry === cleanClient || entry === clientIp);
}

async function effectiveAdminIpList() {
  const dbRules = await db.query('SELECT cidr_or_ip FROM admin_ip_rules');
  return [...config.ADMIN_ALLOWED_IPS, ...dbRules.map((r) => r.cidr_or_ip)];
}

function isRootUser(user) {
  if (!user || user.role !== 'root') return false;
  if (!config.ROOT_ADMIN_EMAIL) return true;
  return String(user.email).toLowerCase() === config.ROOT_ADMIN_EMAIL;
}

/**
 * Staff `/admin` gate: accepts either a `typ: 'admin'` token (role === 'admin')
 * OR a `typ: 'root'` token (creator can view staff screens without a second login).
 */
async function requireAdmin(req, res, next) {
  try {
    const allowedIps = await effectiveAdminIpList();
    if (!ipAllowed(allowedIps, req.ip)) {
      return fail(res, 'IP_FORBIDDEN', 'Access from this IP address is not permitted', 403);
    }

    const token = extractBearer(req);
    if (!token) return fail(res, 'UNAUTHORIZED', 'Admin authentication required', 401);

    let payload;
    let family;
    try {
      payload = verifyAdmin(token);
      family = 'admin';
    } catch {
      payload = verifyRoot(token);
      family = 'root';
    }

    const user = await User.findById(Number(payload.sub));
    if (!user || user.banned) return fail(res, 'FORBIDDEN', 'Admin account unavailable', 403);
    if ((Number(payload.tv) || 0) !== (Number(user.token_version) || 0)) {
      return fail(res, 'SESSION_REVOKED', 'Session revoked', 401);
    }

    if (family === 'root') {
      if (!isRootUser(user)) return fail(res, 'FORBIDDEN', 'Root access required', 403);
    } else if (user.role !== 'admin') {
      return fail(res, 'FORBIDDEN', 'Staff admin role required', 403);
    }

    req.admin = user;
    req.isRoot = family === 'root';
    return next();
  } catch {
    return fail(res, 'UNAUTHORIZED', 'Invalid admin token', 401);
  }
}

/**
 * Creator-only `/root` gate: strictly requires `typ: 'root'` signed with `JWT_ROOT_SECRET`
 * AND `isRootUser(user)`. Staff `/admin` tokens ALWAYS fail with `403 FORBIDDEN`.
 */
async function requireRoot(req, res, next) {
  try {
    const rootIps = config.ROOT_ALLOWED_IPS.length > 0
      ? config.ROOT_ALLOWED_IPS
      : await effectiveAdminIpList();
    if (!ipAllowed(rootIps, req.ip)) {
      return fail(res, 'IP_FORBIDDEN', 'Root access from this IP address is not permitted', 403);
    }

    const token = extractBearer(req);
    if (!token) return fail(res, 'UNAUTHORIZED', 'Root authentication required', 401);

    let payload;
    try {
      payload = verifyRoot(token);
    } catch {
      // Distinguish a valid staff admin token attempting to access /api/root/* -> 403 FORBIDDEN
      try {
        verifyAdmin(token);
        return fail(res, 'FORBIDDEN', 'Staff admin tokens cannot access creator /root endpoints', 403);
      } catch {
        return fail(res, 'UNAUTHORIZED', 'Invalid root token', 401);
      }
    }

    const user = await User.findById(Number(payload.sub));
    if (!user || !isRootUser(user) || user.banned) {
      return fail(res, 'FORBIDDEN', 'Creator root privileges required', 403);
    }
    if ((Number(payload.tv) || 0) !== (Number(user.token_version) || 0)) {
      return fail(res, 'SESSION_REVOKED', 'Session revoked', 401);
    }

    req.admin = user;
    req.root = user;
    req.isRoot = true;
    return next();
  } catch {
    return fail(res, 'FORBIDDEN', 'Root authorization failed', 403);
  }
}

module.exports = { requireAdmin, requireRoot, isRootUser };
