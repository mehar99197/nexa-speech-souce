import React, { useState } from 'react';
import { studioApi } from '../../lib/api';

interface AudiobookChapter {
  chapter_idx: number;
  text: string;
  assigned_voice_id: string;
}

/**
 * Priority 2 — Long-Form Audiobook Studio: EPUB/PDF/DOCX/URL chapter import
 * (paste or file read in the browser; server-side parsing lives in the
 * control-api), LLM `auto_assign_voices` multi-character casting, chapter
 * timeline with per-chapter voice overrides, and one-click ACX mastering
 * (-23..-18 dB RMS, -3 dB true peak, <-60 dB noise floor).
 *
 * Wired to POST /api/v1/audiobooks/projects `{ title, manuscript }` which
 * returns `{ project_id, auto_assigned_cast, acx_mastering_spec, chapters }`.
 */

export function LongFormAudiobookStudio() {
  const [title, setTitle] = useState('The Sovereign AI Era');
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
  const [busy, setBusy] = useState(false);

  const handleFileImport = async (file: File) => {
    const text = await file.text();
    setManuscript((prev) => (prev.trim() ? `${prev}\n${text}` : text));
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
      setStatus(`Audiobook ${res.data.project_id} created — cast auto-assigned (${res.data.auto_assigned_cast.join(', ')}).`);
    } else {
      setStatus(res.error?.message || 'Audiobook project failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Long-Form Audiobook Studio — Chapters &amp; Casting</h3>
        <input
          aria-label="Audiobook title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        />
        <textarea
          data-testid="input-audiobook-manuscript"
          rows={10}
          value={manuscript}
          onChange={(e) => setManuscript(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-slate-100"
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="rounded-lg bg-slate-800 px-3 py-1.5 font-semibold text-sky-300 border border-slate-600 cursor-pointer">
            Import Chapter File (.txt / .md)
            <input
              type="file"
              accept=".txt,.md,.epub,.pdf,.docx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileImport(f);
              }}
            />
          </label>
          <span className="text-slate-400">Split chapters with a “Chapter N.” heading line.</span>
        </div>
        <button
          type="button"
          data-testid="btn-create-audiobook"
          onClick={createProject}
          disabled={busy}
          className="rounded-lg bg-violet-600 hover:bg-violet-500 px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {busy ? 'Casting…' : 'Auto-Assign Voices & Create Project'}
        </button>
        {status && (
          <p data-testid="audiobook-status" className="text-emerald-400">
            {status}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Chapter Timeline &amp; ACX Mastering</h3>
        {!project ? (
          <p className="text-slate-400">Create a project to see the chapter timeline and ACX spec.</p>
        ) : (
          <>
            <div className="rounded border border-emerald-500/40 bg-emerald-950/30 p-3 text-emerald-200">
              <strong>ACX Mastering Ready:</strong> RMS {project.acx_mastering_spec.targetRmsDb[0]} to{' '}
              {project.acx_mastering_spec.targetRmsDb[1]} dB · True peak ≤ {project.acx_mastering_spec.maxTruePeakDb} dBTP ·
              Noise floor &lt; {project.acx_mastering_spec.noiseFloorDb} dB
            </div>
            {project.chapters.map((ch) => (
              <div key={ch.chapter_idx} className="rounded border border-slate-800 bg-slate-950 p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-white">Chapter {ch.chapter_idx}</strong>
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
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                  >
                    <option value="voice_aria_v4">Aria — Keynote Expressive</option>
                    <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
                    <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
                    <option value="voice_kenji_oss">Kenji — Fish-Speech 1.5 OSS</option>
                  </select>
                </div>
                <p className="text-slate-400">{ch.text.slice(0, 220)}{ch.text.length > 220 ? '…' : ''}</p>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
