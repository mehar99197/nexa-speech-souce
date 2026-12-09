'use strict';

/**
 * Server-side audio stitching (overnight backend, Phase 2).
 *
 * The old `synthesizeTts` returned only the FIRST chunk's audio while
 * claiming `stitchedChunks: N`. These helpers actually concatenate:
 * - WAV (16-bit PCM, same sample rate/channels): decode each chunk's PCM,
 *   concatenate, re-encode one RIFF header.
 * - MP3 (ElevenLabs): MP3 frames concatenate byte-wise into a valid
 *   stream; duration is derived by parsing frame headers.
 * Word timestamps are merged with cumulative offsets so they stay
 * monotonic to the end of the stitched audio.
 */

function parseWavPcm(wavBuffer) {
  const buf = Buffer.isBuffer(wavBuffer) ? wavBuffer : Buffer.from(wavBuffer);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE buffer');
  }
  const audioFormat = buf.readUInt16LE(20);
  const numChannels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}); expected 16-bit PCM`);
  }
  // Find the `data` chunk (headers may carry extra chunks before it).
  let offset = 12;
  let dataOffset = -1;
  let dataBytes = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataOffset = offset + 8;
      dataBytes = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0) throw new Error('WAV data chunk not found');
  return {
    sampleRate,
    numChannels,
    pcm: buf.subarray(dataOffset, dataOffset + dataBytes),
  };
}

function encodeWavPcm({ sampleRate, numChannels, pcm }) {
  const dataBytes = pcm.length;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(numChannels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * numChannels * 2, 28);
  out.writeUInt16LE(numChannels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataBytes, 40);
  pcm.copy(out, 44);
  return out;
}

/** Concatenates base64 WAV chunks (same format) into one base64 WAV. */
function concatWavBase64(base64Chunks) {
  if (base64Chunks.length === 0) throw new Error('No audio chunks to stitch');
  if (base64Chunks.length === 1) return base64Chunks[0];
  const parsed = base64Chunks.map((b64) => parseWavPcm(Buffer.from(b64, 'base64')));
  const { sampleRate, numChannels } = parsed[0];
  for (const p of parsed.slice(1)) {
    if (p.sampleRate !== sampleRate || p.numChannels !== numChannels) {
      throw new Error('Cannot stitch WAV chunks with mismatched sample rate/channels');
    }
  }
  const pcm = Buffer.concat(parsed.map((p) => p.pcm));
  return encodeWavPcm({ sampleRate, numChannels, pcm }).toString('base64');
}

/** Duration of a 16-bit PCM WAV buffer in milliseconds. */
function wavDurationMs(base64) {
  const { sampleRate, numChannels, pcm } = parseWavPcm(Buffer.from(base64, 'base64'));
  const frames = pcm.length / (2 * numChannels);
  return Math.round((frames / sampleRate) * 1000);
}

// MPEG audio frame bitrate (kbps) / sample-rate tables for duration parsing.
const MP3_BITRATES = {
  1: [null, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, null], // Layer I
  2: [null, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, null], // Layer II
  3: [null, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, null], // Layer III
};
const MP3_SAMPLE_RATES = {
  0: [44100, 22050, 11025],
  1: [48000, 24000, 12000],
  2: [32000, 16000, 8000],
  3: [null, null, null],
};

/** Estimates MP3 duration by walking frame headers (no decode). */
function mp3DurationMs(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let offset = 0;
  let totalMs = 0;
  let frames = 0;
  // Skip an ID3v2 tag if present.
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    offset = 10 + size;
  }
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff || (buf[offset + 1] & 0xe0) !== 0xe0) {
      offset += 1; // resync scan
      continue;
    }
    const versionBits = (buf[offset + 1] >> 3) & 0x03;
    const layerBits = (buf[offset + 1] >> 1) & 0x03;
    const bitrateIdx = (buf[offset + 2] >> 4) & 0x0f;
    const srIdx = (buf[offset + 2] >> 2) & 0x03;
    const padding = (buf[offset + 2] >> 1) & 0x01;
    const layer = layerBits === 3 ? 1 : layerBits === 2 ? 2 : layerBits === 1 ? 3 : 0;
    const bitrate = MP3_BITRATES[layer] ? MP3_BITRATES[layer][bitrateIdx] : null;
    const sampleRate = (MP3_SAMPLE_RATES[versionBits] || [])[srIdx];
    if (!bitrate || !sampleRate || layer === 0) break;
    const samplesPerFrame = layer === 1 ? 384 : layer === 2 ? 1152 : versionBits === 3 ? 1152 : 576;
    const frameLen = layer === 1
      ? Math.floor(((12 * bitrate * 1000) / sampleRate + padding) * 4)
      : Math.floor((144 * bitrate * 1000) / sampleRate) + padding;
    if (frameLen <= 0) break;
    totalMs += (samplesPerFrame / sampleRate) * 1000;
    frames += 1;
    offset += frameLen;
  }
  if (frames === 0) return null; // unparseable: caller must not invent a duration
  return Math.round(totalMs);
}

/** Concatenates base64 MP3 chunks byte-wise (valid MP3 frame stream). */
function concatMp3Base64(base64Chunks) {
  if (base64Chunks.length === 0) throw new Error('No audio chunks to stitch');
  return Buffer.concat(base64Chunks.map((b64) => Buffer.from(b64, 'base64'))).toString('base64');
}

/**
 * Merges per-chunk word timestamps with cumulative offsets.
 * `chunkDurationsMs[i]` is the audio duration of chunk i.
 * Defence in depth: each word is clamped to its own chunk's duration, so
 * a provider whose timestamps run past its audio (the old edge-adapter
 * bug) cannot make the merged timeline non-monotonic across chunks.
 */
function mergeWordTimestamps(chunkTimestamps, chunkDurationsMs) {
  const merged = [];
  let offsetMs = 0;
  for (let i = 0; i < chunkTimestamps.length; i += 1) {
    const chunkDur = Number(chunkDurationsMs[i] || 0);
    for (const wt of chunkTimestamps[i] || []) {
      const start = Math.max(0, Math.min(Number(wt.start_ms || 0), chunkDur));
      const end = Math.max(start, Math.min(Number(wt.end_ms || 0), chunkDur));
      merged.push({ ...wt, start_ms: start + offsetMs, end_ms: end + offsetMs });
    }
    offsetMs += chunkDur;
  }
  return merged;
}

module.exports = {
  parseWavPcm,
  encodeWavPcm,
  concatWavBase64,
  wavDurationMs,
  mp3DurationMs,
  concatMp3Base64,
  mergeWordTimestamps,
};
