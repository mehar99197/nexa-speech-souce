import React from 'react';
import { themeLabel, type ThemeMode } from '../lib/theme';

/**
 * Header theme toggle. Cycles System → Light → Dark on each press.
 * Text label (no icon-only button) so its meaning is clear without
 * colour, and `aria-label` announces the current mode + next action.
 */
export function ThemeToggle({ mode, onCycle }: { mode: ThemeMode; onCycle: () => void }) {
  const next = mode === 'system' ? 'Light' : mode === 'light' ? 'Dark' : 'System';
  return (
    <button
      type="button"
      onClick={onCycle}
      aria-label={`${themeLabel(mode)} — activate for ${next} theme`}
      title={`Theme: ${themeLabel(mode)} (click for ${next})`}
      className="nx-btn nx-btn-ghost"
      style={{ padding: '0.375rem 0.625rem' }}
    >
      {mode === 'system' ? '◐ System' : mode === 'light' ? '☀ Light' : '☾ Dark'}
    </button>
  );
}
