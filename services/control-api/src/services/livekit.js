'use strict';

/**
 * LiveKit token minting (overnight backend, Phase 2).
 *
 * Real token structure: a LiveKit access JWT (HS256, signed with
 * LIVEKIT_API_SECRET, iss = LIVEKIT_API_KEY) carrying video grants for one
 * room. Until LIVEKIT_API_KEY / LIVEKIT_API_SECRET exist, the endpoint
 * honestly reports LIVEKIT_NOT_CONFIGURED (mock: true) instead of minting
 * a fake token — the Studio room must show "not configured", never a
 * pretend-live session.
 */

const jwt = require('jsonwebtoken');
const config = require('../config/env');

function isConfigured(cfg = config) {
  return Boolean(cfg.LIVEKIT_API_KEY && cfg.LIVEKIT_API_SECRET);
}

function mintLiveKitToken({ identity, room, name = null, ttlSeconds = 6 * 60 * 60, cfg = config }) {
  const now = Math.floor(Date.now() / 1000);
  const grants = {
    video: {
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  };
  return jwt.sign(
    {
      iss: cfg.LIVEKIT_API_KEY,
      sub: String(identity),
      jti: `${identity}_${now}`,
      iat: now,
      exp: now + ttlSeconds,
      name: name || String(identity),
      video: grants.video,
    },
    cfg.LIVEKIT_API_SECRET,
    { algorithm: 'HS256' }
  );
}

module.exports = { isConfigured, mintLiveKitToken };
