import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { buildRenderIdempotencyKey, canonicalJson, fnv1aHex } from '../lib/renderIdempotency';
import { usePersistentState, readPersisted, writePersisted } from '../lib/usePersistentState';
import { studioApi } from '../lib/api';
import { completeOnboarding } from '../../../public-web/src/lib/onboarding';
import { StudioV4Editor } from '../features/avatar-studio/StudioV4Editor';
import { App } from '../App';

const DRAFT_KEY = 'nexaspeech.studio_v4.draft.v1';
const PROJECT_KEY = 'nexaspeech.studio_v4.project_id.v1';
const ACTIVE_JOB_KEY = 'nexaspeech.studio_v4.active_job_id.v1';

const SEEDED_DRAFT = {
  title: 'Persisted Launch',
  resolution: '1080p',
  aspectRatio: '16:9',
  avatarEngine: 'nexa_avatar_iv_quality',
  selectedAvatarId: 'av_stock_sophia_4k',
  captionTemplateId: 'cap_kinetic_01',
  lowerThirdId: 'lt_minimal_01',
  speakerTitle: '',
  speakerRole: 'Creator, NexaSpeech Studio',
  scenes: [
    { scene_id: 'scene_1', text: 'Seeded scene one — must survive a reload.', voice_id: 'voice_aria_v4' },
    { scene_id: 'scene_2', text: 'Seeded scene two.', voice_id: 'voice_aria_v4' },
  ],
};

describe('overnight-frontend: render idempotency', () => {
  it('is deterministic: the same draft always yields the same key', () => {
    const draft = { title: 'Launch', scenes: [{ text: 'Hello world' }], resolution: '4k' };
    const a = buildRenderIdempotencyKey('proj_1', draft);
    const b = buildRenderIdempotencyKey('proj_1', draft);
    expect(a).toBe(b);
    expect(a).toMatch(/^studio_proj_1_[0-9a-f]{8}$/);
  });

  it('changes when the draft changes, and is stable across key order', () => {
    const draftA = { title: 'Launch', scenes: [{ text: 'Hello world' }] };
    const draftB = { scenes: [{ text: 'Hello world' }], title: 'Launch' };
    expect(buildRenderIdempotencyKey('proj_1', draftA)).toBe(buildRenderIdempotencyKey('proj_1', draftB));
    const edited = { title: 'Launch', scenes: [{ text: 'Hello edited world' }] };
    expect(buildRenderIdempotencyKey('proj_1', edited)).not.toBe(buildRenderIdempotencyKey('proj_1', draftA));
  });

  it('never embeds a wall-clock value: canonical JSON is pure content', () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":1}');
    expect(fnv1aHex('x')).toBe(fnv1aHex('x'));
    expect(fnv1aHex('x')).not.toBe(fnv1aHex('y'));
  });
});

describe('overnight-frontend: persisted state', () => {
  beforeEach(() => {
    localStorage.clear();
    writePersisted(PROJECT_KEY, 'test-project-id');
  });

  it('restores a seeded Studio v4 draft from localStorage on mount', () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(SEEDED_DRAFT));
    render(<StudioV4Editor avatars={[]} quotaAvailable={1000} />);
    const scene1 = screen.getByLabelText('Scene 1 Script') as HTMLTextAreaElement;
    expect(scene1.value).toBe('Seeded scene one — must survive a reload.');
    expect(screen.getByDisplayValue('Persisted Launch')).toBeTruthy();
  });

  it('usePersistentState reads a stored value and falls back on corrupt JSON', () => {
    localStorage.setItem('test.key', JSON.stringify({ count: 7 }));
    function Probe() {
      const [v] = usePersistentState<{ count: number }>('test.key', { count: 0 }, 10);
      return <span data-testid="probe">{v.count}</span>;
    }
    const { unmount } = render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('7');
    unmount();
    localStorage.setItem('test.key', '{not json');
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('0');
  });

  it('readPersisted returns null for a missing key', () => {
    expect(readPersisted(ACTIVE_JOB_KEY)).toBeNull();
  });
});

