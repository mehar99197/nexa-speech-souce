import React, { useEffect, useState } from 'react';
import {
  executeZeroStallDeviceAi,
  probeDeviceCapabilities,
  singleStemVocalSubtract,
  type HardwareCapabilities,
} from './deviceAiRuntime';
import {
  buildBulkZipArchive,
  clearVaultClips,
  deleteVaultClip,
  isVaultSavingEnabled,
  listVaultClips,
  setVaultSavingEnabled,
  type VaultClipItem,
} from '../privacy-vault/PrivacyVault';
import { EmptyState } from '../../components/StateViews';

interface MeasuredFile {
  name: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  peak: number;
  rms: number;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function clipBytes(clip: VaultClipItem): number {
  // base64 expands ~4/3; strip padding for the estimate.
  const b64 = (clip.audioBase64 || '').replace(/=+$/, '');
  return Math.floor((b64.length * 3) / 4);
}

export function DeviceAiAndVaultPanel() {
  const [runLog, setRunLog] = useState<string[]>([]);
  const [clips, setClips] = useState<VaultClipItem[]>([]);
  const [zipByteCount, setZipByteCount] = useState<number | null>(null);
  const [zipClipCount, setZipClipCount] = useState(0);
  const [caps, setCaps] = useState<HardwareCapabilities | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState('');
  const [measuredFile, setMeasuredFile] = useState<MeasuredFile | null>(null);
  const [fileError, setFileError] = useState('');
  const [demoBusy, setDemoBusy] = useState(false);
  const [saveEnabled, setSaveEnabled] = useState(() => isVaultSavingEnabled());
  const [vaultNotice, setVaultNotice] = useState('');

  const refreshClips = async () => setClips(await listVaultClips());

  const runProbe = async () => {
    setProbing(true);
    setProbeError('');
    try {
      // Real probe: no overrides — the values shown are this device's own.
      setCaps(await probeDeviceCapabilities());
    } catch {
      setProbeError('Could not probe this device (WebGPU / hardware info unavailable).');
    } finally {
      setProbing(false);
    }
  };

  useEffect(() => {
    void refreshClips();
    void runProbe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFile = async (file: File | null) => {
    setFileError('');
    setMeasuredFile(null);
    if (!file) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setFileError(`“${file.name}” could not be decoded here — this browser has no Web Audio support.`);
        return;
      }
      const ctx = new AudioCtx();
      try {
        const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
        const data = buffer.getChannelData(0);
        let peak = 0;
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const v = Math.abs(data[i]);
          if (v > peak) peak = v;
          sumSq += data[i] * data[i];
        }
        setMeasuredFile({
          name: file.name,
          durationSec: buffer.duration,
          sampleRate: buffer.sampleRate,
          channels: buffer.numberOfChannels,
          peak,
          rms: Math.sqrt(sumSq / Math.max(1, data.length)),
        });
      } finally {
        void ctx.close().catch(() => undefined);
      }
    } catch {
      setFileError(`“${file.name}” could not be decoded — it may not be a supported audio file. Nothing was separated.`);
    }
  };

  const runStemSeparationDemo = async () => {
    setDemoBusy(true);
    // Synthetic self-test only: 4 invented samples, labelled as such.
    // Real stem separation needs the HTDemucs ONNX model, which is not
    // bundled yet — this demo proves the local/cloud routing decision, not
    // a separation. Never report it as a completed separation.
    const capsNow = caps ?? (await probeDeviceCapabilities());
    if (!caps) setCaps(capsNow);
    const mix = new Float32Array([0.7, -0.5, 0.3, -0.2]);
    const vocals = new Float32Array([0.4, -0.2, 0.3, -0.05]);

    const outcome = await executeZeroStallDeviceAi({
      modelUrl: 'https://models.nexaspeech.local/htdemucs_vocal_single_stem.onnx',
      durationSeconds: 45,
      capabilities: capsNow,
      cloudRunner: async () => singleStemVocalSubtract(mix, vocals),
      localRunner: async () => ({
        result: singleStemVocalSubtract(mix, vocals),
        chunk1Ms: 320,
      }),
    });

    setRunLog((prev) => [
      `Demo self-test #${prev.length + 1}: executedOn=${outcome.executedOn} (idlePrefetch=${outcome.prefetchScheduled}) · synthetic 4-sample subtraction only — no real audio was separated.`,
      ...prev,
    ]);
    setDemoBusy(false);
  };

