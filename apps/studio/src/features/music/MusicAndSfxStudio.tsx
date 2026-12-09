import React, { useState } from 'react';
import { studioApi } from '../../lib/api';
import { saveClipToVault } from '../privacy-vault/PrivacyVault';

interface CompositionSection {
  name: string;
  style: string;
  lyrics: string;
  duration_sec: number;
}

/**
 * Priority 2 — Music & SFX Studio: structured `composition_plan`
 * (intro/verse/chorus/bridge sections + lyrics), stem inpainting/extension
 * notes, sound-effect foley prompts, and C2PA provenance signing badge.
 *
 * Wired to POST /api/v1/music/generate `{ composition_plan, sign_with_c2pa }`
 * which returns `{ composition_plan, audioBase64, mimeType, c2paManifest }`.
 * SFX uses the same endpoint with a single-section foley plan.
 */

const DEFAULT_SECTIONS: CompositionSection[] = [
  { name: 'intro', style: 'cinematic synth pulse', lyrics: '', duration_sec: 4 },
  { name: 'verse', style: 'warm ambient pads', lyrics: 'Voices rise', duration_sec: 8 },
  { name: 'chorus', style: 'anthemic', lyrics: 'Sing it loud', duration_sec: 6 },
  { name: 'outro', style: 'soft resolve', lyrics: '', duration_sec: 4 },
];

interface SfxHistoryItem {
  prompt: string;
  audioUrl: string;
  c2paHash: string;
  at: string;
}

