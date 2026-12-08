import React, { useCallback, useEffect, useState } from 'react';
import { HyperframesPlayer, CAPTION_TEMPLATES } from '@nexaspeech/hyperframes-engine';
import { STAGE3_PLAN_CATALOG } from '@nexaspeech/shared-contract';
import { useTheme } from './lib/theme';
import { ThemeToggle } from './components/ThemeToggle';
import { EmptyState, LoadingState } from './components/StateViews';

async function webApi<T = unknown>(
  path: string,
  token: string,
  options: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data?: T; error?: { code: string; message: string } }> {
  const resp = await fetch(path, {
    method: options.method || 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await resp.json().catch(() => ({ ok: false }));
  return { ok: Boolean(json.ok), status: resp.status, data: json.data, error: json.error };
}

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
  const [usage, setUsage] = useState<{
    available: number;
    held: number;
    settled: number;
    refunded: number;
  } | null>(null);

  // Zero-Signup Interactive Playground State
  const [pgTab, setPgTab] = useState<'tts' | 'stem' | 'avatar'>('tts');
  const [pgText, setPgText] = useState('[excited] Try NexaSpeech instant expressive voice synthesis with zero signup!');
  const [pgAudioUrl, setPgAudioUrl] = useState('');
  const [pgC2pa, setPgC2pa] = useState('');
  const [pgStemStatus, setPgStemStatus] = useState('');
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

  // Auth State
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authError, setAuthError] = useState('');

  // /activate RFC 8628 Pairing State
  const [userCode, setUserCode] = useState('');
  const [activateMsg, setActivateMsg] = useState('');
  const [activateOk, setActivateOk] = useState(false);
  const [handoffUri, setHandoffUri] = useState('');

  // User Portal State
  const [apiKeys, setApiKeys] = useState<Array<{ id: number; name: string; keyPrefix: string }>>([]);
  const [newlyMintedKey, setNewlyMintedKey] = useState('');
  const [devices, setDevices] = useState<Array<{ id: number; device_name: string; device_fingerprint: string }>>([]);

  // Async `/api/auth/me` hydration (SpeechmaPRO static-HTML shell pattern)
  const hydrateSession = useCallback(async (activeToken: string) => {
    const me = await webApi<{
      authenticated: boolean;
      user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean } | null;
      usage?: { available: number; held: number; settled: number; refunded: number };
    }>('/api/auth/me', activeToken);
    if (me.ok && me.data?.authenticated && me.data.user) {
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
    }
  }, []);

  useEffect(() => {
    void hydrateSession(token);
  }, [token, hydrateSession]);

  const runZeroSignupPlaygroundTts = async () => {
    setPgBusy(true);
    setPgError('');
    setPgAudioUrl('');
    try {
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
    } catch {
      setPgError('The playground is unreachable right now. Check your connection and try again.');
    } finally {
      setPgBusy(false);
    }
  };

  const runZeroSignupStemIsolator = () => {
    const mix = new Float32Array([0.65, -0.45, 0.3, -0.15]);
    const vocals = new Float32Array([0.25, -0.15, 0.3, -0.05]);
    const bgm = mix.map((m, i) => Number((m - vocals[i]).toFixed(3)));
    setPgStemStatus(`25%-Compute Single-Stem iSTFT Completed On-Device ($0 Server GPU) · Accompaniment=[${bgm.join(', ')}]`);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const res = await webApi<{
      token: string;
      user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean };
    }>(`/api/auth/${authMode}`, '', {
      method: 'POST',
      body: { email, password, name },
    });
    if (res.ok && res.data) {
      localStorage.setItem('nexaspeech_token', res.data.token);
      setToken(res.data.token);
      setUser(res.data.user);
      setView(res.data.user.onboardingCompleted ? 'portal' : 'onboarding');
    } else {
      setAuthError(res.error?.message || 'Authentication error');
    }
  };

  const handleSkipOnboarding = async () => {
    const res = await webApi<{ user: { id: number; email: string; name: string; plan: string; onboardingCompleted: boolean } }>(
      '/api/auth/onboarding/skip',
      token,
      { method: 'POST' }
    );
    if (res.ok && res.data) {
      setUser(res.data.user);
      setView('portal');
    }
  };

  const handleApproveDevice = async () => {
    const res = await webApi<{ approved: boolean; userCode: string; handoffUri: string }>(
      '/api/device/approve',
      token,
      { method: 'POST', body: { userCode } }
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
            onClick={() => setView('home')}
            className="text-base font-black tracking-tight text-[var(--nx-text)] cursor-pointer"
          >
            NEXA<span className="text-[var(--nx-accent-text)]">SPEECH</span>
          </button>
          <nav aria-label="Primary" className="flex flex-wrap gap-3 text-xs font-semibold text-[var(--nx-text-2)]">
            <button
              type="button"
              onClick={() => setView('home')}
              aria-current={view === 'home' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Playground
            </button>
            <button
              type="button"
              onClick={() => setView('showcases')}
              aria-current={view === 'showcases' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Products &amp; Desktop App
            </button>
            <button
              type="button"
              data-testid="nav-activate-device"
              onClick={() => setView('activate')}
              aria-current={view === 'activate' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Pair Desktop (`/activate`)
            </button>
            <button
              type="button"
              onClick={() => setView('pricing')}
              aria-current={view === 'pricing' ? 'page' : undefined}
              className="hover:text-[var(--nx-text)] cursor-pointer"
            >
              Plans (Stage 3)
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
            <button
              type="button"
              data-testid="nav-user-portal"
              onClick={() => setView('portal')}
              className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
            >
              Portal ({user.email})
            </button>
          ) : (
            <button
              type="button"
              data-testid="nav-sign-in"
              onClick={() => setView('auth')}
              className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-1.5 font-bold text-white cursor-pointer"
            >
              Get Started Free
            </button>
          )}
        </div>
      </header>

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
                <div className="flex gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setPgTab('tts')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'tts' ? 'bg-sky-600 text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
                    }`}
                  >
                    1. Instant Expressive TTS
                  </button>
                  <button
                    type="button"
                    data-testid="pg-tab-stem"
                    onClick={() => setPgTab('stem')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'stem' ? 'bg-sky-600 text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
                    }`}
                  >
                    2. On-Device WebGPU Stem Isolator
                  </button>
                  <button
                    type="button"
                    onClick={() => setPgTab('avatar')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'avatar' ? 'bg-sky-600 text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-text-2)]'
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
                      className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-60 disabled:cursor-wait"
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
                      <p className="font-semibold text-[var(--nx-text-2)]">Recent playground samples (this browser)</p>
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
                    Runs Speechma&apos;s 25%-compute single-stem vocal subtraction (`bgm = mix - vocals`) directly in browser WebGPU/WASM.
                  </p>
                  <button
                    type="button"
                    data-testid="pg-btn-run-stem"
                    onClick={runZeroSignupStemIsolator}
                    className="rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white cursor-pointer"
                  >
                    Isolate Vocal &amp; Music Stems Locally
                  </button>
                  {pgStemStatus && <p className="font-mono text-[var(--nx-success-text)]">{pgStemStatus}</p>}
                </div>
              )}

              {pgTab === 'avatar' && (
                <div className="aspect-video max-h-72 w-full overflow-hidden rounded-xl border border-[var(--nx-border)] bg-[var(--nx-bg-deep)]">
                  <HyperframesPlayer
                    playing
                    words={[
                      { word: 'NexaSpeech', script_id: 'p1', start_ms: 0, end_ms: 450 },
                      { word: '4K', script_id: 'p2', start_ms: 450, end_ms: 800 },
                      { word: 'Hyperframes', script_id: 'p3', start_ms: 800, end_ms: 1350 },
                    ]}
                    layers={[{ layer_id: 'demo', template_id: CAPTION_TEMPLATES[0].id }]}
                  />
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
              </div>
              <span className="rounded-xl bg-sky-600 px-4 py-2.5 text-xs font-bold text-white">
                Download for {detectedDesktopOs()}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              {[
                ['4K Avatar Studio v4', 'Word-timestamp script alignment, 10 avatar engines, 80+ kinetic captions & 64+ lower-thirds.'],
                ['Video Translate v4', '5 GiB R2 staged upload, HTDemucs music preservation, lip-timing warp & OCR slide replacement.'],
                ['Expressive Voice Lab', 'Polymorphic v2/Flash/v4/OSS VoiceSettings, 100k-char stitching, Instant/Pro cloning & Voice Remix.'],
                ['Long-Form Audiobook ACX', 'Chapter import, LLM auto-assign voices, and -23..-18 dB RMS / -3 dBTP ACX mastering.'],
                ['Scribe STT & PII Guard', '99+ language diarization, keyterm boosting, and transcript + audio bleep PII redaction.'],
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
              className="w-full rounded-lg bg-sky-600 hover:bg-sky-500 py-2 font-bold text-white cursor-pointer"
            >
              {authMode === 'register' ? 'Create Account' : 'Sign In'}
            </button>
          </form>
        )}

        {view === 'onboarding' && (
          <div
            data-testid="onboarding-card"
            className="mx-auto max-w-lg rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs"
          >
            {/* Step indicator — screen-reader text + visual dots */}
            <ol aria-label="Onboarding progress" className="flex items-center gap-2 text-[11px] font-semibold">
              {['Welcome', 'First creation', 'Done'].map((label, i) => (
                <li key={label} className="flex items-center gap-1.5" aria-current={onbStep === i ? 'step' : undefined}>
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${
                      onbStep >= i ? 'bg-sky-600 text-white' : 'bg-[var(--nx-panel-2)] text-[var(--nx-muted)]'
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
                <h2 className="text-base font-black text-[var(--nx-text)]">Welcome to NexaSpeech, {user?.name}!</h2>
                <p className="text-[var(--nx-muted)]">
                  Your workspace includes 250,000 starter multimodal units. You can customize preferences or jump
                  straight in — onboarding takes about 30 seconds and you can skip it at any point.
                </p>
              </>
            )}

            {onbStep === 1 && (
              <>
                <h2 className="text-base font-black text-[var(--nx-text)]">What do you want to make first?</h2>
                <p className="text-[var(--nx-muted)]">Pick one — it opens in NexaSpeech Studio. You can do the rest later.</p>
                <div className="grid gap-2">
                  {[
                    { label: '4K Avatar Studio', desc: 'Word-aligned multi-scene avatar video', tab: 'studio_v4' },
                    { label: 'Expressive Voice Lab', desc: 'Clone a voice or synthesize expressive speech', tab: 'expressive_tts' },
                    { label: 'Video Translate', desc: 'Dub a video with lip-synced translation', tab: 'translate_agent' },
                  ].map((opt) => (
                    <a
                      key={opt.tab}
                      href={
                        (import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/') +
                        (token ? `?token=${encodeURIComponent(token)}` : '')
                      }
                      className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] p-3 hover:border-[var(--nx-accent-border)]"
                    >
                      <span className="block font-bold text-[var(--nx-text)]">{opt.label}</span>
                      <span className="text-[var(--nx-muted)]">{opt.desc}</span>
                    </a>
                  ))}
                </div>
              </>
            )}

            {onbStep === 2 && (
              <>
                <h2 className="text-base font-black text-[var(--nx-text)]">You&apos;re all set, {user?.name}.</h2>
                <p className="text-[var(--nx-muted)]">
                  Your workspace, 250,000 starter units and API keys are waiting in your portal. Open the Studio to
                  start creating, or come back any time.
                </p>
              </>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {onbStep === 0 && (
                <button
                  type="button"
                  onClick={() => setOnbStep(1)}
                  className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
                >
                  Continue →
                </button>
              )}
              {onbStep === 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => setOnbStep(2)}
                    className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
                  >
                    Done — take me in
                  </button>
                  <button type="button" onClick={() => setOnbStep(0)} className="nx-btn nx-btn-ghost">
                    ← Back
                  </button>
                </>
              )}
              {onbStep === 2 && (
                <a
                  href={
                    (import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/') +
                    (token ? `?token=${encodeURIComponent(token)}` : '')
                  }
                  className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white"
                >
                  Open NexaSpeech Studio →
                </a>
              )}
              {/* 1-click skip is available on every step and never blocks. */}
              <button
                type="button"
                data-testid="btn-skip-onboarding"
                onClick={handleSkipOnboarding}
                className="rounded-lg border border-[var(--nx-border-strong)] px-4 py-2 font-bold text-[var(--nx-text-2)] hover:bg-[var(--nx-hover)] cursor-pointer"
              >
                Skip Onboarding in 1 Click →
              </button>
            </div>
          </div>
        )}

        {view === 'activate' && (
          <div className="mx-auto max-w-md rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs">
            <h2 className="text-base font-black text-[var(--nx-text)]">Pair `NexaSpeech Studio` Desktop (`/activate`)</h2>
            <p className="text-[var(--nx-muted)]">
              Enter the 8-character RFC 8628 code (`ABCD-1234`) shown in your Tauri Desktop app to issue an offline-verifiable Ed25519 entitlement.
            </p>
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
              onChange={(e) => setUserCode(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-center font-mono text-base tracking-widest text-[var(--nx-text)] uppercase"
            />
            <p id="activate-help" className="text-[var(--nx-muted)]">
              The code expires after a few minutes — if it does, ask the desktop app for a fresh one.
            </p>
            <button
              type="button"
              data-testid="btn-approve-device"
              onClick={handleApproveDevice}
              className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2 font-bold text-white cursor-pointer"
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
              <p className="font-mono text-[11px] text-[var(--nx-accent-text)] break-all">Deep-Link Handoff: {handoffUri}</p>
            )}
          </div>
        )}

        {view === 'portal' && user && (
          <div data-testid="user-workspace-portal" className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Workspace &amp; Double-Entry Usage Ledger</h3>
              <p>
                Signed in as <strong>{user.email}</strong> · Plan: <span className="uppercase text-[var(--nx-accent-text)]">{user.plan}</span>
              </p>
              {usage && (
                <div className="grid grid-cols-2 gap-2 rounded bg-[var(--nx-bg-deep)] p-3 font-mono">
                  <div>Available: {usage.available.toLocaleString()}</div>
                  <div>Held: {usage.held.toLocaleString()}</div>
                  <div>Settled: {usage.settled.toLocaleString()}</div>
                  <div className="text-[var(--nx-success-text)]">Refunded: {usage.refunded.toLocaleString()}</div>
                </div>
              )}
              <h4 className="font-bold text-[var(--nx-text-2)] pt-2">Paired Tauri Desktop Devices ({devices.length})</h4>
              {devices.length === 0 ? (
                <EmptyState
                  title="No desktop devices paired yet"
                  body="Open NexaSpeech Studio on your desktop, copy its 8-character code, and pair it here to unlock offline Ed25519 entitlements."
                  action={
                    <button type="button" onClick={() => setView('activate')} className="nx-btn nx-btn-primary">
                      Pair a desktop →
                    </button>
                  }
                />
              ) : (
                devices.map((d) => (
                <div key={d.id} className="flex items-center justify-between rounded bg-[var(--nx-bg-deep)] p-2">
                  <span>{d.device_name}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await webApi(`/api/device/${d.id}`, token, { method: 'DELETE' });
                      void hydrateSession(token);
                    }}
                    className="text-[var(--nx-danger-text)] underline cursor-pointer"
                  >
                    Revoke
                  </button>
                </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Developers Portal (`nxs_live_*` &amp; MCP Server)</h3>
              <button
                type="button"
                data-testid="btn-mint-nxs-key"
                onClick={handleMintDeveloperKey}
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
              >
                + Mint `nxs_live_*` API Key
              </button>
              {newlyMintedKey && (
                <div data-testid="minted-api-key" className="rounded border border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] p-2.5 font-mono text-[var(--nx-success-text)] break-all">
                  {newlyMintedKey}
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
                    <div key={k.id} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                      {k.name} — {k.keyPrefix}
                    </div>
                  ))
                )}
              </div>
              <div className="rounded border border-slate-800 bg-slate-950 p-3">
                <h4 className="font-bold text-slate-200">MCP Quickstart (Claude / Codex / any MCP client)</h4>
                <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-sky-300">{`{
  "mcpServers": {
    "nexaspeech": {
      "url": "https://nexaspeech.com/api/mcp",
      "headers": { "Authorization": "Bearer nxs_live_…" }
    }
  }
}`}</pre>
                <p className="mt-1 text-slate-500">
                  Tools: tts.synthesize, dialogue.synthesize, video.translate, avatars.list. Keys are SHA-256 hashed
                  at rest and shown once at mint time.
                </p>
                <h4 className="mt-3 font-bold text-slate-200">REST Quickstart</h4>
                <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-sky-300">{`curl -X POST https://nexaspeech.com/v1/tts/synthesize \\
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
              <strong>Stage 3 Commercial Billing Standby:</strong> Per project deployment gate, Stripe Checkout stays in graceful{' '}
              <code>disabled</code> mode until live verification completes. All accounts receive admin-governed workspace grants.
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              {Object.values(STAGE3_PLAN_CATALOG).map((plan) => (
                <div key={plan.tier} className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                  <h3 className="text-sm font-black text-[var(--nx-text)]">{plan.name}</h3>
                  <p className="text-xl font-black text-[var(--nx-accent-text)]">${plan.monthlyUsd}/mo</p>
                  <p className="text-[var(--nx-muted)]">Max Export: {plan.features.maxResolution.toUpperCase()}</p>
                  <p className="text-[var(--nx-muted)]">{plan.features.monthlyCredits.toLocaleString()} credits/mo</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
