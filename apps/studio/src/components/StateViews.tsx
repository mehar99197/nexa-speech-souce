import React from 'react';

/**
 * Shared empty / loading / error / progress states (one product voice).
 * Every major panel renders one of these instead of a blank area when
 * it has nothing to show, is waiting, or has failed — see
 * docs/design-system.md.
 */

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="nx-empty">
      <strong>{title}</strong>
      {body}
      {action ? <div style={{ marginTop: '0.75rem' }}>{action}</div> : null}
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <span className="nx-spinner" aria-hidden="true" />
      <span style={{ color: 'var(--nx-muted)', fontSize: '0.8125rem' }}>{label}</span>
    </div>
  );
}

/** Three shimmer bars for list/table loading (overview, queues). */
export function SkeletonList({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" style={{ display: 'grid', gap: '0.5rem' }}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="nx-skeleton" style={{ height: '2.75rem' }} />
      ))}
    </div>
  );
}

export function ErrorAlert({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="nx-alert nx-alert-error">
      {message}
      {onRetry ? (
        <div style={{ marginTop: '0.5rem' }}>
          <button type="button" onClick={onRetry} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
            Try again
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function SuccessAlert({ message }: { message: string }) {
  return (
    <div role="status" className="nx-alert nx-alert-success">
      {message}
    </div>
  );
}

/** Determinate progress bar with full ARIA semantics. */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div>
      <div className="nx-progress" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <span style={{ width: `${clamped}%` }} />
      </div>
      <p style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--nx-muted)' }}>
        {label} — {clamped}%
      </p>
    </div>
  );
}
