import React, { useCallback, useEffect, useState } from 'react';
import { StudioV4Editor, type AvatarItem } from './features/avatar-studio/StudioV4Editor';
import { DigitalTwinStudio, VideoTranslateAndAgentPanel } from './features/avatar-studio/HeyGenSuitePanels';
import {
  ExpressiveTtsAndVoiceLabPanel,
  AgentsFlowsScribeAndAudioPanel,
} from './features/voice-lab/ElevenLabsSuitePanels';
import { DeviceAiAndVaultPanel } from './features/device-ai/DeviceAiAndVaultPanel';
import { getStoredToken, setStoredToken, studioApi } from './lib/api';
import { isTauriDesktopRuntime } from './features/device-ai/deviceAiRuntime';

type StudioTab =
  | 'studio_v4'
  | 'digital_twins'
  | 'translate_agent'
  | 'expressive_tts'
  | 'agents_scribe_music'
  | 'device_ai_vault';

export function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('studio_v4');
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
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-black tracking-wider text-white">
            NEXASPEECH STUDIO
          </span>
          <span className="text-xs text-slate-400">
            {isTauriDesktopRuntime() ? 'Tauri v2 Native Desktop (ort + FFmpeg 4K)' : 'Web / PWA Studio (/app)'}
          </span>
        </div>

        {user ? (
          <div className="flex items-center gap-3 text-xs">
            <span data-testid="studio-user-badge" className="text-sky-300 font-semibold">
              {user.email} ({user.plan.toUpperCase()})
            </span>
            {usageAvailable !== null && (
              <span className="rounded bg-slate-800 px-2 py-0.5 text-emerald-400">
                Quota: {usageAvailable.toLocaleString()} units
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setStoredToken('');
                setUser(null);
              }}
              className="rounded border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              data-testid="studio-auth-email"
              placeholder="email@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
            />
            <input
              data-testid="studio-auth-password"
              type="password"
              placeholder="Password (8+ chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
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
            {authErr && <span className="text-rose-400">{authErr}</span>}
          </div>
        )}
      </header>

      {/* Priority-Ordered Workspace Navigation */}
      <nav aria-label="Studio Modules" className="border-b border-slate-800 bg-slate-900/50 px-5 py-2 flex flex-wrap gap-2 text-xs">
        {[
          { id: 'studio_v4', label: 'P1 · 4K Avatar Studio v4' },
          { id: 'digital_twins', label: 'P1 · Digital Twins & Consent' },
          { id: 'translate_agent', label: 'P1 · Video Translate & Agent' },
          { id: 'expressive_tts', label: 'P2 · Expressive TTS & Voice Lab' },
          { id: 'agents_scribe_music', label: 'P2 · Graph Agents, Scribe & ACX' },
          { id: 'device_ai_vault', label: 'P3 · On-Device AI & Privacy Vault' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id as StudioTab)}
            className={`rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              activeTab === tab.id
                ? 'bg-sky-600 text-white'
                : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <main className="mx-auto max-w-7xl p-5">
        {activeTab === 'studio_v4' && <StudioV4Editor avatars={avatars} />}
        {activeTab === 'digital_twins' && <DigitalTwinStudio avatars={avatars} onTwinCreated={loadSessionAndCatalog} />}
        {activeTab === 'translate_agent' && <VideoTranslateAndAgentPanel />}
        {activeTab === 'expressive_tts' && <ExpressiveTtsAndVoiceLabPanel />}
        {activeTab === 'agents_scribe_music' && <AgentsFlowsScribeAndAudioPanel />}
        {activeTab === 'device_ai_vault' && <DeviceAiAndVaultPanel />}
      </main>
    </div>
  );
}
