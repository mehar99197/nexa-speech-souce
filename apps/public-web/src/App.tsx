import React, { useCallback, useEffect, useState } from 'react';
import { HyperframesPlayer, CAPTION_TEMPLATES } from '@nexaspeech/hyperframes-engine';
import { STAGE3_PLAN_CATALOG } from '@nexaspeech/shared-contract';
import { useTheme } from './lib/theme';
import { ThemeToggle } from './components/ThemeToggle';
import { EmptyState, LoadingState } from './components/StateViews';
import { OfflineBanner } from './components/OfflineBanner';
import { webApi } from './lib/api';
import { completeOnboarding } from './lib/onboarding';

type WebView = 'home' | 'showcases' | 'auth' | 'onboarding' | 'activate' | 'portal' | 'pricing';

export function App() {
  const { mode: themeMode, cycle: cycleTheme } = useTheme();
  const initialView = (): WebView => {
    const p = window.location.pathname;
    if (p.startsWith('/activate')) return 'activate';
    if (p.startsWith('/portal')) return 'portal';
    if (p.startsWith('/pricing')) return 'pricing';
    return 'home';
  };

  const [view, setView] = useState<WebView>(initialView);
  const [token, setToken] = useState(() => localStorage.getItem('nexaspeech_token') || '');
  const [user, setUser] = useState<{
    id: number;
    email: string;
    name: string;
    plan: string;
    onboardingCompleted: boolean;
  } | null>(null);
  const [sessionError, setSessionError] = useState('');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [usage, setUsage] = useState<{
    available: number;
    held: number;
    settled: number;
    refunded: number;
  } | null>(null);

  // View routing that survives refresh and the back button (was: setView only,
  // so refresh lost the view and /portal, /activate, /pricing could not be
  // deep-linked after first paint).
  const navigate = useCallback((next: WebView) => {
    navigate(next);
    const path = next === 'home' ? '/' : `/${next}`;
    window.history.pushState(null, '', path);
  }, []);

  useEffect(() => {
    const onPop = () => setView(initialView());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Zero-Signup Interactive Playground State
  const [pgTab, setPgTab] = useState<'tts' | 'stem' | 'avatar'>('tts');
  const [pgText, setPgText] = useState('[excited] Try NexaSpeech instant expressive voice synthesis with zero signup!');
  const [pgAudioUrl, setPgAudioUrl] = useState('');
  const [pgC2pa, setPgC2pa] = useState('');
  const [pgStemStatus, setPgStemStatus] = useState('');
  const [pgStemFile, setPgStemFile] = useState('');
  const [pgStemFileError, setPgStemFileError] = useState('');
  const [pgAvatarPlaying, setPgAvatarPlaying] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [pgHistory, setPgHistory] = useState<Array<{ text: string; at: string; c2pa: string }>>(() => {
    try {
      return JSON.parse(localStorage.getItem('nexaspeech_playground_history') || '[]') as Array<{ text: string; at: string; c2pa: string }>;
    } catch {
      return [];
    }
  });
  const [pgBusy, setPgBusy] = useState(false);
  const [pgError, setPgError] = useState('');

  // Onboarding wizard (1-click skippable on every step)
  const [onbStep, setOnbStep] = useState(0);
  const [onbError, setOnbError] = useState('');
  const [onbBusy, setOnbBusy] = useState(false);

  // Releases feed (real desktop download links)
  const [releases, setReleases] = useState<Array<{ version: string; platform: string; downloadUrl: string }>>([]);
  const [releasesLoaded, setReleasesLoaded] = useState(false);

  // Auth State
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  // /activate RFC 8628 Pairing State
  const [userCode, setUserCode] = useState('');
  const [activateMsg, setActivateMsg] = useState('');
  const [activateOk, setActivateOk] = useState(false);
  const [handoffUri, setHandoffUri] = useState('');

  // User Portal State
  const [apiKeys, setApiKeys] = useState<Array<{ id: number; name: string; keyPrefix: string }>>([]);
  const [newlyMintedKey, setNewlyMintedKey] = useState('');
  const [devices, setDevices] = useState<Array<{ id: number; device_name: string; device_fingerprint: string }>>([]);
  const [confirmRevokeDevice, setConfirmRevokeDevice] = useState<number | null>(null);
  const [confirmRevokeKey, setConfirmRevokeKey] = useState<number | null>(null);

  // Async `/api/auth/me` hydration (SpeechmaPRO static-HTML shell pattern)
  const hydrateSession = useCallback(async (activeToken: string) => {
    if (!activeToken) {
      setUser(null);
      setUsage(null);
      return;
    }
    const me = await webApi<{
      authenticated: boolean;
      user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean } | null;
      usage?: { available: number; held: number; settled: number; refunded: number };
    }>('/api/auth/me', activeToken);
    if (!me.ok) {
      // Expired/stale token (sessions are short-lived, no refresh flow yet):
      // clear it and say so instead of rendering a blank page.
      if (me.status === 401) {
        localStorage.removeItem('nexaspeech_token');
        setToken('');
        setUser(null);
        setSessionExpired(true);
        setSessionError('');
      } else {
        setSessionError(me.error?.message || 'Could not reach the NexaSpeech API.');
      }
      return;
    }
    setSessionError('');
    setSessionExpired(false);
    if (me.data?.authenticated && me.data.user) {
      setUser(me.data.user);
      setUsage(me.data.usage || null);
      const [kRes, dRes] = await Promise.all([
        webApi<{ keys: Array<{ id: number; name: string; keyPrefix: string }> }>('/api/auth/api-keys', activeToken),
        webApi<{ devices: Array<{ id: number; device_name: string; device_fingerprint: string }> }>(
          '/api/device/list',
          activeToken
        ),
      ]);
      if (kRes.ok && kRes.data) setApiKeys(kRes.data.keys);
      if (dRes.ok && dRes.data) setDevices(dRes.data.devices);
    } else {
      setUser(null);
      setUsage(null);
    }
  }, []);

  useEffect(() => {
    void hydrateSession(token);
  }, [token, hydrateSession]);

  // Signed desktop releases — fetched once for the Products page so the
  // download CTA is a real link when a release exists, and an honest
  // "not yet released" note when it does not.
  useEffect(() => {
    let cancelled = false;
    void webApi<{ releases: Array<{ version: string; platform: string; downloadUrl: string }> }>(
      '/api/releases/feed?product=nexaspeech',
      ''
    ).then((res) => {
      if (!cancelled && res.ok && res.data) setReleases(res.data.releases);
      if (!cancelled) setReleasesLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSignOut = () => {
    localStorage.removeItem('nexaspeech_token');
    setToken('');
    setUser(null);
    setUsage(null);
    setApiKeys([]);
    setDevices([]);
    setSessionExpired(false);
    navigate('home');
  };

  const runZeroSignupPlaygroundTts = async () => {
    setPgBusy(true);
    setPgError('');
    setPgAudioUrl('');
    const res = await webApi<{
      audioBase64: string;
      mimeType: string;
      c2paManifest?: { asset_sha256: string };
    }>('/api/v1/playground/tts', '', {
      method: 'POST',
      body: { text: pgText, voice_id: 'voice_aria_v4' },
    });
    if (res.ok && res.data) {
      setPgAudioUrl(`data:${res.data.mimeType};base64,${res.data.audioBase64}`);
      setPgC2pa(res.data.c2paManifest?.asset_sha256 || '');
      const entry = { text: pgText, at: new Date().toISOString(), c2pa: res.data.c2paManifest?.asset_sha256 || '' };
      setPgHistory((prev) => {
        const next = [entry, ...prev].slice(0, 5);
        try {
          localStorage.setItem('nexaspeech_playground_history', JSON.stringify(next));
        } catch {
          /* storage unavailable — history stays in memory only */
        }
        return next;
      });
    } else {
      setPgError(res.error?.message || 'The free sample could not be synthesized. Try again — no account needed.');
    }
    setPgBusy(false);
  };

  const clearPlaygroundHistory = () => {
    setPgHistory([]);
    try {
      localStorage.removeItem('nexaspeech_playground_history');
    } catch {
      /* ignore */
    }
  };

  // Stem isolator is a SIMULATED demo, not a separation: it subtracts two
  // hardcoded 4-sample arrays and prints the arithmetic. Label it as such —
  // never print "Completed" for work that did not happen.
  const runZeroSignupStemIsolator = () => {
    // Demo — no real separation: the browser stem-separation model is not
    // bundled yet. The arithmetic below is a 4-sample illustration of the
    // `bgm = mix - vocals` idea, labelled as such. Never report it as a
    // completed separation of real audio.
    const mix = new Float32Array([0.65, -0.45, 0.3, -0.15]);
    const vocals = new Float32Array([0.25, -0.15, 0.3, -0.05]);
    const bgm = mix.map((m, i) => Number((m - vocals[i]).toFixed(3)));
    setPgStemStatus(
      `Demo — synthetic 4-sample illustration only (bgm = mix − vocals → [${bgm.join(', ')}]). No real audio was separated; the browser stem-separation model is not bundled yet. Try it in Studio once it lands.`
    );
  };

  const measureStemFile = async (file: File | null) => {
    setPgStemFile('');
    setPgStemFileError('');
    if (!file) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setPgStemFileError(`“${file.name}” could not be decoded here — this browser has no Web Audio support.`);
        return;
      }
      const ctx = new AudioCtx();
      try {
        const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
        setPgStemFile(
          `“${file.name}”: ${buffer.duration.toFixed(1)}s · ${buffer.sampleRate} Hz · ${buffer.numberOfChannels} channel(s) — decoded locally, no stems separated (the model is not bundled yet).`
        );
      } finally {
        void ctx.close().catch(() => undefined);
      }
    } catch {
      setPgStemFileError(`“${file.name}” could not be decoded — it may not be a supported audio file.`);
    }
  };


  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setAuthError('Password must be at least 8 characters.');
      return;
    }
    if (authMode === 'register' && !name.trim()) {
      setAuthError('Enter your name.');
      return;
    }
    setAuthBusy(true);
    const res = await webApi<{
      token: string;
      user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean };
    }>(`/api/auth/${authMode}`, '', {
      method: 'POST',
      body: { email: cleanEmail, password, name: authMode === 'register' ? name.trim() : '' },
    });
    setAuthBusy(false);
    if (res.ok && res.data) {
      localStorage.setItem('nexaspeech_token', res.data.token);
      setToken(res.data.token);
      setUser(res.data.user);
      navigate(res.data.user.onboardingCompleted ? 'portal' : 'onboarding');
    } else {
      setAuthError(res.error?.message || 'Authentication error');
    }
  };

  const handleSkipOnboarding = async () => {
    setOnbError('');
    setOnbBusy(true);
    const res = await webApi<{ user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean } }>(
      '/api/auth/onboarding/skip',
      token,
      { method: 'POST' }
    );
    setOnbBusy(false);
    if (res.ok && res.data) {
      setUser(res.data.user);
      navigate('portal');
    } else {
      setOnbError(res.error?.message || 'Skipping failed — your connection may be down. Try again.');
    }
  };

  // "Done — take me in" (and each step-1 pick) must complete onboarding on
  // the server. completeOnboarding tries the dedicated endpoint and falls
  // back to skip (same server effect) until the endpoint exists.
  const handleCompleteOnboarding = async (onDone: () => void) => {
    setOnbError('');
    setOnbBusy(true);
    const result = await completeOnboarding(webApi, token);
    setOnbBusy(false);
    if (result.ok) {
      setUser((prev) => (prev ? { ...prev, onboardingCompleted: true } : prev));
      onDone();
    } else {
      setOnbError(result.message);
    }
  };

  const handleOnboardingPick = (tab: string) => {
    void handleCompleteOnboarding(() => {
      const base = import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/';
      window.location.href = `${base}?tab=${encodeURIComponent(tab)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    });
  };

  const handleApproveDevice = async () => {
    // Normalise the code: strip dashes/spaces, uppercase, re-insert the dash.
    const normalised = userCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const code = normalised.length === 8 ? `${normalised.slice(0, 4)}-${normalised.slice(4)}` : normalised;
    if (!token) {
      setActivateOk(false);
      setActivateMsg('Sign in first — device pairing needs an account session.');
      return;
    }
    const res = await webApi<{ approved: boolean; userCode: string; handoffUri: string }>(
      '/api/device/approve',
      token,
      { method: 'POST', body: { userCode: code } }
    );
    if (res.ok && res.data) {
      setActivateOk(true);
      setActivateMsg(`Paired Desktop Device (${res.data.userCode})! Ed25519 entitlement active.`);
      setHandoffUri(res.data.handoffUri);
      void hydrateSession(token);
    } else {
      setActivateOk(false);
      setActivateMsg(res.error?.message || 'Code invalid or expired');
    }
  };

  const handleMintDeveloperKey = async () => {
    const res = await webApi<{ apiKey: string }>('/api/auth/api-keys', token, {
      method: 'POST',
      body: { name: 'Production SDK Key', mode: 'live' },
    });
    if (res.ok && res.data) {
      setNewlyMintedKey(res.data.apiKey);
      void hydrateSession(token);
    } else {
      setNewlyMintedKey('');
    }
  };

  const handleRevokeApiKey = async (id: number) => {
    const res = await webApi(`/api/auth/api-keys/${id}`, token, { method: 'DELETE' });
    if (res.ok) void hydrateSession(token);
  };

  const [copiedKey, setCopiedKey] = useState(false);
  const copyMintedKey = async () => {
    try {
      await navigator.clipboard.writeText(newlyMintedKey);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      setCopiedKey(false);
    }
  };

  const detectedDesktopOs = () => {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('win')) return 'Windows NSIS (.exe)';
    if (ua.includes('mac')) return 'macOS Apple Silicon / Intel (.dmg)';
    return 'Linux AppImage / Debian (.AppImage / .deb)';
  };

  return (
    <div className="nx-app">
      <a href="#main" className="nx-skip-link">
        Skip to main content
      </a>
      <header className="nx-header px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="text-base font-black tracking-tight text-[var(--nx-text)] cursor-pointer"
          >
            NEXA<span className="text-[var(--nx-accent-text)]">SPEECH</span>
          </button>
          <nav aria-label="Primary" className="flex flex-wrap gap-3 text-xs font-semibold text-[var(--nx-text-2)]">
            <button
              type="button"
              onClick={() => navigate('home')}
              aria-current={view === 'home' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Playground
            </button>
            <button
              type="button"
              onClick={() => navigate('showcases')}
              aria-current={view === 'showcases' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Products &amp; Desktop App
            </button>
            <button
              type="button"
              data-testid="nav-activate-device"
              onClick={() => navigate('activate')}
              aria-current={view === 'activate' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Pair Desktop
            </button>
            <button
              type="button"
              onClick={() => navigate('pricing')}
              aria-current={view === 'pricing' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Plans
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <ThemeToggle mode={themeMode} onCycle={cycleTheme} />
          <a
            href={
              (import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/') +
              (token ? `?token=${encodeURIComponent(token)}` : '')
            }
            data-testid="link-launch-studio"
            className="rounded-lg bg-[var(--nx-panel-2)] hover:bg-[var(--nx-hover)] border border-[var(--nx-border-strong)] px-3.5 py-1.5 font-bold text-[var(--nx-accent-text)]"
          >
            Open NexaSpeech Studio (/app)
          </a>
          {user ? (
            <>
              <button
                type="button"
                data-testid="nav-user-portal"
                onClick={() => navigate('portal')}
                className="rounded-lg bg-[var(--nx-accent)] px-3.5 py-1.5 font-bold text-white cursor-pointer"
              >
                Workspace ({user.email})
              </button>
              <button
                type="button"
                data-testid="nav-sign-out"
                onClick={handleSignOut}
                className="rounded-lg border border-[var(--nx-border-strong)] px-3.5 py-1.5 font-bold text-[var(--nx-text-2)] hover:bg-[var(--nx-hover)] cursor-pointer"
              >
                Sign Out
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="nav-sign-in"
              onClick={() => navigate('auth')}
              className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-1.5 font-bold text-white cursor-pointer"
            >
              Create Account
            </button>
          )}
        </div>
      </header>

      <OfflineBanner />
      {sessionExpired && (
        <div className="mx-auto max-w-6xl px-6 pt-4">
          <p role="alert" className="nx-alert nx-alert-error">
            Your session expired — sign in again to continue.
          </p>
        </div>
      )}
      {sessionError && (
        <div className="mx-auto max-w-6xl px-6 pt-4">
          <p role="alert" className="nx-alert nx-alert-error">
            {sessionError}
          </p>
        </div>
      )}

      <main id="main" tabIndex={-1} className="nx-main max-w-6xl px-6 py-10 space-y-12">
        {view === 'home' && (
          <>
            <section className="text-center space-y-4">
              <span className="inline-block rounded-full border border-[var(--nx-accent-border)] bg-[var(--nx-accent-soft)] px-3.5 py-1 text-xs font-semibold text-[var(--nx-accent-text)]">
                Sovereign Multimodal AI · 4K Hyperframes Avatars · Expressive v4 Voice · On-Device WebGPU &amp; Tauri v2
              </span>
              <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-[var(--nx-text)]">
                Studio-Grade 4K AI Avatars, Expressive Voices &amp; Conversational Agents
              </h1>
              <p className="mx-auto max-w-2xl text-sm text-[var(--nx-muted)]">
                Word-aligned multi-scene 4K video composition, 100,000-character stitched expressive speech,
                5 GiB lip-synced video dubbing, and zero-stall hybrid local/cloud AI.
              </p>
            </section>

            {/* Embedded Zero-Signup Interactive Playground */}
            <section
              aria-label="Zero-Signup Interactive Playground"
              data-testid="zero-signup-playground"
              className="rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[var(--nx-text)]">Zero-Signup Interactive Playground</h2>
                <div className="flex flex-wrap gap-2 text-xs" role="tablist" aria-label="Playground demos">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pgTab === 'tts'}
                    onClick={() => setPgTab('tts')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'tts' ? 'bg-[var(--nx-accent)] text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
                    }`}
                  >
                    1. Instant Expressive TTS
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pgTab === 'stem'}
                    data-testid="pg-tab-stem"
                    onClick={() => setPgTab('stem')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'stem' ? 'bg-[var(--nx-accent)] text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
                    }`}
                  >
                    2. Stem Isolator (Demo)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pgTab === 'avatar'}
                    onClick={() => setPgTab('avatar')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'avatar' ? 'bg-[var(--nx-accent)] text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
                    }`}
                  >
                    3. 60fps Hyperframes Avatar Preview
                  </button>
                </div>
              </div>

              {pgTab === 'tts' && (
                <div className="space-y-3 text-xs">
                  <label className="nx-field-label" htmlFor="pg-tts-input">
                    Try it — type anything, add an acting tag like [excited] or [whispers]
                  </label>
                  <textarea
                    id="pg-tts-input"
                    data-testid="pg-tts-input"
                    aria-label="Playground text to synthesize"
                    rows={3}
                    value={pgText}
                    onChange={(e) => setPgText(e.target.value)}
                    className="w-full rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-3 text-[var(--nx-text)]"
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--nx-muted)]">Supports inline acting tags: `[excited]`, `[whispers]`, `[laughs]`</span>
                    <button
                      type="button"
                      data-testid="pg-btn-run-tts"
                      onClick={runZeroSignupPlaygroundTts}
                      disabled={pgBusy}
                      aria-busy={pgBusy}
                      className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                    >
                      {pgBusy ? 'Synthesizing…' : 'Synthesize Free Sample'}
                    </button>
                  </div>
                  {pgBusy && <LoadingState label="Synthesizing your free sample…" />}
                  {pgError && (
                    <p role="alert" className="text-[var(--nx-danger-text)]">
                      {pgError}
                    </p>
                  )}
                  {pgAudioUrl && (
                    <div data-testid="pg-tts-output" className="space-y-1">
                      <audio controls src={pgAudioUrl} className="w-full" />
                      <div className="flex items-center gap-3">
                        <a
                          href={pgAudioUrl}
                          download="nexaspeech-playground-sample.wav"
                          data-testid="pg-btn-download-sample"
                          className="rounded-lg bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-[var(--nx-accent-on)]"
                        >
                          Download Sample (1 click)
                        </a>
                        {pgC2pa && <p className="font-mono text-[var(--nx-success-text)]">C2PA Provenance SHA-256: {pgC2pa}</p>}
                      </div>
                    </div>
                  )}
                  {pgHistory.length > 0 && (
                    <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-[var(--nx-text-2)]">Recent playground samples (this browser)</p>
                        <button
                          type="button"
                          onClick={clearPlaygroundHistory}
                          className="rounded border border-[var(--nx-border-strong)] px-2 py-0.5 font-semibold text-[var(--nx-text-2)] cursor-pointer"
                        >
                          Clear history
                        </button>
                      </div>
                      <ul className="mt-1 space-y-1 text-[var(--nx-muted)]">
                        {pgHistory.map((h, i) => (
                          <li key={i} className="truncate">
                            {new Date(h.at).toLocaleTimeString()} — “{h.text.slice(0, 80)}”
                            {h.c2pa ? ` · C2PA ${h.c2pa.slice(0, 12)}…` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {pgTab === 'stem' && (
                <div className="space-y-3 text-xs">
                  <p className="text-[var(--nx-text-2)]">
                    <span className="rounded bg-[var(--nx-warn-soft)] px-1.5 py-0.5 font-bold text-[var(--nx-warn-text)]">Demo</span>{' '}
                    The browser stem-separation model is not bundled yet, so this tab cannot separate a real song.
                    It illustrates the `bgm = mix - vocals` idea on 4 synthetic samples, and can measure a file you
                    choose (decoded locally, no upload).
                  </p>
                  <label className="nx-field-label" htmlFor="pg-stem-file">
                    Audio file to measure (optional — decoded locally, nothing is uploaded or separated)
                  </label>
                  <input
                    id="pg-stem-file"
                    type="file"
                    accept="audio/*"
                    onChange={(e) => void measureStemFile(e.target.files?.[0] || null)}
                    className="w-full text-[var(--nx-text-2)]"
                  />
                  {pgStemFile && (
                    <p role="status" className="text-[var(--nx-success-text)]">{pgStemFile}</p>
                  )}
                  {pgStemFileError && (
                    <p role="alert" className="text-[var(--nx-danger-text)]">{pgStemFileError}</p>
                  )}
                  <button
                    type="button"
                    data-testid="pg-btn-run-stem"
                    onClick={runZeroSignupStemIsolator}
                    className="rounded-lg bg-[var(--nx-success)] px-4 py-2 font-bold text-white cursor-pointer"
                  >
                    Run Demo Illustration
                  </button>
                </div>
              )}

              {pgTab === 'avatar' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <p className="text-[var(--nx-muted)]">Canned 3-word demo loop — a preview, not a live avatar.</p>
                    <button
                      type="button"
                      onClick={() => setPgAvatarPlaying((p) => !p)}
                      aria-pressed={pgAvatarPlaying}
                      className="rounded border border-[var(--nx-border-strong)] px-2.5 py-1 font-semibold text-[var(--nx-accent-text)] cursor-pointer"
                    >
                      {pgAvatarPlaying ? 'Pause preview' : 'Play preview'}
                    </button>
                  </div>
                  <div className="aspect-video max-h-72 w-full overflow-hidden rounded-xl border border-[var(--nx-border)] bg-[var(--nx-bg-deep)]">
                    <HyperframesPlayer
                      playing={pgAvatarPlaying}
                    words={[
                      { word: 'NexaSpeech', script_id: 'p1', start_ms: 0, end_ms: 450 },
                      { word: '4K', script_id: 'p2', start_ms: 450, end_ms: 800 },
                      { word: 'Hyperframes', script_id: 'p3', start_ms: 800, end_ms: 1350 },
                    ]}
                    layers={[{ layer_id: 'demo', template_id: CAPTION_TEMPLATES[0].id }]}
                  />
                  </div>
                </div>
              )}
            </section>
          </>
        )}

        {view === 'showcases' && (
          <section className="space-y-6">
            <div className="rounded-2xl border border-[var(--nx-accent-border)] bg-[var(--nx-panel)] p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-[var(--nx-text)]">Download NexaSpeech Studio Desktop (`nexaspeech`)</h2>
                <p className="text-xs text-[var(--nx-muted)]">
                  Native Tauri v2 Rust shell · Offline Ed25519 entitlement guard · Local `ort` ONNX Runtime &amp; FFmpeg 4K compositor.
                </p>
                <p className="mt-1 text-xs text-[var(--nx-muted)]">
                  Signed desktop builds are not published yet — the web Studio above works today, and this page will
                  link the first signed release when it ships.
                </p>
              </div>
              <button
                type="button"
                disabled
                title="Signed desktop builds are not published yet."
                className="rounded-xl bg-[var(--nx-panel-2)] px-4 py-2.5 text-xs font-bold text-[var(--nx-muted)] border border-[var(--nx-border-strong)] cursor-not-allowed disabled:opacity-60"
              >
                Download for {detectedDesktopOs()} — not published yet
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              {[
                ['4K Avatar Studio', 'Word-timestamp script alignment, 10 avatar engines, 80+ kinetic captions & 64+ lower-thirds.'],
                ['Video Translate', '5 GiB staged upload, music preservation, lip-timing warp & OCR slide replacement.'],
                ['Expressive TTS', 'Polymorphic v2/Flash/v4/OSS voice settings, 100k-char stitching, Instant/Pro cloning & Voice Remix.'],
                ['Audiobook Studio', 'Chapter import, LLM auto-assign voices, and ACX audiobook mastering.'],
                ['Scribe & PII Guard', '99+ language diarization, keyterm boosting, and transcript + audio bleep PII redaction.'],
                ['Graph Conversational Agents', 'Directed-graph nodes+edges, RAG, MCP tools, Web/Widget/LiveKit/SIP/WhatsApp (zero Twilio).'],
              ].map(([title, desc]) => (
                <div key={title} className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-1.5">
                  <h3 className="font-bold text-[var(--nx-text)]">{title}</h3>
                  <p className="text-[var(--nx-muted)]">{desc}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {view === 'auth' && (
          <form
            onSubmit={handleAuthSubmit}
            className="mx-auto max-w-md rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs"
          >
            <div className="flex justify-between items-center">
              <h2 className="text-base font-black text-[var(--nx-text)]">
                {authMode === 'register' ? 'Create Your NexaSpeech Account' : 'Sign In to NexaSpeech'}
              </h2>
              <button
                type="button"
                onClick={() => setAuthMode((m) => (m === 'register' ? 'login' : 'register'))}
                className="text-[var(--nx-accent-text)] underline cursor-pointer"
              >
                {authMode === 'register' ? 'Have an account? Sign In' : 'Need an account? Register'}
              </button>
            </div>
            {authMode === 'register' && (
              <input
                data-testid="web-auth-name"
                aria-label="Your name"
                autoComplete="name"
                placeholder="Your Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
              />
            )}
            <input
              data-testid="web-auth-email"
              type="email"
              aria-label="Email address"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
            />
            <input
              data-testid="web-auth-password"
              type="password"
              aria-label="Password (8 or more characters)"
              autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
              placeholder="Password (8+ chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
            />
            {authError && (
              <p role="alert" className="text-[var(--nx-danger-text)]">
                {authError}
              </p>
            )}
            <button
              type="submit"
              data-testid="web-auth-submit"
              disabled={authBusy}
              className="w-full rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] py-2 font-bold text-white cursor-pointer disabled:opacity-50"
            >
              {authBusy ? 'Please wait…' : authMode === 'register' ? 'Create Account' : 'Sign In'}
            </button>
          </form>
        )}

        {view === 'onboarding' && (
          <div
            data-testid="onboarding-card"
            className="mx-auto max-w-lg rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs"
          >
            {/* Step indicator — screen-reader text + visual dots */}
            <p className="text-[11px] font-semibold text-[var(--nx-muted)]">
              Step {onbStep + 1} of 3
            </p>
            <ol aria-label="Onboarding progress" className="flex items-center gap-2 text-[11px] font-semibold">
              {['Welcome', 'First creation', 'Done'].map((label, i) => (
                <li key={label} className="flex items-center gap-1.5" aria-current={onbStep === i ? 'step' : undefined}>
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${
                      onbStep >= i ? 'bg-[var(--nx-accent)] text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-muted)]'
                    }`}
                  >
                    {i + 1}
                  </span>
                  <span className={onbStep === i ? 'text-[var(--nx-text)]' : 'text-[var(--nx-muted)]'}>{label}</span>
                </li>
              ))}
            </ol>

            {onbStep === 0 && (
              <>
                <h2 className="text-base font-black text-[var(--nx-text)]">Welcome to NexaSpeech, {user?.name || 'creator'}!</h2>
                <p className="text-[var(--nx-muted)]">
                  Your workspace includes 250,000 starter units. You can customize preferences or jump
                  straight in — onboarding takes about 30 seconds and you can skip it at any point.
                </p>
              </>
            )}

            {onbStep === 1 && (
              <>
                <h2 className="text-base font-black text-[var(--nx-text)]">What do you want to make first?</h2>
                <p className="text-[var(--nx-muted)]">
                  Pick one — it opens in NexaSpeech Studio on that tab and marks onboarding complete. You can do the
                  rest later.
                </p>
                <div className="grid gap-2">
                  {[
                    { label: '4K Avatar Studio', desc: 'Word-aligned multi-scene avatar video', tab: 'studio_v4' },
                    { label: 'Expressive TTS', desc: 'Clone a voice or synthesize expressive speech', tab: 'expressive_tts' },
                    { label: 'Video Translate', desc: 'Dub a video with lip-synced translation', tab: 'translate_agent' },
                  ].map((opt) => (
                    <button
                      key={opt.tab}
                      type="button"
                      data-testid={`onb-pick-${opt.tab}`}
                      onClick={() => handleOnboardingPick(opt.tab)}
                      disabled={onbBusy}
                      className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] p-3 text-left hover:border-[var(--nx-accent-border)] cursor-pointer disabled:opacity-50"
                    >
                      <span className="block font-bold text-[var(--nx-text)]">{opt.label}</span>
                      <span className="text-[var(--nx-muted)]">{opt.desc}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {onbStep === 2 && (
              <>
                <h2 className="text-base font-black text-[var(--nx-text)]">You&apos;re all set, {user?.name || 'creator'}.</h2>
                <p className="text-[var(--nx-muted)]">
                  Your workspace, 250,000 starter units and API keys are waiting in your workspace. Open the Studio to
                  start creating, or come back any time.
                </p>
              </>
            )}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {onbStep === 0 && (
                <button
                  type="button"
                  onClick={() => setOnbStep(1)}
                  className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer"
                >
                  Continue →
                </button>
              )}
              {onbStep === 1 && (
                <>
                  <button
                    type="button"
                    data-testid="btn-done-onboarding"
                    onClick={() => void handleCompleteOnboarding(() => setOnbStep(2))}
                    disabled={onbBusy}
                    className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {onbBusy ? 'Saving…' : 'Done — take me in'}
                  </button>
                  <button type="button" onClick={() => setOnbStep(0)} className="nx-btn nx-btn-ghost">
                    ← Back
                  </button>
                </>
              )}
              {onbStep === 2 && (
                <button
                  type="button"
                  data-testid="btn-open-studio-done"
                  onClick={() =>
                    void handleCompleteOnboarding(() => {
                      const base = import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/';
                      window.location.href = `${base}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
                    })
                  }
                  disabled={onbBusy}
                  className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white"
                >
                  Open NexaSpeech Studio →
                </button>
              )}
              {/* 1-click skip is available on every step and never blocks. */}
              <button
                type="button"
                data-testid="btn-skip-onboarding"
                onClick={handleSkipOnboarding}
                disabled={onbBusy}
                className="rounded-lg border border-[var(--nx-border-strong)] px-4 py-2 font-bold text-[var(--nx-text-2)] hover:bg-[var(--nx-hover)] cursor-pointer disabled:opacity-50"
              >
                Skip Onboarding in 1 Click →
              </button>
              {onbError && (
                <p role="alert" className="w-full text-[var(--nx-danger-text)]">
                  {onbError}
                </p>
              )}
            </div>
          </div>
        )}

        {view === 'activate' && (
          <div className="mx-auto max-w-md rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs">
            <h2 className="text-base font-black text-[var(--nx-text)]">Pair Desktop</h2>
            <p className="text-[var(--nx-muted)]">
              Enter the 8-character pairing code (`ABCD-1234`) shown in your desktop app to issue an offline-verifiable Ed25519 entitlement.
              {!user && ' Sign in first — pairing needs an account.'}
            </p>
            {!user && (
              <p role="status" className="rounded border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] p-3 text-[var(--nx-warn-text)]">
                Sign in first — device pairing needs an account session.{' '}
                <button type="button" onClick={() => navigate('auth')} className="font-bold underline cursor-pointer">
                  Go to sign-in →
                </button>
              </p>
            )}
            <label className="nx-field-label" htmlFor="input-activate-code">
              8-character pairing code from your desktop app
            </label>
            <input
              id="input-activate-code"
              data-testid="input-activate-code"
              aria-label="8-character desktop pairing code"
              aria-describedby="activate-help"
              aria-invalid={activateMsg !== '' && !activateOk}
              placeholder="ABCD-1234"
              value={userCode}
              onChange={(e) => {
                const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
                setUserCode(clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean);
              }}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-center font-mono text-base tracking-widest text-[var(--nx-text)] uppercase"
            />
            <p id="activate-help" className="text-[var(--nx-muted)]">
              The code expires after a few minutes — if it does, ask the desktop app for a fresh one.
            </p>
            <button
              type="button"
              data-testid="btn-approve-device"
              onClick={handleApproveDevice}
              className="w-full rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] py-2 font-bold text-white cursor-pointer"
            >
              Authorize Desktop Studio
            </button>
            {activateMsg && (
              <p
                data-testid="activate-status-msg"
                role={activateOk ? 'status' : 'alert'}
                className={`font-semibold ${activateOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}`}
              >
                {activateMsg}
              </p>
            )}
            {handoffUri && (
              <div className="space-y-2">
                <p className="font-mono text-[11px] text-[var(--nx-accent-text)] break-all">Deep-Link Handoff: {handoffUri}</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(handoffUri);
                      } catch {
                        /* clipboard unavailable — the URI is shown above */
                      }
                    }}
                    className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-bold text-[var(--nx-accent-text)] cursor-pointer"
                  >
                    Copy Handoff URI
                  </button>
                  <a href={handoffUri} className="rounded-lg bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-white">
                    Open Desktop App →
                  </a>
                </div>
              </div>
            )}
          </div>
        )}

        {view === 'portal' && !user && (
          <div data-testid="portal-signed-out" className="mx-auto max-w-md rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs">
            <h2 className="text-base font-black text-[var(--nx-text)]">Your workspace is signed out</h2>
            <p className="text-[var(--nx-muted)]">
              {sessionExpired
                ? 'Your session expired. Sign in again to see your usage ledger, API keys and paired devices. Sessions last 15 minutes.'
                : 'Sign in to view your workspace — usage ledger, API keys and paired devices. Sessions last 15 minutes.'}
            </p>
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer"
            >
              Sign In →
            </button>
          </div>
        )}

        {view === 'portal' && user && (
          <div data-testid="user-workspace-portal" className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Workspace &amp; Usage Ledger</h3>
              <p>
                Signed in as <strong>{user.email}</strong> · Plan: <span className="uppercase text-[var(--nx-accent-text)]">{user.plan}</span>
              </p>
              <p className="text-[var(--nx-muted)]">
                Units are the single metered currency — renders, speech and translation all spend units. Available is
                what you can spend now; Held is reserved by running jobs; Settled is spent; Refunded was returned.
              </p>
              {usage && (
                <>
                  <div className="grid grid-cols-2 gap-2 rounded bg-[var(--nx-bg-deep)] p-3 font-mono">
                    <div>Available: {usage.available.toLocaleString()}</div>
                    <div>Held: {usage.held.toLocaleString()}</div>
                    <div>Settled: {usage.settled.toLocaleString()}</div>
                    <div className="text-[var(--nx-success-text)]">Refunded: {usage.refunded.toLocaleString()}</div>
                  </div>
                  <p className="text-[var(--nx-muted)]">
                    Units are the billing currency: <strong>Available</strong> is what you can spend,{' '}
                    <strong>Held</strong> is reserved by running renders, <strong>Settled</strong> is spent on
                    completed work, <strong>Refunded</strong> is returned for unrendered scenes.
                  </p>
                </>
              )}
              <h4 className="font-bold text-[var(--nx-text-2)] pt-2">Paired Tauri Desktop Devices ({devices.length})</h4>
              {devices.length === 0 ? (
                <EmptyState
                  title="No desktop devices paired yet"
                  body="Open NexaSpeech Studio on your desktop, copy its 8-character code, and pair it here to unlock offline Ed25519 entitlements."
                  action={
                    <button type="button" onClick={() => navigate('activate')} className="nx-btn nx-btn-primary">
                      Pair a desktop →
                    </button>
                  }
                />
              ) : (
                devices.map((d) => (
                <div key={d.id} className="flex items-center justify-between rounded bg-[var(--nx-bg-deep)] p-2">
                  <span>{d.device_name}</span>
                  {confirmRevokeDevice === d.id ? (
                    <span className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await webApi(`/api/device/${d.id}`, token, { method: 'DELETE' });
                          setConfirmRevokeDevice(null);
                          void hydrateSession(token);
                        }}
                        className="font-bold text-[var(--nx-danger-text)] underline cursor-pointer"
                      >
                        Confirm revoke
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeDevice(null)}
                        className="text-[var(--nx-text-2)] underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeDevice(d.id)}
                      className="text-[var(--nx-danger-text)] underline cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Developer API Keys &amp; MCP Server</h3>
              <button
                type="button"
                data-testid="btn-mint-nxs-key"
                onClick={handleMintDeveloperKey}
                className="rounded-lg bg-[var(--nx-accent)] px-3.5 py-1.5 font-bold text-white cursor-pointer"
              >
                + Mint `nxs_live_*` API Key
              </button>
              {newlyMintedKey && (
                <div data-testid="minted-api-key" className="space-y-1">
                  <p className="font-mono text-[var(--nx-success-text)] break-all rounded border border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] p-2.5">
                    {newlyMintedKey}
                  </p>
                  <button
                    type="button"
                    onClick={copyMintedKey}
                    className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-bold text-[var(--nx-accent-text)] cursor-pointer"
                  >
                    {copiedKey ? 'Copied ✓' : 'Copy key (shown once)'}
                  </button>
                </div>
              )}
              <div className="space-y-1">
                {apiKeys.length === 0 ? (
                  <EmptyState
                    title="No API keys yet"
                    body="Mint your first nxs_live_* key to call the Developer API and MCP server. The full key is shown once — copy it immediately."
                  />
                ) : (
                  apiKeys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between gap-2 rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                      <span>
                        {k.name} — {k.keyPrefix}
                      </span>
                      {confirmRevokeKey === k.id ? (
                        <span className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRevokeKey(null);
                              void handleRevokeApiKey(k.id);
                            }}
                            className="font-bold text-[var(--nx-danger-text)] underline cursor-pointer"
                          >
                            Confirm revoke
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeKey(null)}
                            className="text-[var(--nx-text-2)] underline cursor-pointer"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeKey(k.id)}
                          className="text-[var(--nx-danger-text)] underline cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
              <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3">
                <h4 className="font-bold text-[var(--nx-text)]">MCP Quickstart (Claude / Codex / any MCP client)</h4>
                <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-[var(--nx-accent-text)]">{`{
  "mcpServers": {
    "nexaspeech": {
      "url": "https://nexaspeech.com/api/mcp",
      "headers": { "Authorization": "Bearer nxs_live_…" }
    }
  }
}`}</pre>
                <p className="mt-1 text-[var(--nx-muted)]">
                  Tools (currently exposed by the MCP server): list_models, synthesize_tts. Keys are SHA-256 hashed
                  at rest and shown once at mint time.
                </p>
                <h4 className="mt-3 font-bold text-[var(--nx-text)]">REST Quickstart</h4>
                <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-[var(--nx-accent-text)]">{`curl -X POST https://nexaspeech.com/v1/tts/synthesize \\
  -H "Authorization: Bearer nxs_live_…" \\
  -H "Content-Type: application/json" \\
  -d '{"voice_id":"voice_aria_v4","model_id":"nexa_expressive_v4","text":"Hello NexaSpeech"}'`}</pre>
              </div>
            </div>
          </div>
        )}

        {view === 'pricing' && (
          <section className="space-y-5 text-xs">
            <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] p-4 text-[var(--nx-warn-text)]">
              <strong>Commercial Billing Standby:</strong> Stripe Checkout stays in graceful{' '}
              <code>disabled</code> mode until live verification completes. All accounts receive admin-governed workspace grants —
              upgrades are granted by a workspace admin, not bought here yet.
            </div>
            <p className="text-[var(--nx-muted)]">
              What is a unit? One unit is the billing currency for synthesis and rendering — for example, a 4K avatar
              render is estimated at ~640 units per scene (see the Studio render sheet for the exact estimate before
              you commit). Plans grant a monthly allowance of units.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {Object.values(STAGE3_PLAN_CATALOG).map((plan) => (
                <div key={plan.tier} className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                  <h3 className="text-sm font-black text-[var(--nx-text)]">{plan.name}</h3>
                  <p className="text-xl font-black text-[var(--nx-accent-text)]">${plan.monthlyUsd}/mo</p>
                  <p className="text-[var(--nx-muted)]">Max Export: {plan.features.maxResolution.toUpperCase()}</p>
                  <p className="text-[var(--nx-muted)]">{plan.features.monthlyCredits.toLocaleString()} units/mo</p>
                  {user && user.plan === plan.tier ? (
                    <p className="inline-block rounded-full bg-[var(--nx-success-soft)] border border-[var(--nx-success-border)] px-2.5 py-0.5 font-bold text-[var(--nx-success-text)]">
                      Your current plan
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setView(user ? 'portal' : 'auth')}
                      title="Upgrades are granted by a workspace admin while billing is in standby."
                      className="rounded-lg border border-[var(--nx-border-strong)] px-3 py-1.5 font-bold text-[var(--nx-accent-text)] cursor-pointer"
                    >
                      Request upgrade
                    </button>
                  )}
                </div>
              ))}
            </div>
            <p className="text-[var(--nx-muted)]">
              One unit is the single metered currency across Studio, workspace and grants — renders, speech and
              translation all spend units.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
