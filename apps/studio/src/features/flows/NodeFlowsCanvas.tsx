import React, { useState } from 'react';
import { FlowNodeKindSchema } from '@nexaspeech/shared-contract';
import { studioApi } from '../../lib/api';
import { JobTracker } from '../../components/JobTracker';

export type FlowNodeKind = (typeof FlowNodeKindSchema.options)[number];

export interface FlowNodeDraft {
  id: string;
  kind: FlowNodeKind;
  config: Record<string, unknown>;
}

export interface FlowEdgeDraft {
  source: string;
  target: string;
}

const KIND_LABELS: Record<FlowNodeKind, string> = {
  prompt_input: 'Prompt Input',
  image_look_gen: 'Image / Look Gen',
  tts_voice_clone: 'TTS / Voice Clone',
  avatar_lipsync: 'Avatar Lip-Sync',
  music_sfx: 'Music / SFX',
  ffmpeg_4k_upscale: 'FFmpeg 4K Upscale',
};

/**
 * Priority 2 — NodeFlowsCanvas: multimodal pipeline builder chaining
 * Prompt -> Image/Look -> TTS/Voice Clone -> Lip-Sync Avatar -> Music/SFX ->
 * FFmpeg 4K Upscale, with a batch CSV/JSON runner.
 *
 * Wired to POST /api/v1/flows/execute
 * `{ name, nodes: [{id, kind, config}], edges: [{source, target}], batch_rows }`
 * which enqueues a render job and returns `{ job_id, nodes_count, batch_runs }`.
 * (The builder is list-based, not a drag-and-drop canvas — nodes run in list
 * order; positions are implicit in node order.)
 */

