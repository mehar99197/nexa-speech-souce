import React, { useMemo, useState } from 'react';
import {
  BUILTIN_MODEL_PARAM_SCHEMAS,
  INLINE_ACTING_TAGS,
  inferVoiceSettingsFamily,
  splitTextForProsodyStitching,
  AGENT_DEPLOY_CHANNELS,
} from '@nexaspeech/shared-contract';
import { studioApi } from '../../lib/api';
import { detectLanguageInstant } from '../device-ai/deviceAiRuntime';
import { saveClipToVault } from '../privacy-vault/PrivacyVault';
import { EmptyState } from '../../components/StateViews';

export function ExpressiveTtsAndVoiceLabPanel() {
  const [modelId, setModelId] = useState('nexa_expressive_v4');
  const [voiceId, setVoiceId] = useState('voice_aria_v4');
  const [text, setText] = useState('[excited] Welcome to NexaSpeech! [whispers] Notice how sliders morph dynamically per model schema.');
  const [filterPreset, setFilterPreset] = useState<'none' | 'telephone' | 'radio' | 'podcast_warm' | 'megaphone'>('podcast_warm');
  const [signC2pa, setSignC2pa] = useState(true);

  const schemaDescriptor = useMemo(() => {
    const family = inferVoiceSettingsFamily(modelId);
    return BUILTIN_MODEL_PARAM_SCHEMAS[family];
  }, [modelId]);

  const [fieldValues, setFieldValues] = useState<Record<string, number | boolean | string>>({
    stability: 0.5,
    prosody_prompt: 'Warm keynote presence',
  });

  const handleModelSwitch = (nextModelId: string) => {
    setModelId(nextModelId);
    const nextDesc = BUILTIN_MODEL_PARAM_SCHEMAS[inferVoiceSettingsFamily(nextModelId)];
    const defaults: Record<string, number | boolean | string> = {};
    for (const f of nextDesc.fields) {
      defaults[f.key] = f.defaultValue;
    }
    setFieldValues(defaults);
  };

  const [audioDataUrl, setAudioDataUrl] = useState('');
  const [synthMeta, setSynthMeta] = useState('');
  const [synthFailed, setSynthFailed] = useState(false);

  // Voice Cloning & Remixing state
  const [cloneName, setCloneName] = useState('');
  const [remixPrompt, setRemixPrompt] = useState('Deeper cinematic trailer resonance');
  const [clonedVoices, setClonedVoices] = useState<Array<{ id: string; label: string }>>([]);

  const detectedLang = useMemo(() => detectLanguageInstant(text), [text]);
  const stitchedPreviewChunks = useMemo(() => splitTextForProsodyStitching(text, 2800), [text]);

  const handleSynthesize = async () => {
    const activeSettings: Record<string, unknown> = {};
    for (const f of schemaDescriptor.fields) {
      const val = fieldValues[f.key] ?? f.defaultValue;
      if (val !== '') activeSettings[f.key] = val;
    }

    const res = await studioApi<{
      requestId: string;
      audioBase64: string;
      mimeType: string;
      providerUsed: string;
      stitchedChunks: number;
      c2paManifest?: { asset_sha256: string };
    }>('/api/v1/tts/synthesize', {
      method: 'POST',
      body: {
        voice_id: voiceId,
        model_id: modelId,
        text,
        voice_settings: activeSettings,
        audio_effects: { filter_preset: filterPreset, environment: 'studio', background_noise: 'none', noise_level: 0 },
        sign_with_c2pa: signC2pa,
      },
    });

    if (res.ok && res.data) {
      setSynthFailed(false);
      const url = `data:${res.data.mimeType};base64,${res.data.audioBase64}`;
      setAudioDataUrl(url);
      setSynthMeta(
        `Provider: ${res.data.providerUsed} · Stitched chunks: ${res.data.stitchedChunks}` +
          (res.data.c2paManifest ? ` · C2PA SHA-256: ${res.data.c2paManifest.asset_sha256.slice(0, 14)}…` : '')
      );
      await saveClipToVault({
        id: res.data.requestId,
        title: text.slice(0, 48),
        voiceId,
        modelId,
        audioBase64: res.data.audioBase64,
        mimeType: res.data.mimeType,
        createdAt: new Date().toISOString(),
      });
    } else {
      setSynthFailed(true);
      setAudioDataUrl('');
      setSynthMeta(res.error?.message || 'Synthesis failed — no audio was produced and nothing was charged.');
    }
  };

  const handleInstantClone = async () => {
    if (!cloneName.trim()) return;
    const res = await studioApi<{ voice_id: string; name: string }>('/api/v1/voices/clone', {
      method: 'POST',
      body: { name: cloneName, language_code: detectedLang.code },
    });
    if (res.ok && res.data) {
      setClonedVoices((prev) => [...prev, { id: res.data!.voice_id, label: `${res.data!.name} (Cloned)` }]);
      setVoiceId(res.data.voice_id);
      setCloneName('');
    }
  };

  const handleRemixVoice = async () => {
    const res = await studioApi<{ voice_id: string; remixing_session_id: string }>(`/api/v1/voices/${voiceId}/remix`, {
      method: 'POST',
      body: { prompt: remixPrompt },
    });
    if (res.ok && res.data) {
      setClonedVoices((prev) => [...prev, { id: res.data!.voice_id, label: `Remix (${res.data!.remixing_session_id})` }]);
      setVoiceId(res.data.voice_id);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
      <div className="lg:col-span-7 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Schema-Driven Expressive TTS &amp; Prosody Stitching</h3>
          <span className="rounded-full bg-[var(--nx-accent-soft)] border border-[var(--nx-accent-border)] px-2.5 py-0.5 text-[11px] text-[var(--nx-accent-text)]">
            Lang ID: {detectedLang.label} ({detectedLang.code}) · Chunks: {stitchedPreviewChunks.length}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Polymorphic Model Family</span>
            <select
              data-testid="select-tts-model"
              value={modelId}
              onChange={(e) => handleModelSwitch(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              <option value="nexa_expressive_v4">Nexa Expressive v4 (Inline Tags + Prosody Prompt)</option>
              <option value="eleven_multilingual_v2">Multilingual v2 (5-Slider Classic)</option>
              <option value="eleven_flash_v2_5">Flash v2.5 (3-Slider Ultra-Low-Latency)</option>
              <option value="fish_speech_1_5_oss">Fish-Speech 1.5 OSS Zero-Shot</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[var(--nx-muted)]">Voice Identity</span>
            <select
              value={voiceId}
              onChange={(e) => setVoiceId(e.target.value)}
              className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            >
              <option value="voice_aria_v4">Aria — Keynote Expressive</option>
              <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
              <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
              <option value="voice_kenji_oss">Kenji — Fish-Speech 1.5 OSS</option>
              {clonedVoices.map((cv) => (
                <option key={cv.id} value={cv.id}>
                  {cv.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Inline Acting Tags Palette */}
        <div className="flex flex-wrap gap-1.5">
          {INLINE_ACTING_TAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setText((prev) => `${prev} ${tag}`.trim())}
              className="rounded bg-[var(--nx-panel-2)] hover:bg-[var(--nx-hover)] px-2 py-0.5 text-[11px] font-mono text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer"
            >
              {tag}
            </button>
          ))}
        </div>

        <label className="nx-field-label" htmlFor="input-tts-text">
          Script — inline acting tags like [excited], [whispers] and [laughs] change delivery ({text.length.toLocaleString()} / 100,000 chars)
        </label>
        <textarea
          id="input-tts-text"
          data-testid="input-tts-text"
          aria-label="TTS script with inline acting tags"
          rows={4}
          maxLength={100000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-3 text-[var(--nx-text)]"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <select
              aria-label="DSP Audio Filter"
              value={filterPreset}
              onChange={(e) => setFilterPreset(e.target.value as typeof filterPreset)}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            >
              <option value="none">DSP: Clean Studio</option>
              <option value="podcast_warm">DSP: Podcast Warm</option>
              <option value="radio">DSP: Broadcast Radio</option>
              <option value="telephone">DSP: Telephone</option>
            </select>
            <label className="flex items-center gap-1.5 text-[var(--nx-text-2)]" title="C2PA signs the audio with a tamper-evident provenance record.">
              <input type="checkbox" checked={signC2pa} onChange={(e) => setSignC2pa(e.target.checked)} />
              Sign C2PA Provenance
            </label>
          </div>
          <button
            type="button"
            data-testid="btn-synthesize-tts"
            onClick={handleSynthesize}
            className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer"
          >
            Synthesize Speech
          </button>
        </div>

        {synthMeta && (
          <p
            data-testid="tts-synth-meta"
            role={synthFailed ? 'alert' : 'status'}
            className={synthFailed ? 'text-[var(--nx-danger-text)]' : 'text-[var(--nx-success-text)]'}
          >
            {synthMeta}
          </p>
        )}
        {audioDataUrl && <audio data-testid="tts-audio-player" controls src={audioDataUrl} className="w-full" />}
      </div>

      {/* Right Column: Dynamic Polymorphic Param Controls + Voice Lab Clone/Remix */}
      <div className="lg:col-span-5 space-y-4">
        <div
          data-testid="polymorphic-param-panel"
          data-family={schemaDescriptor.family}
          className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3"
        >
          <h4 className="text-sm font-bold text-[var(--nx-text)]">
            Dynamic Model Controls (`{schemaDescriptor.family}` — {schemaDescriptor.fields.length} valid fields)
          </h4>
          {schemaDescriptor.fields.map((field) => (
            <div key={field.key} data-testid={`param-field-${field.key}`} className="space-y-1">
              <div className="flex justify-between text-[var(--nx-text-2)]">
                <label htmlFor={`param-${field.key}`}>{field.label}</label>
                <span className="font-mono text-[var(--nx-accent-text)]">{String(fieldValues[field.key] ?? field.defaultValue)}</span>
              </div>
              {field.type === 'slider' && (
                <input
                  id={`param-${field.key}`}
                  type="range"
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  aria-valuetext={`${field.label}: ${String(fieldValues[field.key] ?? field.defaultValue)}`}
                  value={Number(fieldValues[field.key] ?? field.defaultValue)}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [field.key]: Number(e.target.value) }))}
                  className="w-full"
                />
              )}
              {field.type === 'boolean' && (
                <input
                  id={`param-${field.key}`}
                  type="checkbox"
                  checked={Boolean(fieldValues[field.key] ?? field.defaultValue)}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [field.key]: e.target.checked }))}
                />
              )}
              {field.type === 'text' && (
                <input
                  id={`param-${field.key}`}
                  aria-label={field.label}
                  value={String(fieldValues[field.key] ?? field.defaultValue)}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder="e.g. Speak with calm authoritative warmth"
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
              )}
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
          <h4 className="text-sm font-bold text-[var(--nx-text)]">Instant Clone &amp; Remix</h4>
          {clonedVoices.length === 0 ? (
            <EmptyState
              title="No cloned voices yet"
              body="Clone a voice from a short sample, or remix the current voice with a prompt. Clones appear in the Voice Identity list above."
            />
          ) : (
            <ul className="space-y-1 text-[var(--nx-text-2)]" aria-label="Cloned and remixed voices">
              {clonedVoices.map((cv) => (
                <li key={cv.id} className="rounded bg-[var(--nx-panel-2)] px-2 py-1 font-mono">
                  {cv.label}
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input
              data-testid="input-clone-voice-name"
              placeholder="New Cloned Voice Name"
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
              className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            />
            <button
              type="button"
              data-testid="btn-clone-voice"
              onClick={handleInstantClone}
              className="shrink-0 rounded bg-[var(--nx-success)] px-3 py-1.5 font-bold text-white cursor-pointer"
            >
              Clone
            </button>
          </div>
          <div className="flex gap-2">
            <input
              data-testid="input-remix-prompt"
              value={remixPrompt}
              onChange={(e) => setRemixPrompt(e.target.value)}
              className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
            />
            <button
              type="button"
              data-testid="btn-remix-voice"
              onClick={handleRemixVoice}
              className="shrink-0 rounded bg-[var(--nx-violet)] px-3 py-1.5 font-bold text-white cursor-pointer"
            >
              Remix
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AgentsFlowsScribeAndAudioPanel() {
  // Directed-Graph Conversational Agent (Web, Widget, LiveKit, SIP, WhatsApp — NO Twilio)
  const [agentName, setAgentName] = useState('Support Concierge');
  const [selectedChannels, setSelectedChannels] = useState<string[]>(['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud']);
  const [sipUri, setSipUri] = useState('sips:concierge@sip.nexaspeech.local');
  const [agentEvalStatus, setAgentEvalStatus] = useState('');

  // Scribe STT PII Redaction (text-only demo input — no real SSN or personal
  // data belongs in a shipped sample; audio upload/STT is not available yet)
  const [scribeInput, setScribeInput] = useState('Call 415-555-0199 or email security@nexaspeech.com about order 12345.');
  const [scribeOutput, setScribeOutput] = useState('');

  // Audiobook ACX & Music C2PA
  const [audiobookStatus, setAudiobookStatus] = useState('');
  const [musicC2paHash, setMusicC2paHash] = useState('');

  const createAndEvaluateAgent = async () => {
    const created = await studioApi<{ agent_id: string }>('/api/v1/agents/workflows', {
      method: 'POST',
      body: {
        name: agentName,
        nodes: [
          { id: 'n_start', type: 'start', label: 'Entry Greeting' },
          { id: 'n_persona', type: 'persona', label: 'Concierge LLM + Aria v4', voice_id: 'voice_aria_v4' },
          { id: 'n_rag', type: 'rag_lookup', label: 'Docs Knowledge Base' },
        ],
        edges: [
          { id: 'e1', source: 'n_start', target: 'n_persona' },
          { id: 'e2', source: 'n_persona', target: 'n_rag' },
        ],
        channels: selectedChannels,
        sip_trunk_uri: sipUri,
        evaluation_suite: [
          {
            scenario_id: 'eval_1',
            name: 'Omnichannel Greeting Accuracy',
            user_utterances: ['Hello, help me configure 4K avatar rendering'],
          },
        ],
      },
    });
    if (!created.ok || !created.data) {
      setAgentEvalStatus(created.error?.message || 'Failed to create agent');
      return;
    }
    const evalRes = await studioApi<{ passed: number; total: number }>(
      `/api/v1/agents/${created.data.agent_id}/evaluate`,
      { method: 'POST' }
    );
    if (evalRes.ok && evalRes.data) {
      setAgentEvalStatus(
        `Agent ${created.data.agent_id} deployed (${selectedChannels.join(', ')}) · Server-reported evaluation: ${evalRes.data.passed}/${evalRes.data.total} passed (evaluation scoring is a server stub — not a measured result yet)`
      );
    }
  };

  const runScribe = async () => {
    const res = await studioApi<{ transcript: string; entities_redacted: number }>('/api/v1/scribe/transcribe', {
      method: 'POST',
      body: { simulated_audio_text: scribeInput, entity_redaction: true, keyterms: ['NexaSpeech'] },
    });
    if (res.ok && res.data) {
      setScribeOutput(`${res.data.transcript} (${res.data.entities_redacted} PII entities redacted)`);
    }
  };

  const runAudiobookAndMusic = async () => {
    const ab = await studioApi<{ project_id: string; auto_assigned_cast: string[] }>('/api/v1/audiobooks/projects', {
      method: 'POST',
      body: { title: 'Untitled Audiobook' },
    });
    if (ab.ok && ab.data) {
      setAudiobookStatus(`Audiobook ${ab.data.project_id} created — cast (${ab.data.auto_assigned_cast.join(', ')}) assigned. No audio was synthesized in this build: chapter synthesis is not available yet, so nothing is ACX-mastered.`);
    }
    const mus = await studioApi<{ c2paManifest?: { asset_sha256: string } }>('/api/v1/music/generate', {
      method: 'POST',
      body: { sign_with_c2pa: true },
    });
    if (mus.ok && mus.data?.c2paManifest) {
      setMusicC2paHash(`C2PA Signed Music SHA-256: ${mus.data.c2paManifest.asset_sha256.slice(0, 20)}…`);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
      {/* Directed-Graph Conversational Agents */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Directed-Graph Conversational Agents (Web / Widget / LiveKit / SIP / WhatsApp)</h3>
        <label className="nx-field-label" htmlFor="input-agent-name">
          Conversational agent name
        </label>
        <input
          id="input-agent-name"
          data-testid="input-agent-name"
          aria-label="Conversational agent name"
          value={agentName}
          onChange={(e) => setAgentName(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-1.5 text-[var(--nx-text)]"
        />
        <div className="flex flex-wrap gap-2">
          {AGENT_DEPLOY_CHANNELS.map((ch) => (
            <label key={ch} className="flex items-center gap-1 rounded bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text-2)]">
              <input
                type="checkbox"
                checked={selectedChannels.includes(ch)}
                onChange={(e) =>
                  setSelectedChannels((prev) =>
                    e.target.checked ? [...prev, ch] : prev.filter((item) => item !== ch)
                  )
                }
              />
              {ch}
            </label>
          ))}
        </div>
        <input
          aria-label="SIP Trunk URI"
          value={sipUri}
          onChange={(e) => setSipUri(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-1.5 text-[var(--nx-text)] font-mono"
        />
        <button
          type="button"
          data-testid="btn-deploy-eval-agent"
          onClick={createAndEvaluateAgent}
          className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer"
        >
          Build Node Graph &amp; Run Evaluation Suite
        </button>
        {agentEvalStatus && (
          <p data-testid="agent-eval-status" role="status" className="text-[var(--nx-success-text)]">
            {agentEvalStatus}
          </p>
        )}
      </div>

      {/* Scribe + Long-Form Audiobook ACX + Music C2PA */}
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Scribe — Diarization &amp; PII/PHI Redaction</h3>
          <label className="nx-field-label" htmlFor="scribe-input">
            Sample audio text to transcribe (PII is redacted from the result)
          </label>
          <input
            id="scribe-input"
            aria-label="Sample audio text to transcribe"
            value={scribeInput}
            onChange={(e) => setScribeInput(e.target.value)}
            className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          />
          <button
            type="button"
            onClick={runScribe}
            className="rounded bg-[var(--nx-success)] px-3 py-1.5 font-bold text-white cursor-pointer"
          >
            Transcribe &amp; Redact PII
          </button>
          {scribeOutput && <p role="status" className="font-mono text-[var(--nx-warn-text)]">{scribeOutput}</p>}
        </div>

        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Audiobook ACX Mastering, Music C2PA &amp; Multimodal Flows</h3>
          <button
            type="button"
            onClick={runAudiobookAndMusic}
            className="rounded bg-[var(--nx-violet)] px-3 py-1.5 font-bold text-white cursor-pointer"
          >
            Auto-Assign Voices, Master ACX &amp; Sign Music C2PA
          </button>
          {audiobookStatus && <p role="status" className="text-[var(--nx-accent-text)]">{audiobookStatus}</p>}
          {musicC2paHash && <p role="status" className="text-[var(--nx-success-text)] font-mono">{musicC2paHash}</p>}
        </div>
      </div>
    </div>
  );
}
