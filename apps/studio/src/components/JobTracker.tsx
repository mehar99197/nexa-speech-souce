import React, { useEffect, useState } from 'react';
import { studioApi } from '../lib/api';
import { ProgressBar } from './StateViews';

export interface TrackedJob {
  job_id: string;
  status: string;
  progress_pct: number;
  output_r2_key?: string | null;
  preview_url?: string | null;
}

const TERMINAL = new Set(['completed', 'failed', 'partial_failed', 'cancelled', 'refunded']);

/**
 * Polls `GET /api/v1/jobs/:id` (3s) and renders live status + progress.
 * Every enqueue site (translate, flows, agent eval, Studio v4) should render
 * this instead of a bare job id — a job the user cannot track is a job lost.
 * On completion the output link is shown only when the server supplies a
 * `preview_url`; the R2 key is shown as text otherwise (never a fabricated
 * URL — see frontend-backend-contract.md).
 */
export function JobTracker({ jobId, label }: { jobId: string; label?: string }) {
  const [job, setJob] = useState<TrackedJob | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;

    const poll = async () => {
      const res = await studioApi<{ job: TrackedJob }>(`/api/v1/jobs/${jobId}`);
      if (cancelled) return;
      if (res.ok && res.data?.job) {
        setJob(res.data.job);
        setError('');
        if (!TERMINAL.has(res.data.job.status)) {
          timer = window.setTimeout(poll, 3000);
        }
      } else {
        setError(res.error?.message || 'Could not load job status');
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [jobId]);

  if (error && !job) {
    return (
      <p role="alert" className="text-[var(--nx-danger-text)]">
        Job {jobId}: {error}
      </p>
    );
  }
  if (!job) {
    return <p className="text-[var(--nx-muted)]">Loading job {jobId}…</p>;
  }

  return (
    <div data-testid={`job-tracker-${jobId}`} className="space-y-2 rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3">
      <p className="font-semibold text-[var(--nx-accent-text)]">
        {label || 'Job'} {job.job_id} — {job.status.toUpperCase()} ({job.progress_pct}%)
      </p>
      <ProgressBar value={job.progress_pct} label={`Job ${job.job_id}`} />
      {job.status === 'completed' && (
        <>
          {job.preview_url ? (
            <a href={job.preview_url} target="_blank" rel="noreferrer" className="font-bold text-[var(--nx-success-text)] underline">
              Download / watch output →
            </a>
          ) : (
            <p className="text-[var(--nx-success-text)]">
              Render complete — output stored as <span className="font-mono">{job.output_r2_key || 'unknown key'}</span>.
              A download link appears here once the API returns one.
            </p>
          )}
        </>
      )}
      {job.status === 'failed' && (
        <p role="alert" className="text-[var(--nx-danger-text)]">
          This job failed. Unrendered scenes are refunded automatically; resume it from the Studio v4 job banner.
        </p>
      )}
      {error && <p className="text-[var(--nx-warn-text)]">Live updates paused: {error}</p>}
    </div>
  );
}
