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
import { buildRenderIdempotencyKey } from '../../lib/renderIdempotency';
import { usePersistentState, readPersisted, writePersisted } from '../../lib/usePersistentState';
import { EmptyState, ProgressBar } from '../../components/StateViews';

export interface AvatarItem {
  id: string;
  name: string;
  kind: string;
  consent_status: string;
  expected_consent_phrase?: string;
}

const DRAFT_STORAGE_KEY = 'nexaspeech.studio_v4.draft.v1';
const PROJECT_ID_KEY = 'nexaspeech.studio_v4.project_id.v1';
const ACTIVE_JOB_KEY = 'nexaspeech.studio_v4.active_job_id.v1';

const DEFAULT_SCENES = [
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
];

/**
 * Studio-side render estimate (units per scene by resolution). This is an
 * ESTIMATE shown before commit — the server confirms the final hold when the
 * render is enqueued. There is no server quote endpoint yet; see
 * frontend-backend-contract.md (`POST /api/v1/jobs/quote`).
 */
export const ESTIMATE_UNITS_PER_SCENE: Record<string, number> = {
  '720p': 80,
  '1080p': 160,
  '2k': 320,
  '4k': 640,
};

export function estimateRenderUnits(sceneCount: number, resolution: string): number {
  return sceneCount * (ESTIMATE_UNITS_PER_SCENE[resolution] ?? ESTIMATE_UNITS_PER_SCENE['1080p']);
}

interface DraftState {
  title: string;
  resolution: '720p' | '1080p' | '2k' | '4k';
  aspectRatio: '16:9' | '9:16' | '1:1';
  avatarEngine: (typeof AVATAR_ENGINES)[number];
  selectedAvatarId: string;
  captionTemplateId: string;
  lowerThirdId: string;
  speakerTitle: string;
  speakerRole: string;
  scenes: Array<{ scene_id: string; text: string; voice_id: string }>;
}

const DEFAULT_DRAFT: DraftState = {
  title: 'NexaSpeech 4K Product Launch',
  resolution: '4k',
  aspectRatio: '16:9',
  avatarEngine: 'nexa_avatar_iv_quality',
  selectedAvatarId: 'av_stock_sophia_4k',
  captionTemplateId: CAPTION_TEMPLATES[0].id,
  lowerThirdId: LOWER_THIRD_TEMPLATES[0].id,
  speakerTitle: '',
  speakerRole: 'Creator, NexaSpeech Studio',
  scenes: DEFAULT_SCENES,
};

interface ActiveJob {
  job_id: string;
  status: string;
  progress_pct: number;
  routedProvider?: string;
  output_r2_key?: string | null;
  preview_url?: string | null;
}

const TERMINAL_JOB = new Set(['completed', 'failed', 'partial_failed', 'cancelled', 'refunded']);

