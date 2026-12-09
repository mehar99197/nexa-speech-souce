import type { TimedWord } from './frameRenderer.js';

/**
 * Deterministic multi-voice dialogue scheduling for stitched TTS.
 *
 * What this owns (and what it deliberately does not):
 * - OWNED: turning a `DialogueSynthesisRequest` (contract:
 *   `packages/shared-contract/src/voiceSettings.ts` — turns max 200, turn
 *   text max 10,000 chars, whole-request text max 100,000 chars) into a
 *   gapless, overlap-free playback timeline with prosody-stitching links
 *   (`previous_request_ids` / `next_request_ids`, max 3 each per the
 *   `TtsSynthesisRequestSchema`).
 * - NOT OWNED: the sentence-boundary chunk splitter itself
 *   (`splitTextForProsodyStitching` in shared-contract) — this module
 *   consumes already-split chunks and schedules them; duplicating the
 *   splitter here would drift from the contract.
 *
 * Rules:
 * - Total text across all turns must fit the 100,000-char request cap.
 * - Turns never overlap in the output timeline: a turn whose word
 *   timestamps collide with the previous turn is shifted forward to start
 *   after `previousEnd + minTurnGapMs` and reported in `overlapsResolved`.
 * - Durations come from word timestamps when supplied, else from a
 *   conservative chars-per-second estimate (configurable).
 * - Pure function: no Date/random — same input always yields the same
 *   schedule and the same deterministic request ids.
 */

/** Whole-dialogue cap, mirroring `TtsSynthesisRequestSchema` text max. */
export const MAX_DIALOGUE_TOTAL_CHARS = 100_000;
/** Turn cap, mirroring `DialogueSynthesisRequestSchema` turns max. */
export const MAX_DIALOGUE_TURNS = 200;
/** Per-turn cap, mirroring `DialogueTurnSchema` text max. */
export const MAX_TURN_CHARS = 10_000;
/** Default breath / turn-taking gap inserted between consecutive turns. */
export const DEFAULT_MIN_TURN_GAP_MS = 120;
/** Conservative spoken-rate estimate used when no word timestamps exist. */
export const ESTIMATED_CHARS_PER_SECOND = 15;

export interface DialogueTurnInput {
  turn_id: string;
  voice_id: string;
  speaker_name?: string;
  text: string;
  acting_tags?: string[];
  prosody_prompt?: string;
  /** Word-level timestamps from alignment; when present they fix the turn duration. */
  words?: TimedWord[];
  /** Pre-split prosody chunks (from `splitTextForProsodyStitching`). */
  chunks?: Array<{ index: number; text: string; previous_text?: string; next_text?: string }>;
  /** Explicit start request in ms; default: schedule back-to-back after the previous turn. */
  requestedStartMs?: number;
}

export interface ScheduledDialogueTurn {
  turn_id: string;
  voice_id: string;
  speaker_name: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** Request id for this turn's TTS call (deterministic). */
  requestId: string;
  /** Stitching links: up to 3 neighbouring request ids, per contract. */
  previousRequestIds: string[];
  nextRequestIds: string[];
  chunkCount: number;
  /** True when the turn was shifted forward to resolve an overlap. */
  shiftedMs: number;
}

export interface DialogueSchedule {
  turns: ScheduledDialogueTurn[];
  totalDurationMs: number;
  totalChars: number;
  overlapsResolved: number;
  warnings: string[];
}

export function estimateTurnDurationMs(
  text: string,
  words?: TimedWord[],
  charsPerSecond: number = ESTIMATED_CHARS_PER_SECOND,
): number {
  if (words && words.length > 0) {
    // Single-pass loop: the old Math.min(...words.map(...)) / Math.max(...)
    // spread ~130k arguments and threw `RangeError: Maximum call stack
    // size exceeded` (overnight performance exploration C3, threshold
    // ~125k–130k words). No intermediate arrays, no spread.
    let start = Number.POSITIVE_INFINITY;
    let end = Number.NEGATIVE_INFINITY;
    for (const w of words) {
      if (w.start_ms < start) start = w.start_ms;
      if (w.end_ms > end) end = w.end_ms;
    }
    return Math.max(0, end - start);
  }
  return Math.ceil((String(text).length / Math.max(1, charsPerSecond)) * 1000);
}