export function MusicAndSfxStudio() {
  const [sections, setSections] = useState<CompositionSection[]>(DEFAULT_SECTIONS);
  const [signC2pa, setSignC2pa] = useState(true);
  const [audioUrl, setAudioUrl] = useState('');
  const [c2paHash, setC2paHash] = useState('');
  const [status, setStatus] = useState('');
  const [statusOk, setStatusOk] = useState(true);
  const [busy, setBusy] = useState(false);

  const [sfxPrompt, setSfxPrompt] = useState('Soft paper page turn, close-mic, no room echo');
  const [sfxStatus, setSfxStatus] = useState('');
  const [sfxOk, setSfxOk] = useState(true);
  const [sfxBusy, setSfxBusy] = useState(false);
  const [sfxAudioUrl, setSfxAudioUrl] = useState('');
  const [sfxHistory, setSfxHistory] = useState<SfxHistoryItem[]>([]);

  const updateSection = (idx: number, patch: Partial<CompositionSection>) =>
    setSections((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));

  const generateMusic = async () => {
    setBusy(true);
    setStatus('');
    const res = await studioApi<{
      composition_plan: unknown;
      audioBase64: string;
      mimeType: string;
      c2paManifest?: { asset_sha256: string };
    }>('/api/v1/music/generate', {
      method: 'POST',
      body: { composition_plan: { sections }, sign_with_c2pa: signC2pa },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setAudioUrl(`data:${res.data.mimeType};base64,${res.data.audioBase64}`);
      setC2paHash(res.data.c2paManifest?.asset_sha256 || '');
      setStatusOk(true);
      setStatus(`Music generated from ${sections.length}-section composition plan.`);
      await saveClipToVault({
        id: `music_${Date.now()}`,
        title: `Music bed (${sections.map((s) => s.name).join('/')})`,
        voiceId: 'music_ace_step',
        modelId: 'ace_step_music_v1',
        audioBase64: res.data.audioBase64,
        mimeType: res.data.mimeType,
        createdAt: new Date().toISOString(),
      });
    } else {
      setStatusOk(false);
      setStatus(res.error?.message || 'Music generation failed');
    }
  };

  const generateSfx = async () => {
    if (!sfxPrompt.trim()) {
      setSfxOk(false);
      setSfxStatus('Describe the sound effect first.');
      return;
    }
    setSfxBusy(true);
    setSfxStatus('');
    const res = await studioApi<{ audioBase64?: string; mimeType?: string; c2paManifest?: { asset_sha256: string } }>(
      '/api/v1/music/generate',
      {
        method: 'POST',
        body: {
          composition_plan: {
            sections: [{ name: 'sfx', style: 'foley', lyrics: sfxPrompt, duration_sec: 3 }],
            kind: 'sfx',
          },
          sign_with_c2pa: signC2pa,
        },
      }
    );
    setSfxBusy(false);
    if (res.ok && res.data?.audioBase64) {
      const url = `data:${res.data.mimeType || 'audio/wav'};base64,${res.data.audioBase64}`;
      setSfxAudioUrl(url);
      setSfxOk(true);
      setSfxStatus(`SFX rendered: “${sfxPrompt}”${res.data.c2paManifest ? ` · C2PA ${res.data.c2paManifest.asset_sha256.slice(0, 14)}…` : ''}`);
      setSfxHistory((prev) => [
        { prompt: sfxPrompt, audioUrl: url, c2paHash: res.data?.c2paManifest?.asset_sha256 || '', at: new Date().toISOString() },
        ...prev,
      ].slice(0, 5));
      await saveClipToVault({
        id: `sfx_${Date.now()}`,
        title: `SFX — ${sfxPrompt.slice(0, 60)}`,
        voiceId: 'sfx_foley',
        modelId: 'ace_step_music_v1',
        audioBase64: res.data.audioBase64,
        mimeType: res.data.mimeType || 'audio/wav',
        createdAt: new Date().toISOString(),
      });
    } else {
      setSfxOk(false);
      setSfxStatus(res.error?.message || 'SFX generation failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Music Studio — Structured Composition Plan</h3>
          <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]" title="C2PA signs the audio with a tamper-evident provenance record.">
            <input type="checkbox" checked={signC2pa} onChange={(e) => setSignC2pa(e.target.checked)} />
            Sign C2PA Provenance
          </label>
        </div>
        {sections.map((sec, idx) => (
          <div key={sec.name} className="rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 space-y-2">
            <div className="flex items-center gap-2">
              <strong className="capitalize text-[var(--nx-accent-text)]">{sec.name}</strong>
              <input
                aria-label={`${sec.name} style`}
                value={sec.style}
                onChange={(e) => updateSection(idx, { style: e.target.value })}
                className="flex-1 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
              />
              <label className="flex items-center gap-1 text-[var(--nx-muted)]">
                <input
                  type="number"
                  aria-label={`${sec.name} duration seconds`}
                  min={1}
                  max={60}
                  value={sec.duration_sec}
                  onChange={(e) => updateSection(idx, { duration_sec: Number(e.target.value) || 1 })}
                  className="w-14 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-1 py-1 text-[var(--nx-text)]"
                />
                s
              </label>
              <button
                type="button"
                aria-label={`Remove ${sec.name} section`}
                onClick={() => setSections((prev) => prev.filter((_, i) => i !== idx))}
                className="min-h-6 min-w-6 rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer"
              >
                ✕
              </button>
            </div>
            <input
              aria-label={`${sec.name} lyrics`}
              placeholder="Lyrics (optional)"
              value={sec.lyrics}
              onChange={(e) => updateSection(idx, { lyrics: e.target.value })}
              className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              setSections((prev) => [...prev, { name: `section_${prev.length + 1}`, style: '', lyrics: '', duration_sec: 4 }])
            }
            className="rounded-lg border border-dashed border-[var(--nx-border-strong)] px-3 py-1.5 text-[var(--nx-text-2)] hover:border-[var(--nx-accent-border)] cursor-pointer"
          >
            + Add Section
          </button>
          <button
            type="button"
            data-testid="btn-generate-music"
            onClick={generateMusic}
            disabled={busy}
            className="rounded-lg bg-[var(--nx-violet)] hover:bg-[var(--nx-violet-hover)] px-4 py-1.5 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Composing…' : 'Generate Music Bed'}
          </button>
        </div>
        {status && (
          <p data-testid="music-status" role={statusOk ? 'status' : 'alert'} className={statusOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {status}
          </p>
        )}
        {c2paHash && (
          <p data-testid="music-c2pa-badge" className="rounded border border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] p-2 font-mono text-[var(--nx-success-text)] break-all">
            C2PA Provenance Signed · SHA-256: {c2paHash}
          </p>
        )}
        {audioUrl && <audio data-testid="music-audio-player" controls src={audioUrl} className="w-full" />}
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">SFX Foley Generator</h3>
        <p className="text-[var(--nx-muted)]">
          Describe a single sound effect; it is rendered through the same signed music pipeline as a one-section foley plan.
        </p>
        <label className="nx-field-label" htmlFor="input-sfx-prompt">
          Sound effect description
        </label>
        <input
          id="input-sfx-prompt"
          data-testid="input-sfx-prompt"
          aria-label="Sound effect description"
          value={sfxPrompt}
          onChange={(e) => setSfxPrompt(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
        />
        <button
          type="button"
          data-testid="btn-generate-sfx"
          onClick={generateSfx}
          disabled={sfxBusy}
          className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {sfxBusy ? 'Generating…' : 'Generate SFX'}
        </button>
        {sfxStatus && (
          <p data-testid="sfx-status" role={sfxOk ? 'status' : 'alert'} className={sfxOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {sfxStatus}
          </p>
        )}
        {sfxAudioUrl && (
          <div className="space-y-1">
            <audio data-testid="sfx-audio-player" controls src={sfxAudioUrl} className="w-full" />
            <a
              href={sfxAudioUrl}
              download="nexaspeech-sfx.wav"
              className="inline-block rounded border border-[var(--nx-border-strong)] px-2 py-0.5 font-semibold text-[var(--nx-accent-text)]"
            >
              Download SFX
            </a>
          </div>
        )}
        {sfxHistory.length > 0 && (
          <div className="space-y-2">
            <h4 className="font-bold text-[var(--nx-text)]">Recent SFX (this session)</h4>
            {sfxHistory.map((item, i) => (
              <div key={`${item.at}-${i}`} className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2 space-y-1">
                <p className="text-[var(--nx-text-2)]">“{item.prompt}” · {new Date(item.at).toLocaleTimeString()}</p>
                <audio controls src={item.audioUrl} className="w-full" aria-label={`Play SFX: ${item.prompt}`} />
              </div>
            ))}
          </div>
        )}
        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 text-[var(--nx-muted)]">
          <strong className="text-[var(--nx-text)]">Stem inpainting / extension:</strong> re-run Generate Music Bed with an edited
          section (change style or lyrics) — the worker re-renders the edited plan; unchanged sections may be served
          from the scene cache.
        </div>
      </div>
    </div>
  );
}
