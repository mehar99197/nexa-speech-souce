import React, { useState } from 'react';
import { studioApi } from '../../lib/api';
import { uploadFileMultipart } from '../../lib/r2Multipart';
import { detectLanguageInstant } from '../device-ai/deviceAiRuntime';

/**
 * Priority 2 — Voice Lab (full): Instant & Pro Voice Cloning, Voice Design,
 * stateful Voice Remixing (in ExpressiveTts panel) and Speech-to-Speech
 * Voice Changer.
 *
 * Wired to the control-api: POST /api/v1/voices/clone accepts
 * `{ name, pro, sample_r2_key, description, language_code }` — Pro cloning
 * stages each dataset sample through the 5 GiB R2 multipart uploader first
 * and stores the first sample's key as `sample_r2_key`.
 *
 * Voice Design has no dedicated backend endpoint yet: it is implemented as a
 * clone request carrying the design prompt in `description` (accepted by the
 * clone handler and persisted in voice metadata), labelled as such in the UI.
 * STS Voice Changer has no backend endpoint yet
 * (`POST /api/v1/voices/:id/voice-changer` requested — see
 * NOTES-FOR-OTHER-OWNERS.md): the panel stages the source clip and is
 * disabled with an honest pending-endpoint notice rather than a fake call.
 */

const MAX_SAMPLES = 8;

