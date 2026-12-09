'use strict';

const { bridgeFetch } = require('../utils/bridgeFetch');

/**
 * HeyGen v3 & Serverless GPU (`Fal.ai`, `Replicate`, `RunPod`) + OpenAI/CLI Bridge
 * (`:20129–:20131`) adapters.
 */

async function dispatchHeygenV3Video(provider, payload) {
  const resp = await bridgeFetch(`${provider.baseUrl}/v2/video/generate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': provider.apiKey,
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const err = new Error(`HeyGen upstream HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

/** Polls HeyGen for one upstream video's status (reconciliation). */
async function getHeygenVideoStatus(provider, videoId) {
  const resp = await bridgeFetch(`${provider.baseUrl}/v2/video/${encodeURIComponent(videoId)}`, {
    method: 'GET',
    headers: { 'x-api-key': provider.apiKey },
  });
  if (!resp.ok) {
    const err = new Error(`HeyGen status HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

async function dispatchServerlessGpu(provider, payload) {
  const headers = {
    'content-type': 'application/json',
    ...(provider.driver === 'fal'
      ? { authorization: `Key ${provider.apiKey}` }
      : { authorization: `Bearer ${provider.apiKey}` }),
  };
  const resp = await bridgeFetch(provider.baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ input: payload }),
  });
  if (!resp.ok) {
    const err = new Error(`Serverless GPU (${provider.driver}) HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

async function dispatchOpenAiOrCliBridgeLlm(provider, messages, modelOverride = null) {
  const targetModel = modelOverride || provider.models?.[0]?.id || 'gpt-4o-mini';
  const resp = await bridgeFetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: targetModel,
      messages,
      temperature: 0.4,
    }),
  });
  if (!resp.ok) {
    const err = new Error(`LLM/Bridge upstream HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '';
}

module.exports = {
  dispatchHeygenV3Video,
  getHeygenVideoStatus,
  dispatchServerlessGpu,
  dispatchOpenAiOrCliBridgeLlm,
};
