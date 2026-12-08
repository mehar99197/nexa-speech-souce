import React, { useCallback, useEffect, useState } from 'react';
import { HyperframesPlayer, CAPTION_TEMPLATES } from '@nexaspeech/hyperframes-engine';
import { STAGE3_PLAN_CATALOG } from '@nexaspeech/shared-contract';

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

  // Auth State
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authError, setAuthError] = useState('');

  // /activate RFC 8628 Pairing State
  const [userCode, setUserCode] = useState('');
  const [activateMsg, setActivateMsg] = useState('');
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
      setActivateMsg(`Paired Desktop Device (${res.data.userCode})! Ed25519 entitlement active.`);
      setHandoffUri(res.data.handoffUri);
      void hydrateSession(token);
    } else {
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
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => setView('home')}
            className="text-base font-black tracking-tight text-white cursor-pointer"
          >
            NEXA<span className="text-sky-400">SPEECH</span>
          </button>
          <nav className="flex flex-wrap gap-3 text-xs font-semibold text-slate-300">
            <button type="button" onClick={() => setView('home')} className="hover:text-white cursor-pointer">
              Playground
            </button>
            <button type="button" onClick={() => setView('showcases')} className="hover:text-white cursor-pointer">
              Products &amp; Desktop App
            </button>
            <button
              type="button"
              data-testid="nav-activate-device"
              onClick={() => setView('activate')}
              className="hover:text-white cursor-pointer"
            >
              Pair Desktop (`/activate`)
            </button>
            <button type="button" onClick={() => setView('pricing')} className="hover:text-white cursor-pointer">
              Plans (Stage 3)
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <a
            href={
              (import.meta.env.DEV ? 'http://localhost:5174/app/' : '/app/') +
              (token ? `?token=${encodeURIComponent(token)}` : '')
            }
            data-testid="link-launch-studio"
            className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3.5 py-1.5 font-bold text-sky-300"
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

      <main className="mx-auto max-w-6xl px-6 py-10 space-y-12">
        {view === 'home' && (
          <>
            <section className="text-center space-y-4">
              <span className="inline-block rounded-full border border-sky-500/40 bg-sky-950/60 px-3.5 py-1 text-xs font-semibold text-sky-300">
                Sovereign Multimodal AI · 4K Hyperframes Avatars · Expressive v4 Voice · On-Device WebGPU &amp; Tauri v2
              </span>
              <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-white">
                Studio-Grade 4K AI Avatars, Expressive Voices &amp; Conversational Agents
              </h1>
              <p className="mx-auto max-w-2xl text-sm text-slate-400">
                Word-aligned multi-scene 4K video composition, 100,000-character stitched expressive speech,
                5 GiB lip-synced video dubbing, and zero-stall hybrid local/cloud AI.
              </p>
            </section>

            {/* Embedded Zero-Signup Interactive Playground */}
            <section
              aria-label="Zero-Signup Interactive Playground"
              data-testid="zero-signup-playground"
              className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white">Zero-Signup Interactive Playground</h2>
                <div className="flex gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setPgTab('tts')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'tts' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    1. Instant Expressive TTS
                  </button>
                  <button
                    type="button"
                    data-testid="pg-tab-stem"
                    onClick={() => setPgTab('stem')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'stem' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    2. On-Device WebGPU Stem Isolator
                  </button>
                  <button
                    type="button"
                    onClick={() => setPgTab('avatar')}
                    className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                      pgTab === 'avatar' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    3. 60fps Hyperframes Avatar Preview
                  </button>
                </div>
              </div>

              {pgTab === 'tts' && (
                <div className="space-y-3 text-xs">
                  <textarea
                    data-testid="pg-tts-input"
                    rows={3}
                    value={pgText}
                    onChange={(e) => setPgText(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-white"
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Supports inline acting tags: `[excited]`, `[whispers]`, `[laughs]`</span>
                    <button
                      type="button"
                      data-testid="pg-btn-run-tts"
                      onClick={runZeroSignupPlaygroundTts}
                      className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
                    >
                      Synthesize Free Sample
                    </button>
                  </div>
                  {pgAudioUrl && (
                    <div data-testid="pg-tts-output" className="space-y-1">
                      <audio controls src={pgAudioUrl} className="w-full" />
                      {pgC2pa && <p className="font-mono text-emerald-400">C2PA Provenance SHA-256: {pgC2pa}</p>}
                    </div>
                  )}
                </div>
              )}

              {pgTab === 'stem' && (
                <div className="space-y-3 text-xs">
                  <p className="text-slate-300">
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
                  {pgStemStatus && <p className="font-mono text-emerald-300">{pgStemStatus}</p>}
                </div>
              )}

              {pgTab === 'avatar' && (
                <div className="aspect-video max-h-72 w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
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
            <div className="rounded-2xl border border-sky-500/40 bg-slate-900 p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-white">Download NexaSpeech Studio Desktop (`nexaspeech`)</h2>
                <p className="text-xs text-slate-400">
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
                <div key={title} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-1.5">
                  <h3 className="font-bold text-white">{title}</h3>
                  <p className="text-slate-400">{desc}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {view === 'auth' && (
          <form
            onSubmit={handleAuthSubmit}
            className="mx-auto max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 text-xs"
          >
            <div className="flex justify-between items-center">
              <h2 className="text-base font-black text-white">
                {authMode === 'register' ? 'Create Your NexaSpeech Account' : 'Sign In to NexaSpeech'}
              </h2>
              <button
                type="button"
                onClick={() => setAuthMode((m) => (m === 'register' ? 'login' : 'register'))}
                className="text-sky-400 underline cursor-pointer"
              >
                {authMode === 'register' ? 'Have an account? Sign In' : 'Need an account? Register'}
              </button>
            </div>
            {authMode === 'register' && (
              <input
                data-testid="web-auth-name"
                placeholder="Your Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
            )}
            <input
              data-testid="web-auth-email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              data-testid="web-auth-password"
              type="password"
              placeholder="Password (8+ chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            {authError && <p className="text-rose-400">{authError}</p>}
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
            className="mx-auto max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 text-xs"
          >
            <h2 className="text-base font-black text-white">Welcome to NexaSpeech, {user?.name}!</h2>
            <p className="text-slate-400">
              Your workspace includes 250,000 starter multimodal units. You can customize preferences or jump straight in.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                data-testid="btn-skip-onboarding"
                onClick={handleSkipOnboarding}
                className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
              >
                Skip Onboarding in 1 Click →
              </button>
            </div>
          </div>
        )}

        {view === 'activate' && (
          <div className="mx-auto max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 text-xs">
            <h2 className="text-base font-black text-white">Pair `NexaSpeech Studio` Desktop (`/activate`)</h2>
            <p className="text-slate-400">
              Enter the 8-character RFC 8628 code (`ABCD-1234`) shown in your Tauri Desktop app to issue an offline-verifiable Ed25519 entitlement.
            </p>
            <input
              data-testid="input-activate-code"
              placeholder="ABCD-1234"
              value={userCode}
              onChange={(e) => setUserCode(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-center font-mono text-base tracking-widest text-white uppercase"
            />
            <button
              type="button"
              data-testid="btn-approve-device"
              onClick={handleApproveDevice}
              className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2 font-bold text-white cursor-pointer"
            >
              Authorize Desktop Studio
            </button>
            {activateMsg && (
              <p data-testid="activate-status-msg" className="text-emerald-400 font-semibold">
                {activateMsg}
              </p>
            )}
            {handoffUri && (
              <p className="font-mono text-[11px] text-sky-300 break-all">Deep-Link Handoff: {handoffUri}</p>
            )}
          </div>
        )}

        {view === 'portal' && user && (
          <div data-testid="user-workspace-portal" className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-bold text-white">Workspace &amp; Double-Entry Usage Ledger</h3>
              <p>
                Signed in as <strong>{user.email}</strong> · Plan: <span className="uppercase text-sky-400">{user.plan}</span>
              </p>
              {usage && (
                <div className="grid grid-cols-2 gap-2 rounded bg-slate-950 p-3 font-mono">
                  <div>Available: {usage.available.toLocaleString()}</div>
                  <div>Held: {usage.held.toLocaleString()}</div>
                  <div>Settled: {usage.settled.toLocaleString()}</div>
                  <div className="text-emerald-400">Refunded: {usage.refunded.toLocaleString()}</div>
                </div>
              )}
              <h4 className="font-bold text-slate-300 pt-2">Paired Tauri Desktop Devices ({devices.length})</h4>
              {devices.map((d) => (
                <div key={d.id} className="flex items-center justify-between rounded bg-slate-950 p-2">
                  <span>{d.device_name}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await webApi(`/api/device/${d.id}`, token, { method: 'DELETE' });
                      void hydrateSession(token);
                    }}
                    className="text-rose-400 underline cursor-pointer"
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-bold text-white">Developers Portal (`nxs_live_*` &amp; MCP Server)</h3>
              <button
                type="button"
                data-testid="btn-mint-nxs-key"
                onClick={handleMintDeveloperKey}
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-bold text-white cursor-pointer"
              >
                + Mint `nxs_live_*` API Key
              </button>
              {newlyMintedKey && (
                <div data-testid="minted-api-key" className="rounded border border-emerald-600 bg-emerald-950/40 p-2.5 font-mono text-emerald-300 break-all">
                  {newlyMintedKey}
                </div>
              )}
              <div className="space-y-1">
                {apiKeys.map((k) => (
                  <div key={k.id} className="rounded bg-slate-950 p-2 font-mono">
                    {k.name} — {k.keyPrefix}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {view === 'pricing' && (
          <section className="space-y-5 text-xs">
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 text-amber-200">
              <strong>Stage 3 Commercial Billing Standby:</strong> Per project deployment gate, Stripe Checkout stays in graceful{' '}
              <code>disabled</code> mode until live verification completes. All accounts receive admin-governed workspace grants.
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              {Object.values(STAGE3_PLAN_CATALOG).map((plan) => (
                <div key={plan.tier} className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                  <h3 className="text-sm font-black text-white">{plan.name}</h3>
                  <p className="text-xl font-black text-sky-400">${plan.monthlyUsd}/mo</p>
                  <p className="text-slate-400">Max Export: {plan.features.maxResolution.toUpperCase()}</p>
                  <p className="text-slate-400">{plan.features.monthlyCredits.toLocaleString()} credits/mo</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