export function VoiceLab() {
  // Pro cloning dataset
  const [proName, setProName] = useState('');
  const [proDescription, setProDescription] = useState('Warm, authoritative keynote voice with a slight South Asian lilt.');
  const [sampleFiles, setSampleFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState('');
  const [proStatus, setProStatus] = useState('');

  // Voice design
  const [designPrompt, setDesignPrompt] = useState('A calm, mid-30s documentary narrator, deep and measured, with a hint of warmth.');
  const [designName, setDesignName] = useState('Designed Narrator');
  const [designStatus, setDesignStatus] = useState('');

  // STS voice changer (pending backend endpoint)
  const [stsFile, setStsFile] = useState<File | null>(null);
  const [stsTargetVoice, setStsTargetVoice] = useState('voice_aria_v4');
  const [stsStatus, setStsStatus] = useState('');

  const handleProClone = async () => {
    if (!proName.trim()) {
      setProStatus('Give the Pro clone a name first.');
      return;
    }
    if (sampleFiles.length === 0) {
      setProStatus('Add at least one clean voice sample (WAV/MP3, 30s–5min each).');
      return;
    }
    setProStatus('');
    let firstSampleKey: string | null = null;
    for (const [idx, file] of sampleFiles.entries()) {
      setUploadProgress(`Staging sample ${idx + 1}/${sampleFiles.length}: ${file.name}…`);
      try {
        const staged = await uploadFileMultipart(file);
        if (!firstSampleKey) firstSampleKey = staged.r2_key;
      } catch (err) {
        setProStatus(`Sample staging failed: ${err instanceof Error ? err.message : 'upload error'}`);
        setUploadProgress('');
        return;
      }
    }
    setUploadProgress('Samples staged — creating Pro clone…');
    const res = await studioApi<{ voice_id: string; name: string; category: string }>(
      '/api/v1/voices/clone',
      {
        method: 'POST',
        body: {
          name: proName,
          pro: true,
          sample_r2_key: firstSampleKey,
          description: proDescription,
          language_code: detectLanguageInstant(proDescription).code,
        },
      }
    );
    setUploadProgress('');
    if (res.ok && res.data) {
      setProStatus(`Pro clone created: ${res.data.name} (${res.data.voice_id}, ${res.data.category}) — ${sampleFiles.length} samples curated.`);
      setSampleFiles([]);
      setProName('');
    } else {
      setProStatus(res.error?.message || 'Pro clone failed');
    }
  };

  const handleVoiceDesign = async () => {
    if (!designName.trim() || !designPrompt.trim()) {
      setDesignStatus('Voice Design needs a name and a design prompt.');
      return;
    }
    const res = await studioApi<{ voice_id: string; name: string }>('/api/v1/voices/clone', {
      method: 'POST',
      body: {
        name: designName,
        pro: false,
        description: `VOICE DESIGN PROMPT: ${designPrompt}`,
        language_code: detectLanguageInstant(designPrompt).code,
      },
    });
    if (res.ok && res.data) {
      setDesignStatus(`Voice Design submitted as ${res.data.name} (${res.data.voice_id}) — prompt stored in voice metadata until a dedicated /voices/design endpoint lands.`);
    } else {
      setDesignStatus(res.error?.message || 'Voice Design failed');
    }
  };

  const handleStsStage = async () => {
    if (!stsFile) {
      setStsStatus('Choose a source clip to convert first.');
      return;
    }
    try {
      const staged = await uploadFileMultipart(stsFile);
      setStsStatus(
        `Source clip staged at ${staged.r2_key} for target ${stsTargetVoice}. STS conversion is pending the control-api endpoint POST /api/v1/voices/:id/voice-changer — no conversion was run.`
      );
    } catch (err) {
      setStsStatus(`Staging failed: ${err instanceof Error ? err.message : 'upload error'}`);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
      {/* Pro Voice Cloning dataset curator */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Pro Voice Cloning — Dataset Curator</h3>
        <p className="text-slate-400">
          Upload 1–{MAX_SAMPLES} clean samples (no music, no overlap). Each stages via the 5 GiB R2 multipart uploader.
        </p>
        <input
          data-testid="input-pro-clone-name"
          placeholder="Pro Clone Name"
          value={proName}
          onChange={(e) => setProName(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        />
        <textarea
          rows={2}
          value={proDescription}
          onChange={(e) => setProDescription(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-white"
        />
        <input
          type="file"
          accept="audio/*"
          multiple
          onChange={(e) => setSampleFiles(Array.from(e.target.files || []).slice(0, MAX_SAMPLES))}
          className="w-full text-slate-300"
        />
        {sampleFiles.length > 0 && (
          <ul className="space-y-1 font-mono text-sky-300">
            {sampleFiles.map((f) => (
              <li key={f.name}>
                {f.name} — {(f.size / 1024).toFixed(0)} KiB
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          data-testid="btn-pro-clone"
          onClick={handleProClone}
          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          Stage Samples &amp; Create Pro Clone
        </button>
        {uploadProgress && <p className="text-sky-300">{uploadProgress}</p>}
        {proStatus && (
          <p data-testid="pro-clone-status" className="text-emerald-400">
            {proStatus}
          </p>
        )}
      </div>

      {/* Voice Design */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Voice Design — Prompt + Reference Audio</h3>
        <p className="text-slate-400">
          Describe the voice in plain language. Submitted as a clone request with the design prompt stored in metadata
          (dedicated <code className="text-sky-300">/voices/design</code> endpoint pending).
        </p>
        <input
          placeholder="Designed Voice Name"
          value={designName}
          onChange={(e) => setDesignName(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        />
        <textarea
          data-testid="input-voice-design-prompt"
          rows={4}
          value={designPrompt}
          onChange={(e) => setDesignPrompt(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-white"
        />
        <button
          type="button"
          data-testid="btn-design-voice"
          onClick={handleVoiceDesign}
          className="rounded-lg bg-violet-600 hover:bg-violet-500 px-4 py-2 font-bold text-white cursor-pointer"
        >
          Design Voice
        </button>
        {designStatus && (
          <p data-testid="voice-design-status" className="text-emerald-400">
            {designStatus}
          </p>
        )}
      </div>

      {/* STS Voice Changer */}
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/70 p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">Speech-to-Speech Voice Changer</h3>
        <div className="rounded border border-amber-500/40 bg-amber-950/30 p-2.5 text-amber-200">
          Conversion endpoint pending: <code>POST /api/v1/voices/:id/voice-changer</code> is not in the control-api yet.
          You can stage a source clip now; conversion runs once the endpoint lands.
        </div>
        <input
          type="file"
          accept="audio/*"
          onChange={(e) => setStsFile(e.target.files?.[0] || null)}
          className="w-full text-slate-300"
        />
        <select
          aria-label="STS target voice"
          value={stsTargetVoice}
          onChange={(e) => setStsTargetVoice(e.target.value)}
          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
        >
          <option value="voice_aria_v4">Aria — Keynote Expressive</option>
          <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
          <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
        </select>
        <button
          type="button"
          onClick={handleStsStage}
          disabled={!stsFile}
          className="rounded-lg bg-slate-700 px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
        >
          Stage Source Clip
        </button>
        {stsStatus && <p className="text-sky-300">{stsStatus}</p>}
      </div>
    </div>
  );
}
