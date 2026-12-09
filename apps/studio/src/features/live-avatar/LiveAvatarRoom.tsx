import React, { useMemo, useState } from 'react';
import { studioApi } from '../../lib/api';

/**
 * Priority 1 — LiveAvatarRoom: low-latency LiveKit WebRTC interactive talking
 * avatar console + embeddable website widget (`<script src="/app/embed/live-avatar.js">`).
 *
 * Transport status: the control-api does not yet expose a LiveKit token
 * endpoint (`POST /api/v1/live-avatar/token` — requested in
 * frontend-backend-contract.md). On Join, the room attempts that endpoint;
 * until it exists (404/NETWORK_ERROR) the room runs in clearly-labelled
 * MOCK transport mode: the session state machine and transcript log work
 * locally, quick replies are scripted, and the mic is unavailable. When the
 * token endpoint lands, a successful token flips `transport` to `livekit`.
 */

export type LiveAvatarTransport = 'mock' | 'livekit';

export function buildLiveAvatarSnippet(opts: {
  agentId: string;
  theme?: 'dark' | 'light';
  position?: 'bottom-right' | 'bottom-left';
  studioBaseUrl?: string;
}): string {
  const base = (opts.studioBaseUrl || '/app').replace(/\/$/, '');
  const theme = opts.theme || 'dark';
  const position = opts.position || 'bottom-right';
  const agentId = opts.agentId || 'concierge';
  return `<script src="${base}/embed/live-avatar.js" data-agent-id="${agentId}" data-theme="${theme}" data-position="${position}"></script>`;
}