export function scheduleDialogueTurns(
  turns: DialogueTurnInput[],
  options: { minTurnGapMs?: number; charsPerSecond?: number } = {},
): DialogueSchedule {
  const minTurnGapMs = Math.max(0, options.minTurnGapMs ?? DEFAULT_MIN_TURN_GAP_MS);
  const charsPerSecond = options.charsPerSecond ?? ESTIMATED_CHARS_PER_SECOND;

  if (!Array.isArray(turns) || turns.length === 0) {
    throw new RangeError('scheduleDialogueTurns: at least one turn is required');
  }
  if (turns.length > MAX_DIALOGUE_TURNS) {
    throw new RangeError(
      `scheduleDialogueTurns: ${turns.length} turns exceeds the ${MAX_DIALOGUE_TURNS}-turn cap`,
    );
  }

  const seen = new Set<string>();
  let totalChars = 0;
  for (const turn of turns) {
    if (!turn.turn_id) throw new RangeError('scheduleDialogueTurns: every turn needs a turn_id');
    if (seen.has(turn.turn_id)) {
      throw new RangeError(`scheduleDialogueTurns: duplicate turn_id "${turn.turn_id}"`);
    }
    seen.add(turn.turn_id);
    if (!turn.text || !turn.text.trim()) {
      throw new RangeError(`scheduleDialogueTurns: turn "${turn.turn_id}" has empty text`);
    }
    if (turn.text.length > MAX_TURN_CHARS) {
      throw new RangeError(
        `scheduleDialogueTurns: turn "${turn.turn_id}" is ${turn.text.length} chars, over the ${MAX_TURN_CHARS}-char per-turn cap`,
      );
    }
    totalChars += turn.text.length;
  }
  if (totalChars > MAX_DIALOGUE_TOTAL_CHARS) {
    throw new RangeError(
      `scheduleDialogueTurns: ${totalChars} total chars exceeds the ${MAX_DIALOGUE_TOTAL_CHARS}-char request cap`,
    );
  }

  const requestIds = turns.map((_, i) => `tts_req_${String(i + 1).padStart(3, '0')}`);
  const scheduled: ScheduledDialogueTurn[] = [];
  const warnings: string[] = [];
  let cursorMs = 0;
  let overlapsResolved = 0;

  turns.forEach((turn, i) => {
    const durationMs = estimateTurnDurationMs(turn.text, turn.words, charsPerSecond);
    // A turn's own word timestamps are relative to the turn; rebasing onto
    // the timeline is implicit because duration is derived from them.
    let startMs = cursorMs;
    if (turn.requestedStartMs !== undefined) {
      if (turn.requestedStartMs >= cursorMs) {
        startMs = Math.floor(turn.requestedStartMs);
      } else {
        overlapsResolved += 1;
        warnings.push(
          `turn "${turn.turn_id}" requested start ${turn.requestedStartMs}ms overlaps the previous turn; shifted to ${cursorMs}ms`,
        );
      }
    }
    const shiftedMs = startMs - (turn.requestedStartMs ?? cursorMs);
    const endMs = startMs + durationMs;
    scheduled.push({
      turn_id: turn.turn_id,
      voice_id: turn.voice_id,
      speaker_name: turn.speaker_name ?? 'Speaker',
      startMs,
      endMs,
      durationMs,
      requestId: requestIds[i],
      previousRequestIds: requestIds.slice(Math.max(0, i - 3), i),
      nextRequestIds: requestIds.slice(i + 1, i + 4),
      chunkCount: turn.chunks ? turn.chunks.length : 1,
      shiftedMs: Math.max(0, shiftedMs),
    });
    cursorMs = endMs + minTurnGapMs;
  });

  // The trailing gap after the last turn is not part of the audio.
  const totalDurationMs = scheduled.length > 0 ? scheduled[scheduled.length - 1].endMs : 0;

  return { turns: scheduled, totalDurationMs, totalChars, overlapsResolved, warnings };
}