export function StudioV4Editor({ avatars, quotaAvailable }: { avatars: AvatarItem[]; quotaAvailable?: number | null }) {
  // The project id is stable across reloads so the idempotency key for an
  // unchanged draft stays the same — a new id per reload would defeat it.
  const [projectId] = useState(() => {
    const stored = readPersisted<string>(PROJECT_ID_KEY);
    if (stored) return stored;
    const id = crypto.randomUUID();
    writePersisted(PROJECT_ID_KEY, id);
    return id;
  });
  const [draft, setDraft] = usePersistentState<DraftState>(DRAFT_STORAGE_KEY, DEFAULT_DRAFT);
  const { title, resolution, aspectRatio, avatarEngine, selectedAvatarId, captionTemplateId, lowerThirdId, speakerTitle, speakerRole, scenes } =
    draft;
  const patchDraft = (patch: Partial<DraftState>) => setDraft((prev) => ({ ...prev, ...patch }));

  const [playingPreview, setPlayingPreview] = useState(false);
  const [scrubMs, setScrubMs] = useState(650);

  const [saveInfo, setSaveInfo] = useState<string>('');
  const [renderError, setRenderError] = useState<string>('');
  const [activeJob, setActiveJob] = useState<ActiveJob | null>(null);
  const [jobRestoring, setJobRestoring] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Restore the active job banner from the server on mount: the last job id
  // is persisted locally, the status/progress/output come from the API.
  useEffect(() => {
    const storedJobId = readPersisted<string>(ACTIVE_JOB_KEY);
    if (!storedJobId || !getStoredToken()) return;
    setJobRestoring(true);
    void studioApi<{ job: ActiveJob }>(`/api/v1/jobs/${storedJobId}`).then((res) => {
      setJobRestoring(false);
      if (res.ok && res.data?.job) {
        const job = res.data.job;
        setActiveJob({
          job_id: job.job_id || storedJobId,
          status: job.status,
          progress_pct: Number(job.progress_pct ?? 0),
          output_r2_key: job.output_r2_key ?? null,
          preview_url: job.preview_url ?? null,
        });
      } else if (res.status === 404) {
        writePersisted(ACTIVE_JOB_KEY, null);
      }
    });
  }, []);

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
    // Script ids are scene-scoped (`scene_1`, `scene_2`, …) — the old
    // per-scene `w_{idx+1}` ids collided with the global word ids in
    // `timedWords`. Alignments reference the same scene-scoped ids.
    const scriptElements = scenes.map((sc, idx) => ({
      script_id: `scene_${idx + 1}`,
      speaker_voice_id: sc.voice_id,
      text: sc.text,
      acting_tags: sc.text.match(/\[[a-zA-Z_]+\]/g) || [],
    }));
    const alignments = Object.fromEntries(
      scenes.map((sc, idx) => [
        sc.scene_id,
        {
          alignment_info: {
            start: { script_id: `scene_${idx + 1}` },
            end: { script_id: `scene_${idx + 1}` },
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
      // No preview-track URL until a real render exists: a fabricated
      // `media.nexaspeech.local` URL must never be persisted into a draft.
      metadata: [],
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

  // Subscribe to SSE job stream + 3s HTTP polling (polling also refreshes
  // output fields, which SSE frames do not carry).
  useEffect(() => {
    if (!activeJob?.job_id) return undefined;
    if (TERMINAL_JOB.has(activeJob.status)) return undefined;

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
      const res = await studioApi<{ job: ActiveJob }>(`/api/v1/jobs/${activeJob.job_id}`);
      if (res.ok && res.data?.job) {
        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                status: res.data!.job.status,
                progress_pct: Number(res.data!.job.progress_pct),
                output_r2_key: res.data!.job.output_r2_key ?? prev.output_r2_key,
                preview_url: res.data!.job.preview_url ?? prev.preview_url,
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
    // Manual save is a normal API call, not a beacon: the keepalive header
    // must not be sent here or a >48 KiB manual save 413s incorrectly.
    const res = await studioApi<{ version_num: number; saved_bytes: number }>('/api/v1/text_draft.save', {
      method: 'POST',
      body: { draft: JSON.parse(prepared.json) },
    });
    if (res.ok && res.data) {
      setSaveInfo(`Saved v${res.data.version_num} (${prepared.byteLength} B < 48 KiB keepalive budget)`);
    } else {
      setSaveInfo(res.error?.message || 'Save failed');
    }
  };

  const handleGenerateVideo = async () => {
    setConfirmOpen(false);
    setRenderError('');
    setRendering(true);
    // Idempotency key = project + content hash. Same unchanged draft reuses
    // the key (double-click safe); editing the draft changes it.
    const idemKey = buildRenderIdempotencyKey(projectId, draftObject);
    const res = await studioApi<{
      job_id: string;
      status: string;
      routed_provider?: { name: string };
    }>('/api/v1/text_draft.generate', {
      method: 'POST',
      headers: { 'Idempotency-Key': idemKey },
      body: { draft: draftObject },
    });
    setRendering(false);

    if (!res.ok) {
      setRenderError(`${res.error?.code}: ${res.error?.message}`);
      return;
    }
    writePersisted(ACTIVE_JOB_KEY, res.data!.job_id);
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
    } else {
      setRenderError(res.error?.message || 'Resume failed');
    }
  };

  const estimatedUnits = estimateRenderUnits(scenes.length, resolution);
  const quotaAfter = quotaAvailable === null || quotaAvailable === undefined ? null : quotaAvailable - estimatedUnits;

  return (
    <section aria-label="Studio v4 Timeline Editor" className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Column: Script & Scene Word-Alignment */}
      <div className="lg:col-span-5 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <input
            aria-label="Project Title"
            value={title}
            onChange={(e) => patchDraft({ title: e.target.value })}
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
        <p className="text-[11px] text-[var(--nx-muted)]">
          Draft autosaves in this browser as you edit — switching tabs or reloading keeps your scenes.
        </p>

        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Avatar Identity</span>
            <select
              data-testid="select-studio-avatar"
              value={selectedAvatarId}
              onChange={(e) => patchDraft({ selectedAvatarId: e.target.value })}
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
                No custom avatars yet — create a Digital Twin (Digital Twins &amp; Consent tab) to use your
                own face.
              </p>
            )}
          </label>
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Avatar Engine (10 Modes)</span>
            <select
              value={avatarEngine}
              onChange={(e) => patchDraft({ avatarEngine: e.target.value as (typeof AVATAR_ENGINES)[number] })}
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
            <div key={sc.scene_id} className="rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-[var(--nx-muted)]">
                <span className="font-semibold text-[var(--nx-accent-text)]">
                  Scene #{idx + 1} ({sc.scene_id}) — Word Snap w_{idx + 1}
                </span>
                <button
                  type="button"
                  aria-label={`Remove scene ${idx + 1}`}
                  disabled={scenes.length <= 1}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, scenes: prev.scenes.filter((_, i) => i !== idx) }))
                  }
                  className="rounded px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer disabled:opacity-40"
                >
                  Remove
                </button>
              </div>
              <textarea
                aria-label={`Scene ${idx + 1} Script`}
                rows={2}
                value={sc.text}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    scenes: prev.scenes.map((item, i) => (i === idx ? { ...item, text: e.target.value } : item)),
                  }))
                }
                className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-panel)] p-2 text-xs text-[var(--nx-text)]"
              />
              <label className="block text-[11px] text-[var(--nx-muted)]">
                Scene voice
                <select
                  aria-label={`Scene ${idx + 1} voice`}
                  value={sc.voice_id}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      scenes: prev.scenes.map((item, i) => (i === idx ? { ...item, voice_id: e.target.value } : item)),
                    }))
                  }
                  className="mt-0.5 w-full rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
                >
                  <option value="voice_aria_v4">Aria — Keynote Expressive</option>
                  <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
                  <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
                  <option value="voice_kenji_oss">Kenji — Fish-Speech 1.5 OSS</option>
                </select>
              </label>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setDraft((prev) => ({
                ...prev,
                scenes: [
                  ...prev.scenes,
                  {
                    scene_id: `scene_${prev.scenes.length + 1}`,
                    text: 'New word-aligned multi-track scene ready for 4K synthesis.',
                    voice_id: 'voice_aria_v4',
                  },
                ],
              }))
            }
            className="w-full rounded-lg border border-dashed border-[var(--nx-border-strong)] py-1.5 text-xs text-[var(--nx-text-2)] hover:border-[var(--nx-accent-border)] cursor-pointer"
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
              onChange={(e) => patchDraft({ resolution: e.target.value as '720p' | '1080p' | '2k' | '4k' })}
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
              onChange={(e) => patchDraft({ aspectRatio: e.target.value as '16:9' | '9:16' | '1:1' })}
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
              onClick={() => setConfirmOpen(true)}
              disabled={rendering || (activeJob !== null && !TERMINAL_JOB.has(activeJob.status))}
              className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-1.5 font-bold text-white cursor-pointer"
            >
              {rendering ? 'Rendering…' : `Render ${resolution.toUpperCase()} Video`}
            </button>
          </div>
        </div>

        {/* 60fps Avatar + <nexa-hyperframes> Stage */}
        <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-[var(--nx-border-strong)] nx-stage">
          <div className="absolute inset-0 flex items-center justify-center opacity-30 pointer-events-none">
            <div className="text-center">
              <div className="mx-auto h-24 w-24 rounded-full border-2 border-[var(--nx-accent-border)] bg-[var(--nx-accent-soft)] flex items-center justify-center text-2xl font-bold text-[var(--nx-accent-text)]">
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
              onChange={(e) => patchDraft({ captionTemplateId: e.target.value })}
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
              onChange={(e) => patchDraft({ lowerThirdId: e.target.value })}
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
              placeholder="Your name"
              value={speakerTitle}
              onChange={(e) => patchDraft({ speakerTitle: e.target.value })}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            />
            <input
              aria-label="Lower Third Subtitle"
              value={speakerRole}
              onChange={(e) => patchDraft({ speakerRole: e.target.value })}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            />
          </div>
        </div>

        {renderError && (
          <div
            role="alert"
            data-testid="studio-render-error"
            className="rounded-lg border border-[var(--nx-danger-border)] bg-[var(--nx-danger-soft)] p-3 text-xs text-[var(--nx-danger-text)]"
          >
            {renderError}
          </div>
        )}

        {jobRestoring && (
          <p role="status" className="text-xs text-[var(--nx-muted)]">
            Restoring your last render job…
          </p>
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
            {activeJob.status === 'completed' && (
              <p className="text-[var(--nx-success-text)]">
                {activeJob.preview_url ? (
                  <a href={activeJob.preview_url} target="_blank" rel="noreferrer" className="font-bold underline">
                    Download / watch your rendered video →
                  </a>
                ) : (
                  <>
                    Render complete — output stored as{' '}
                    <span className="font-mono">{activeJob.output_r2_key || 'unknown key'}</span>. A download link
                    appears here once the API returns one.
                  </>
                )}
              </p>
            )}
            {activeJob.status === 'partial_failed' && (
              <button
                type="button"
                onClick={handleResumeJob}
                className="rounded bg-[var(--nx-warn)] px-3 py-1 font-semibold text-white cursor-pointer"
              >
                Resume Remaining Unrendered Scenes
              </button>
            )}
          </div>
        )}

        {scenes.length === 0 && (
          <EmptyState
            title="No scenes yet"
            body="Add a scene to render. A project needs at least one scene."
          />
        )}
      </div>

      {/* Quote-first render confirm sheet */}
      {confirmOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="render-confirm-title" data-testid="studio-render-confirm" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-5 space-y-3 text-xs">
            <h2 id="render-confirm-title" className="text-sm font-black text-[var(--nx-text)]">
              Confirm render — {title}
            </h2>
            <dl className="space-y-1 text-[var(--nx-text-2)]">
              <div className="flex justify-between">
                <dt>Resolution</dt>
                <dd className="font-semibold text-[var(--nx-text)]">{resolution.toUpperCase()} · {aspectRatio}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Scenes</dt>
                <dd className="font-semibold text-[var(--nx-text)]">{scenes.length}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Estimated cost</dt>
                <dd className="font-semibold text-[var(--nx-text)]">~{estimatedUnits.toLocaleString()} units</dd>
              </div>
              <div className="flex justify-between">
                <dt>Quota remaining</dt>
                <dd className="font-semibold text-[var(--nx-text)]">
                  {quotaAvailable === null || quotaAvailable === undefined
                    ? 'Unknown — sign in to see your quota'
                    : `${quotaAvailable.toLocaleString()} units`}
                </dd>
              </div>
              {quotaAfter !== null && (
                <div className="flex justify-between">
                  <dt>Quota after this render</dt>
                  <dd className={`font-semibold ${quotaAfter < 0 ? 'text-[var(--nx-danger-text)]' : 'text-[var(--nx-text)]'}`}>
                    ~{quotaAfter.toLocaleString()} units
                  </dd>
                </div>
              )}
            </dl>
            <p className="text-[var(--nx-muted)]">
              Estimate only — the server confirms the final hold when the render is enqueued. If the render fails,
              unrendered scenes are refunded automatically. Re-rendering the same unchanged draft reuses one job
              (idempotency key derived from the draft content).
            </p>
            {quotaAfter !== null && quotaAfter < 0 && (
              <p role="alert" className="text-[var(--nx-danger-text)]">
                Estimated cost exceeds your remaining quota. The server will refuse the render — top up or reduce scenes first.
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-[var(--nx-border-strong)] px-4 py-2 font-bold text-[var(--nx-text-2)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="btn-confirm-render"
                onClick={handleGenerateVideo}
                disabled={rendering || (quotaAfter !== null && quotaAfter < 0)}
                className="rounded-lg bg-sky-600 px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
              >
                {rendering ? 'Rendering…' : 'Confirm & Render'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
