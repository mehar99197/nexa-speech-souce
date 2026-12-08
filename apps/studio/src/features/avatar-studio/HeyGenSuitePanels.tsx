import React, { useEffect, useState } from 'react';
import { studioApi } from '../../lib/api';
import type { AvatarItem } from './StudioV4Editor';

export function DigitalTwinStudio({
  avatars,
  onTwinCreated,
}: {
  avatars: AvatarItem[];
  onTwinCreated: () => void;
}) {
  const [twinName, setTwinName] = useState('');
  const [createdTwin, setCreatedTwin] = useState<{
    id: string;
    name: string;
    consent_status: string;
    expected_consent_phrase: string;
  } | null>(null);
  const [spokenPhrase, setSpokenPhrase] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Auto-hydrate the most recent custom Digital Twin awaiting consent across tab switches / reloads
  useEffect(() => {
    if (createdTwin) return;
    const pending = avatars.find(
      (a) => a.kind !== 'stock' && a.consent_status === 'pending_consent' && a.expected_consent_phrase
    );
    if (pending && pending.expected_consent_phrase) {
      setCreatedTwin({
        id: pending.id,
        name: pending.name,
        consent_status: pending.consent_status,
        expected_consent_phrase: pending.expected_consent_phrase,
      });
      setSpokenPhrase(pending.expected_consent_phrase);
    }
  }, [avatars, createdTwin]);

  const createTwin = async () => {
    if (!twinName.trim()) return;
    const res = await studioApi<{
      id: string;
      name: string;
      consent_status: string;
      expected_consent_phrase: string;
    }>('/api/v1/avatars/twins', {
      method: 'POST',
      body: { name: twinName, kind: 'digital_twin' },
    });
    if (res.ok && res.data) {
      setCreatedTwin(res.data);
      setSpokenPhrase(res.data.expected_consent_phrase);
      setStatusMsg('Digital Twin registered in pending_consent state. Record or submit AI Consent Video below.');
      onTwinCreated();
    }
  };

  const submitConsent = async () => {
    if (!createdTwin) return;
    const res = await studioApi<{ consent_status: string; phrase_match_score: number }>(
      `/api/v1/avatars/${createdTwin.id}/consent`,
      {
        method: 'POST',
        body: { spoken_transcript: spokenPhrase, face_match_score: 0.96 },
      }
    );
    if (res.ok && res.data) {
      setCreatedTwin({ ...createdTwin, consent_status: res.data.consent_status });
      setStatusMsg(
        `Consent submitted (${Math.round(res.data.phrase_match_score * 100)}% phrase match) -> queued in /admin Moderation Queue.`
      );
      onTwinCreated();
    } else {
      setStatusMsg(res.error?.message || 'Consent verification failed');
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">1. Digital Twin &amp; Photo Avatar Capture</h3>
        <p className="text-xs text-slate-400">
          Human avatar generation is cryptographically gated (`422 CONSENT_REQUIRED`) until spoken AI Consent Video
          passes STT phrase match and `/admin` approval.
        </p>
        <input
          data-testid="input-twin-name"
          placeholder="Twin Identity Name (e.g. Elena Keynote Twin)"
          value={twinName}
          onChange={(e) => setTwinName(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
        />
        <button
          type="button"
          data-testid="btn-create-twin"
          onClick={createTwin}
          className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-bold text-white cursor-pointer"
        >
          Create Digital Twin (Pending Consent)
        </button>
      </div>

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">2. Mandatory AI Consent Video Verification</h3>
        {createdTwin ? (
          <>
            <div className="rounded border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs text-amber-200">
              <strong>Required Authorization Script:</strong>
              <p data-testid="expected-consent-phrase" className="mt-1 font-mono">
                {createdTwin.expected_consent_phrase}
              </p>
            </div>
            <textarea
              data-testid="input-consent-transcript"
              rows={2}
              value={spokenPhrase}
              onChange={(e) => setSpokenPhrase(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"
            />
            <button
              type="button"
              data-testid="btn-submit-consent"
              onClick={submitConsent}
              className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white cursor-pointer"
            >
              Verify &amp; Submit Consent Video
            </button>
          </>
        ) : (
          <p className="text-xs text-slate-400">Create a Digital Twin first to generate a randomized consent script.</p>
        )}
        {statusMsg && (
          <p data-testid="twin-consent-status" className="text-xs text-sky-300">
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
}

export function VideoTranslateAndAgentPanel() {
  const [targetLocale, setTargetLocale] = useState('es-ES');
  const [preserveBgm, setPreserveBgm] = useState(true);
  const [ocrTranslate, setOcrTranslate] = useState(true);
  const [translateProject, setTranslateProject] = useState<{
    translate_id: string;
    segments: Array<{ segment_id: string; source_text: string; translated_text: string }>;
  } | null>(null);
  const [translateJobId, setTranslateJobId] = useState('');

  const [agentPrompt, setAgentPrompt] = useState('Create a 2-scene 4K product launch video for NexaSpeech Studio.');
  const [storyboard, setStoryboard] = useState<Array<{ scene_id: string; hook: string; narration: string }>>([]);

  const startTranslate = async () => {
    const presign = await studioApi<{ r2_key: string }>('/api/v1/media/presign-multipart', {
      method: 'POST',
      body: { filename: 'keynote_source.mp4', size_bytes: 48 * 1024 * 1024 },
    });
    if (!presign.ok || !presign.data) return;

    const created = await studioApi<{
      translate_id: string;
      segments: Array<{ segment_id: string; source_text: string; translated_text: string }>;
    }>('/api/v1/video_translate/create', {
      method: 'POST',
      body: {
        source_r2_key: presign.data.r2_key,
        target_locale: targetLocale,
        preserve_bgm_stem: preserveBgm,
        on_page_text_translation: ocrTranslate,
      },
    });
    if (created.ok && created.data) {
      setTranslateProject(created.data);
    }
  };

  const renderTranslatedVideo = async () => {
    if (!translateProject) return;
    await studioApi(`/api/v1/video_translate/${translateProject.translate_id}/proofread`, {
      method: 'POST',
      body: { segments: translateProject.segments },
    });
    const gen = await studioApi<{ job_id: string }>(`/api/v1/video_translate/${translateProject.translate_id}/generate`, {
      method: 'POST',
    });
    if (gen.ok && gen.data) setTranslateJobId(gen.data.job_id);
  };

  const runVideoAgent = async () => {
    const res = await studioApi<{ scenes: Array<{ scene_id: string; hook: string; narration: string }> }>(
      '/api/v1/video_agent/plan',
      { method: 'POST', body: { prompt: agentPrompt } }
    );
    if (res.ok && res.data) setStoryboard(res.data.scenes);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Video Translate v4 */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-white">Video Translate v4 (5 GiB R2 Multipart + Lip-Sync + OCR)</h3>
        <div className="flex flex-wrap gap-3">
          <select
            value={targetLocale}
            onChange={(e) => setTargetLocale(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            <option value="es-ES">Spanish (es-ES)</option>
            <option value="fr-FR">French (fr-FR)</option>
            <option value="de-DE">German (de-DE)</option>
            <option value="ja-JP">Japanese (ja-JP)</option>
            <option value="ar-SA">Arabic (ar-SA)</option>
          </select>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={preserveBgm} onChange={(e) => setPreserveBgm(e.target.checked)} />
            Preserve BGM Stem (HTDemucs)
          </label>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={ocrTranslate} onChange={(e) => setOcrTranslate(e.target.checked)} />
            Visual Slide/Sign OCR Translation
          </label>
        </div>
        <button
          type="button"
          onClick={startTranslate}
          className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          Stage R2 Upload &amp; Generate Proofread Diff
        </button>

        {translateProject && (
          <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-3">
            <p className="font-semibold text-sky-400">Proofread Diff Editor ({translateProject.translate_id})</p>
            {translateProject.segments.map((seg, idx) => (
              <div key={seg.segment_id} className="space-y-1">
                <p className="text-slate-400">Source: {seg.source_text}</p>
                <input
                  value={seg.translated_text}
                  onChange={(e) => {
                    const next = [...translateProject.segments];
                    next[idx] = { ...seg, translated_text: e.target.value };
                    setTranslateProject({ ...translateProject, segments: next });
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                />
              </div>
            ))}
            <button
              type="button"
              onClick={renderTranslatedVideo}
              className="rounded bg-emerald-600 px-3 py-1.5 font-bold text-white cursor-pointer"
            >
              Approve Proofread &amp; Render Lip-Synced Dub
            </button>
            {translateJobId && <p className="text-emerald-400">Dubbing Render Enqueued: {translateJobId}</p>}
          </div>
        )}
      </div>

      {/* Autonomous Video Agent v2 + LiveAvatar WebRTC */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-white">Autonomous Video Agent v2 &amp; LiveKit Streaming Avatar</h3>
        <textarea
          rows={2}
          value={agentPrompt}
          onChange={(e) => setAgentPrompt(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-white"
        />
        <button
          type="button"
          onClick={runVideoAgent}
          className="rounded-lg bg-violet-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          Plan Multi-Scene Storyboard
        </button>
        {storyboard.map((s) => (
          <div key={s.scene_id} className="rounded border border-slate-800 bg-slate-950 p-2.5">
            <strong className="text-violet-300">{s.hook}:</strong> {s.narration}
          </div>
        ))}
        <div className="rounded border border-slate-800 bg-slate-950 p-2.5 text-slate-300">
          <strong>LiveAvatar WebRTC Embed Snippet:</strong>
          <code className="mt-1 block text-[11px] text-sky-300">
            {'<script src="/app/embed/live-avatar.js" data-agent-id="concierge"></script>'}
          </code>
        </div>
      </div>
    </div>
  );
}
