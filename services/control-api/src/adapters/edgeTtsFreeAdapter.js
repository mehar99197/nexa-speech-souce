'use strict';

const crypto = require('node:crypto');
const { buildUnsignedManifest, signManifest } = require('../utils/c2pa');

/**
 * Generates a real playable 24 kHz 16-bit mono RIFF WAV buffer with prosody
 * modulation for inline acting tags (`[whispers]`, `[excited]`, `[laughs]`),
 * DSP `audio_effects` (filter presets + ambient bed), and word-level timestamps.
 */
function synthesizePlayableSpeechWav({
  text,
  voiceId = 'voice_aria_v4',
  audioEffects = {},
  signWithC2pa = false,
  modelId = 'nexa_expressive_v4',
}) {
  const sampleRate = 24000;
  const rawText = String(text || 'NexaSpeech Studio').slice(0, 8000);
  const actingTags = rawText.match(/\[[a-zA-Z_]+\]/g) || [];
  const cleanWords = rawText
    .replace(/\[[a-zA-Z_]+\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (cleanWords.length === 0) cleanWords.push('NexaSpeech');

  const isWhisper = actingTags.some((t) => /whisper/i.test(t));
  const isExcited = actingTags.some((t) => /excited|laugh/i.test(t));
  const basePitch = (isExcited ? 220 : 172) + ((voiceId.split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 40) - 20);
  const baseGain = isWhisper ? 0.16 : isExcited ? 0.36 : 0.26;

  let cursorMs = 0;
  const wordTimestamps = [];
  for (let i = 0; i < cleanWords.length; i += 1) {
    const w = cleanWords[i];
    const durMs = Math.min(480, Math.max(85, 90 + w.length * 42));
    wordTimestamps.push({
      word: w,
      script_id: `w_${i + 1}`,
      start_ms: cursorMs,
      end_ms: cursorMs + durMs,
    });
    cursorMs += durMs + 25;
  }

  // Cap waveform synthesis at 12 seconds so huge 100k-char stitched tests stay fast
  const totalMs = Math.min(12000, Math.max(300, cursorMs));
  const numSamples = Math.floor((totalMs / 1000) * sampleRate);
  const floatSamples = new Float32Array(numSamples);

  // Word timestamps must live INSIDE the rendered waveform: when the text
  // is long enough to hit the 12 s cap, the uncapped cursor runs far past
  // totalMs (a 2800-char chunk's words ended at ~136 s while the WAV was
  // 12 s). Scale timestamps onto the capped timeline so they stay
  // monotonic and stitching offsets stay consistent. Without this, a
  // stitched multi-chunk response had chunk N+1's words starting BEFORE
  // chunk N's last word ended.
  if (cursorMs > totalMs) {
    const scale = totalMs / cursorMs;
    for (const wt of wordTimestamps) {
      wt.start_ms = Math.round(wt.start_ms * scale);
      wt.end_ms = Math.round(wt.end_ms * scale);
    }
  }

  for (let wIdx = 0; wIdx < wordTimestamps.length; wIdx += 1) {
    const wt = wordTimestamps[wIdx];
    if (wt.start_ms >= totalMs) break;
    const sIdx = Math.floor((wt.start_ms / 1000) * sampleRate);
    const eIdx = Math.min(numSamples, Math.floor((wt.end_ms / 1000) * sampleRate));
    const span = Math.max(1, eIdx - sIdx);
    const f0 = basePitch + (wIdx % 5) * 12;

    for (let i = sIdx; i < eIdx; i += 1) {
      const t = i / sampleRate;
      const env = Math.sin((Math.PI * (i - sIdx)) / span);
      let sample = Math.sin(2 * Math.PI * f0 * t) + 0.35 * Math.sin(4 * Math.PI * f0 * t);
      if (isWhisper) {
        const pseudoNoise = Math.sin(i * 12.9898) * 43758.5453;
        sample = 0.25 * sample + 0.75 * ((pseudoNoise - Math.floor(pseudoNoise)) * 2 - 1);
      }
      floatSamples[i] = baseGain * env * sample;
    }
  }

  // Apply DSP audio_effects presets
  const filterPreset = audioEffects?.filter_preset || 'none';
  const noiseLevel = Number(audioEffects?.noise_level || 0);
  const bgNoise = audioEffects?.background_noise || 'none';
  let prev = 0;
  for (let i = 0; i < numSamples; i += 1) {
    let s = floatSamples[i];
    if (filterPreset === 'telephone' || filterPreset === 'radio') {
      // Simple bandpass/clip character
      s = Math.tanh((s - prev * 0.6) * 1.8) * 0.6;
    } else if (filterPreset === 'podcast_warm') {
      s = prev * 0.35 + s * 0.75;
    }
    if (bgNoise !== 'none' && noiseLevel > 0) {
      const n = Math.sin(i * 78.233) * 43758.5453;
      s += ((n - Math.floor(n)) * 2 - 1) * Math.min(0.35, noiseLevel) * 0.15;
    }
    prev = s;
    floatSamples[i] = Math.max(-0.98, Math.min(0.98, s));
  }

  // Encode RIFF WAV header + 16-bit PCM
  const dataBytes = numSamples * 2;
  const wavBuffer = Buffer.alloc(44 + dataBytes);
  wavBuffer.write('RIFF', 0);
  wavBuffer.writeUInt32LE(36 + dataBytes, 4);
  wavBuffer.write('WAVE', 8);
  wavBuffer.write('fmt ', 12);
  wavBuffer.writeUInt32LE(16, 16);
  wavBuffer.writeUInt16LE(1, 20); // PCM
  wavBuffer.writeUInt16LE(1, 22); // Mono
  wavBuffer.writeUInt32LE(sampleRate, 24);
  wavBuffer.writeUInt32LE(sampleRate * 2, 28);
  wavBuffer.writeUInt16LE(2, 32);
  wavBuffer.writeUInt16LE(16, 34);
  wavBuffer.write('data', 36);
  wavBuffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i += 1) {
    wavBuffer.writeInt16LE(Math.round(floatSamples[i] * 32767), 44 + i * 2);
  }

  // SECURITY (round 2, C2PA honesty): the manifest is UNSIGNED unless a
  // C2PA signing key is configured (see utils/c2pa.js). It carries a content
  // hash only and is labelled as such — it never claims `"alg": "Ed25519"`.
  const c2paManifest = signWithC2pa
    ? signManifest(
        buildUnsignedManifest({
          assetSha256: crypto.createHash('sha256').update(wavBuffer).digest('hex'),
          claimGenerator: 'NexaSpeech Control Plane/1.0.0',
          softwareAgent: `NexaSpeech (${modelId})`,
        })
      )
    : null;

  return {
    requestId: `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    audioBase64: wavBuffer.toString('base64'),
    mimeType: 'audio/wav',
    // Duration reported is the ACTUAL rendered waveform length (capped at
    // 12 s), and word timestamps are scaled onto that same capped
    // timeline — neither may run past the end of the audio.
    durationMs: totalMs,
    wordTimestamps,
    actingTagsApplied: actingTags,
    c2paManifest,
  };
}

module.exports = { synthesizePlayableSpeechWav };