export function NodeFlowsCanvas() {
  const [flowName, setFlowName] = useState('Launch Video Flow');
  const [nodes, setNodes] = useState<FlowNodeDraft[]>([
    { id: 'n_prompt', kind: 'prompt_input', config: { prompt: 'Create a 4K product launch video for NexaSpeech Studio.' } },
    { id: 'n_tts', kind: 'tts_voice_clone', config: { voice_id: 'voice_aria_v4', model_id: 'nexa_expressive_v4' } },
    { id: 'n_avatar', kind: 'avatar_lipsync', config: { avatar_id: 'av_stock_sophia_4k', engine: 'nexa_avatar_iv_quality' } },
    { id: 'n_music', kind: 'music_sfx', config: { style: 'cinematic synth pulse' } },
    { id: 'n_upscale', kind: 'ffmpeg_4k_upscale', config: { resolution: '4k' } },
  ]);
  const [edges, setEdges] = useState<FlowEdgeDraft[]>([
    { source: 'n_prompt', target: 'n_tts' },
    { source: 'n_tts', target: 'n_avatar' },
    { source: 'n_avatar', target: 'n_music' },
    { source: 'n_music', target: 'n_upscale' },
  ]);
  const [newNodeKind, setNewNodeKind] = useState<FlowNodeKind>('prompt_input');
  const [batchCsv, setBatchCsv] = useState('title,voice_id\nLaunch Cut A,voice_aria_v4\nLaunch Cut B,voice_marcus_v2');
  const [jobInfo, setJobInfo] = useState('');
  const [jobOk, setJobOk] = useState(true);
  const [busy, setBusy] = useState(false);

  const addNode = () => {
    const id = `n_${newNodeKind}_${nodes.length + 1}`;
    setNodes((prev) => [...prev, { id, kind: newNodeKind, config: {} }]);
    if (nodes.length > 0) {
      setEdges((prev) => [...prev, { source: nodes[nodes.length - 1].id, target: id }]);
    }
  };

  const removeNode = (id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
  };

  const parseBatchRows = (): Array<Record<string, string>> => {
    const lines = batchCsv.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cells = line.split(',');
      return Object.fromEntries(headers.map((h, i) => [h, (cells[i] || '').trim()]));
    });
  };

  const executeFlow = async () => {
    setBusy(true);
    setJobOk(true);
    setJobInfo('');
    const res = await studioApi<{ job_id: string; nodes_count: number; batch_runs: number }>('/api/v1/flows/execute', {
      method: 'POST',
      body: { name: flowName, nodes, edges, batch_rows: parseBatchRows() },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setJobOk(true);
      setJobInfo(`Flow enqueued: job ${res.data.job_id} · ${res.data.nodes_count} nodes · ${res.data.batch_runs} batch run(s).`);
    } else {
      setJobOk(false);
      setJobInfo(res.error?.message || 'Flow execution failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
      <div className="lg:col-span-7 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Flows — Multimodal Pipeline (list view)</h3>
          <span className="rounded-full border border-[var(--nx-accent-border)] bg-[var(--nx-accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--nx-accent-text)]">
            {nodes.length} nodes · {edges.length} edges
          </span>
        </div>
        <input
          aria-label="Flow name"
          value={flowName}
          onChange={(e) => setFlowName(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
        />
        <ol className="space-y-2">
          {nodes.length === 0 && (
            <li className="rounded border border-dashed border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] p-3 text-center text-[var(--nx-muted)]">
              No steps yet — add a node below to start building this pipeline.
            </li>
          )}
          {nodes.map((node, idx) => (
            <li
              key={node.id}
              data-testid={`flow-node-${node.id}`}
              className="flex items-center gap-2 rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--nx-accent)] text-[11px] font-bold text-white">
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-bold text-[var(--nx-text)]">{KIND_LABELS[node.kind]}</p>
                <p className="truncate font-mono text-[var(--nx-muted)]">
                  {node.id}
                  {node.config.prompt ? ` · “${String(node.config.prompt).slice(0, 60)}”` : ''}
                  {node.config.voice_id ? ` · voice ${String(node.config.voice_id)}` : ''}
                  {node.config.resolution ? ` · ${String(node.config.resolution)}` : ''}
                </p>
              </div>
              <span className="hidden text-[var(--nx-muted)] sm:block">{idx < nodes.length - 1 ? '↓' : '■'}</span>
              <button
                type="button"
                aria-label={`Remove node ${node.id}`}
                onClick={() => removeNode(node.id)}
                className="min-h-6 min-w-6 rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer"
              >
                ✕
              </button>
            </li>
          ))}
        </ol>
        <div className="flex gap-2">
          <select
            aria-label="New node kind"
            value={newNodeKind}
            onChange={(e) => setNewNodeKind(e.target.value as FlowNodeKind)}
            className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          >
            {FlowNodeKindSchema.options.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="btn-add-flow-node"
            onClick={addNode}
            className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer"
          >
            + Append Node
          </button>
        </div>
        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 font-mono text-[11px] text-[var(--nx-muted)]">
          Edges: {edges.map((e) => `${e.source} → ${e.target}`).join(' · ') || '—'}
        </div>
      </div>

      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
          <h4 className="text-sm font-bold text-[var(--nx-text)]">Batch Runner (CSV rows → one run per row)</h4>
          <label className="nx-field-label" htmlFor="input-flow-batch-csv">
            Batch CSV — first row is the header (title,voice_id,…)
          </label>
          <textarea
            id="input-flow-batch-csv"
            data-testid="input-flow-batch-csv"
            aria-label="Batch CSV rows"
            rows={4}
            value={batchCsv}
            onChange={(e) => setBatchCsv(e.target.value)}
            className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] p-2 font-mono text-[var(--nx-text)]"
          />
          <button
            type="button"
            data-testid="btn-execute-flow"
            onClick={executeFlow}
            disabled={busy || nodes.length === 0}
            className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Enqueuing…' : `Execute Flow (${parseBatchRows().length || 1} run${parseBatchRows().length > 1 ? 's' : ''})`}
          </button>
          {jobInfo && (
            <p data-testid="flow-job-status" role={jobOk ? 'status' : 'alert'} className={jobOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
              {jobInfo}
            </p>
          )}
        </div>
        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 text-[var(--nx-muted)]">
          <strong className="text-[var(--nx-text)]">How it runs:</strong> the DAG is validated against the shared
          `MultimodalFlowDagSchema`, enqueued as a `render_jobs` lease, and each batch row renders the same node chain
          with its own inputs. Partial failures settle completed scenes and refund the rest — track the run above.
        </div>
      </div>
    </div>
  );
}
