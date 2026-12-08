import React, { useEffect, useMemo, useState } from 'react';
import {
  AVATAR_ENGINES,
  prepareKeepaliveDraftPayload,
  type TextDraftV4,
} from '@nexaspeech/shared-contract';
import {
  CAPTION_TEMPLATES,
  LOWER_THIRD_TEMPLATES,
  HyperframesPlayer,
} from '@nexaspeech/hyperframes-engine';
import { studioApi, getStoredToken } from '../../lib/api';
import { EmptyState, ProgressBar } from '../../components/StateViews';

export interface AvatarItem {
  id: string;
  name: string;
  kind: string;
  consent_status: string;
  expected_consent_phrase?: string;
}

export function StudioV4Editor({ avatars }: { avatars: AvatarItem[] }) {
  const [projectId] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState('NexaSpeech 4K Product Launch');
  const [resolution, setResolution] = useState<'720p' | '1080p' | '2k' | '4k'>('4k');
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [avatarEngine, setAvatarEngine] = useState<(typeof AVATAR_ENGINES)[number]>('nexa_avatar_iv_quality');
  const [selectedAvatarId, setSelectedAvatarId] = useState('av_stock_sophia_4k');
  const [captionTemplateId, setCaptionTemplateId] = useState(CAPTION_TEMPLATES[0].id);
  const [lowerThirdId, setLowerThirdId] = useState(LOWER_THIRD_TEMPLATES[0].id);
  const [speakerTitle, setSpeakerTitle] = useState('Ahmad Nawaz');
  const [speakerRole, setSpeakerRole] = useState('Creator, NexaSpeech Studio');
  const [playingPreview, setPlayingPreview] = useState(false);
  const [scrubMs, setScrubMs] = useState(650);

  const [scenes, setScenes] = useState([
    {
      scene_id: 'scene_1',
      text: '[excited] Welcome to NexaSpeech Studio v4 with true 4K Hyperframes kinetic captions!',
      voice_id: 'voice_aria_v4',
    },
    {
      scene_id: 'scene_2',
      text: 'Every scene boundary snaps directly to word timestamps with atomic render checkpointing.',
      voice_id: 'voice_aria_v4',
    },
  ]);

  const [saveInfo, setSaveInfo] = useState<string>('');
  const [renderError, setRenderError] = useState<string>('');
  const [activeJob, setActiveJob] = useState<{
    job_id: string;
    status: string;
    progress_pct: number;
    routedProvider?: string;
  } | null>(null);

  const timedWords = useMemo(() => {
    const allWords = scenes
      .map((s) => s.text.replace(/\[[a-zA-Z_]+\]/g, ''))
      .join(' ')
      .split(/\s+/)
      .filter(Boolean);
    return allWords.map((word, idx) => ({
      word,
      script_id: `w_${idx + 1}`,
      start_ms: idx * 360,
      end_ms: idx * 360 + 330,
    }));
  }, [scenes]);

  const draftObject: TextDraftV4 = useMemo(() => {
    const scriptElements = scenes.map((sc, idx) => ({
      script_id: `w_${idx + 1}`,
      speaker_voice_id: sc.voice_id,
      text: sc.text,
      acting_tags: sc.text.match(/\[[a-zA-Z_]+\]/g) || [],
    }));
    const alignments = Object.fromEntries(
      scenes.map((sc, idx) => [
        sc.scene_id,
        {
          alignment_info: {
            start: { script_id: `w_${idx + 1}` },
            end: { script_id: `w_${idx + 1}` },
          },
        },
      ])
    );

    return {
      id: projectId,
      title,
      video_output: {
        resolution,
        aspect_ratio: aspectRatio,
        fps: 60,
        sign_with_c2pa: true,
      },
      metadata: [
        {
          element_id: 'el_timeline_1',
          type: 'tts',
          url: 'https://media.nexaspeech.local/renders/preview_track.wav',
          word_timestamps: timedWords,
        },
      ],
      text_draft: {
        scenes: scenes.map((sc) => ({
          scene_id: sc.scene_id,
          avatar_engine: avatarEngine,
          avatar_id: selectedAvatarId,
          background: { type: 'color', value: '#0b1120' },
          visual_elements: [],
          hyperframes_layers: [
            { layer_id: `${sc.scene_id}_cap`, template_id: captionTemplateId, props: {} },
            {
              layer_id: `${sc.scene_id}_lt`,
              template_id: lowerThirdId,
              props: { title: speakerTitle, subtitle: speakerRole },
            },
          ],
        })),
        script: { elements: scriptElements },
        alignments,
        background_audio: { ducking_db: -14 },
      },
    };
  }, [
    projectId,
    title,
    resolution,
    aspectRatio,
    scenes,
    avatarEngine,
    selectedAvatarId,
    captionTemplateId,
    lowerThirdId,
    speakerTitle,
    speakerRole,
    timedWords,
  ]);

  // Register <48 KiB keepalive unload autosave (strips transient blob: URLs)
  useEffect(() => {
    const onPageHide = () => {
      if (!getStoredToken()) return;
      const prepared = prepareKeepaliveDraftPayload(draftObject);
      if (prepared.withinKeepaliveLimit) {
        void studioApi('/api/v1/text_draft.save', {
          method: 'POST',
          body: { draft: JSON.parse(prepared.json) },
          headers: { 'X-Keepalive-Beacon': '1' },
          keepalive: true,
        });
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [draftObject]);

  // Subscribe to SSE job stream + automatic 3s HTTP polling fallback
  useEffect(() => {
    if (!activeJob?.job_id) return undefined;
    if (['completed', 'failed', 'partial_failed'].includes(activeJob.status)) return undefined;

    const token = getStoredToken();
    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined' && token) {
      es = new EventSource(`/api/v1/jobs/${activeJob.job_id}/events?token=${encodeURIComponent(token)}`);
      const updateFromEvent = (ev: MessageEvent) => {
        try {
          const parsed = JSON.parse(ev.data);
          setActiveJob((prev) =>
            prev
              ? {
                  ...prev,
                  progress_pct: Number(parsed.progress_pct ?? prev.progress_pct),
                  status:
                    parsed.event === 'job_completed'
                      ? 'completed'
                      : parsed.event === 'job_partial_failed'
                      ? 'partial_failed'
                      : parsed.event === 'job_failed'
                      ? 'failed'
                      : 'running',
                }
              : null
          );
        } catch {
          /* ignore malformed frame */
        }
      };
      es.addEventListener('scene_completed', updateFromEvent);
      es.addEventListener('job_completed', updateFromEvent);
      es.addEventListener('job_partial_failed', updateFromEvent);
      es.addEventListener('job_failed', updateFromEvent);
    }

    const pollTimer = setInterval(async () => {
      const res = await studioApi<{ job: { status: string; progress_pct: number } }>(`/api/v1/jobs/${activeJob.job_id}`);
      if (res.ok && res.data?.job) {
        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                status: res.data!.job.status,
                progress_pct: Number(res.data!.job.progress_pct),
              }
            : null
        );
      }
    }, 3000);

    return () => {
      es?.close();
      clearInterval(pollTimer);
    };
  }, [activeJob?.job_id, activeJob?.status]);

  const handleSaveKeepalive = async () => {
    const prepared = prepareKeepaliveDraftPayload(draftObject);
    const res = await studioApi<{ version_num: number; saved_bytes: number }>('/api/v1/text_draft.save', {
      method: 'POST',
      body: { draft: JSON.parse(prepared.json) },
      headers: { 'X-Keepalive-Beacon': '1' },
      keepalive: true,
    });
    if (res.ok && res.data) {
      setSaveInfo(`Saved v${res.data.version_num} (${prepared.byteLength} B < 48 KiB keepalive budget)`);
    } else {
      setSaveInfo(res.error?.message || 'Save failed');
    }
  };

  const handleGenerateVideo = async () => {
    setRenderError('');
    const idemKey = `studio_${projectId}_v${scenes.length}_${selectedAvatarId}_${Date.now()}`;
    const res = await studioApi<{
      job_id: string;
      status: string;
      routed_provider?: { name: string };
    }>('/api/v1/text_draft.generate', {
      method: 'POST',
      headers: { 'Idempotency-Key': idemKey },
      body: { draft: draftObject },
    });

    if (!res.ok) {
      setRenderError(`${res.error?.code}: ${res.error?.message}`);
      return;
    }
    setActiveJob({
      job_id: res.data!.job_id,
      status: res.data!.status,
      progress_pct: res.data!.status === 'completed' ? 100 : 5,
      routedProvider: res.data?.routed_provider?.name,
    });
  };

  const handleResumeJob = async () => {
    if (!activeJob) return;
    const res = await studioApi(`/api/v1/jobs/${activeJob.job_id}/resume`, { method: 'POST' });
    if (res.ok) {
      setActiveJob({ ...activeJob, status: 'queued' });
    }
  };

  return (
    <section aria-label="Studio v4 Timeline Editor" className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Column: Script & Scene Word-Alignment */}
      <div className="lg:col-span-5 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <input
            aria-label="Project Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-1.5 text-sm font-semibold text-[var(--nx-text)]"
          />
          <button
            type="button"
            data-testid="btn-keepalive-save"
            onClick={handleSaveKeepalive}
            className="shrink-0 rounded-lg bg-[var(--nx-panel-2)] hover:bg-[var(--nx-hover)] px-3 py-1.5 text-xs font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer"
          >
            Save Draft
          </button>
        </div>

        {saveInfo && (
          <p data-testid="keepalive-save-status" role="status" className="text-xs text-[var(--nx-success-text)]">
            {saveInfo}
          </p>
        )}

        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Avatar Identity</span>
            <select
              data-testid="select-studio-avatar"
              value={selectedAvatarId}
              onChange={(e) => setSelectedAvatarId(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              <option value="av_stock_sophia_4k">Sophia 4K Studio Anchor (Approved Stock)</option>
              {avatars
                .filter((a) => a.id !== 'av_stock_sophia_4k')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.consent_status})
                  </option>
                ))}
            </select>
            {avatars.filter((a) => a.id !== 'av_stock_sophia_4k').length === 0 && (
              <p className="text-[11px] text-[var(--nx-muted)]">
                No custom avatars yet — create a Digital Twin (P1 · Digital Twins &amp; Consent tab) to use your
                own face.
              </p>
            )}
          </label>
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Avatar Engine (10 Modes)</span>
            <select
              value={avatarEngine}
              onChange={(e) => setAvatarEngine(e.target.value as (typeof AVATAR_ENGINES)[number])}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              {AVATAR_ENGINES.map((eng) => (
                <option key={eng} value={eng}>
                  {eng}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="space-y-3">
          {scenes.map((sc, idx) => (
            <div key={sc.scene_id} className="rounded-lg border border-[var(--nx-border)] bg-slate-950/90 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-[var(--nx-muted)]">
                <span className="font-semibold text-[var(--nx-accent-text)]">
                  Scene #{idx + 1} ({sc.scene_id}) — Word Snap w_{idx + 1}
                </span>
              </div>
              <textarea
                aria-label={`Scene ${idx + 1} Script`}
                rows={2}
                value={sc.text}
                onChange={(e) =>
                  setScenes((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, text: e.target.value } : item))
                  )
                }
                className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-panel)] p-2 text-xs text-[var(--nx-text)]"
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setScenes((prev) => [
                ...prev,
                {
                  scene_id: `scene_${prev.length + 1}`,
                  text: 'New word-aligned multi-track scene ready for 4K synthesis.',
                  voice_id: 'voice_aria_v4',
                },
              ])
            }
            className="w-full rounded-lg border border-dashed border-[var(--nx-border-strong)] py-1.5 text-xs text-[var(--nx-text-2)] hover:border-sky-500 cursor-pointer"
          >
            + Add Word-Snapped Scene
          </button>
        </div>
      </div>

      {/* Right Column: 60fps Hyperframes Canvas + 4K Render Controls */}
      <div className="nx-sticky-preview lg:col-span-7 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <select
              aria-label="Export Resolution"
              value={resolution}
              onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '2k' | '4k')}
              className="rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)] font-semibold"
            >
              <option value="720p">720p HD</option>
              <option value="1080p">1080p Full HD</option>
              <option value="2k">2K QHD</option>
              <option value="4k">4K UHD (3840x2160)</option>
            </select>
            <select
              aria-label="Aspect Ratio"
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as '16:9' | '9:16' | '1:1')}
              className="rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              <option value="16:9">16:9 Landscape</option>
              <option value="9:16">9:16 Vertical Shorts</option>
              <option value="1:1">1:1 Square</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPlayingPreview((p) => !p)}
              className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer"
            >
              {playingPreview ? 'Pause 60fps Preview' : 'Play 60fps Hyperframes'}
            </button>
            <button
              type="button"
              data-testid="btn-generate-4k-video"
              onClick={handleGenerateVideo}
              className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-1.5 font-bold text-white cursor-pointer"
            >
              Render {resolution.toUpperCase()} Video
            </button>
          </div>
        </div>

        {/* 60fps Avatar + <nexa-hyperframes> Stage */}
        <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-[var(--nx-border-strong)] nx-stage">
          <div className="absolute inset-0 flex items-center justify-center opacity-30 pointer-events-none">
            <div className="text-center">
              <div className="mx-auto h-24 w-24 rounded-full border-2 border-sky-400/60 bg-sky-500/10 flex items-center justify-center text-2xl font-bold text-[var(--nx-accent-text)]">
                4K
              </div>
              <p className="mt-2 text-xs text-[var(--nx-text-2)]">
                {selectedAvatarId} · {avatarEngine}
              </p>
            </div>
          </div>
          <HyperframesPlayer
            words={timedWords}
            playing={playingPreview}
            currentTimeMs={scrubMs}
            fps={60}
            layers={[
              { layer_id: 'live_cap', template_id: captionTemplateId },
              {
                layer_id: 'live_lt',
                template_id: lowerThirdId,
                props: { title: speakerTitle, subtitle: speakerRole },
              },
            ]}
          />
        </div>

        {/* Timeline Word Scrubber & Template Selectors */}
        <div className="space-y-2 text-xs">
          <label className="block">
            <span className="text-[var(--nx-muted)]">
              Word-Timestamp Scrubber ({scrubMs} ms · {CAPTION_TEMPLATES.length} Caption Styles &amp;{' '}
              {LOWER_THIRD_TEMPLATES.length} Lower-Thirds)
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(1500, timedWords.length * 360)}
              value={scrubMs}
              onChange={(e) => setScrubMs(Number(e.target.value))}
              className="w-full"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select
              aria-label="Caption Style Template"
              value={captionTemplateId}
              onChange={(e) => setCaptionTemplateId(e.target.value)}
              className="rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              {CAPTION_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Lower Third Template"
              value={lowerThirdId}
              onChange={(e) => setLowerThirdId(e.target.value)}
              className="rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              {LOWER_THIRD_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="Lower Third Speaker Name"
              value={speakerTitle}
              onChange={(e) => setSpeakerTitle(e.target.value)}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            />
            <input
              aria-label="Lower Third Subtitle"
              value={speakerRole}
              onChange={(e) => setSpeakerRole(e.target.value)}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            />
          </div>
        </div>

        {renderError && (
          <div
            role="alert"
            data-testid="studio-render-error"
            className="rounded-lg border border-[var(--nx-danger-border)] bg-[var(--nx-danger-soft)] p-3 text-xs text-rose-200"
          >
            {renderError}
          </div>
        )}

        {activeJob && (
          <div
            data-testid="studio-job-banner"
            className="rounded-lg border border-[var(--nx-accent-border)] bg-[var(--nx-bg-deep)] p-3 text-xs space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--nx-accent-text)]">
                Job {activeJob.job_id} — {activeJob.status.toUpperCase()} ({activeJob.progress_pct}%)
              </span>
              {activeJob.routedProvider && (
                <span className="text-[var(--nx-muted)]">Routed: {activeJob.routedProvider}</span>
              )}
            </div>
            <ProgressBar value={activeJob.progress_pct} label={`Render job ${activeJob.job_id}`} />
            {activeJob.status === 'partial_failed' && (
              <button
                type="button"
                onClick={handleResumeJob}
                className="rounded bg-amber-600 px-3 py-1 font-semibold text-white cursor-pointer"
              >
                Resume Remaining Unrendered Scenes
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
