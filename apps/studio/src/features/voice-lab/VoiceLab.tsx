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
  const [proOk, setProOk] = useState(true);

  // Voice design
  const [designPrompt, setDesignPrompt] = useState('A calm, mid-30s documentary narrator, deep and measured, with a hint of warmth.');
  const [designName, setDesignName] = useState('Designed Narrator');
  const [designStatus, setDesignStatus] = useState('');
  const [designOk, setDesignOk] = useState(true);

  // STS voice changer (pending backend endpoint)
  const [stsFile, setStsFile] = useState<File | null>(null);
  const [stsTargetVoice, setStsTargetVoice] = useState('voice_aria_v4');
  const [stsStatus, setStsStatus] = useState('');
  const [stsOk, setStsOk] = useState(true);

  const handleProClone = async () => {
    if (!proName.trim()) {
      setProOk(false);
      setProStatus('Give the Pro clone a name first.');
      return;
    }
    if (sampleFiles.length === 0) {
      setProOk(false);
      setProStatus('Add at least one clean voice sample (WAV/MP3, 30s–5min each).');
      return;
    }
    setProStatus('');
    setProOk(true);
    let firstSampleKey: string | null = null;
    for (const [idx, file] of sampleFiles.entries()) {
      setUploadProgress(`Staging sample ${idx + 1}/${sampleFiles.length}: ${file.name}…`);
      try {
        const staged = await uploadFileMultipart(file);
        if (!firstSampleKey) firstSampleKey = staged.r2_key;
      } catch (err) {
        setProOk(false);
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
      // Only the FIRST sample's R2 key is sent to the server — the rest are
      // staged but not referenced by the clone. Say so plainly.
      setProOk(true);
      setProStatus(
        `Pro clone created: ${res.data.name} (${res.data.voice_id}, ${res.data.category}) — ${sampleFiles.length} sample(s) staged, first sample's key sent to the server; additional samples are not used by the clone endpoint yet.`
      );
      setSampleFiles([]);
      setProName('');
    } else {
      setProOk(false);
      setProStatus(res.error?.message || 'Pro clone failed');
    }
  };

  const handleVoiceDesign = async () => {
    if (!designName.trim() || !designPrompt.trim()) {
      setDesignOk(false);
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
      setDesignOk(true);
      setDesignStatus(`Voice Design submitted as ${res.data.name} (${res.data.voice_id}) — prompt stored in voice metadata until a dedicated /voices/design endpoint lands.`);
    } else {
      setDesignOk(false);
      setDesignStatus(res.error?.message || 'Voice Design failed');
    }
  };

  const handleStsStage = async () => {
    if (!stsFile) {
      setStsOk(false);
      setStsStatus('Choose a source clip to convert first.');
      return;
    }
    try {
      const staged = await uploadFileMultipart(stsFile);
      setStsOk(true);
      setStsStatus(
        `Source clip staged at ${staged.r2_key} for target ${stsTargetVoice}. STS conversion is pending the control-api endpoint POST /api/v1/voices/:id/voice-changer — no conversion was run.`
      );
    } catch (err) {
      setStsOk(false);
      setStsStatus(`Staging failed: ${err instanceof Error ? err.message : 'upload error'}`);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
      {/* Pro Voice Cloning dataset curator */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Pro Voice Cloning — Dataset Curator</h3>
        <p className="text-[var(--nx-muted)]">
          Upload 1–{MAX_SAMPLES} clean samples (no music, no overlap). Each stages via the 5 GiB R2 multipart uploader.
        </p>
        <label className="nx-field-label" htmlFor="input-pro-clone-name">
          Pro clone name
        </label>
        <input
          id="input-pro-clone-name"
          data-testid="input-pro-clone-name"
          aria-label="Pro clone name"
          placeholder="Pro Clone Name"
          value={proName}
          onChange={(e) => setProName(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
        />
        <label className="nx-field-label" htmlFor="input-pro-clone-description">
          Voice description
        </label>
        <textarea
          id="input-pro-clone-description"
          aria-label="Pro clone voice description"
          rows={2}
          value={proDescription}
          onChange={(e) => setProDescription(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 text-[var(--nx-text)]"
        />
        <label className="nx-field-label" htmlFor="input-pro-clone-samples">
          Voice samples (1–{MAX_SAMPLES}, WAV/MP3)
        </label>
        <input
          id="input-pro-clone-samples"
          type="file"
          accept="audio/*"
          multiple
          onChange={(e) => setSampleFiles(Array.from(e.target.files || []).slice(0, MAX_SAMPLES))}
          className="w-full text-[var(--nx-text-2)]"
        />
        {sampleFiles.length > 0 && (
          <ul className="space-y-1 font-mono text-[var(--nx-accent-text)]">
            {sampleFiles.map((f, idx) => (
              <li key={`${f.name}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="break-all">
                  {f.name} — {(f.size / 1024).toFixed(0)} KiB
                </span>
                <button
                  type="button"
                  aria-label={`Remove sample ${f.name}`}
                  onClick={() => setSampleFiles((prev) => prev.filter((_, i) => i !== idx))}
                  className="min-h-6 min-w-6 rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          data-testid="btn-pro-clone"
          onClick={handleProClone}
          className="rounded-lg bg-[var(--nx-success)] hover:bg-[var(--nx-success-hover)] px-4 py-2 font-bold text-white cursor-pointer"
        >
          Stage Samples &amp; Create Pro Clone
        </button>
        {uploadProgress && <p role="status" className="text-[var(--nx-accent-text)]">{uploadProgress}</p>}
        {proStatus && (
          <p data-testid="pro-clone-status" role={proOk ? 'status' : 'alert'} className={proOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {proStatus}
          </p>
        )}
      </div>

      {/* Voice Design */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Voice Design — Prompt Only</h3>
        <p className="text-[var(--nx-muted)]">
          Describe the voice in plain language. There is no reference-audio input yet — the prompt alone is
          submitted as a clone request and stored in metadata (dedicated{' '}
          <code className="text-[var(--nx-accent-text)]">/voices/design</code> endpoint pending).
        </p>
        <label className="nx-field-label" htmlFor="input-voice-design-name">
          Designed voice name
        </label>
        <input
          id="input-voice-design-name"
          aria-label="Designed voice name"
          placeholder="Designed Voice Name"
          value={designName}
          onChange={(e) => setDesignName(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
        />
        <label className="nx-field-label" htmlFor="input-voice-design-prompt">
          Design prompt
        </label>
        <textarea
          id="input-voice-design-prompt"
          data-testid="input-voice-design-prompt"
          aria-label="Voice design prompt"
          rows={4}
          value={designPrompt}
          onChange={(e) => setDesignPrompt(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 text-[var(--nx-text)]"
        />
        <button
          type="button"
          data-testid="btn-design-voice"
          onClick={handleVoiceDesign}
          className="rounded-lg bg-[var(--nx-violet)] hover:bg-[var(--nx-violet-hover)] px-4 py-2 font-bold text-white cursor-pointer"
        >
          Design Voice
        </button>
        {designStatus && (
          <p data-testid="voice-design-status" role={designOk ? 'status' : 'alert'} className={designOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
            {designStatus}
          </p>
        )}
      </div>

      {/* STS Voice Changer */}
      <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[var(--nx-text)]">Speech-to-Speech Voice Changer</h3>
        <div className="rounded border border-[var(--nx-warn-border)] bg-[var(--nx-warn-soft)] p-2.5 text-[var(--nx-warn-text)]">
          Conversion endpoint pending: <code>POST /api/v1/voices/:id/voice-changer</code> is not in the control-api yet.
          You can stage a source clip now; conversion runs once the endpoint lands.
        </div>
        <label className="nx-field-label" htmlFor="input-sts-source">
          Source clip to convert
        </label>
        <input
          id="input-sts-source"
          type="file"
          accept="audio/*"
          onChange={(e) => setStsFile(e.target.files?.[0] || null)}
          className="w-full text-[var(--nx-text-2)]"
        />
        <select
          aria-label="STS target voice"
          value={stsTargetVoice}
          onChange={(e) => setStsTargetVoice(e.target.value)}
          className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
        >
          <option value="voice_aria_v4">Aria — Keynote Expressive</option>
          <option value="voice_marcus_v2">Marcus — Documentary Baritone</option>
          <option value="voice_elena_flash">Elena — Spanish/Multilingual Flash</option>
        </select>
        <button
          type="button"
          onClick={handleStsStage}
          disabled={!stsFile}
          className="rounded-lg bg-[var(--nx-panel-2)] px-4 py-2 font-bold text-[var(--nx-text)] cursor-pointer disabled:opacity-50"
        >
          Stage Source Clip
        </button>
        {stsStatus && (
          <p role={stsOk ? 'status' : 'alert'} className={stsOk ? 'text-[var(--nx-accent-text)]' : 'text-[var(--nx-danger-text)]'}>
            {stsStatus}
          </p>
        )}
      </div>
    </div>
  );
}
