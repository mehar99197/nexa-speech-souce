import { z } from 'zod';

/**
 * Conversational Agents (`nodes` + `edges`) & Visual Multimodal Node `Flows`.
 * Twilio is explicitly excluded per locked `/grill-me` Decision #5.
 */

export const AGENT_DEPLOY_CHANNELS = [
  'web',
  'widget',
  'livekit',
  'sip_uri',
  'whatsapp_cloud',
] as const;

export const AgentToolSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('webhook'),
    name: z.string().min(1).max(80),
    description: z.string().max(400),
    url: z.string().url(),
    method: z.enum(['GET', 'POST']).default('POST'),
  }),
  z.object({
    kind: z.literal('mcp'),
    name: z.string().min(1).max(80),
    server_url: z.string().url(),
    allowed_tools: z.array(z.string()).default([]),
  }),
  z.object({
    kind: z.literal('rag_kb'),
    name: z.string().min(1).max(80),
    kb_id: z.string().min(1),
    top_k: z.number().int().min(1).max(20).default(5),
  }),
]);

export const AgentGraphNodeSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['start', 'persona', 'subagent', 'tool_router', 'rag_lookup', 'end']),
  label: z.string().min(1).max(120),
  system_prompt: z.string().max(10_000).optional(),
  voice_id: z.string().optional(),
  avatar_id: z.string().optional(),
  llm_model: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
});

export const AgentGraphEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  condition: z.string().max(500).optional(),
});

export const AgentEvalScenarioSchema = z.object({
  scenario_id: z.string().min(1),
  name: z.string().min(1).max(120),
  user_utterances: z.array(z.string().min(1)).min(1),
  expected_must_contain: z.array(z.string()).default([]),
  forbidden_phrases: z.array(z.string()).default([]),
});

export const AgentWorkflowRequestSchema = z.object({
  name: z.string().min(1).max(140),
  description: z.string().max(1000).optional(),
  nodes: z.array(AgentGraphNodeSchema).min(1),
  edges: z.array(AgentGraphEdgeSchema).default([]),
  tools: z.array(AgentToolSchema).default([]),
  channels: z.array(z.enum(AGENT_DEPLOY_CHANNELS)).min(1),
  sip_trunk_uri: z.string().regex(/^sips?:[^\s]+$/i, 'Must be a valid sip: or sips: URI').optional(),
  whatsapp_phone_number_id: z.string().max(64).optional(),
  evaluation_suite: z.array(AgentEvalScenarioSchema).default([]),
});

export const FlowNodeKindSchema = z.enum([
  'prompt_input',
  'image_look_gen',
  'tts_voice_clone',
  'avatar_lipsync',
  'music_sfx',
  'ffmpeg_4k_upscale',
]);

export const MultimodalFlowDagSchema = z.object({
  name: z.string().min(1).max(140),
  nodes: z.array(z.object({
    id: z.string().min(1),
    kind: FlowNodeKindSchema,
    config: z.record(z.unknown()).default({}),
  })).min(1),
  edges: z.array(z.object({
    source: z.string().min(1),
    target: z.string().min(1),
  })).default([]),
  batch_rows: z.array(z.record(z.string())).max(500).default([]),
});
