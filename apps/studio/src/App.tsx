import React, { useCallback, useEffect, useState } from 'react';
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

export function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('studio_v4');
  const { mode: themeMode, cycle: cycleTheme } = useTheme();
  const [user, setUser] = useState<{ id: number; email: string; name: string; plan: string } | null>(null);
  const [usageAvailable, setUsageAvailable] = useState<number | null>(null);
  const [avatars, setAvatars] = useState<AvatarItem[]>([]);

  // Quick embedded Studio login/register so /app works standalone OR via Website handoff
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authErr, setAuthErr] = useState('');

  const loadSessionAndCatalog = useCallback(async () => {
    // Support token handoff via `?token=` URL parameter from Website or Tauri deep-link
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      setStoredToken(urlToken);
    }

    const me = await studioApi<{
      authenticated: boolean;
      user: { id: number; email: string; name: string; plan: string } | null;
      usage?: { available: number };
    }>('/api/auth/me');
    if (me.ok && me.data?.authenticated && me.data.user) {
      setUser(me.data.user);
      setUsageAvailable(me.data.usage?.available ?? null);
    }
    const av = await studioApi<{ avatars: AvatarItem[] }>('/api/v1/avatars');
    if (av.ok && av.data?.avatars) {
      setAvatars(av.data.avatars);
    }
  }, []);

  useEffect(() => {
    void loadSessionAndCatalog();
  }, [loadSessionAndCatalog]);

  const handleQuickAuth = async (mode: 'login' | 'register') => {
    setAuthErr('');
    const res = await studioApi<{
      token: string;
      user: { id: number; email: string; name: string; plan: string };
      usage?: { available: number };
    }>(`/api/auth/${mode}`, {
      method: 'POST',
      body: { email, password, name: email.split('@')[0] || 'Creator' },
    });
    if (res.ok && res.data) {
      setStoredToken(res.data.token);
      setUser(res.data.user);
      setUsageAvailable(res.data.usage?.available ?? null);
      void loadSessionAndCatalog();
    } else {
      setAuthErr(res.error?.message || 'Authentication failed');
    }
  };

  return (
    <div className="nx-app">
      <a href="#main" className="nx-skip-link">
        Skip to studio workspace
      </a>
      <header className="nx-header px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-black tracking-wider text-white">
            NEXASPEECH STUDIO
          </span>
          <span className="text-xs text-[var(--nx-muted)]">
            {isTauriDesktopRuntime() ? 'Tauri v2 Native Desktop (ort + FFmpeg 4K)' : 'Web / PWA Studio (/app)'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <ThemeToggle mode={themeMode} onCycle={cycleTheme} />
          {user ? (
          <div className="flex items-center gap-3 text-xs">
            <span data-testid="studio-user-badge" className="text-[var(--nx-accent-text)] font-semibold">
              {user.email} ({user.plan.toUpperCase()})
            </span>
            {usageAvailable !== null && (
              <span className="rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-success-text)]">
                Quota: {usageAvailable.toLocaleString()} units
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setStoredToken('');
                setUser(null);
              }}
              className="rounded border border-[var(--nx-border-strong)] px-2.5 py-1 text-[var(--nx-text-2)] hover:bg-[var(--nx-hover)] cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              data-testid="studio-auth-email"
              type="email"
              autoComplete="email"
              aria-label="Email address"
              placeholder="email@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1 text-[var(--nx-text)]"
            />
            <input
              data-testid="studio-auth-password"
              type="password"
              autoComplete="current-password"
              aria-label="Password (8 or more characters)"
              placeholder="Password (8+ chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1 text-[var(--nx-text)]"
            />
            <button
              type="button"
              data-testid="studio-btn-login"
              onClick={() => handleQuickAuth('login')}
              className="rounded bg-sky-600 px-3 py-1 font-bold text-white cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              data-testid="studio-btn-register"
              onClick={() => handleQuickAuth('register')}
              className="rounded bg-emerald-600 px-3 py-1 font-bold text-white cursor-pointer"
            >
              Quick Register
            </button>
            {authErr && (
              <span role="alert" className="text-[var(--nx-danger-text)]">
                {authErr}
              </span>
            )}
          </div>
        )}
        </div>
      </header>

      {/* Priority-Ordered Workspace Navigation */}
      <nav
        aria-label="Studio Modules"
        role="tablist"
        className="nx-nav px-5 py-2 flex flex-wrap gap-2 text-xs"
      >
        {[
          { id: 'studio_v4', label: 'P1 · 4K Avatar Studio v4' },
          { id: 'digital_twins', label: 'P1 · Digital Twins & Consent' },
          { id: 'translate_agent', label: 'P1 · Video Translate & Agent' },
          { id: 'live_avatar', label: 'P1 · LiveAvatar Room & Widget' },
          { id: 'expressive_tts', label: 'P2 · Expressive TTS & Voice Lab' },
          { id: 'dialogue', label: 'P2 · Multi-Voice Dialogue' },
          { id: 'voice_lab', label: 'P2 · Voice Lab: Clone / Design / STS' },
          { id: 'audiobook', label: 'P2 · Long-Form Audiobook ACX' },
          { id: 'scribe_music', label: 'P2 · Scribe STT & Music/SFX' },
          { id: 'flows_agents', label: 'P2 · Node Flows & Agent Graph' },
          { id: 'device_ai_vault', label: 'P3 · On-Device AI & Privacy Vault' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls="main"
            data-testid={`tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id as StudioTab)}
            className="nx-tab"
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <main id="main" role="tabpanel" aria-label="Studio workspace" tabIndex={-1} className="nx-main max-w-7xl p-5">
        {activeTab === 'studio_v4' && <StudioV4Editor avatars={avatars} />}
        {activeTab === 'digital_twins' && <DigitalTwinStudio avatars={avatars} onTwinCreated={loadSessionAndCatalog} />}
        {activeTab === 'translate_agent' && <VideoTranslateAndAgentPanel />}
        {activeTab === 'live_avatar' && <LiveAvatarRoom />}
        {activeTab === 'expressive_tts' && <ExpressiveTtsAndVoiceLabPanel />}
        {activeTab === 'dialogue' && <DialogueEditor />}
        {activeTab === 'voice_lab' && <VoiceLab />}
        {activeTab === 'audiobook' && <LongFormAudiobookStudio />}
        {activeTab === 'scribe_music' && (
          <div className="space-y-5">
            <ScribeWorkspace />
            <MusicAndSfxStudio />
          </div>
        )}
        {activeTab === 'flows_agents' && (
          <div className="space-y-5">
            <NodeFlowsCanvas />
            <AgentGraphBuilder />
          </div>
        )}
        {activeTab === 'agents_scribe_music' && <AgentsFlowsScribeAndAudioPanel />}
        {activeTab === 'device_ai_vault' && <DeviceAiAndVaultPanel />}
      </main>
    </div>
  );
}
