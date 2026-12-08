import React, { useMemo, useState } from 'react';
import { INLINE_ACTING_TAGS } from '@nexaspeech/shared-contract';
import { studioApi } from '../../lib/api';
import { saveClipToVault } from '../privacy-vault/PrivacyVault';

export interface DialogueTurnDraft {
  turn_id: string;
  voice_id: string;
  speaker_name: string;
  text: string;
  acting_tags: string[];
}

const STOCK_VOICES = [
  { id: 'voice_aria_v4', label: 'Aria — Keynote Expressive' },
  { id: 'voice_marcus_v2', label: 'Marcus — Documentary Baritone' },
  { id: 'voice_elena_flash', label: 'Elena — Spanish/Multilingual Flash' },
  { id: 'voice_kenji_oss', label: 'Kenji — Fish-Speech 1.5 OSS' },
];

export function DialogueEditor() {
  const [modelId, setModelId] = useState('nexa_expressive_v4');
  const [signC2pa, setSignC2pa] = useState(true);
  const [turns, setTurns] = useState<DialogueTurnDraft[]>([
    {
      turn_id: 'turn_1',
      voice_id: 'voice_aria_v4',
      speaker_name: 'Aria',
      text: '[excited] Welcome to NexaSpeech Studio — every voice in this scene is synthesized live.',
      acting_tags: ['[excited]'],
    },
    {
      turn_id: 'turn_2',
      voice_id: 'voice_marcus_v2',
      speaker_name: 'Marcus',
      text: '[whispers] And the dialogue engine stitches each turn with matching prosody, so it sounds like one conversation.',
      acting_tags: ['[whispers]'],
    },
  ]);
  const [outputs, setOutputs] = useState<Array<{ turn_id: string; speaker_name: string; audioBase64?: string; mimeType?: string; requestId?: string }>>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const totalChars = useMemo(() => turns.reduce((n, t) => n + t.text.length, 0), [turns]);

  const updateTurn = (id: string, patch: Partial<DialogueTurnDraft>) =>
    setTurns((prev) => prev.map((t) => (t.turn_id === id ? { ...t, ...patch } : t)));

  const addTurn = () =>
    setTurns((prev) => [
      ...prev,
      {
        turn_id: `turn_${prev.length + 1}_${Date.now().toString(36)}`,
        voice_id: 'voice_aria_v4',
        speaker_name: `Speaker ${prev.length + 1}`,
        text: '',
        acting_tags: [],
      },
    ]);

  const moveTurn = (idx: number, dir: -1 | 1) =>
    setTurns((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });

  const synthesizeDialogue = async () => {
    setBusy(true);
    setStatus('');
    const res = await studioApi<{
      turns: Array<{ turn_id: string; speaker_name: string; audioBase64?: string; mimeType?: string; requestId?: string }>;
      count: number;
    }>('/api/v1/tts/dialogue', {
      method: 'POST',
      body: {
        model_id: modelId,
        turns: turns.map(({ turn_id, voice_id, speaker_name, text, acting_tags }) => ({
          turn_id,
          voice_id,
          speaker_name,
          text,
          acting_tags,
        })),
        sign_with_c2pa: signC2pa,
      },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setOutputs(res.data.turns);
      setStatus(`Dialogue synthesized: ${res.data.count} turns, prosody-stitched in order.`);
      for (const turn of res.data.turns) {
        if (turn.audioBase64 && turn.mimeType) {
          await saveClipToVault({
            id: turn.requestId || `${turn.turn_id}_${Date.now()}`,
            title: `Dialogue ${turn.turn_id} — ${turn.speaker_name}`,
            voiceId: turns.find((t) => t.turn_id === turn.turn_id)?.voice_id || '',
            modelId,
            audioBase64: turn.audioBase64,
            mimeType: turn.mimeType,
            createdAt: new Date().toISOString(),
          });
        }
      }
    } else {
      setStatus(res.error?.message || 'Dialogue synthesis failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
      <div className="lg:col-span-7 rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">Multi-Voice Dialogue Editor (up to 200 turns)</h3>
          <span className="rounded-full border border-sky-700 bg-sky-950 px-2.5 py-0.5 text-[11px] text-sky-300">
            {turns.length} turns · {totalChars.toLocaleString()} chars
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Dialogue Model"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            <option value="nexa_expressive_v4">Nexa Expressive v4</option>
            <option value="eleven_multilingual_v2">Multilingual v2</option>
            <option value="eleven_flash_v2_5">Flash v2.5</option>
          </select>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={signC2pa} onChange={(e) => setSignC2pa(e.target.checked)} />
            Sign C2PA Provenance
          </label>
        </div>

        <div className="space-y-3">
          {turns.map((turn, idx) => (
            <div key={turn.turn_id} data-testid={`dialogue-turn-${turn.turn_id}`} className="rounded-lg border border-slate-800 bg-slate-950/90 p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-sky-400">Turn {idx + 1}</span>
                <input
                  aria-label={`Turn ${idx + 1} speaker name`}
                  value={turn.speaker_name}
                  onChange={(e) => updateTurn(turn.turn_id, { speaker_name: e.target.value })}
                  className="w-28 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                />
                <select
                  aria-label={`Turn ${idx + 1} voice`}
                  value={turn.voice_id}
                  onChange={(e) => updateTurn(turn.turn_id, { voice_id: e.target.value })}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                >
                  {STOCK_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <span className="ml-auto flex gap-1">
                  <button type="button" aria-label={`Move turn ${idx + 1} up`} onClick={() => moveTurn(idx, -1)} className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 cursor-pointer">↑</button>
                  <button type="button" aria-label={`Move turn ${idx + 1} down`} onClick={() => moveTurn(idx, 1)} className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 cursor-pointer">↓</button>
                  <button
                    type="button"
                    aria-label={`Remove turn ${idx + 1}`}
                    onClick={() => setTurns((prev) => prev.filter((t) => t.turn_id !== turn.turn_id))}
                    className="rounded bg-slate-800 px-2 py-0.5 text-rose-300 cursor-pointer"
                  >
                    ✕
                  </button>
                </span>
              </div>
              <textarea
                aria-label={`Turn ${idx + 1} text`}
                rows={2}
                value={turn.text}
                onChange={(e) => updateTurn(turn.turn_id, { text: e.target.value })}
                className="w-full rounded border border-slate-800 bg-slate-900 p-2 text-slate-100"
              />
              <div className="flex flex-wrap gap-1.5">
                {INLINE_ACTING_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      updateTurn(turn.turn_id, {
                        acting_tags: turn.acting_tags.includes(tag)
                          ? turn.acting_tags.filter((t) => t !== tag)
                          : [...turn.acting_tags, tag],
                      })
                    }
                    className={`rounded px-2 py-0.5 font-mono text-[11px] border cursor-pointer ${
                      turn.acting_tags.includes(tag)
                        ? 'bg-sky-600 text-white border-sky-500'
                        : 'bg-slate-800 text-sky-300 border-slate-700'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="btn-add-dialogue-turn"
            onClick={addTurn}
            className="rounded-lg border border-dashed border-slate-600 px-3 py-1.5 text-slate-300 hover:border-sky-500 cursor-pointer"
          >
            + Add Turn
          </button>
          <button
            type="button"
            data-testid="btn-synthesize-dialogue"
            onClick={synthesizeDialogue}
            disabled={busy || turns.length === 0}
            className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-1.5 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Synthesizing…' : 'Synthesize Full Dialogue'}
          </button>
        </div>
        {status && (
          <p data-testid="dialogue-status" className="text-emerald-400">
            {status}
          </p>
        )}
      </div>

      <div className="lg:col-span-5 rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h4 className="text-sm font-bold text-white">Per-Turn Playback (prosody-stitched, in order)</h4>
        {outputs.length === 0 ? (
          <p className="text-slate-400">Synthesize the dialogue to hear each turn. Clips are saved to the Privacy Vault automatically.</p>
        ) : (
          outputs.map((o) => (
            <div key={o.turn_id} className="rounded border border-slate-800 bg-slate-950 p-2.5 space-y-1">
              <p className="font-semibold text-sky-300">
                {o.speaker_name} · {o.turn_id}
              </p>
              {o.audioBase64 && o.mimeType ? (
                <audio controls src={`data:${o.mimeType};base64,${o.audioBase64}`} className="w-full" />
              ) : (
                <p className="text-slate-400">No audio payload returned for this turn.</p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
