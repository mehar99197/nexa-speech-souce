import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StudioV4Editor, type AvatarItem } from './features/avatar-studio/StudioV4Editor';
import { DigitalTwinStudio, VideoTranslateAndAgentPanel } from './features/avatar-studio/HeyGenSuitePanels';
import {
  ExpressiveTtsAndVoiceLabPanel,
  AgentsFlowsScribeAndAudioPanel,
} from './features/voice-lab/ElevenLabsSuitePanels';
import { LiveAvatarRoom } from './features/live-avatar/LiveAvatarRoom';
import { DialogueEditor } from './features/voice-lab/DialogueEditor';
import { VoiceLab } from './features/voice-lab/VoiceLab';
import { LongFormAudiobookStudio } from './features/audiobook/LongFormAudiobookStudio';
import { ScribeWorkspace } from './features/scribe/ScribeWorkspace';
import { MusicAndSfxStudio } from './features/music/MusicAndSfxStudio';
import { NodeFlowsCanvas } from './features/flows/NodeFlowsCanvas';
import { AgentGraphBuilder } from './features/agents/AgentGraphBuilder';
import { DeviceAiAndVaultPanel } from './features/device-ai/DeviceAiAndVaultPanel';
import { getStoredToken, setStoredToken, studioApi } from './lib/api';
import { isTauriDesktopRuntime } from './features/device-ai/deviceAiRuntime';
import { useTheme } from './lib/theme';
import { ThemeToggle } from './components/ThemeToggle';
import { OfflineBanner } from './components/OfflineBanner';
import { ErrorAlert } from './components/StateViews';

type StudioTab =
  | 'studio_v4'
  | 'digital_twins'
  | 'translate_agent'
  | 'live_avatar'
  | 'expressive_tts'
  | 'dialogue'
  | 'voice_lab'
  | 'audiobook'
  | 'scribe_music'
  | 'flows_agents'
  | 'agents_scribe_music'
  | 'device_ai_vault';

const TABS: Array<{ id: StudioTab; label: string }> = [
  { id: 'studio_v4', label: '4K Avatar Studio v4' },
  { id: 'digital_twins', label: 'Digital Twins & Consent' },
  { id: 'translate_agent', label: 'Video Translate & Agent' },
  { id: 'live_avatar', label: 'LiveAvatar Room & Widget' },
  { id: 'expressive_tts', label: 'Expressive TTS & Voice Lab' },
  { id: 'dialogue', label: 'Multi-Voice Dialogue' },
  { id: 'voice_lab', label: 'Voice Lab: Clone / Design / STS' },
  { id: 'audiobook', label: 'Long-Form Audiobook ACX' },
  { id: 'scribe_music', label: 'Scribe STT & Music/SFX' },
  { id: 'flows_agents', label: 'Node Flows & Agent Graph' },
  { id: 'agents_scribe_music', label: 'Agents, Scribe & Audio (combined)' },
  { id: 'device_ai_vault', label: 'On-Device AI & Privacy Vault' },
];

function initialTab(): StudioTab {
  const tab = new URLSearchParams(window.location.search).get('tab');
  return TABS.some((t) => t.id === tab) ? (tab as StudioTab) : 'studio_v4';
}

