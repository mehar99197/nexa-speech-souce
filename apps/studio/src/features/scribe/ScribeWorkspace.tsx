import React, { useState } from 'react';
import { studioApi } from '../../lib/api';

interface ScribeWord {
  word: string;
  speaker: string;
  start_ms: number;
  end_ms: number;
}

/**
 * Priority 2 — Scribe Workspace: diarized STT with word-level timestamps,
 * custom `keyterms` boosting, PII/PHI `entity_redaction` (transcript mask +
 * audio bleep note) and SRT/VTT/JSON export built client-side from the
 * returned word timings.
 *
 * Wired to POST /api/v1/scribe/transcribe which returns
 * `{ transcript, language_code, keyterms_boosted, entities_redacted, words[], srt }`.
 */

function msToSrt(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

function msToVtt(ms: number): string {
  return msToSrt(ms).replace(',', '.');
}

export function wordsToVtt(words: ScribeWord[]): string {
  const lines = ['WEBVTT', ''];
  words.forEach((w, i) => {
    lines.push(`${i + 1}`, `${msToVtt(w.start_ms)} --> ${msToVtt(w.end_ms)}`, `${w.speaker}: ${w.word}`, '');
  });
  return lines.join('\n');
}

export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ScribeWorkspace() {
  const [input, setInput] = useState('Speaker 1: Reach me at founder@nexaspeech.com or 415-555-0199 regarding NexaSpeech.');
  const [keyterms, setKeyterms] = useState('NexaSpeech, 4K, Hyperframes');
  const [redact, setRedact] = useState(true);
  const [result, setResult] = useState<{
    transcript: string;
    language_code: string;
    keyterms_boosted: string[];
    entities_redacted: number;
    words: ScribeWord[];
    srt?: string;
  } | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const runTranscribe = async () => {
    setBusy(true);
    setStatus('');
    const res = await studioApi<{
      transcript: string;
      language_code: string;
      keyterms_boosted: string[];
      entities_redacted: number;
      words: ScribeWord[];
      srt?: string;
    }>('/api/v1/scribe/transcribe', {
      method: 'POST',
      body: {
        simulated_audio_text: input,
        entity_redaction: redact,
        keyterms: keyterms.split(',').map((k) => k.trim()).filter(Boolean),
      },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setResult(res.data);
      setStatus(
        `Transcribed (${res.data.language_code}) — ${res.data.entities_redacted} PII entities redacted, ${res.data.keyterms_boosted.length} keyterms boosted.`
      );
    } else {
      setStatus(res.error?.message || 'Transcription failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Scribe STT — Diarization &amp; PII/PHI Redaction</h3>
        <p className="text-slate-400">
          Paste transcript text (or a simulated audio transcript) — the control-api diarizes speakers, boosts keyterms,
          and masks PII/PHI entities. Audio bleep redaction applies on the worker render path.
        </p>
        <textarea
          data-testid="input-scribe-text"
          rows={5}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-slate-100"
        />
        <input
          aria-label="Keyterms (comma separated)"
          placeholder="Keyterms, comma separated"
          value={keyterms}
          onChange={(e) => setKeyterms(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
        />
        <label className="flex items-center gap-1.5 text-slate-300">
          <input type="checkbox" checked={redact} onChange={(e) => setRedact(e.target.checked)} />
          PII/PHI entity redaction (emails, phones, SSNs)
        </label>
        <button
          type="button"
          data-testid="btn-transcribe"
          onClick={runTranscribe}
          disabled={busy}
          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {busy ? 'Transcribing…' : 'Transcribe & Redact PII'}
        </button>
        {status && (
          <p data-testid="scribe-status" className="text-emerald-400">
            {status}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Diarized Transcript &amp; Exports</h3>
        {!result ? (
          <p className="text-slate-400">Run a transcription to see the diarized, redacted transcript.</p>
        ) : (
          <>
            <p data-testid="scribe-transcript" className="rounded border border-slate-800 bg-slate-950 p-3 font-mono text-amber-300">
              {result.transcript}
            </p>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px]">
              {result.words.map((w, i) => (
                <span key={i} className={w.speaker === 'speaker_0' ? 'text-sky-300' : 'text-violet-300'}>
                  [{w.speaker} {w.start_ms}ms] {w.word}{' '}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => result.srt && downloadText('transcript.srt', result.srt)}
                disabled={!result.srt}
                className="rounded bg-slate-800 px-3 py-1.5 font-semibold text-white border border-slate-600 cursor-pointer disabled:opacity-40"
              >
                Download .SRT
              </button>
              <button
                type="button"
                onClick={() => downloadText('transcript.vtt', wordsToVtt(result.words), 'text/vtt')}
                className="rounded bg-slate-800 px-3 py-1.5 font-semibold text-white border border-slate-600 cursor-pointer"
              >
                Download .VTT
              </button>
              <button
                type="button"
                onClick={() => downloadText('transcript.json', JSON.stringify(result, null, 2), 'application/json')}
                className="rounded bg-slate-800 px-3 py-1.5 font-semibold text-white border border-slate-600 cursor-pointer"
              >
                Download .JSON
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
