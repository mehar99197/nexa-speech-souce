import React, { useState } from 'react';
import { AGENT_DEPLOY_CHANNELS, AgentGraphNodeSchema } from '@nexaspeech/shared-contract';
import { studioApi } from '../../lib/api';

type NodeType = (typeof AgentGraphNodeSchema.shape.type.options)[number];

interface GraphNodeDraft {
  id: string;
  type: NodeType;
  label: string;
  system_prompt?: string;
  voice_id?: string;
  avatar_id?: string;
  llm_model?: string;
}

interface GraphEdgeDraft {
  id: string;
  source: string;
  target: string;
  condition?: string;
}

interface ToolDraft {
  kind: 'webhook' | 'mcp' | 'rag_kb';
  name: string;
  url?: string;
  server_url?: string;
  kb_id?: string;
  allowed_tools?: string;
}

const NODE_TYPE_LABELS: Record<NodeType, string> = {
  start: 'Start',
  persona: 'Persona (LLM + Voice)',
  subagent: 'Subagent Handoff',
  tool_router: 'Tool Router',
  rag_lookup: 'RAG Lookup',
  end: 'End',
};

/**
 * Priority 2 — AgentGraphBuilder: directed-graph conversational agent
 * editor (`nodes` + `edges`, subagent handoffs, RAG document indexing, MCP
 * client + custom webhook tools, automated persona evaluation test suites,
 * live deployment to Web / Widget / LiveKit / SIP Trunk URI / WhatsApp
 * Business Cloud — zero Twilio).
 *
 * Wired to POST /api/v1/agents/workflows (AgentWorkflowRequestSchema) and
 * POST /api/v1/agents/:id/evaluate. The graph editor is list-based (nodes in
 * order + explicit edges) — no drag-and-drop canvas yet.
 */

