import React, { useEffect, useRef, useState } from 'react';
import { studioApi } from '../../lib/api';
import { uploadFileMultipart, MULTIPART_MAX_BYTES } from '../../lib/r2Multipart';
import { ErrorAlert } from '../../components/StateViews';
import { JobTracker } from '../../components/JobTracker';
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
  // The transcript starts EMPTY on purpose: pre-filling it with the expected
  // phrase made "verification" pass by construction. Until a real capture
  // flow exists (camera/mic recording + server STT + face match — see
  // frontend-backend-contract.md), this panel collects an UNVERIFIED consent
  // statement only; admin review is the only gate. Never send a
  // face_match_score the system did not measure.
  const [spokenPhrase, setSpokenPhrase] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [statusIsError, setStatusIsError] = useState(false);
  const [busy, setBusy] = useState(false);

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
    }
  }, [avatars, createdTwin]);

  const createTwin = async () => {
    if (!twinName.trim()) {
      setStatusIsError(true);
      setStatusMsg('Give the Digital Twin a name first.');
      return;
    }
    setBusy(true);
    setStatusMsg('');
    setStatusIsError(false);
    const res = await studioApi<{
      id: string;
      name: string;
      consent_status: string;
      expected_consent_phrase: string;
    }>('/api/v1/avatars/twins', {
      method: 'POST',
      body: { name: twinName, kind: 'digital_twin' },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setCreatedTwin(res.data);
      setStatusMsg('Digital Twin registered in pending_consent state. Submit your consent statement below.');
      onTwinCreated();
    } else {
      setStatusIsError(true);
      setStatusMsg(res.error?.message || 'Could not create the Digital Twin. Nothing was registered.');
    }
  };

  const submitConsent = async () => {
    if (!createdTwin) return;
    if (!spokenPhrase.trim()) {
      setStatusIsError(true);
      setStatusMsg('Type the consent statement first — it must match the required script.');
      return;
    }
    setBusy(true);
    setStatusMsg('');
    setStatusIsError(false);
    // No face_match_score is sent: no video is recorded and no face check is
    // performed in this build. The server scores the typed transcript against
    // the expected phrase; that is the only automated check.
    const res = await studioApi<{ consent_status: string; phrase_match_score: number }>(
      `/api/v1/avatars/${createdTwin.id}/consent`,
      {
        method: 'POST',
        body: { spoken_transcript: spokenPhrase },
      }
    );
    setBusy(false);
    if (res.ok && res.data) {
      setCreatedTwin({ ...createdTwin, consent_status: res.data.consent_status });
      setStatusMsg(
        `Consent statement submitted (server phrase match ${Math.round(res.data.phrase_match_score * 100)}% — typed text only, no video or face check was performed) -> queued in /admin Moderation Queue. Admin approval is still required.`
      );
      onTwinCreated();
    } else {
      setStatusIsError(true);
      setStatusMsg(res.error?.message || 'Consent verification failed');
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">1. Digital Twin &amp; Photo Avatar Capture</h3>
        <p className="text-xs text-[var(--nx-muted)]">
          Human avatar generation is gated until a consent statement is submitted and an <code>/admin</code> moderator
          approves it. No video is recorded in this build and no face check runs — see step 2.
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
          disabled={busy}
          className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 text-xs font-bold text-white cursor-pointer"
        >
          {busy ? 'Creating…' : 'Create Digital Twin (Pending Consent)'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">2. Consent Statement (Unverified — Admin Review Required)</h3>
        <p className="text-xs text-[var(--nx-warn-text)]">
          No video is recorded here and nothing is verified by this panel: there is no camera/mic capture and no
          face-match check in this build. Type the script below exactly as written; the server checks the typed text
          against the script, and an admin moderator must still approve the twin before it can render.
        </p>
        {createdTwin ? (
          <>
            <div className="rounded border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] p-2.5 text-xs text-[var(--nx-warn-text)]">
              <strong>Required Authorization Script:</strong>
              <p data-testid="expected-consent-phrase" className="mt-1 font-mono">
                {createdTwin.expected_consent_phrase}
              </p>
            </div>
            <label className="nx-field-label" htmlFor="input-consent-transcript">
              Consent statement — type the script above exactly (do not paste the expected phrase from elsewhere; type it yourself)
            </label>
            <textarea
              id="input-consent-transcript"
              data-testid="input-consent-transcript"
              aria-label="Consent statement"
              placeholder="Type the authorization script here…"
              rows={2}
              value={spokenPhrase}
              onChange={(e) => setSpokenPhrase(e.target.value)}
              className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 text-xs text-[var(--nx-text)]"
            />
            <button
              type="button"
              data-testid="btn-submit-consent"
              onClick={submitConsent}
              disabled={busy}
              className="rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] px-4 py-2 text-xs font-bold text-white cursor-pointer"
            >
              {busy ? 'Submitting…' : 'Submit Consent Statement for Admin Review'}
            </button>
          </>
        ) : (
          <p className="text-xs text-[var(--nx-muted)]">Create a Digital Twin first to generate a randomized consent script.</p>
        )}
        {statusMsg && (
          <p
            data-testid="twin-consent-status"
            role={statusIsError ? 'alert' : 'status'}
            className={`text-xs ${statusIsError ? 'text-[var(--nx-danger-text)]' : 'text-[var(--nx-accent-text)]'}`}
          >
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
  const [translateBusy, setTranslateBusy] = useState(false);
  const [renderBusy, setRenderBusy] = useState(false);

  const [agentPrompt, setAgentPrompt] = useState('Create a 2-scene 4K product launch video for NexaSpeech Studio.');
  const [agentPlanId, setAgentPlanId] = useState('');
  const [storyboard, setStoryboard] = useState<Array<{ scene_id: string; hook: string; narration: string }>>([]);
  const [editPlanNote, setEditPlanNote] = useState('');
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentError, setAgentError] = useState('');
  const editTimers = useRef<Record<string, number>>({});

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
    setTranslateBusy(true);
    // Real 5 GiB R2 multipart upload of the selected source file; falls back
    // to a staged key if one is already uploaded. (UI/UX's standalone presign
    // call was dropped: stageSourceUpload already presigns inside the real
    // multipart uploader, and the hardcoded 48 MiB keynote file was a stub.)
    let r2Key = stagedR2Key;
    if (!r2Key) {
      if (!sourceFile) {
        setUploadProgress('Choose a source video file first (up to 5 GiB).');
        setTranslateBusy(false);
        return;
      }
      r2Key = await stageSourceUpload();
      if (!r2Key) {
        setTranslateBusy(false);
        return;
      }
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
    setTranslateBusy(false);
    if (created.ok && created.data) {
      setTranslateProject(created.data);
    } else {
      setTranslateError(created.error?.message || 'Video Translate could not start. Nothing was charged.');
    }
  };

  const renderTranslatedVideo = async () => {
    if (!translateProject) return;
    setRenderBusy(true);
    setTranslateError('');
    // Proofread first — and check its result before generating. Firing
    // generate unconditionally after a failed proofread used to enqueue a
    // render of unreviewed segments.
    const proof = await studioApi(`/api/v1/video_translate/${translateProject.translate_id}/proofread`, {
      method: 'POST',
      body: { segments: translateProject.segments },
    });
    if (!proof.ok) {
      setRenderBusy(false);
      setTranslateError(proof.error?.message || 'Proofread failed — the dub was not rendered.');
      return;
    }
    const gen = await studioApi<{ job_id: string }>(`/api/v1/video_translate/${translateProject.translate_id}/generate`, {
      method: 'POST',
    });
    setRenderBusy(false);
    if (gen.ok && gen.data) setTranslateJobId(gen.data.job_id);
    else setTranslateError(gen.error?.message || 'Dubbing render could not start.');
  };

  const runVideoAgent = async () => {
    setAgentError('');
    setAgentBusy(true);
    const res = await studioApi<{
      agent_plan_id: string;
      scenes: Array<{ scene_id: string; hook: string; narration: string }>;
    }>('/api/v1/video_agent/plan', { method: 'POST', body: { prompt: agentPrompt } });
    setAgentBusy(false);
    if (res.ok && res.data) {
      setAgentPlanId(res.data.agent_plan_id || '');
      setStoryboard(res.data.scenes);
      setEditPlanNote('');
    } else {
      setAgentError(res.error?.message || 'Video agent plan failed');
    }
  };

  // Per-scene edit_plan: edits apply to the local storyboard immediately and
  // sync to the server (debounced per scene) via
  // POST /api/v1/video_agent/:id/edit_scene — the plan is no longer
  // local-only. A failed sync is reported, never silently swallowed.
  const applySceneEdit = (sceneId: string, patch: { hook?: string; narration?: string }) => {
    setStoryboard((prev) => prev.map((s) => (s.scene_id === sceneId ? { ...s, ...patch } : s)));
    setEditPlanNote(`Edit applied locally to ${sceneId} — syncing to server…`);
    const timer = editTimers.current[sceneId];
    if (timer) window.clearTimeout(timer);
    editTimers.current[sceneId] = window.setTimeout(async () => {
      if (!agentPlanId) {
        setEditPlanNote(`Edit applied locally to ${sceneId} — no plan id yet, so it cannot sync. Re-run the plan first.`);
        return;
      }
      const res = await studioApi(`/api/v1/video_agent/${agentPlanId}/edit_scene`, {
        method: 'POST',
        body: { scene_id: sceneId, patch },
      });
      setEditPlanNote(
        res.ok
          ? `Scene ${sceneId} saved to the server plan.`
          : `Server sync failed for ${sceneId}: ${res.error?.message || 'unknown error'} — your edit is still in the local storyboard.`
      );
    }, 800);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Video Translate v4 */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Video Translate (5 GiB Multipart + Lip-Sync + OCR)</h3>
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
          <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]">
            <input type="checkbox" checked={lipTimingWarp} onChange={(e) => setLipTimingWarp(e.target.checked)} />
            Lip-Timing Duration Warp (restretch_sentence)
          </label>
        </div>
        <button
          type="button"
          data-testid="btn-start-translate"
          onClick={startTranslate}
          disabled={translateBusy}
          className="rounded-lg bg-[var(--nx-accent)] px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          {translateBusy ? 'Uploading / creating…' : 'Stage R2 Upload & Generate Proofread Diff'}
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
              data-testid="btn-render-translated"
              onClick={renderTranslatedVideo}
              disabled={renderBusy}
              className="rounded bg-[var(--nx-success)] px-3 py-1.5 font-bold text-white cursor-pointer"
            >
              {renderBusy ? 'Proofreading & rendering…' : 'Approve Proofread & Render Lip-Synced Dub'}
            </button>
            {translateJobId && <JobTracker jobId={translateJobId} label="Dubbing render" />}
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
          disabled={agentBusy}
          className="rounded-lg bg-[var(--nx-violet)] px-3.5 py-1.5 font-bold text-white cursor-pointer"
        >
          {agentBusy ? 'Planning…' : 'Plan Multi-Scene Storyboard'}
        </button>
        {agentError && <ErrorAlert message={agentError} onRetry={runVideoAgent} />}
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
            <p className="text-[var(--nx-muted)]">Scene {s.scene_id} — edits save to the server plan (see status below).</p>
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
