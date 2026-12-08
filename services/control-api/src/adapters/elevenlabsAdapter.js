'use strict';

const { validatePolymorphicVoiceSettings } = require('@nexaspeech/shared-contract');
const { bridgeFetch } = require('../utils/bridgeFetch');

/**
 * ElevenLabs OpenAPI 3.1.0 strict adapter:
 * Enforces polymorphic model-specific `VoiceSettings` (`v2`, `flash_v2_5`, `v4`)
 * before forwarding to `/v1/text-to-speech/:voice_id` or `/v1/text-to-dialogue`.
 */
async function dispatchElevenLabsTts(provider, payload) {
  const strictSettings = validatePolymorphicVoiceSettings(payload.model_id, payload.voice_settings);
  const url = `${provider.baseUrl}/v1/text-to-speech/${encodeURIComponent(payload.voice_id)}`;

  const body = {
    text: payload.text,
    model_id: payload.model_id,
    voice_settings: strictSettings,
    ...(payload.language_code ? { language_code: payload.language_code } : {}),
    ...(payload.previous_request_ids ? { previous_request_ids: payload.previous_request_ids } : {}),
    ...(payload.next_request_ids ? { next_request_ids: payload.next_request_ids } : {}),
    ...(payload.previous_text ? { previous_text: payload.previous_text } : {}),
    ...(payload.next_text ? { next_text: payload.next_text } : {}),
  };

  const resp = await bridgeFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'xi-api-key': provider.apiKey,
      accept: 'audio/mpeg',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const err = new Error(`ElevenLabs upstream returned HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }

  const arr = await resp.arrayBuffer();
  const buf = Buffer.from(arr);
  return {
    requestId: resp.headers?.get?.('request-id') || resp.headers?.['request-id'] || `el_${Date.now()}`,
    audioBase64: buf.toString('base64'),
    mimeType: 'audio/mpeg',
    wordTimestamps: [],
    providerName: provider.name,
  };
}

module.exports = { dispatchElevenLabsTts };
