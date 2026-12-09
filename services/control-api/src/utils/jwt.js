'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { STAGE3_PLAN_CATALOG } = require('@nexaspeech/shared-contract');
const config = require('../config/env');
const licenseKeys = require('../config/licenseKeys');
const ed25519Jwt = require('./ed25519Jwt');

const LICENSE_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
const LICENSE_ISSUER = 'nexaspeech-control';
const PRODUCT_SLUG = 'nexaspeech';

function basePayload(user) {
  return {
    sub: String(user.id),
    email: user.email,
    role: user.role || 'user',
    tv: Number(user.token_version) || 0,
  };
}

function signAccessToken(user) {
  return jwt.sign({ ...basePayload(user), typ: 'access' }, config.JWT_SECRET, {
    expiresIn: config.ACCESS_TOKEN_TTL,
  });
}

function signAdminToken(user) {
  return jwt.sign({ ...basePayload(user), typ: 'admin' }, config.JWT_ADMIN_SECRET, {
    expiresIn: '8h',
  });
}

function signRootToken(user) {
  return jwt.sign({ ...basePayload(user), typ: 'root' }, config.JWT_ROOT_SECRET, {
    expiresIn: '4h',
  });
}

function signLicenseToken({ userId, deviceFingerprint, plan = 'pro', features, tokenVersion = null }) {
  // Overnight backend (Phase 2): licence features are derived from the
  // user's actual plan tier (STAGE3_PLAN_CATALOG), not a hardcoded pro
  // grant — a free-tier user previously received 4K / 500k credits.
  const tier = STAGE3_PLAN_CATALOG[plan] ? plan : 'free';
  const defaultFeatures = {
    ...STAGE3_PLAN_CATALOG[tier].features,
    ...(features || {}),
  };
  return ed25519Jwt.sign(
    {
      iss: LICENSE_ISSUER,
      typ: 'license',
      product: PRODUCT_SLUG,
      sub: `user_${userId}`,
      acct: Number(userId),
      device: String(deviceFingerprint || 'web_studio'),
      plan,
      features: defaultFeatures,
      // SECURITY (round 2, N-11): the user's token_version at mint time.
      // The API checks it on every licence-authenticated request, so
      // logout / password change / admin revoke kills licence tokens too.
      // (Tauri verifies offline and cannot check it — a revoked licence
      // still works offline until its 15m expiry; documented residual.)
      ...(tokenVersion === null ? {} : { tv: Number(tokenVersion) || 0 }),
    },
    licenseKeys.privateKey,
    LICENSE_TOKEN_TTL_SECONDS
  );
}

function verifyTyped(token, secret, expectedType) {
  const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
  if (!payload || payload.typ !== expectedType) {
    throw new jwt.JsonWebTokenError('invalid token type');
  }
  return payload;
}

function verifyAccess(token) {
  return verifyTyped(token, config.JWT_SECRET, 'access');
}

function verifyAdmin(token) {
  return verifyTyped(token, config.JWT_ADMIN_SECRET, 'admin');
}

function verifyRoot(token) {
  return verifyTyped(token, config.JWT_ROOT_SECRET, 'root');
}

function verifyLicense(token) {
  const payload = ed25519Jwt.verify(token, licenseKeys.publicKey);
  if (!payload || payload.typ !== 'license') {
    throw new jwt.JsonWebTokenError('invalid token type');
  }
  if (payload.iss !== LICENSE_ISSUER || payload.product !== PRODUCT_SLUG) {
    throw new jwt.JsonWebTokenError('invalid license issuer or product');
  }
  return payload;
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

module.exports = {
  LICENSE_TOKEN_TTL_SECONDS,
  LICENSE_ISSUER,
  PRODUCT_SLUG,
  signAccessToken,
  signAdminToken,
  signRootToken,
  signLicenseToken,
  verifyAccess,
  verifyAdmin,
  verifyRoot,
  verifyLicense,
  hashToken,
};
