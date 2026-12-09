import React from 'react';

/** Blocking confirm dialog for destructive control-plane actions. Every
 * destructive action (Reject, Cancel & Refund, Revoke, Grant) must go through
 * this — no fire-on-click. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-5 space-y-3 text-xs">
        <h2 id="confirm-dialog-title" className="text-sm font-black text-[var(--nx-text)]">
          {title}
        </h2>
        <p className="text-[var(--nx-text-2)]">{body}</p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[var(--nx-border-strong)] px-4 py-2 font-bold text-[var(--nx-text-2)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="btn-confirm-dialog"
            onClick={onConfirm}
            className="rounded-lg bg-rose-600 px-4 py-2 font-bold text-white cursor-pointer"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
