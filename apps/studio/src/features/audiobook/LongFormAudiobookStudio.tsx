import React, { useState } from 'react';
import { studioApi } from '../../lib/api';

interface AudiobookChapter {
  chapter_idx: number;
  text: string;
  assigned_voice_id: string;
}

/**
 * Priority 2 — Long-Form Audiobook Studio: plain-text (.txt/.md) chapter import
 * (paste or file read in the browser; server-side parsing lives in the
 * control-api), LLM `auto_assign_voices` multi-character casting, chapter
 * timeline with per-chapter voice overrides, and one-click ACX mastering
 * (-23..-18 dB RMS, -3 dB true peak, <-60 dB noise floor).
 *
 * Chapter audio synthesis is not wired yet: creating a project saves the
 * title, manuscript and cast; the Synthesize button stays disabled until the
 * synthesis endpoint lands.
 *
 * Wired to POST /api/v1/audiobooks/projects `{ title, manuscript }` which
 * returns `{ project_id, auto_assigned_cast, acx_mastering_spec, chapters }`.
 */

export function LongFormAudiobookStudio() {
  const [title, setTitle] = useState('Untitled Audiobook');
  const [manuscript, setManuscript] = useState(
    'Chapter 1. "Welcome," said Aria. "Glad you are here," replied Marcus.\nChapter 2. The studio hummed with four thousand frames of light.'
  );
  const [project, setProject] = useState<{
    project_id: string;
    auto_assigned_cast: string[];
    acx_mastering_spec: { targetRmsDb: number[]; maxTruePeakDb: number; noiseFloorDb: number };
    chapters: AudiobookChapter[];
  } | null>(null);
  const [status, setStatus] = useState('');
  const [statusOk, setStatusOk] = useState(true);
  const [busy, setBusy] = useState(false);

  const handleFileImport = async (file: File) => {
    // Only plain-text formats are read here. EPUB/PDF/DOCX are binary and
    // `file.text()` on them pastes garbage — they are rejected with an
    // honest message until server-side parsing lands.
    if (!/\.(txt|md)$/i.test(file.name)) {
      setStatusOk(false);
      setStatus(`“${file.name}” is not a plain-text file. Only .txt / .md manuscripts can be imported here — EPUB, PDF and DOCX parsing is not available yet.`);
      return;
    }
    const text = await file.text();
    setManuscript((prev) => (prev.trim() ? `${prev}\n${text}` : text));
    setStatusOk(true);
    setStatus(`Imported ${file.name} (${text.length.toLocaleString()} chars) into the manuscript.`);
  };

  const createProject = async () => {
    setBusy(true);
    setStatus('');
    const res = await studioApi<{
      project_id: string;
      auto_assigned_cast: string[];
      acx_mastering_spec: { targetRmsDb: number[]; maxTruePeakDb: number; noiseFloorDb: number };
      chapters: AudiobookChapter[];
    }>('/api/v1/audiobooks/projects', {
      method: 'POST',
      body: { title, manuscript, auto_assign_voices: true },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setProject(res.data);
      setStatusOk(true);
      setStatus(`Audiobook ${res.data.project_id} created — cast auto-assigned (${res.data.auto_assigned_cast.join(', ')}).`);
    } else {
      setStatusOk(false);
      setStatus(res.error?.message || 'Audiobook project failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Audiobook Studio — Chapters &amp; Casting</h3>
        <input
          aria-label="Audiobook title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
        />
        <textarea
          data-testid="input-audiobook-manuscript"
          rows={10}
          value={manuscript}
          onChange={(e) => setManuscript(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-3 text-[var(--nx-text)]"
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer">
            Import Chapter File (.txt / .md)
            <input
              type="file"
              accept=".txt,.md"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileImport(f);
              }}
            />
          </label>
          <span className="text-[var(--nx-muted)]">Split chapters with a “Chapter N.” heading line. EPUB, PDF and DOCX are not supported yet.</span>
        </div>
        <button
          type="button"
          data-testid="btn-create-audiobook"
          onClick={createProject}
          disabled={busy}
          className="rounded-lg bg-[var(--nx-violet)] hover:bg-[var(--nx-violet-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {busy ? 'Casting…' : 'Auto-Assign Voices & Create Project'}
        </button>
        {status && (
          <p data-testid="audiobook-status" role={statusOk ? 'status' : 'alert'} className={statusOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {status}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Chapter Timeline &amp; ACX Mastering</h3>
        {!project ? (
          <p className="text-[var(--nx-muted)]">Create a project to see the chapter timeline and ACX spec.</p>
        ) : (
          <>
            <div className="rounded border border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] p-3 text-[var(--nx-success-text)]">
              <strong>ACX Mastering Spec (applies after synthesis):</strong> ACX is Audible&apos;s audiobook quality
              standard. RMS {project.acx_mastering_spec.targetRmsDb[0]} to{' '}
              {project.acx_mastering_spec.targetRmsDb[1]} dB · True peak ≤ {project.acx_mastering_spec.maxTruePeakDb} dBTP ·
              Noise floor &lt; {project.acx_mastering_spec.noiseFloorDb} dB. No audio has been synthesized in this
              build — chapter synthesis is not available yet, so nothing here is &ldquo;Mastering Ready&rdquo;.
            </div>
            <div>
              <button
                type="button"
                disabled
                title="Chapter audio synthesis is not wired yet — voice casting is saved with the project."
                className="rounded-lg bg-[var(--nx-panel-2)] px-4 py-2 font-bold text-[var(--nx-muted)] border border-[var(--nx-border-strong)] cursor-not-allowed disabled:opacity-60"
              >
                Synthesize Audiobook (not available yet)
              </button>
              <p className="mt-1 text-[var(--nx-muted)]">
                Chapter audio synthesis is not wired yet — casting is saved with the project, and mastering applies
                once synthesis lands.
              </p>
            </div>
            {project.chapters.map((ch) => (
              <div key={ch.chapter_idx} className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[var(--nx-text)]">Chapter {ch.chapter_idx}</strong>
                  <select
                    aria-label={`Chapter ${ch.chapter_idx} voice`}
                    value={ch.assigned_voice_id}
                    onChange={(e) =>
                      setProject((prev) =>
                        prev
                          ? {
                              ...prev,
                              chapters: prev.chapters.map((c) =>
                                c.chapter_idx === ch.chapter_idx ? { ...c, assigned_voice_id: e.target.value } : c
                              ),
                            }
                          : prev
                      )
                    }
                    className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
                  >
                    <option value="voice_aria_v4">Aria — Keynote Expressive</option>
                    <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
                    <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
                    <option value="voice_kenji_oss">Kenji — Fish-Speech 1.5 OSS</option>
                  </select>
                </div>
                <details>
                  <summary className="cursor-pointer text-sky-300">Read / edit full chapter text</summary>
                  <textarea
                    aria-label={`Chapter ${ch.chapter_idx} full text`}
                    rows={6}
                    value={ch.text}
                    onChange={(e) =>
                      setProject((prev) =>
                        prev
                          ? {
                              ...prev,
                              chapters: prev.chapters.map((c) =>
                                c.chapter_idx === ch.chapter_idx ? { ...c, text: e.target.value } : c
                              ),
                            }
                          : prev
                      )
                    }
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 p-2 text-slate-100"
                  />
                </details>
                <p className="text-slate-400">{ch.text.slice(0, 220)}{ch.text.length > 220 ? '…' : ''}</p>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