export function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const { mode: themeMode, cycle: cycleTheme } = useTheme();
  const [user, setUser] = useState<{ id: number; email: string; name: string; plan: string } | null>(null);
  const [usageAvailable, setUsageAvailable] = useState<number | null>(null);
  const [avatars, setAvatars] = useState<AvatarItem[]>([]);
  const [sessionState, setSessionState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState('');
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Full-page auth screen (replaces the old header Sign In / Quick Register
  // pair, which invited a misclick account creation).
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authErr, setAuthErr] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const loadSessionAndCatalog = useCallback(async () => {
    setSessionState('loading');
    setSessionError('');
    // Support token handoff via `?token=` from Website or Tauri deep-link,
    // then strip it from the address bar so it never lands in history/logs.
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      setStoredToken(urlToken);
      params.delete('token');
      const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', next);
    }

    const me = await studioApi<{
      authenticated: boolean;
      user: { id: number; email: string; name: string; plan: string } | null;
      usage?: { available: number };
    }>('/api/auth/me');
    setSessionLoading(false);
    if (!me.ok) {
      setSessionState('error');
      setSessionError(me.error?.code === 'NETWORK_ERROR' ? 'The Studio API is unreachable — check your connection and try again.' : me.error?.message || 'Could not reach the Studio API.');
      return;
    }
    if (me.data?.authenticated && me.data.user) {
      setUser(me.data.user);
      setUsageAvailable(me.data.usage?.available ?? null);
      setSessionError('');
      setSessionState('ready');
    } else {
      setUser(null);
      setUsageAvailable(null);
      setSessionState('ready');
    }
    const av = await studioApi<{ avatars: AvatarItem[] }>('/api/v1/avatars');
    if (av.ok && av.data?.avatars) {
      setAvatars(av.data.avatars);
    }
    setSessionState('ready');
  }, []);

  useEffect(() => {
    void loadSessionAndCatalog();
  }, [loadSessionAndCatalog]);

  const handleQuickAuth = async (mode: 'login' | 'register') => {
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthErr('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setAuthErr('Password must be at least 8 characters.');
      return;
    }
    if (mode === 'register' && !name.trim()) {
      setAuthErr('Enter your name — it is shown as your display name, not derived from your email.');
      return;
    }
    setAuthErr('');
    setAuthBusy(true);
    const res = await studioApi<{
      token: string;
      user: { id: number; email: string; name: string; plan: string };
      usage?: { available: number };
    }>(`/api/auth/${mode}`, {
      method: 'POST',
      body: { email: cleanEmail, password, name: mode === 'register' ? name.trim() : cleanEmail.split('@')[0] || 'Creator' },
    });
    setAuthBusy(false);
    if (res.ok && res.data) {
      setStoredToken(res.data.token);
      setUser(res.data.user);
      setUsageAvailable(res.data.usage?.available ?? null);
      void loadSessionAndCatalog();
    } else {
      setAuthErr(res.error?.message || 'Authentication failed');
    }
  };

  const switchTab = (tab: StudioTab) => {
    setActiveTab(tab);
    // Keep the URL shareable: deep links like /app/?tab=dialogue restore the tab.
    const params = new URLSearchParams(window.location.search);
    params.set('tab', tab);
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}${window.location.hash}`);
  };

  /** WAI-APG tabs: Arrow keys move between modules, Home/End jump to the ends. */
  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    switchTab(TABS[next].id);
    tabButtonRefs.current[next]?.focus();
  };

  return (
    <div className="nx-app">
      <a href="#main" className="nx-skip-link">
        Skip to studio workspace
      </a>
      <header className="nx-header px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-[var(--nx-accent)] px-2.5 py-1 text-xs font-black tracking-wider text-white">
            NEXASPEECH STUDIO
          </span>
          <span className="text-xs text-[var(--nx-muted)]">
            {isTauriDesktopRuntime() ? 'Tauri v2 Native Desktop (ort + FFmpeg 4K)' : 'Web / PWA Studio (/app)'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <ThemeToggle mode={themeMode} onCycle={cycleTheme} />
          {sessionLoading ? (
            <span role="status" className="text-xs text-[var(--nx-muted)]">
              Loading your session…
            </span>
          ) : user ? (
          <div className="flex items-center gap-3 text-xs">
            <span data-testid="studio-user-badge" className="text-[var(--nx-accent-text)] font-semibold">
              {user.email} ({user.plan.toUpperCase()})
            </span>
            {usageAvailable !== null && (
              <span
                title="Units are the single metered currency — renders, speech and translation all spend units."
                className="rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-success-text)]"
              >
                Quota: {usageAvailable.toLocaleString()} units
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setStoredToken('');
                setUser(null);
                setUsageAvailable(null);
              }}
              className="rounded border border-[var(--nx-border-strong)] px-2.5 py-1 text-[var(--nx-text-2)] hover:bg-[var(--nx-hover)] cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        ) : null}
        </div>
      </header>

      <OfflineBanner />

      {sessionState === 'error' && (
        <div className="px-5 pt-3">
          <ErrorAlert message={`Studio session could not load: ${sessionError}`} onRetry={() => void loadSessionAndCatalog()} />
        </div>
      )}

      {sessionState === 'ready' && !user && (
        <main id="main" tabIndex={-1} className="nx-main max-w-md mx-auto p-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleQuickAuth(authMode);
            }}
            className="rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs"
          >
            <h1 className="text-base font-black text-[var(--nx-text)]">
              {authMode === 'login' ? 'Sign in to NexaSpeech Studio' : 'Create your NexaSpeech Studio account'}
            </h1>
            <p className="text-[var(--nx-muted)]">
              {authMode === 'login'
                ? 'Your drafts and render jobs are saved in this browser and restored when you sign back in.'
                : 'New accounts start with 250,000 starter units. Your name is shown as-is — it is never derived from your email.'}
            </p>
            {authMode === 'register' && (
              <label className="block space-y-1">
                <span className="text-[var(--nx-muted)]">Your name</span>
                <input
                  data-testid="studio-auth-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="text-[var(--nx-muted)]">Email address</span>
              <input
                data-testid="studio-auth-email"
                type="email"
                autoComplete="email"
                placeholder="email@domain.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[var(--nx-muted)]">Password (8 or more characters)</span>
              <input
                data-testid="studio-auth-password"
                type="password"
                autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                placeholder="Password (8+ chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
              />
            </label>
            {authErr && (
              <p role="alert" className="text-[var(--nx-danger-text)]">
                {authErr}
              </p>
            )}
            <button
              type="submit"
              data-testid={authMode === 'login' ? 'studio-btn-login' : 'studio-btn-register'}
              disabled={authBusy}
              className="w-full rounded-lg bg-sky-600 hover:bg-sky-500 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
            >
              {authBusy ? 'Please wait…' : authMode === 'login' ? 'Sign In' : 'Create Account'}
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode((m) => (m === 'login' ? 'register' : 'login'));
                setAuthErr('');
              }}
              className="w-full text-center text-[var(--nx-accent-text)] underline cursor-pointer"
            >
              {authMode === 'login' ? 'Need an account? Create one' : 'Already have an account? Sign in'}
            </button>
          </form>
        </main>
      )}

      {user && (
        <>
          <nav aria-label="Studio Modules" role="tablist" className="nx-nav px-5 py-2 flex flex-wrap gap-2 text-xs">
            {TABS.map((tab, idx) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls="main"
                data-testid={`tab-${tab.id}`}
                ref={(el) => {
                  tabButtonRefs.current[idx] = el;
                }}
                onClick={() => switchTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className="nx-tab"
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {/* All panels stay mounted; inactive ones are hidden. Tab switches
              must never destroy scenes, TTS text, dialogue turns, agent
              graphs, or the active render job (UX-01). */}
          <main id="main" role="tabpanel" aria-label="Studio workspace" tabIndex={-1} className="nx-main max-w-7xl p-5">
            <div hidden={activeTab !== 'studio_v4'}>
              <StudioV4Editor avatars={avatars} quotaAvailable={usageAvailable} />
            </div>
            <div hidden={activeTab !== 'digital_twins'}>
              <DigitalTwinStudio avatars={avatars} onTwinCreated={loadSessionAndCatalog} />
            </div>
            <div hidden={activeTab !== 'translate_agent'}>
              <VideoTranslateAndAgentPanel />
            </div>
            <div hidden={activeTab !== 'live_avatar'}>
              <LiveAvatarRoom />
            </div>
            <div hidden={activeTab !== 'expressive_tts'}>
              <ExpressiveTtsAndVoiceLabPanel />
            </div>
            <div hidden={activeTab !== 'dialogue'}>
              <DialogueEditor />
            </div>
            <div hidden={activeTab !== 'voice_lab'}>
              <VoiceLab />
            </div>
            <div hidden={activeTab !== 'audiobook'}>
              <LongFormAudiobookStudio />
            </div>
            <div hidden={activeTab !== 'scribe_music'}>
              <div className="space-y-5">
                <ScribeWorkspace />
                <MusicAndSfxStudio />
              </div>
            </div>
            <div hidden={activeTab !== 'flows_agents'}>
              <div className="space-y-5">
                <NodeFlowsCanvas />
                <AgentGraphBuilder />
              </div>
            </div>
            <div hidden={activeTab !== 'agents_scribe_music'}>
              <AgentsFlowsScribeAndAudioPanel />
            </div>
            <div hidden={activeTab !== 'device_ai_vault'}>
              <DeviceAiAndVaultPanel />
            </div>
          </main>
        </>
      )}
    </div>
  );
}
