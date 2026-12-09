'use strict';

// Consent ownership enforcement (round 2, N-05).
//
// The round-1 consent gate checked APPROVAL, not OWNERSHIP: any user could
// render anyone else's approved digital twin, use anyone's private cloned
// voice, or remix a voice they had never seen — the gate passed because the
// twin/voice was `approved`/`public`. Ownership is now enforced on every
// render path that references a twin or a voice:
//
//   - Avatar twin: usable only by its owner, or by anyone when
//     `kind === 'stock'` (platform-seeded twins, consent pre-approved).
//   - Voice: a row in `voices` that is private (`is_public = 0`) is usable
//     only by its owner. A voice id with NO row is a built-in stock voice
//     (e.g. `voice_aria_v4`, `voice_marcus_v2`) — usable by anyone.
//   - R2 media references (clone samples, consent videos, translate
//     sources): the key must live under the caller's own upload prefix
//     `uploads/u_<userId>/`. Anything else is a cross-user reference
//     (N-18) and is rejected.
//
// What this does NOT do (residual, see SECURITY-REVIEW.md): consent
// verification itself is still self-attested — the spoken transcript and
// face-match score are client-supplied. Server-side STT + face-match on the
// consent video is a P2 build. Until then, verification rows are labelled
// `self_attested_unverified` and an admin must still review the video.

function ownsR2Key(userId, r2Key) {
  return typeof r2Key === 'string' && r2Key.startsWith(`uploads/u_${Number(userId)}/`);
}

function avatarUsableBy(avatarRow, userId) {
  if (!avatarRow) return false;
  if (avatarRow.kind === 'stock') return true;
  return Number(avatarRow.user_id) === Number(userId);
}

function voiceUsableBy(voiceRow, userId) {
  // No row = built-in stock voice id (voice_aria_v4, ...): usable by anyone.
  if (!voiceRow) return true;
  if (Number(voiceRow.is_public) === 1) return true;
  return Number(voiceRow.user_id) === Number(userId);
}

// Error helpers: routes map these to fail() responses.
function consentError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function assertAvatarUsable(avatarRow, userId) {
  if (!avatarRow) {
    throw consentError('AVATAR_NOT_FOUND', 'Avatar twin does not exist; cannot verify AI consent', 404);
  }
  if (!avatarUsableBy(avatarRow, userId)) {
    throw consentError(
      'CONSENT_NOT_OWNER',
      'This avatar twin belongs to another account; only its owner (or a platform stock twin) can be rendered',
      403
    );
  }
  if (avatarRow.kind !== 'stock' && avatarRow.consent_status !== 'approved') {
    const err = consentError(
      'CONSENT_REQUIRED',
      `Human avatar '${avatarRow.name}' requires approved AI Consent Video verification before video generation (current status: ${avatarRow.consent_status})`,
      422
    );
    err.avatarId = avatarRow.id;
    err.consentStatus = avatarRow.consent_status;
    throw err;
  }
}

function assertVoiceUsable(voiceRow, voiceId, userId) {
  if (!voiceUsableBy(voiceRow, userId)) {
    throw consentError(
      'VOICE_NOT_OWNER',
      `Voice '${voiceId}' belongs to another account`,
      403
    );
  }
}

function assertOwnR2Key(userId, r2Key, what) {
  if (!ownsR2Key(userId, r2Key)) {
    throw consentError(
      'R2_KEY_NOT_OWNED',
      `${what} must reference your own upload (uploads/u_${Number(userId)}/…)`,
      403
    );
  }
}

module.exports = {
  ownsR2Key,
  avatarUsableBy,
  voiceUsableBy,
  assertAvatarUsable,
  assertVoiceUsable,
  assertOwnR2Key,
  consentError,
};
