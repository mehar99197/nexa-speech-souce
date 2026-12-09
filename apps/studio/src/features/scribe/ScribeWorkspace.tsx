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
  const [statusOk, setStatusOk] = useState(true);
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
      setStatusOk(true);
      setStatus(
        `Transcribed (${res.data.language_code}) — ${res.data.entities_redacted} PII entities redacted, ${res.data.keyterms_boosted.length} keyterms boosted.`
      );
    } else {
      setStatusOk(false);
      setStatus(res.error?.message || 'Transcription failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Scribe — Diarization &amp; PII/PHI Redaction</h3>
        <p className="text-[var(--nx-muted)]">
          Paste transcript text (or a simulated audio transcript) — the control-api diarizes speakers, boosts keyterms,
          and masks PII/PHI entities. Audio upload and recording are not available yet, so this panel works from text,
          not from an audio file. Audio bleep redaction applies on the worker render path.
        </p>
        <label className="nx-field-label" htmlFor="input-scribe-text">
          Transcript text to diarize and redact
        </label>
        <textarea
          id="input-scribe-text"
          data-testid="input-scribe-text"
          aria-label="Transcript text to diarize and redact"
          rows={5}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-3 text-[var(--nx-text)]"
        />
        <input
          aria-label="Keyterms (comma separated)"
          placeholder="Keyterms, comma separated"
          value={keyterms}
          onChange={(e) => setKeyterms(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
        />
        <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]">
          <input type="checkbox" checked={redact} onChange={(e) => setRedact(e.target.checked)} />
          PII/PHI entity redaction (emails, phones, SSNs)
        </label>
        <button
          type="button"
          data-testid="btn-transcribe"
          onClick={runTranscribe}
          disabled={busy}
          className="rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {busy ? 'Transcribing…' : 'Transcribe & Redact PII'}
        </button>
        {status && (
          <p data-testid="scribe-status" role={statusOk ? 'status' : 'alert'} className={statusOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {status}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Diarized Transcript &amp; Exports</h3>
        {!result ? (
          <p className="text-[var(--nx-muted)]">Run a transcription to see the diarized, redacted transcript.</p>
        ) : (
          <>
            <p data-testid="scribe-transcript" className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 font-mono text-[var(--nx-warn-text)]">
              {result.transcript}
            </p>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 font-mono text-[11px]">
              {result.words.map((w, i) => (
                <span key={i} className={w.speaker === 'speaker_0' ? 'text-[var(--nx-accent-text)]' : 'text-[var(--nx-violet-text)]'}>
                  [{w.speaker} {w.start_ms}ms] {w.word}{' '}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => result.srt && downloadText('transcript.srt', result.srt)}
                disabled={!result.srt}
                title={result.srt ? 'Download SRT captions' : 'The server did not return SRT captions for this transcript'}
                className="rounded bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer disabled:opacity-40"
              >
                Download .SRT
              </button>
              {!result.srt && <span className="text-slate-400">SRT unavailable — the server returned no SRT for this transcript.</span>}
              <button
                type="button"
                onClick={() => downloadText('transcript.vtt', wordsToVtt(result.words), 'text/vtt')}
                className="rounded bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer"
              >
                Download .VTT
              </button>
              <button
                type="button"
                onClick={() => downloadText('transcript.json', JSON.stringify(result, null, 2), 'application/json')}
                className="rounded bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer"
              >
                Download .JSON
              </button>
            </div>
            {!result.srt && (
              <p className="text-[var(--nx-muted)]">SRT download is unavailable for this transcript — the server returned no captions. VTT and JSON are built from the word timings above.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
