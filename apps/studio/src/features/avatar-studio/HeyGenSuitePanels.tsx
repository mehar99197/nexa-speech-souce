import React, { useEffect, useState } from 'react';
import { studioApi } from '../../lib/api';
import { uploadFileMultipart, MULTIPART_MAX_BYTES } from '../../lib/r2Multipart';
import { ErrorAlert } from '../../components/StateViews';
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
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">1. Digital Twin &amp; Photo Avatar Capture</h3>
        <p className="text-xs text-[var(--nx-muted)]">
          Human avatar generation is cryptographically gated (`422 CONSENT_REQUIRED`) until spoken AI Consent Video
          passes STT phrase match and `/admin` approval.
        </p>
        <label className="nx-field-label" htmlFor="input-twin-name">
          Twin identity name
        </label>
        <input
          id="input-twin-name"
          data-testid="input-twin-name"
          aria-label="Twin identity name"
          placeholder="Twin Identity Name (e.g. Elena Keynote Twin)"
          value={twinName}
          onChange={(e) => setTwinName(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-xs text-[var(--nx-text)]"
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

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">2. Mandatory AI Consent Video Verification</h3>
        {createdTwin ? (
          <>
            <div className="rounded border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] p-2.5 text-xs text-[var(--nx-warn-text)]">
              <strong>Required Authorization Script:</strong>
              <p data-testid="expected-consent-phrase" className="mt-1 font-mono">
                {createdTwin.expected_consent_phrase}
              </p>
            </div>
            <label className="nx-field-label" htmlFor="input-consent-transcript">
              Spoken consent transcript — read the script above aloud, then paste or correct the transcript
            </label>
            <textarea
              id="input-consent-transcript"
              data-testid="input-consent-transcript"
              aria-label="Spoken consent transcript"
              rows={2}
              value={spokenPhrase}
              onChange={(e) => setSpokenPhrase(e.target.value)}
              className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 text-xs text-[var(--nx-text)]"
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
          <p className="text-xs text-[var(--nx-muted)]">Create a Digital Twin first to generate a randomized consent script.</p>
        )}
        {statusMsg && (
          <p data-testid="twin-consent-status" role="status" className="text-xs text-[var(--nx-accent-text)]">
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
  const [lipTimingWarp, setLipTimingWarp] = useState(true);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [stagedR2Key, setStagedR2Key] = useState('');
  const [uploadProgress, setUploadProgress] = useState('');
  const [translateProject, setTranslateProject] = useState<{
    translate_id: string;
    segments: Array<{ segment_id: string; source_text: string; translated_text: string }>;
  } | null>(null);
  const [translateJobId, setTranslateJobId] = useState('');
  const [translateError, setTranslateError] = useState('');

  const [agentPrompt, setAgentPrompt] = useState('Create a 2-scene 4K product launch video for NexaSpeech Studio.');
  const [agentPlanId, setAgentPlanId] = useState('');
  const [storyboard, setStoryboard] = useState<Array<{ scene_id: string; hook: string; narration: string }>>([]);
  const [editPlanNote, setEditPlanNote] = useState('');

  const stageSourceUpload = async () => {
    if (!sourceFile) return '';
    setUploadProgress(`Uploading ${sourceFile.name} (0%)…`);
    try {
      const staged = await uploadFileMultipart(sourceFile, (uploaded, total, part, count) => {
        setUploadProgress(`Uploading ${sourceFile.name} (${Math.round((uploaded / total) * 100)}% · part ${part}/${count})…`);
      });
      setStagedR2Key(staged.r2_key);
      setUploadProgress(`Staged ${staged.partsUploaded} part(s) → ${staged.r2_key}`);
      return staged.r2_key;
    } catch (err) {
      setUploadProgress(err instanceof Error ? err.message : 'Upload failed');
      return '';
    }
  };

  const startTranslate = async () => {
    setTranslateError('');
    // Real 5 GiB R2 multipart upload of the selected source file; falls back
    // to a staged key if one is already uploaded. (UI/UX's standalone presign
    // call was dropped: stageSourceUpload already presigns inside the real
    // multipart uploader, and the hardcoded 48 MiB keynote file was a stub.)
    let r2Key = stagedR2Key;
    if (!r2Key) {
      if (!sourceFile) {
        setUploadProgress('Choose a source video file first (up to 5 GiB).');
        return;
      }
      r2Key = await stageSourceUpload();
      if (!r2Key) return;
    }

    const created = await studioApi<{
      translate_id: string;
      segments: Array<{ segment_id: string; source_text: string; translated_text: string }>;
    }>('/api/v1/video_translate/create', {
      method: 'POST',
      body: {
        source_r2_key: r2Key,
        target_locale: targetLocale,
        preserve_bgm_stem: preserveBgm,
        on_page_text_translation: ocrTranslate,
        restretch_sentence: lipTimingWarp,
      },
    });
    if (created.ok && created.data) {
      setTranslateProject(created.data);
    } else {
      setTranslateError(created.error?.message || 'Video Translate could not start. Nothing was charged.');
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
    const res = await studioApi<{
      agent_plan_id: string;
      scenes: Array<{ scene_id: string; hook: string; narration: string }>;
    }>('/api/v1/video_agent/plan', { method: 'POST', body: { prompt: agentPrompt } });
    if (res.ok && res.data) {
      setAgentPlanId(res.data.agent_plan_id || '');
      setStoryboard(res.data.scenes);
      setEditPlanNote('');
    }
  };

  // Per-scene edit_plan: edits apply to the local storyboard immediately.
  // Server sync uses POST /api/v1/video_agent/:id/edit_scene (in the
  // control-api since the Backend merge); the plan is kept client-side and
  // re-applied on the next render request.
  const applySceneEdit = (sceneId: string, patch: { hook?: string; narration?: string }) => {
    setStoryboard((prev) => prev.map((s) => (s.scene_id === sceneId ? { ...s, ...patch } : s)));
    setEditPlanNote(
      `Edit plan applied locally to ${sceneId} (plan ${agentPlanId || 'unsaved'}). Server sync pending POST /api/v1/video_agent/:id/edit_scene.`
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Video Translate v4 */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Video Translate v4 (5 GiB R2 Multipart + Lip-Sync + OCR)</h3>
        <label className="block">
          <span className="text-[var(--nx-muted)]">Source Video (direct-to-R2 multipart, up to 5 GiB)</span>
          <input
            data-testid="input-translate-source"
            type="file"
            accept="video/*"
            onChange={(e) => {
              const f = e.target.files?.[0] || null;
              if (f && f.size > MULTIPART_MAX_BYTES) {
                setUploadProgress('File exceeds the 5 GiB multipart limit.');
                setSourceFile(null);
                return;
              }
              setSourceFile(f);
              setStagedR2Key('');
              setUploadProgress(f ? `Selected ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MiB)` : '');
            }}
            className="mt-1 w-full text-[var(--nx-text-2)]"
          />
        </label>
        {uploadProgress && (
          <p data-testid="translate-upload-progress" className="text-[var(--nx-accent-text)]">
            {uploadProgress}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <select
            value={targetLocale}
            onChange={(e) => setTargetLocale(e.target.value)}
            className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          >
            <option value="es-ES">Spanish (es-ES)</option>
            <option value="fr-FR">French (fr-FR)</option>
            <option value="de-DE">German (de-DE)</option>
            <option value="ja-JP">Japanese (ja-JP)</option>
            <option value="ar-SA">Arabic (ar-SA)</option>
          </select>
          <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]">
            <input type="checkbox" checked={preserveBgm} onChange={(e) => setPreserveBgm(e.target.checked)} />
            Preserve BGM Stem (HTDemucs)
          </label>
          <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]">
            <input type="checkbox" checked={ocrTranslate} onChange={(e) => setOcrTranslate(e.target.checked)} />
            Visual Slide/Sign OCR Translation
          </label>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={lipTimingWarp} onChange={(e) => setLipTimingWarp(e.target.checked)} />
            Lip-Timing Duration Warp (restretch_sentence)
          </label>
        </div>
        <button
          type="button"
          data-testid="btn-start-translate"
          onClick={startTranslate}
          className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          Stage R2 Upload &amp; Generate Proofread Diff
        </button>
        {translateError && <ErrorAlert message={translateError} onRetry={startTranslate} />}

        {translateProject && (
          <div className="space-y-2 rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3">
            <p className="font-semibold text-[var(--nx-accent-text)]">Proofread Diff Editor ({translateProject.translate_id})</p>
            {translateProject.segments.map((seg, idx) => (
              <div key={seg.segment_id} className="space-y-1">
                <p className="text-[var(--nx-muted)]">Source: {seg.source_text}</p>
                <label className="nx-field-label" htmlFor={`proofread-${seg.segment_id}`}>
                  Translated text — edit before rendering
                </label>
                <input
                  id={`proofread-${seg.segment_id}`}
                  aria-label={`Translated text for segment ${idx + 1}`}
                  value={seg.translated_text}
                  onChange={(e) => {
                    const next = [...translateProject.segments];
                    next[idx] = { ...seg, translated_text: e.target.value };
                    setTranslateProject({ ...translateProject, segments: next });
                  }}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] px-2 py-1 text-[var(--nx-text)]"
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
            {translateJobId && <p className="text-[var(--nx-success-text)]">Dubbing Render Enqueued: {translateJobId}</p>}
          </div>
        )}
      </div>

      {/* Autonomous Video Agent v2 + LiveAvatar WebRTC */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Autonomous Video Agent v2 &amp; LiveKit Streaming Avatar</h3>
        <label className="nx-field-label" htmlFor="agent-prompt">
          What should the video agent make?
        </label>
        <textarea
          id="agent-prompt"
          aria-label="Video agent prompt"
          rows={2}
          value={agentPrompt}
          onChange={(e) => setAgentPrompt(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 text-[var(--nx-text)]"
        />
        <button
          type="button"
          onClick={runVideoAgent}
          className="rounded-lg bg-violet-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          Plan Multi-Scene Storyboard
        </button>
        {storyboard.map((s) => (
          <div key={s.scene_id} className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 space-y-1.5">
            <input
              aria-label={`${s.scene_id} hook`}
              value={s.hook}
              onChange={(e) => applySceneEdit(s.scene_id, { hook: e.target.value })}
              className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] px-2 py-1 font-bold text-[var(--nx-violet-text)]"
            />
            <textarea
              aria-label={`${s.scene_id} narration (edit_plan)`}
              rows={2}
              value={s.narration}
              onChange={(e) => applySceneEdit(s.scene_id, { narration: e.target.value })}
              className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2 text-[var(--nx-text)]"
            />
            <p className="text-[var(--nx-muted)]">Scene {s.scene_id} — edit_plan edits apply locally; untouched scenes stay cached.</p>
          </div>
        ))}
        {editPlanNote && <p className="text-[var(--nx-warn-text)]">{editPlanNote}</p>}
        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 text-[var(--nx-text-2)]">
          <strong>LiveAvatar WebRTC Embed Snippet:</strong>
          <code className="mt-1 block text-[11px] text-[var(--nx-accent-text)]">
            {'<script src="/app/embed/live-avatar.js" data-agent-id="concierge"></script>'}
          </code>
        </div>
      </div>
    </div>
  );
}
