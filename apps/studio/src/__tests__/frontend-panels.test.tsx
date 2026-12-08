import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { computePartPlan, MULTIPART_MAX_BYTES } from '../lib/r2Multipart';
import { buildLiveAvatarSnippet, LiveAvatarRoom } from '../features/live-avatar/LiveAvatarRoom';
import { DialogueEditor } from '../features/voice-lab/DialogueEditor';
import { NodeFlowsCanvas } from '../features/flows/NodeFlowsCanvas';
import { AgentGraphBuilder } from '../features/agents/AgentGraphBuilder';
import { wordsToVtt } from '../features/scribe/ScribeWorkspace';
import { LongFormAudiobookStudio } from '../features/audiobook/LongFormAudiobookStudio';
import { MusicAndSfxStudio } from '../features/music/MusicAndSfxStudio';

describe('NexaSpeech Studio — P1/P2 panels added on feat/frontend-studio', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('computes 16 MiB multipart part plans and rejects >5 GiB', () => {
    const plan = computePartPlan(40 * 1024 * 1024);
    expect(plan).toHaveLength(3);
    expect(plan[0]).toEqual({ partNumber: 1, start: 0, end: 16 * 1024 * 1024 });
    expect(plan[2].end).toBe(40 * 1024 * 1024);
    expect(computePartPlan(0)).toHaveLength(1);
    expect(() => computePartPlan(MULTIPART_MAX_BYTES + 1)).toThrow('5 GiB');
  });

  it('builds the embeddable Live Avatar snippet with agent id, theme and position', () => {
    const snippet = buildLiveAvatarSnippet({ agentId: 'concierge', theme: 'light', position: 'bottom-left' });
    expect(snippet).toContain('/app/embed/live-avatar.js');
    expect(snippet).toContain('data-agent-id="concierge"');
    expect(snippet).toContain('data-theme="light"');
    expect(snippet).toContain('data-position="bottom-left"');
  });

  it('renders the LiveAvatar room console in mock transport and joins the room', async () => {
    render(<LiveAvatarRoom />);
    expect(screen.getByTestId('live-avatar-transport').textContent).toContain('MOCK');
    expect(screen.getByTestId('live-avatar-state').textContent).toContain('idle');
    expect(screen.getByTestId('live-avatar-snippet').textContent).toContain('data-agent-id="concierge"');
    fireEvent.click(screen.getByTestId('btn-join-live-room'));
    await waitFor(() => expect(screen.getByTestId('live-avatar-state').textContent).toContain('live'));
  });

  it('adds a dialogue turn and counts turns', () => {
    render(<DialogueEditor />);
    expect(screen.getAllByTestId(/^dialogue-turn-/)).toHaveLength(2);
    fireEvent.click(screen.getByTestId('btn-add-dialogue-turn'));
    expect(screen.getAllByTestId(/^dialogue-turn-/)).toHaveLength(3);
  });

  it('appends a node to the multimodal flow DAG', () => {
    render(<NodeFlowsCanvas />);
    expect(screen.getByTestId('flow-node-n_prompt')).toBeTruthy();
    fireEvent.click(screen.getByTestId('btn-add-flow-node'));
    expect(screen.getAllByTestId(/^flow-node-/)).toHaveLength(6);
  });

  it('adds a node to the conversational agent graph', () => {
    render(<AgentGraphBuilder />);
    expect(screen.getByTestId('graph-node-n_persona')).toBeTruthy();
    fireEvent.click(screen.getByTestId('btn-add-graph-node'));
    expect(screen.getAllByTestId(/^graph-node-/)).toHaveLength(6);
  });

  it('converts diarized words to WebVTT', () => {
    const vtt = wordsToVtt([
      { word: 'Hello', speaker: 'speaker_0', start_ms: 0, end_ms: 320 },
      { word: 'there', speaker: 'speaker_1', start_ms: 320, end_ms: 640 },
    ]);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:00.000 --> 00:00:00.320');
    expect(vtt).toContain('speaker_1: there');
  });

  it('renders the audiobook studio with manuscript input and the music studio with sections', () => {
    render(<LongFormAudiobookStudio />);
    expect(screen.getByTestId('input-audiobook-manuscript')).toBeTruthy();
    expect(screen.getByTestId('btn-create-audiobook')).toBeTruthy();
    render(<MusicAndSfxStudio />);
    expect(screen.getByTestId('btn-generate-music')).toBeTruthy();
    expect(screen.getByTestId('input-sfx-prompt')).toBeTruthy();
  });
});