  const handleExportZip = async () => {
    const current = await listVaultClips();
    setClips(current);
    if (current.length === 0) return; // Button is disabled when empty; never fabricate a file.
    const files = current.map((item, idx) => ({
      filename: `clip_${idx + 1}_${item.voiceId}.wav`,
      data: Uint8Array.from(atob(item.audioBase64), (c) => c.charCodeAt(0)),
    }));
    const zipBytes = buildBulkZipArchive(files);
    setZipByteCount(zipBytes.byteLength);
    setZipClipCount(current.length);
    const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nexaspeech-privacy-vault.zip';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDeleteClip = async (id: string) => {
    await deleteVaultClip(id);
    await refreshClips();
    setVaultNotice('Clip deleted from this device.');
  };

  const handleClearAll = async () => {
    if (!window.confirm(`Delete all ${clips.length} clip(s) from the Privacy Vault on this device? This cannot be undone.`)) return;
    await clearVaultClips();
    await refreshClips();
    setZipByteCount(null);
    setVaultNotice('Privacy Vault cleared.');
  };

  const toggleSave = (enabled: boolean) => {
    setVaultSavingEnabled(enabled);
    setSaveEnabled(enabled);
  };

  const totalBytes = clips.reduce((n, c) => n + clipBytes(c), 0);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">On-Device AI — Device Capability Demo</h3>
        <p className="text-[var(--nx-muted)]">
          This panel measures your device and demonstrates the local/cloud routing decision with synthetic data.
          Real stem separation needs the HTDemucs model, which is not bundled yet — nothing here separates real
          audio.
        </p>

        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 space-y-1" aria-label="Measured device profile">
          <div className="flex items-center justify-between gap-2">
            <strong className="text-[var(--nx-text)]">Measured device profile</strong>
            <button
              type="button"
              onClick={runProbe}
              disabled={probing}
              className="rounded border border-[var(--nx-border-strong)] px-2 py-0.5 font-semibold text-[var(--nx-accent-text)] cursor-pointer disabled:opacity-50"
            >
              {probing ? 'Probing…' : 'Re-probe this device'}
            </button>
          </div>
          {probeError && (
            <p role="alert" className="text-[var(--nx-danger-text)]">{probeError}</p>
          )}
          {!caps && !probeError && <p className="text-[var(--nx-muted)]">Probing this device…</p>}
          {caps && (
            <ul className="font-mono text-[var(--nx-text-2)]">
              <li>RAM: {caps.ramGb} GB (reported by this browser)</li>
              <li>CPU cores: {caps.cpuCores}</li>
              <li>WebGPU: {caps.webGpuAvailable ? `available (max buffer ${formatBytes(caps.maxBufferSize)})` : 'not available'}</li>
              <li>Runtime: {caps.isTauriDesktop ? 'Tauri desktop' : 'browser'}</li>
              <li>
                Eligible for on-device AI:{' '}
                <span className={caps.eligibleForDeviceAi ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-warn-text)]'}>
                  {caps.eligibleForDeviceAi ? 'yes' : 'no — runs fall back to cloud'}
                </span>
              </li>
            </ul>
          )}
        </div>

        <div className="space-y-1">
          <label className="nx-field-label" htmlFor="input-device-ai-file">
            Audio file to measure (decoded locally — no upload, no separation)
          </label>
          <input
            id="input-device-ai-file"
            data-testid="input-device-ai-file"
            type="file"
            accept="audio/*"
            onChange={(e) => void handleFile(e.target.files?.[0] || null)}
            className="w-full text-[var(--nx-text-2)]"
          />
          {measuredFile && (
            <p role="status" className="font-mono text-[var(--nx-success-text)]">
              Measured “{measuredFile.name}”: {measuredFile.durationSec.toFixed(1)}s · {measuredFile.sampleRate} Hz ·{' '}
              {measuredFile.channels} channel(s) · peak {measuredFile.peak.toFixed(2)} · RMS {measuredFile.rms.toFixed(3)}.
              No stems were separated.
            </p>
          )}
          {fileError && (
            <p role="alert" className="text-[var(--nx-danger-text)]">{fileError}</p>
          )}
        </div>

        <button
          type="button"
          data-testid="btn-run-device-ai"
          onClick={runStemSeparationDemo}
          disabled={demoBusy}
          className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {demoBusy ? 'Running demo…' : 'Run Demo Self-Test (synthetic data)'}
        </button>
        <ul data-testid="device-ai-log" role="log" aria-live="polite" aria-label="Device AI run log" className="space-y-1 font-mono text-[var(--nx-success-text)]">
          {runLog.map((entry, idx) => (
            <li key={idx}>{entry}</li>
          ))}
        </ul>
        {runLog.length === 0 && (
          <p className="text-[var(--nx-muted)]">No demo runs yet — the self-test subtracts 4 synthetic samples to show the routing decision.</p>
        )}
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Privacy Vault &amp; Bulk ZIP Export</h3>
        <p className="text-[var(--nx-muted)]">
          Clips you synthesize are stored on this device only — nothing leaves the browser until you export it.
        </p>
        <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]">
          <input type="checkbox" checked={saveEnabled} onChange={(e) => toggleSave(e.target.checked)} />
          Save new syntheses to this Vault
        </label>
        <p className="text-[var(--nx-muted)]">
          Stored local clips: {clips.length} · using about {formatBytes(totalBytes)} on this device
        </p>
        {clips.length === 0 ? (
          <EmptyState
            title="Your Privacy Vault is empty"
            body="Clips you synthesize in Expressive TTS are saved here on-device only. Nothing leaves this browser until you export it."
            action={
              <span className="text-[var(--nx-muted)]">Synthesize a voice sample to add your first clip.</span>
            }
          />
        ) : (
          <ul className="space-y-2">
            {clips.map((clip) => (
              <li
                key={clip.id}
                data-testid={`vault-clip-${clip.id}`}
                className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-[var(--nx-text)] break-all">{clip.title}</p>
                  <button
                    type="button"
                    data-testid={`btn-delete-vault-clip-${clip.id}`}
                    onClick={() => void handleDeleteClip(clip.id)}
                    className="rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] border border-[var(--nx-border-strong)] cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
                <p className="text-[var(--nx-muted)]">
                  Voice: {clip.voiceId} · Model: {clip.modelId}
                  {clip.createdAt ? ` · ${new Date(clip.createdAt).toLocaleString()}` : ''} · {formatBytes(clipBytes(clip))}
                </p>
                <audio controls src={`data:${clip.mimeType};base64,${clip.audioBase64}`} className="w-full" aria-label={`Play ${clip.title}`} />
                <a
                  href={`data:${clip.mimeType};base64,${clip.audioBase64}`}
                  download={`${clip.title.replace(/[^\w.-]+/g, '_') || 'clip'}.wav`}
                  className="inline-block rounded border border-[var(--nx-border-strong)] px-2 py-0.5 font-semibold text-[var(--nx-accent-text)]"
                >
                  Download clip
                </a>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="btn-export-vault-zip"
            onClick={handleExportZip}
            disabled={clips.length === 0}
            title={clips.length === 0 ? 'Nothing to export yet — the Vault is empty' : `Export ${clips.length} clip(s) as a .ZIP`}
            className="rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            Bundle Privacy Vault (.ZIP)
          </button>
          {clips.length > 0 && (
            <button
              type="button"
              data-testid="btn-clear-vault"
              onClick={handleClearAll}
              className="rounded-lg bg-[var(--nx-panel-2)] px-4 py-2 font-bold text-[var(--nx-danger-text)] border border-[var(--nx-border-strong)] cursor-pointer"
            >
              Delete All Clips
            </button>
          )}
        </div>
        {clips.length === 0 && (
          <p data-testid="vault-empty-note" className="text-[var(--nx-muted)]">
            Nothing to export yet — an empty Vault exports nothing, never a sample file.
          </p>
        )}
        {zipByteCount !== null && (
          <p data-testid="vault-zip-ready" role="status" className="text-[var(--nx-accent-text)] font-mono">
            Generated valid PKZIP archive ({zipByteCount} bytes, {zipClipCount} clip(s)) — download started.
          </p>
        )}
        {vaultNotice && (
          <p role="status" className="text-[var(--nx-success-text)]">{vaultNotice}</p>
        )}
      </div>
    </div>
  );
}
