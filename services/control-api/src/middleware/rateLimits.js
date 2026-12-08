'use strict';

/**
 * Strict per-endpoint rate limiters for brute-forceable auth surfaces.
 *
 * The global `/api` limiter (300 req/min) is far too generous for credential
 * guessing: it allows ~18,000 login attempts/hour per IP. These limiters sit
 * in front of the sensitive routes only. They are disabled in the test env
 * (same convention as the global limiter) and when RATE_LIMIT_DISABLED=1.
 */
const rateLimit = require('express-rate-limit');
const config = require('../config/env');

const disabled = process.env.RATE_LIMIT_DISABLED === '1' || config.NODE_ENV === 'test';

function makeLimiter({ windowMs, limit, message }) {
  if (disabled) {
    return (_req, _res, next) => next();
  }
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { ok: false, error: { code: 'RATE_LIMITED', message } },
  });
}

// 10 login attempts / 15 min per IP — credential stuffing & password guessing.
const loginLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Too many login attempts; try again in 15 minutes',
});

// 5 registrations / hour per IP — mass account creation.
const registerLimiter = makeLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  message: 'Too many accounts created from this address; try again later',
});

// 10 device-code requests / 15 min per IP — pairing-code spam / DB fill.
const deviceCodeLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Too many device pairing requests; try again in 15 minutes',
});

// 10 approve attempts / 15 min per IP — the 8-char user code has ~38 bits of
// entropy; at this rate exhaustive guessing is infeasible.
const deviceApproveLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Too many pairing approval attempts; try again in 15 minutes',
});

// 300 polls / 15 min per IP — generous for the RFC 8628 5s poll interval,
// but caps polling floods.
const devicePollLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  message: 'Too many device polling requests; try again in 15 minutes',
});

module.exports = {
  loginLimiter,
  registerLimiter,
  deviceCodeLimiter,
  deviceApproveLimiter,
  devicePollLimiter,
};
