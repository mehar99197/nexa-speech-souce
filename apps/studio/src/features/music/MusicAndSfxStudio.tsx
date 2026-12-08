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
  { name: 'verse', style: 'warm ambient pads', lyrics: 'Sovereign voices rise', duration_sec: 8 },
  { name: 'chorus', style: 'anthemic', lyrics: 'NexaSpeech, sing it loud', duration_sec: 6 },
  { name: 'outro', style: 'soft resolve', lyrics: '', duration_sec: 4 },
];

export function MusicAndSfxStudio() {
  const [sections, setSections] = useState<CompositionSection[]>(DEFAULT_SECTIONS);
  const [signC2pa, setSignC2pa] = useState(true);
  const [audioUrl, setAudioUrl] = useState('');
  const [c2paHash, setC2paHash] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const [sfxPrompt, setSfxPrompt] = useState('Soft paper page turn, close-mic, no room echo');
  const [sfxStatus, setSfxStatus] = useState('');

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
      setStatus(res.error?.message || 'Music generation failed');
    }
  };

  const generateSfx = async () => {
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
    if (res.ok && res.data?.audioBase64) {
      setSfxStatus(`SFX rendered: “${sfxPrompt}”${res.data.c2paManifest ? ` · C2PA ${res.data.c2paManifest.asset_sha256.slice(0, 14)}…` : ''}`);
    } else {
      setSfxStatus(res.error?.message || 'SFX generation failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">Music Studio — Structured Composition Plan</h3>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={signC2pa} onChange={(e) => setSignC2pa(e.target.checked)} />
            Sign C2PA
          </label>
        </div>
        {sections.map((sec, idx) => (
          <div key={sec.name} className="rounded-lg border border-slate-800 bg-slate-950/90 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <strong className="capitalize text-sky-400">{sec.name}</strong>
              <input
                aria-label={`${sec.name} style`}
                value={sec.style}
                onChange={(e) => updateSection(idx, { style: e.target.value })}
                className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
              />
              <label className="flex items-center gap-1 text-slate-400">
                <input
                  type="number"
                  aria-label={`${sec.name} duration seconds`}
                  min={1}
                  max={60}
                  value={sec.duration_sec}
                  onChange={(e) => updateSection(idx, { duration_sec: Number(e.target.value) || 1 })}
                  className="w-14 rounded border border-slate-700 bg-slate-900 px-1 py-1 text-white"
                />
                s
              </label>
              <button
                type="button"
                aria-label={`Remove ${sec.name} section`}
                onClick={() => setSections((prev) => prev.filter((_, i) => i !== idx))}
                className="rounded bg-slate-800 px-2 py-0.5 text-rose-300 cursor-pointer"
              >
                ✕
              </button>
            </div>
            <input
              aria-label={`${sec.name} lyrics`}
              placeholder="Lyrics (optional)"
              value={sec.lyrics}
              onChange={(e) => updateSection(idx, { lyrics: e.target.value })}
              className="w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-white"
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              setSections((prev) => [...prev, { name: `section_${prev.length + 1}`, style: '', lyrics: '', duration_sec: 4 }])
            }
            className="rounded-lg border border-dashed border-slate-600 px-3 py-1.5 text-slate-300 hover:border-sky-500 cursor-pointer"
          >
            + Add Section
          </button>
          <button
            type="button"
            data-testid="btn-generate-music"
            onClick={generateMusic}
            disabled={busy}
            className="rounded-lg bg-violet-600 hover:bg-violet-500 px-4 py-1.5 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Composing…' : 'Generate Music Bed'}
          </button>
        </div>
        {status && (
          <p data-testid="music-status" className="text-emerald-400">
            {status}
          </p>
        )}
        {c2paHash && (
          <p data-testid="music-c2pa-badge" className="rounded border border-emerald-600 bg-emerald-950/40 p-2 font-mono text-emerald-300">
            C2PA Provenance Signed · SHA-256: {c2paHash}
          </p>
        )}
        {audioUrl && <audio data-testid="music-audio-player" controls src={audioUrl} className="w-full" />}
      </div>

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">SFX Foley Generator</h3>
        <p className="text-slate-400">
          Describe a single sound effect; it is rendered through the same signed music pipeline as a one-section foley plan.
        </p>
        <input
          data-testid="input-sfx-prompt"
          value={sfxPrompt}
          onChange={(e) => setSfxPrompt(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
        />
        <button
          type="button"
          data-testid="btn-generate-sfx"
          onClick={generateSfx}
          className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          Generate SFX
        </button>
        {sfxStatus && <p className="text-emerald-400">{sfxStatus}</p>}
        <div className="rounded border border-slate-800 bg-slate-950 p-3 text-slate-400">
          <strong className="text-slate-200">Stem inpainting / extension:</strong> re-run Generate Music Bed with an edited
          section (change style or lyrics) — the worker re-renders only changed sections and keeps the rest cached
          per scene checkpoint.
        </div>
      </div>
    </div>
  );
}
