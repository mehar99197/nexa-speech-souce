import React, { useMemo, useState } from 'react';

/**
 * Priority 1 — LiveAvatarRoom: low-latency LiveKit WebRTC interactive talking
 * avatar console + embeddable website widget (`<script src="/app/embed/live-avatar.js">`).
 *
 * Transport status: the control-api does not yet expose a LiveKit token
 * endpoint (`POST /api/v1/live-avatar/token` — see NOTES-FOR-OTHER-OWNERS.md),
 * so the room runs in clearly-labelled MOCK transport mode: the full room UI,
 * session state machine and transcript log work locally, and the embed snippet
 * below is the real, shippable widget. When the token endpoint lands, wire
 * `joinRoom` to it and flip `transport` to `livekit`.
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
  return `<script src="${base}/embed/live-avatar.js" data-agent-id="${opts.agentId}" data-theme="${theme}" data-position="${position}"></script>`;
}

export function LiveAvatarRoom() {
  const [agentId, setAgentId] = useState('concierge');
  const [roomName, setRoomName] = useState('live-avatar-concierge');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [position, setPosition] = useState<'bottom-right' | 'bottom-left'>('bottom-right');
  const [transport] = useState<LiveAvatarTransport>('mock');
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

  const joinRoom = () => {
    if (roomState === 'live' || roomState === 'connecting') return;
    setRoomState('connecting');
    pushLog(`Joining room "${roomName}" as agent "${agentId}" (${transport} transport)…`);
    window.setTimeout(() => {
      setRoomState('live');
      pushLog('Avatar connected — streaming (mock transport: no real WebRTC media yet).');
      pushLog('Avatar: "Hello! I am the NexaSpeech concierge. Ask me anything about 4K avatars."');
    }, 600);
  };

  const leaveRoom = () => {
    setRoomState('ended');
    pushLog('Left the room. Session transcript kept locally.');
  };

  const sendQuickReply = (text: string) => {
    if (roomState !== 'live') return;
    pushLog(`You: ${text}`);
    window.setTimeout(() => pushLog(`Avatar: "Noted — "${text}" (mock reply)."`), 400);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      {/* LiveKit room console */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">LiveAvatar Room — LiveKit WebRTC Streaming Avatar</h3>
          <span
            data-testid="live-avatar-transport"
            className="rounded-full border border-amber-500/50 bg-amber-950/50 px-2.5 py-0.5 text-[11px] font-bold text-amber-300"
          >
            Transport: {transport === 'mock' ? 'MOCK (token endpoint pending)' : 'LiveKit SFU'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-slate-400">Agent ID</span>
            <input
              data-testid="input-live-agent-id"
              value={agentId}
              onChange={(e) => setAgentId(e.target.value.replace(/[^a-zA-Z0-9_-]/g, '') || 'concierge')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Room Name</span>
            <input
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
          </label>
        </div>

        <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-700 bg-gradient-to-br from-slate-950 via-slate-900 to-sky-950">
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full border-2 border-sky-400/60 bg-sky-500/10 text-xl font-bold text-sky-300">
              {roomState === 'live' ? '● LIVE' : 'AVATAR'}
            </div>
            <p className="text-slate-300">
              {agentId} · {roomName}
            </p>
            <p data-testid="live-avatar-state" className="font-mono text-sky-400">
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
              className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2 font-bold text-white cursor-pointer"
            >
              Join Live Avatar Room
            </button>
          ) : (
            <button
              type="button"
              data-testid="btn-leave-live-room"
              onClick={leaveRoom}
              className="rounded-lg bg-rose-600 hover:bg-rose-500 px-4 py-2 font-bold text-white cursor-pointer"
            >
              Leave Room
            </button>
          )}
          <button
            type="button"
            onClick={() => setMicOn((m) => !m)}
            disabled={roomState !== 'live'}
            className="rounded-lg bg-slate-800 px-3 py-2 font-semibold text-white border border-slate-600 cursor-pointer disabled:opacity-40"
          >
            Mic: {micOn ? 'On' : 'Muted'}
          </button>
          <button
            type="button"
            onClick={() => sendQuickReply('Show me the 4K avatar studio')}
            disabled={roomState !== 'live'}
            className="rounded-lg bg-slate-800 px-3 py-2 font-semibold text-sky-300 border border-slate-600 cursor-pointer disabled:opacity-40"
          >
            Ask: “Show me the 4K studio”
          </button>
        </div>

        <ul data-testid="live-avatar-log" className="max-h-40 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
          {log.map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
        </ul>
      </div>

      {/* Embeddable website widget */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Embeddable Website Widget</h3>
        <p className="text-slate-400">
          Drop one script tag on any site. Visitors get the floating Live AI Avatar button served from{' '}
          <code className="text-sky-300">/app/embed/live-avatar.js</code> — no signup, no keys in the page.
        </p>
        <div className="flex gap-2">
          <label className="space-y-1">
            <span className="text-slate-400">Theme</span>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white"
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Position</span>
            <select
              value={position}
              onChange={(e) => setPosition(e.target.value as 'bottom-right' | 'bottom-left')}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white"
            >
              <option value="bottom-right">Bottom right</option>
              <option value="bottom-left">Bottom left</option>
            </select>
          </label>
        </div>
        <pre data-testid="live-avatar-snippet" className="overflow-x-auto rounded border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-sky-300">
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
          className="rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          {copied ? 'Copied to Clipboard ✓' : 'Copy Embed Snippet'}
        </button>
        <div className="rounded border border-slate-800 bg-slate-950 p-3">
          <p className="text-slate-400">Widget preview (same script the snippet loads):</p>
          <div className="mt-2 flex justify-end">
            <span className="rounded-full bg-sky-600 px-3 py-1.5 font-bold text-white shadow-lg">
              Live AI Avatar ({agentId})
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
