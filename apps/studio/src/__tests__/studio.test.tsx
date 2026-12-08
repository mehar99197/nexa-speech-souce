import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import {
  executeZeroStallDeviceAi,
  singleStemVocalSubtract,
  computeVoiceClipCacheKey,
  MAX_LOCAL_AUDIO_SECONDS,
} from '../features/device-ai/deviceAiRuntime';
import { buildBulkZipArchive } from '../features/privacy-vault/PrivacyVault';
import { ExpressiveTtsAndVoiceLabPanel } from '../features/voice-lab/ElevenLabsSuitePanels';

describe('NexaSpeech Studio — Device AI, Privacy Vault & Polymorphic UI', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('executes Run #1 via cloud while prefetching ONNX weights, then executes Run #2 locally with 25% single-stem subtraction', async () => {
    const modelUrl = 'https://models.nexaspeech.local/test_stem_v1.onnx';
    const caps = {
      isTauriDesktop: false,
      ramGb: 16,
      cpuCores: 8,
      webGpuAvailable: true,
      maxBufferSize: 512 * 1024 * 1024,
      eligibleForDeviceAi: true,
    };
    const mix = new Float32Array([0.8, -0.6, 0.25]);
    const vocals = new Float32Array([0.3, -0.2, 0.25]);

    const run1 = await executeZeroStallDeviceAi({
      modelUrl,
      durationSeconds: 30,
      capabilities: caps,
      cloudRunner: async () => singleStemVocalSubtract(mix, vocals),
      localRunner: async () => ({ result: singleStemVocalSubtract(mix, vocals), chunk1Ms: 250 }),
    });
    expect(run1.executedOn).toBe('cloud_first_run');
    expect(run1.prefetchScheduled).toBe(true);
    expect(run1.output[0]).toBeCloseTo(0.5, 5);

    // Wait one tick for idle prefetch promise to populate weight cache
    await new Promise((r) => setTimeout(r, 25));

    const run2 = await executeZeroStallDeviceAi({
      modelUrl,
      durationSeconds: 30,
      capabilities: caps,
      cloudRunner: async () => new Float32Array([0, 0, 0]),
      localRunner: async () => ({ result: singleStemVocalSubtract(mix, vocals), chunk1Ms: 220 }),
    });
    expect(run2.executedOn).toBe('local_device_ai');
    expect(run2.output[1]).toBeCloseTo(-0.4, 5);

    // Over 600s OOM cap forces cloud fallback
    const oomFallback = await executeZeroStallDeviceAi({
      modelUrl,
      durationSeconds: MAX_LOCAL_AUDIO_SECONDS + 5,
      capabilities: caps,
      cloudRunner: async () => new Float32Array([0.1]),
      localRunner: async () => ({ result: new Float32Array([0.9]), chunk1Ms: 100 }),
    });
    expect(oomFallback.executedOn).toBe('cloud_fallback');

    // Mutable clone/remix voice IDs bypass client clip cache
    expect(
      computeVoiceClipCacheKey({ voice_id: 'clone-user1', model_id: 'v4', text: 'hi', settingsJson: '{}' })
    ).toBeNull();
  });

  it('builds a valid PKZIP bulk archive from Privacy Vault audio buffers', () => {
    const zip = buildBulkZipArchive([
      { filename: 'scene_1.wav', data: new Uint8Array([82, 73, 70, 70]) },
      { filename: 'scene_2.wav', data: new Uint8Array([87, 65, 86, 69]) },
    ]);
    // Standard PK\x03\x04 signature
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    expect(zip.byteLength).toBeGreaterThan(100);
  });

  it('dynamically reconfigures VoiceSettings UI sliders when switching model from v4 to v2 to flash_v2_5', () => {
    render(<ExpressiveTtsAndVoiceLabPanel />);
    const select = screen.getByTestId('select-tts-model');
    const panel = screen.getByTestId('polymorphic-param-panel');

    // Default v4: 2 fields (`stability` + `prosody_prompt`), no `similarity_boost`
    expect(panel.getAttribute('data-family')).toBe('v4');
    expect(screen.queryByTestId('param-field-prosody_prompt')).not.toBeNull();
    expect(screen.queryByTestId('param-field-similarity_boost')).toBeNull();

    // Switch to v2: 5 fields (`stability`, `similarity_boost`, `style`, `speed`, `use_speaker_boost`)
    fireEvent.change(select, { target: { value: 'eleven_multilingual_v2' } });
    expect(panel.getAttribute('data-family')).toBe('v2');
    expect(screen.queryByTestId('param-field-similarity_boost')).not.toBeNull();
    expect(screen.queryByTestId('param-field-style')).not.toBeNull();
    expect(screen.queryByTestId('param-field-prosody_prompt')).toBeNull();

    // Switch to flash_v2_5: 3 fields (`stability`, `similarity_boost`, `speed`), no `style`
    fireEvent.change(select, { target: { value: 'eleven_flash_v2_5' } });
    expect(panel.getAttribute('data-family')).toBe('flash_v2_5');
    expect(screen.queryByTestId('param-field-speed')).not.toBeNull();
    expect(screen.queryByTestId('param-field-style')).toBeNull();
  });
});