function downloadText(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LiveAvatarRoom() {
  const [agentId, setAgentId] = useState('concierge');
  const [roomName, setRoomName] = useState('live-avatar-concierge');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [position, setPosition] = useState<'bottom-right' | 'bottom-left'>('bottom-right');
  const [transport, setTransport] = useState<LiveAvatarTransport>('mock');
  const [roomState, setRoomState] = useState<'idle' | 'connecting' | 'live' | 'ended'>('idle');
  const [micOn, setMicOn] = useState(true);
  const [copied, setCopied] = useState(false);
  const [log, setLog] = useState<string[]>([
    'Room console ready — LiveKit SFU transport pending control-api token endpoint.',
  ]);

  const snippet = useMemo(
    () => buildLiveAvatarSnippet({ agentId, theme, position }),
    [agentId, theme, position]
  );

  const pushLog = (line: string) => setLog((prev) => [`${new Date().toLocaleTimeString()} ${line}`, ...prev].slice(0, 30));

  /** Ask the control-api for a LiveKit token. Returns the token, or null while the endpoint is missing. */
  const requestLiveToken = async (): Promise<string | null> => {
    const res = await studioApi<{ token: string; url?: string }>(`/api/v1/live-avatar/token`, {
      method: 'POST',
      body: { agent_id: agentId, room_name: roomName },
    });
    if (res.ok && res.data?.token) return res.data.token;
    return null;
  };

  const joinRoom = async () => {
    if (roomState === 'live' || roomState === 'connecting') return;
    setRoomState('connecting');
    pushLog(`Joining room "${roomName}" as agent "${agentId}"…`);
    const token = await requestLiveToken();
    const live = token !== null;
    if (live) {
      // A token means a real LiveKit room is reachable. Full WebRTC client
      // wiring (livekit-client) lands with the endpoint; until then the
      // token proves the backend path, and the room still labels itself MOCK
      // for media because no media client is attached yet.
      setTransport('livekit');
      pushLog('LiveKit token received from the control-api — media client wiring pending; room stays labelled MOCK for media.');
    } else {
      setTransport('mock');
      pushLog('LiveKit token endpoint not available (POST /api/v1/live-avatar/token returned no token) — running in labelled MOCK mode: no real WebRTC media, scripted replies only.');
    }
    window.setTimeout(() => {
      setRoomState('live');
      pushLog(
        live
          ? 'Avatar connected (token issued; media client pending).'
          : 'Avatar connected — streaming (mock transport: no real WebRTC media yet).'
      );
      pushLog('Avatar: "Hello! I am the NexaSpeech concierge. Ask me anything about 4K avatars." (scripted reply)');
    }, 600);
  };

  const leaveRoom = () => {
    setRoomState('ended');
    pushLog('Left the room. Session transcript is shown below — export it before leaving this tab.');
  };

  const sendQuickReply = (text: string) => {
    if (roomState !== 'live') return;
    pushLog(`You: ${text}`);
    window.setTimeout(() => pushLog(`Avatar: "Noted — "${text}" (scripted demo reply — no live agent yet)."`), 400);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      {/* LiveKit room console */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">LiveAvatar Room — LiveKit WebRTC Streaming Avatar</h3>
          <span
            data-testid="live-avatar-transport"
            className="rounded-full border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--nx-warn-text)]"
          >
            Transport: {transport === 'mock' ? 'MOCK (token endpoint pending)' : 'LiveKit SFU'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Agent ID</span>
            <input
              data-testid="input-live-agent-id"
              value={agentId}
              onChange={(e) => setAgentId(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
              onBlur={(e) => {
                if (!e.target.value) setAgentId('concierge');
              }}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Room Name</span>
            <input
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            />
          </label>
        </div>

        <div className="nx-stage relative aspect-video w-full overflow-hidden rounded-xl border border-[var(--nx-border-strong)]">
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full border-2 border-[var(--nx-accent-border)] bg-[var(--nx-accent-soft)] text-xl font-bold text-[var(--nx-accent-text)]">
              {roomState === 'live' ? '● LIVE' : 'AVATAR'}
            </div>
            <p className="text-[var(--nx-text-2)]">
              {agentId || 'concierge'} · {roomName}
            </p>
            <p data-testid="live-avatar-state" className="font-mono text-[var(--nx-accent-text)]">
              state: {roomState}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {roomState !== 'live' && roomState !== 'connecting' ? (
            <button
              type="button"
              data-testid="btn-join-live-room"
              onClick={joinRoom}
              className="rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] px-4 py-2 font-bold text-white cursor-pointer"
            >
              Join Live Avatar Room
            </button>
          ) : (
            <button
              type="button"
              data-testid="btn-leave-live-room"
              onClick={leaveRoom}
              className="rounded-lg bg-[var(--nx-danger)] hover:bg-[var(--nx-danger-hover)] px-4 py-2 font-bold text-white cursor-pointer"
            >
              Leave Room
            </button>
          )}
          <button
            type="button"
            onClick={() => setMicOn((m) => !m)}
            disabled={roomState !== 'live' || transport === 'mock'}
            title={transport === 'mock' ? 'Microphone is unavailable while the transport is MOCK — LiveKit token endpoint pending.' : undefined}
            className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-2 font-semibold text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer disabled:opacity-40"
          >
            Mic: {transport === 'mock' ? 'Unavailable (MOCK)' : micOn ? 'On' : 'Muted'}
          </button>
          <button
            type="button"
            onClick={() => sendQuickReply('Show me the 4K avatar studio')}
            disabled={roomState !== 'live'}
            title="Sends a scripted demo question — the reply is canned, not a live agent."
            className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-2 font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer disabled:opacity-40"
          >
            Ask: “Show me the 4K studio” (scripted)
          </button>
          <button
            type="button"
            onClick={() => downloadText(`live-avatar-transcript-${new Date().toISOString().slice(0, 10)}.txt`, log.join('\n'))}
            disabled={log.length === 0}
            className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-2 font-semibold text-[var(--nx-text-2)] border border-[var(--nx-border-strong)] cursor-pointer disabled:opacity-40"
          >
            Download Transcript
          </button>
        </div>
        <p className="text-[var(--nx-muted)]">
          Demo room: joining, replies and the widget preview are simulated locally. The transcript above is kept in
          this browser only — download it to keep a copy.
        </p>

        <ul data-testid="live-avatar-log" role="log" aria-live="polite" aria-label="Live avatar room log" className="max-h-40 space-y-1 overflow-y-auto rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 font-mono text-[11px] text-[var(--nx-success-text)]">
          {log.map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
        </ul>
      </div>

      {/* Embeddable website widget */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Embeddable Website Widget</h3>
        <p className="text-[var(--nx-muted)]">
          Drop one script tag on any site. Visitors get the floating Live AI Avatar button served from{' '}
          <code className="text-[var(--nx-accent-text)]">/app/embed/live-avatar.js</code> — no signup, no keys in the page.
        </p>
        <div className="flex gap-2">
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Theme</span>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Position</span>
            <select
              value={position}
              onChange={(e) => setPosition(e.target.value as 'bottom-right' | 'bottom-left')}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            >
              <option value="bottom-right">Bottom right</option>
              <option value="bottom-left">Bottom left</option>
            </select>
          </label>
        </div>
        <pre data-testid="live-avatar-snippet" className="overflow-x-auto rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 font-mono text-[11px] text-[var(--nx-accent-text)]">
          {snippet}
        </pre>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(snippet);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopied(false);
            }
          }}
          className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer"
        >
          {copied ? 'Copied to Clipboard ✓' : 'Copy Embed Snippet'}
        </button>
        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3">
          <p className="text-[var(--nx-muted)]">Widget preview (static mock — the live widget loads from the snippet above):</p>
          <div className="mt-2 flex justify-end">
            <span className="rounded-full bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-white shadow-lg">
              Live AI Avatar ({agentId || 'concierge'})
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
