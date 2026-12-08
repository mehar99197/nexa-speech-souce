import React, { useEffect, useState } from 'react';
import {
  executeZeroStallDeviceAi,
  probeDeviceCapabilities,
  singleStemVocalSubtract,
} from './deviceAiRuntime';
import {
  buildBulkZipArchive,
  listVaultClips,
  type VaultClipItem,
} from '../privacy-vault/PrivacyVault';
import { EmptyState } from '../../components/StateViews';

export function DeviceAiAndVaultPanel() {
  const [runLog, setRunLog] = useState<string[]>([]);
  const [clips, setClips] = useState<VaultClipItem[]>([]);
  const [zipByteCount, setZipByteCount] = useState<number | null>(null);

  useEffect(() => {
    void listVaultClips().then(setClips);
  }, []);

  const runStemSeparationDemo = async () => {
    const caps = await probeDeviceCapabilities({
      webGpuAvailable: true,
      maxBufferSize: 512 * 1024 * 1024,
      ramGb: 16,
      cpuCores: 8,
    });
    const mix = new Float32Array([0.7, -0.5, 0.3, -0.2]);
    const vocals = new Float32Array([0.4, -0.2, 0.3, -0.05]);

    const outcome = await executeZeroStallDeviceAi({
      modelUrl: 'https://models.nexaspeech.local/htdemucs_vocal_single_stem.onnx',
      durationSeconds: 45,
      capabilities: caps,
      cloudRunner: async () => singleStemVocalSubtract(mix, vocals),
      localRunner: async () => ({
        result: singleStemVocalSubtract(mix, vocals),
        chunk1Ms: 320,
      }),
    });

    setRunLog((prev) => [
      `Run #${prev.length + 1}: executedOn=${outcome.executedOn} (idlePrefetch=${outcome.prefetchScheduled}) · bgm[0]=${outcome.output[0].toFixed(2)}`,
      ...prev,
    ]);
  };

  const handleExportZip = async () => {
    const current = await listVaultClips();
    setClips(current);
    const files = (current.length > 0
      ? current
      : [{ id: 'sample', title: 'sample', voiceId: 'aria', modelId: 'v4', audioBase64: btoa('RIFF'), mimeType: 'audio/wav', createdAt: '' }]
    ).map((item, idx) => ({
      filename: `clip_${idx + 1}_${item.voiceId}.wav`,
      data: Uint8Array.from(atob(item.audioBase64), (c) => c.charCodeAt(0)),
    }));
    const zipBytes = buildBulkZipArchive(files);
    setZipByteCount(zipBytes.byteLength);
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">
          Priority 3 — Zero-Stall Device AI (Run #1 Cloud + Idle Prefetch → Run #2 Local 25% iSTFT)
        </h3>
        <p className="text-[var(--nx-muted)]">
          Run #1 returns immediately from Cloud while `requestIdleCallback` prefetches ONNX weights into `CacheStorage`.
          Run #2 executes locally via 25%-compute single-stem vocal subtraction (`bgm = mix - vocals`).
        </p>
        <button
          type="button"
          data-testid="btn-run-device-ai"
          onClick={runStemSeparationDemo}
          className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          Execute Stem Isolation Pass
        </button>
        <ul data-testid="device-ai-log" role="log" aria-live="polite" aria-label="Device AI run log" className="space-y-1 font-mono text-[var(--nx-success-text)]">
          {runLog.map((entry, idx) => (
            <li key={idx}>{entry}</li>
          ))}
        </ul>
        {runLog.length === 0 && (
          <p className="text-[var(--nx-muted)]">No runs yet — execute a stem isolation pass to see the log.</p>
        )}
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">IndexedDB Privacy Vault &amp; Bulk ZIP Export</h3>
        <p className="text-[var(--nx-muted)]">Stored local clips: {clips.length}</p>
        {clips.length === 0 && (
          <EmptyState
            title="Your Privacy Vault is empty"
            body="Clips you synthesize in Expressive TTS & Voice Lab are saved here on-device only. Nothing leaves this browser until you export it."
          />
        )}
        <button
          type="button"
          data-testid="btn-export-vault-zip"
          onClick={handleExportZip}
          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          Bundle Privacy Vault (.ZIP)
        </button>
        {zipByteCount !== null && (
          <p data-testid="vault-zip-ready" role="status" className="text-[var(--nx-accent-text)] font-mono">
            Generated valid PKZIP archive ({zipByteCount} bytes)
          </p>
        )}
      </div>
    </div>
  );
}
