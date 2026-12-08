import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'nexaspeech-theme';

/** Read the stored preference; 'system' when nothing is stored. */
export function readStoredTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    /* storage unavailable (private mode, SSR) — fall through to system */
  }
  return 'system';
}

/** Apply a theme mode to <html data-theme>. 'system' removes the override
 *  so `@media (prefers-color-scheme: dark)` in design-tokens.css decides. */
export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', mode);
  }
}

/**
 * Theme state for the header toggle. Cycles system → light → dark.
 * Persists in localStorage so the choice survives reloads; the stored
 * value is applied as early as possible via applyTheme() on mount.
 */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(() => readStoredTheme());

  useEffect(() => {
    applyTheme(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* ignore storage failures */
    }
  }, [mode]);

  const cycle = useCallback(() => {
    setMode((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'));
  }, []);

  return { mode, cycle };
}

/** Human-readable label for the current mode (used by the toggle). */
export function themeLabel(mode: ThemeMode): string {
  return mode === 'system' ? 'System theme' : mode === 'light' ? 'Light theme' : 'Dark theme';
}