describe('overnight-frontend: onboarding completion', () => {
  it('uses the dedicated complete endpoint when it exists', async () => {
    const api = vi.fn(async (path: string) => ({
      ok: path === '/api/auth/onboarding/complete',
      status: path === '/api/auth/onboarding/complete' ? 200 : 404,
    }));
    const res = await completeOnboarding(api, 'tok');
    expect(res.ok).toBe(true);
    expect(res.usedFallback).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('falls back to skip on 404 (same server effect) and reports the fallback', async () => {
    const api = vi.fn(async (path: string) => ({
      ok: path === '/api/auth/onboarding/skip',
      status: path === '/api/auth/onboarding/complete' ? 404 : 200,
    }));
    const res = await completeOnboarding(api, 'tok');
    expect(res.ok).toBe(true);
    expect(res.usedFallback).toBe(true);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('surfaces a real failure instead of pretending onboarding worked', async () => {
    const api = vi.fn(async () => ({
      ok: false,
      status: 500,
      error: { code: 'SERVER_ERROR', message: 'Database unavailable' },
    }));
    const res = await completeOnboarding(api, 'tok');
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Database unavailable');
  });

  it('surfaces a skip failure too when both endpoints fail', async () => {
    const api = vi.fn(async (path: string) => ({
      ok: false,
      status: path === '/api/auth/onboarding/complete' ? 404 : 500,
      error: { code: 'SERVER_ERROR', message: 'Skip also failed' },
    }));
    const res = await completeOnboarding(api, 'tok');
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Skip also failed');
  });
});

describe('overnight-frontend: API client error states', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('studioApi returns NETWORK_ERROR (never throws) when fetch rejects', async () => {
    global.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const res = await studioApi('/api/auth/me');
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('NETWORK_ERROR');
  });

  it('studioApi returns NETWORK_TIMEOUT when the server hangs past the timeout', async () => {
    global.fetch = vi.fn(
      (_url: string, opts: { signal?: AbortSignal } = {}) =>
        new Promise((_resolve, reject) => {
          opts.signal?.addEventListener('abort', () => {
            const err = new DOMException('Aborted', 'AbortError');
            reject(err);
          });
        }),
    ) as unknown as typeof fetch;
    const res = await studioApi('/api/auth/me', { timeoutMs: 20 });
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('NETWORK_TIMEOUT');
  });
});

describe('overnight-frontend: Studio tab switches must not wipe state', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    writePersisted(PROJECT_KEY, 'test-project-id');
    global.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/auth/me')) {
        return {
          status: 200,
          json: async () => ({
            ok: true,
            data: {
              authenticated: true,
              user: { id: 1, email: 'e2e@nexaspeech.test', name: 'E2E', plan: 'pro' },
              usage: { available: 250000 },
            },
          }),
        };
      }
      if (u.includes('/api/v1/avatars')) {
        return { status: 200, json: async () => ({ ok: true, data: { avatars: [] } }) };
      }
      return { status: 200, json: async () => ({ ok: true, data: {} }) };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('keeps scene text when switching to another tab and back', async () => {
    render(<App />);
    const scene1 = (await screen.findByLabelText('Scene 1 Script', {}, { timeout: 5000 })) as HTMLTextAreaElement;
    fireEvent.change(scene1, { target: { value: 'Typed before the tab switch — must still be here.' } });

    fireEvent.click(screen.getByTestId('tab-expressive_tts'));
    // The studio panel stays mounted (hidden), so the typed text is still in the DOM.
    const stillThere = screen.getByLabelText('Scene 1 Script') as HTMLTextAreaElement;
    expect(stillThere.value).toBe('Typed before the tab switch — must still be here.');

    fireEvent.click(screen.getByTestId('tab-studio_v4'));
    await waitFor(() => {
      expect((screen.getByLabelText('Scene 1 Script') as HTMLTextAreaElement).value).toBe(
        'Typed before the tab switch — must still be here.',
      );
    });
  });

  it('shows an honest session error (not a blank page) when /api/auth/me fails', async () => {
    global.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    render(<App />);
    await waitFor(
      () => {
        expect(screen.getByText(/Studio session could not load/i)).toBeTruthy();
      },
      { timeout: 5000 },
    );
  });
});
