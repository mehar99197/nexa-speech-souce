'use strict';

const { verifyAdmin, verifyRoot } = require('../utils/jwt');
const { fail } = require('../utils/respond');
const { extractBearer } = require('./auth');
const config = require('../config/env');
const User = require('../models/User');
const db = require('../config/db');

// SECURITY (round 2, N-07): the old `ipAllowed` returned true for
// 127.0.0.1/::1 regardless of the allowlist, and `trust proxy` defaulted to
// off — so behind the Hostinger LiteSpeed proxy every admin request arrived
// from loopback and the allowlist passed for everyone. The loopback
// carve-out is GONE: loopback is just another address now and must be
// listed explicitly (e.g. `ADMIN_ALLOWED_IPS=127.0.0.1` for a local-only
// admin). Deployments behind LiteSpeed must set TRUST_PROXY correctly so
// `req.ip` is the real client IP (see app.js); with trust proxy off, the
// allowlist sees the proxy address and fails closed.
function normalizeIp(ip) {
  return String(ip || '').replace(/^::ffff:/, '').toLowerCase();
}

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    n = (n << 8) + v;
  }
  return n >>> 0;
}

function ipMatchesEntry(clientIp, entry) {
  const cleanClient = normalizeIp(clientIp);
  const cleanEntry = String(entry || '').trim().toLowerCase().replace(/^::ffff:/, '');
  if (!cleanEntry || cleanEntry === '*') return cleanEntry === '*';
  if (cleanEntry === cleanClient) return true;
  // CIDR range (IPv4 only; IPv6 ranges must be listed as single addresses).
  const slash = cleanEntry.indexOf('/');
  if (slash > 0) {
    const base = cleanEntry.slice(0, slash);
    const prefix = Number(cleanEntry.slice(slash + 1));
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
    const baseInt = ipv4ToInt(base);
    const clientInt = ipv4ToInt(cleanClient);
    if (baseInt === null || clientInt === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (baseInt & mask) === (clientInt & mask);
  }
  return false;
}

function ipAllowed(allowlist, clientIp) {
  // Empty allowlist: in a NON-hardened boot admin routes stay reachable
  // (local dev / tests); in a hardened boot the boot itself refuses without
  // ADMIN_ALLOWED_IPS, so an empty list here is fail-closed by construction.
  if (!allowlist || allowlist.length === 0) return !config.isHardened;
  if (allowlist.includes('*')) return true;
  return allowlist.some((entry) => ipMatchesEntry(clientIp, entry));
}

// The allowlist used to hit the DB on EVERY admin request. Cache for 30s;
// IP-rule changes take at most 30s to apply (acceptable for an allowlist).
let cachedIpList = null;
let cachedIpListAt = 0;
const IP_LIST_CACHE_MS = 30 * 1000;

async function effectiveAdminIpList() {
  const now = Date.now();
  if (cachedIpList && now - cachedIpListAt < IP_LIST_CACHE_MS) return cachedIpList;
  const dbRules = await db.query('SELECT cidr_or_ip FROM admin_ip_rules');
  cachedIpList = [...config.ADMIN_ALLOWED_IPS, ...dbRules.map((r) => r.cidr_or_ip)];
  cachedIpListAt = now;
  return cachedIpList;
}

function isRootUser(user) {
  if (!user || user.role !== 'root') return false;
  // SECURITY (round 2, P1-25): ROOT_ADMIN_EMAIL must be set in hardened
  // mode (env.js refuses boot without it). If it is somehow unset in a
  // non-hardened boot, do NOT treat every role:'root' row as the creator.
  if (!config.ROOT_ADMIN_EMAIL) return false;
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
      // Log the denial with both the computed client IP and the forwarded
      // header so a proxy misconfiguration is diagnosable, not silent.
      // eslint-disable-next-line no-console
      console.warn(
        `[adminAuth] IP_FORBIDDEN path=${req.originalUrl} ip=${req.ip} xff=${req.headers['x-forwarded-for'] || '-'}`
      );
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
      // eslint-disable-next-line no-console
      console.warn(
        `[adminAuth] IP_FORBIDDEN path=${req.originalUrl} ip=${req.ip} xff=${req.headers['x-forwarded-for'] || '-'}`
      );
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

module.exports = { requireAdmin, requireRoot, isRootUser, ipAllowed, ipMatchesEntry };