export function AgentGraphBuilder() {
  const [agentName, setAgentName] = useState('Support Concierge');
  const [nodes, setNodes] = useState<GraphNodeDraft[]>([
    { id: 'n_start', type: 'start', label: 'Entry Greeting' },
    { id: 'n_persona', type: 'persona', label: 'Concierge LLM + Aria v4', voice_id: 'voice_aria_v4', llm_model: 'nexa_llm_default', system_prompt: 'You are the NexaSpeech concierge. Be concise and helpful.' },
    { id: 'n_rag', type: 'rag_lookup', label: 'Docs Knowledge Base' },
    { id: 'n_billing', type: 'subagent', label: 'Billing Subagent', system_prompt: 'Handle plan, quota and refund questions.' },
    { id: 'n_end', type: 'end', label: 'Close & Handoff' },
  ]);
  const [edges, setEdges] = useState<GraphEdgeDraft[]>([
    { id: 'e1', source: 'n_start', target: 'n_persona' },
    { id: 'e2', source: 'n_persona', target: 'n_rag' },
    { id: 'e3', source: 'n_persona', target: 'n_billing', condition: 'user asks about billing' },
    { id: 'e4', source: 'n_rag', target: 'n_end' },
    { id: 'e5', source: 'n_billing', target: 'n_end' },
  ]);
  const [newNodeType, setNewNodeType] = useState<NodeType>('persona');
  const [tools, setTools] = useState<ToolDraft[]>([
    { kind: 'rag_kb', name: 'NexaSpeech Docs', kb_id: 'kb_nexaspeech_docs' },
    { kind: 'webhook', name: 'Usage Lookup', url: 'https://api.nexaspeech.local/v1/usage' },
  ]);
  const [newToolKind, setNewToolKind] = useState<'webhook' | 'mcp' | 'rag_kb'>('webhook');
  const [channels, setChannels] = useState<string[]>(['web', 'widget', 'livekit', 'sip_uri', 'whatsapp_cloud']);
  const [sipUri, setSipUri] = useState('sips:concierge@sip.nexaspeech.local');
  const [whatsappPhoneId, setWhatsappPhoneId] = useState('');
  const [evalScenario, setEvalScenario] = useState('Hello, help me configure 4K avatar rendering');
  const [status, setStatus] = useState('');
  const [statusOk, setStatusOk] = useState(true);
  const [busy, setBusy] = useState(false);

  const addNode = () => {
    const id = `n_${newNodeType}_${nodes.length + 1}`;
    setNodes((prev) => [...prev, { id, type: newNodeType, label: `${NODE_TYPE_LABELS[newNodeType]} ${prev.length + 1}` }]);
  };

  const removeNode = (id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
  };

  const addTool = () => {
    const base: ToolDraft =
      newToolKind === 'webhook'
        ? { kind: 'webhook', name: 'New Webhook Tool', url: 'https://example.com/hook' }
        : newToolKind === 'mcp'
          ? { kind: 'mcp', name: 'New MCP Server', server_url: 'https://mcp.example.com/sse', allowed_tools: '' }
          : { kind: 'rag_kb', name: 'New Knowledge Base', kb_id: 'kb_new' };
    setTools((prev) => [...prev, base]);
  };

  const deployAndEvaluate = async () => {
    setBusy(true);
    setStatus('');
    const toolsPayload = tools.map((t) =>
      t.kind === 'webhook'
        ? { kind: 'webhook' as const, name: t.name, description: '', url: t.url || 'https://example.com/hook', method: 'POST' as const }
        : t.kind === 'mcp'
          ? { kind: 'mcp' as const, name: t.name, server_url: t.server_url || 'https://mcp.example.com/sse', allowed_tools: (t.allowed_tools || '').split(',').map((s) => s.trim()).filter(Boolean) }
          : { kind: 'rag_kb' as const, name: t.name, kb_id: t.kb_id || 'kb_default', top_k: 5 }
    );
    const created = await studioApi<{ agent_id: string }>('/api/v1/agents/workflows', {
      method: 'POST',
      body: {
        name: agentName,
        nodes: nodes.map(({ id, type, label, system_prompt, voice_id, avatar_id, llm_model }) => ({
          id, type, label, system_prompt, voice_id, avatar_id, llm_model,
        })),
        edges,
        tools: toolsPayload,
        channels,
        sip_trunk_uri: sipUri || undefined,
        whatsapp_phone_number_id: whatsappPhoneId || undefined,
        evaluation_suite: [
          { scenario_id: 'eval_1', name: 'Omnichannel Greeting Accuracy', user_utterances: [evalScenario] },
        ],
      },
    });
    if (!created.ok || !created.data) {
      setBusy(false);
      setStatusOk(false);
      setStatus(created.error?.message || 'Failed to create agent workflow');
      return;
    }
    const evalRes = await studioApi<{ passed: number; total: number }>(
      `/api/v1/agents/${created.data.agent_id}/evaluate`,
      { method: 'POST' }
    );
    setBusy(false);
    if (evalRes.ok && evalRes.data) {
      // The server's evaluation is currently a stub that always passes — the
      // count is server-reported, not a measured result. Label it as such
      // until the backend scores scenarios for real.
      setStatusOk(true);
      setStatus(
        `Agent ${created.data.agent_id} deployed (${channels.join(', ')}) · Server-reported evaluation: ${evalRes.data.passed}/${evalRes.data.total} passed (evaluation scoring is a server stub — not a measured result yet)`
      );
    } else {
      setStatusOk(false);
      setStatus(evalRes.error?.message || 'Evaluation failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
      <div className="lg:col-span-7 rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--nx-text)]">Conversational Agent Builder — nodes &amp; edges (list view)</h3>
          <span className="rounded-full border border-[var(--nx-accent-border)] bg-[var(--nx-accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--nx-accent-text)]">
            {nodes.length} nodes · {edges.length} edges · {tools.length} tools
          </span>
        </div>
        <input
          data-testid="input-graph-agent-name"
          aria-label="Agent name"
          value={agentName}
          onChange={(e) => setAgentName(e.target.value)}
          className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
        />
        <ol className="space-y-2">
          {nodes.map((node) => (
            <li key={node.id} data-testid={`graph-node-${node.id}`} className="rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="rounded bg-[var(--nx-panel-2)] px-2 py-0.5 font-bold text-[var(--nx-violet-text)]">{NODE_TYPE_LABELS[node.type]}</span>
                <input
                  aria-label={`Node ${node.id} label`}
                  value={node.label}
                  onChange={(e) =>
                    setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, label: e.target.value } : n)))
                  }
                  className="flex-1 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
                />
                <button
                  type="button"
                  aria-label={`Remove node ${node.id}`}
                  onClick={() => removeNode(node.id)}
                  className="min-h-6 min-w-6 rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer"
                >
                  ✕
                </button>
              </div>
              {(node.type === 'persona' || node.type === 'subagent') && (
                <input
                  aria-label={`Node ${node.id} system prompt`}
                  placeholder="System prompt…"
                  value={node.system_prompt || ''}
                  onChange={(e) =>
                    setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, system_prompt: e.target.value } : n)))
                  }
                  className="w-full rounded border border-[var(--nx-border)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
                />
              )}
              {node.type === 'persona' && (
                <div className="flex gap-2">
                  <select
                    aria-label={`Node ${node.id} voice`}
                    value={node.voice_id || ''}
                    onChange={(e) =>
                      setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, voice_id: e.target.value || undefined } : n)))
                    }
                    className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
                  >
                    <option value="">No voice</option>
                    <option value="voice_aria_v4">Aria v4</option>
                    <option value="voice_marcus_v2">Marcus v2</option>
                  </select>
                  <input
                    aria-label={`Node ${node.id} LLM model`}
                    placeholder="LLM model"
                    value={node.llm_model || ''}
                    onChange={(e) =>
                      setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, llm_model: e.target.value || undefined } : n)))
                    }
                    className="flex-1 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
                  />
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="flex gap-2">
          <select
            aria-label="New node type"
            value={newNodeType}
            onChange={(e) => setNewNodeType(e.target.value as NodeType)}
            className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          >
            {(Object.keys(NODE_TYPE_LABELS) as NodeType[]).map((t) => (
              <option key={t} value={t}>
                {NODE_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="btn-add-graph-node"
            onClick={addNode}
            className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1.5 font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer"
          >
            + Add Node
          </button>
        </div>
        <div className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 font-mono text-[11px] text-[var(--nx-muted)]">
          Edges: {edges.map((e) => `${e.source} → ${e.target}${e.condition ? ` (${e.condition})` : ''}`).join(' · ') || '—'}
        </div>
      </div>

      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
          <h4 className="text-sm font-bold text-[var(--nx-text)]">Tools — Webhooks, MCP &amp; RAG</h4>
          {tools.map((tool, idx) => (
            <div key={idx} className="flex items-center gap-2 rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2">
              <span className="rounded bg-[var(--nx-panel-2)] px-2 py-0.5 font-bold uppercase text-[var(--nx-accent-text)]">{tool.kind}</span>
              <input
                aria-label={`Tool ${idx + 1} name`}
                value={tool.name}
                onChange={(e) => setTools((prev) => prev.map((t, i) => (i === idx ? { ...t, name: e.target.value } : t)))}
                className="flex-1 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]"
              />
              <button
                type="button"
                aria-label={`Remove tool ${idx + 1}`}
                onClick={() => setTools((prev) => prev.filter((_, i) => i !== idx))}
                className="min-h-6 min-w-6 rounded bg-[var(--nx-panel-2)] px-2 py-0.5 text-[var(--nx-danger-text)] cursor-pointer"
              >
                ✕
              </button>
            </div>
          ))}
          <div className="flex gap-2">
            <select
              aria-label="New tool kind"
              value={newToolKind}
              onChange={(e) => setNewToolKind(e.target.value as 'webhook' | 'mcp' | 'rag_kb')}
              className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2 py-1 text-[var(--nx-text)]"
            >
              <option value="webhook">Webhook</option>
              <option value="mcp">MCP Server</option>
              <option value="rag_kb">RAG Knowledge Base</option>
            </select>
            <button
              type="button"
              onClick={addTool}
              className="rounded-lg bg-[var(--nx-panel-2)] px-3 py-1 font-semibold text-[var(--nx-accent-text)] border border-[var(--nx-border-strong)] cursor-pointer"
            >
              + Add Tool
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--nx-border-strong)] bg-[var(--nx-panel)] p-4 space-y-3">
          <h4 className="text-sm font-bold text-[var(--nx-text)]">Deploy Channels (zero Twilio)</h4>
          <div className="flex flex-wrap gap-2">
            {AGENT_DEPLOY_CHANNELS.map((ch) => (
              <label key={ch} className="flex items-center gap-1 rounded bg-[var(--nx-panel-2)] px-2 py-1 text-[var(--nx-text)]">
                <input
                  type="checkbox"
                  checked={channels.includes(ch)}
                  onChange={(e) =>
                    setChannels((prev) => (e.target.checked ? [...prev, ch] : prev.filter((c) => c !== ch)))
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
            className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 font-mono text-[var(--nx-text)]"
          />
          <input
            aria-label="WhatsApp phone number ID"
            placeholder="WhatsApp Business phone_number_id (optional)"
            value={whatsappPhoneId}
            onChange={(e) => setWhatsappPhoneId(e.target.value)}
            className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          />
          <input
            aria-label="Evaluation scenario utterance"
            value={evalScenario}
            onChange={(e) => setEvalScenario(e.target.value)}
            className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
          />
          <button
            type="button"
            data-testid="btn-deploy-graph-agent"
            onClick={deployAndEvaluate}
            disabled={busy || nodes.length === 0 || channels.length === 0}
            className="rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Deploying…' : 'Deploy Graph & Run Evaluation Suite'}
          </button>
          {status && (
            <p data-testid="graph-agent-status" role={statusOk ? 'status' : 'alert'} className={statusOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
              {status}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
