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

// SECURITY (round 2, N-20): the surfaces below used to have no limiter at
// all — only the global 300 req/min/IP applied. Each one is now capped:
//  - handoff: unauthenticated user-code status oracle (60/15min)
//  - license mint/heartbeat: licence-minting loop (30/15min)
//  - api-key creation: key farming (10/hr)
//  - presign/ephemeral-ref: presign farming (60/15min)
//  - worker claim: queue claim-drain (600/15min — workers legitimately
//    poll, so this is a flood cap, not a throttle)
//  - admin/root: token guessing beyond the login limiter (120/15min)
const handoffLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  message: 'Too many handoff status checks; try again in 15 minutes',
});

const licenseLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: 'Too many licence token requests; try again in 15 minutes',
});

const apiKeyCreateLimiter = makeLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  message: 'Too many API keys created from this address; try again later',
});

const presignLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  message: 'Too many upload presign requests; try again in 15 minutes',
});

const workerClaimLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  message: 'Too many lease claims; try again in 15 minutes',
});

const adminLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  message: 'Too many admin requests; try again in 15 minutes',
});

// 10 playground TTS requests / hour per IP — the playground is
// unauthenticated by design, so this (plus the 600-char cap) is the only
// thing standing between it and free unlimited synthesis.
const playgroundLimiter = makeLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  message: 'Playground demo limit reached; sign in for full TTS',
});

module.exports = {
  loginLimiter,
  registerLimiter,
  deviceCodeLimiter,
  deviceApproveLimiter,
  devicePollLimiter,
  handoffLimiter,
  licenseLimiter,
  apiKeyCreateLimiter,
  presignLimiter,
  workerClaimLimiter,
  adminLimiter,
  playgroundLimiter,
};
