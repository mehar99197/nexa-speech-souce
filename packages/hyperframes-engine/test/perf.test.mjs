import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTION_TEMPLATES,
  LOWER_THIRD_TEMPLATES,
  ALL_HYPERFRAMES_TEMPLATES,
  findHyperframesTemplate,
  seekToFrame,
  renderFrameToSvg,
  clearSeekCache,
  seekCacheStats,
  estimateSeekStateBytes,
  createTimelineIndex,
  findActiveWordIndex,
  findLastStartedIndex,
  LruCache,
  estimateFrameBytes,
  MAX_4K_FRAME_BYTES,
  RenderPriorityQueue,
  FrameRenderQueue,
  scheduleDialogueTurns,
  estimateTurnDurationMs,
  MAX_DIALOGUE_TOTAL_CHARS,
  MAX_DIALOGUE_TURNS,
} from '../dist/index.js';

const LAYERS = [{ layer_id: 'l1', template_id: CAPTION_TEMPLATES[0].id }];

/** Naive O(n) reference for the old seek semantics, used as an oracle. */
function naiveActiveWord(words, timeMs) {
  return words.findIndex((w) => timeMs >= w.start_ms && timeMs <= w.end_ms);
}

function makeWords(n, wordMs = 250) {
  const words = [];
  for (let i = 0; i < n; i += 1) {
    words.push({ word: `w${i}`, script_id: `w${i}`, start_ms: i * wordMs, end_ms: (i + 1) * wordMs });
  }
  return words;
}

test('timeline index: binary search matches the naive scan at every boundary', () => {
  const words = makeWords(2000);
  const index = createTimelineIndex(words);
  assert.equal(index.inputWasSorted, true);
  // Probe: exact starts, exact ends, midpoints, before start, after end.
  const probes = [0, 1, 249, 250, 251, 499, 500, 123456, 499750, 499999, 500000, 500001, 999999];
  for (let i = 0; i < 2000; i += 37) probes.push(i * 250, i * 250 + 125);
  for (const t of probes) {
    assert.equal(findActiveWordIndex(index, t), naiveActiveWord(words, t), `timeMs=${t}`);
  }
  // findLastStartedIndex: last word started at or before t.
  assert.equal(findLastStartedIndex(index, 0), 0);
  assert.equal(findLastStartedIndex(index, 249), 0);
  assert.equal(findLastStartedIndex(index, 250), 1);
  assert.equal(findLastStartedIndex(index, 999999), 1999);
  assert.equal(findLastStartedIndex(index, -5), -1);
});

test('timeline index: unsorted input is sorted deterministically, active word still exact', () => {
  const words = [
    { word: 'c', script_id: 'c', start_ms: 1000, end_ms: 1500 },
    { word: 'a', script_id: 'a', start_ms: 0, end_ms: 500 },
    { word: 'b', script_id: 'b', start_ms: 500, end_ms: 1000 },
  ];
  const index = createTimelineIndex(words);
  assert.equal(index.inputWasSorted, false);
  assert.deepEqual(index.words.map((w) => w.word), ['a', 'b', 'c']);
  assert.equal(findActiveWordIndex(index, 750), 1);
  // Overlapping words: earliest covering word wins, like the old findIndex.
  const overlap = createTimelineIndex([
    { word: 'long', script_id: 'l', start_ms: 0, end_ms: 1000 },
    { word: 'short', script_id: 's', start_ms: 100, end_ms: 200 },
  ]);
  assert.equal(findActiveWordIndex(overlap, 150), 0);
});

test('seekToFrame: seek accuracy on a 20,000-word timeline matches the oracle', () => {
  const words = makeWords(20000); // ~83 min at 250ms/word; ~100k-char scale
  for (const frame of [0, 1, 59, 60, 61, 600, 3599, 3600, 119999, 120000]) {
    const state = seekToFrame({ frameIdx: frame, fps: 60, words, layers: LAYERS });
    const t = (frame / 60) * 1000;
    const expected = naiveActiveWord(words, t);
    const active = state.activeLayerStates[0].visibleWords.findIndex((w) => w.isActive);
    if (expected === -1) {
      assert.equal(active, -1, `frame ${frame} should have no active word`);
    } else {
      // The active word must be inside the visible window and flagged active.
      assert.notEqual(active, -1, `frame ${frame} should highlight word ${expected}`);
      assert.equal(state.activeLayerStates[0].visibleWords[active].word, `w${expected}`);
    }
  }
});

test('seekToFrame: repeat seeks are memoised and the cache is bounded', () => {
  clearSeekCache();
  const words = makeWords(100);
  const a = seekToFrame({ frameIdx: 30, fps: 60, words, layers: LAYERS });
  const b = seekToFrame({ frameIdx: 30, fps: 60, words, layers: LAYERS });
  assert.equal(a, b, 'identical seek should return the cached state object');
  assert.equal(seekCacheStats().entries, 1);
  // 200 distinct frames on a 128-entry cache: oldest entries must evict.
  for (let f = 0; f < 200; f += 1) seekToFrame({ frameIdx: f, fps: 60, words, layers: LAYERS });
  assert.ok(seekCacheStats().entries <= 128, `cache entries ${seekCacheStats().entries} > 128`);
  clearSeekCache();
  assert.equal(seekCacheStats().entries, 0);
});

test('seekToFrame: 60 seconds of 60fps seeks over 20k words stays fast (regression guard)', () => {
  const words = makeWords(20000);
  const layers = [
    { layer_id: 'l1', template_id: CAPTION_TEMPLATES[0].id },
    { layer_id: 'l2', template_id: LOWER_THIRD_TEMPLATES[0].id, props: { title: 'T', subtitle: 'S' } },
  ];
  clearSeekCache();
  const start = performance.now();
  for (let f = 0; f < 3600; f += 1) {
    seekToFrame({ frameIdx: f, fps: 60, words, layers });
  }
  const elapsed = performance.now() - start;
  // Binary search + cache: 3,600 seeks should take well under a second.
  // Bound is generous to avoid CI flake; the old O(n) scan took ~10x this.
  assert.ok(elapsed < 5000, `3600 seeks took ${elapsed.toFixed(0)}ms`);
});

test('templates: every template id resolves, unknown ids fall back to the first caption', () => {
  for (const t of ALL_HYPERFRAMES_TEMPLATES) {
    assert.equal(findHyperframesTemplate(t.id).id, t.id);
  }
  assert.equal(ALL_HYPERFRAMES_TEMPLATES.length, 144);
  assert.equal(findHyperframesTemplate('no_such_template').id, CAPTION_TEMPLATES[0].id);
});

test('renderFrameToSvg: repeat renders are memoised and 4K dimensions are exact', () => {
  const words = makeWords(10);
  const state = seekToFrame({ frameIdx: 45, fps: 60, words, layers: LAYERS });
  const svgA = renderFrameToSvg(state, 3840, 2160);
  const svgB = renderFrameToSvg(state, 3840, 2160);
  assert.equal(svgA, svgB);
  assert.ok(svgA.includes('width="3840" height="2160"'));
  assert.equal(estimateFrameBytes(3840, 2160), 33177600);
  assert.equal(MAX_4K_FRAME_BYTES, 33177600);
  assert.equal(estimateFrameBytes(1920, 1080), 8294400);
});

test('LruCache: evicts least-recently-used entries by count and by bytes', () => {
  const byCount = new LruCache({ maxEntries: 2 });
  byCount.set('a', 1);
  byCount.set('b', 2);
  byCount.get('a'); // 'a' is now most recent
  byCount.set('c', 3);
  assert.equal(byCount.has('b'), false);
  assert.equal(byCount.has('a'), true);
  assert.equal(byCount.has('c'), true);

  const byBytes = new LruCache({ maxEntries: 10, maxBytes: 10, byteSize: (v) => String(v).length });
  byBytes.set('x', '12345'); // 5 bytes
  byBytes.set('y', '123456'); // 6 bytes -> total 11 > 10, evicts 'x'
  assert.equal(byBytes.has('x'), false);
  assert.equal(byBytes.has('y'), true);
  assert.equal(byBytes.bytesUsed, 6);
  // A single value larger than the whole budget is refused, cache intact.
  byBytes.set('huge', '12345678901');
  assert.equal(byBytes.has('huge'), false);
  assert.equal(byBytes.has('y'), true);
});

test('RenderPriorityQueue: preview jumps export, export jumps prefetch, export in frame order', () => {
  const q = new RenderPriorityQueue();
  q.push({ frameIdx: 90, priority: 'export', width: 1920, height: 1080 });
  q.push({ frameIdx: 5, priority: 'prefetch', width: 1920, height: 1080 });
  q.push({ frameIdx: 60, priority: 'export', width: 1920, height: 1080 });
  q.push({ frameIdx: 61, priority: 'preview', width: 1920, height: 1080 });
  q.push({ frameIdx: 30, priority: 'export', width: 1920, height: 1080 });
  assert.deepEqual(
    [q.pop(), q.pop(), q.pop(), q.pop(), q.pop()].map((j) => `${j.priority}:${j.frameIdx}`),
    ['preview:61', 'export:30', 'export:60', 'export:90', 'prefetch:5'],
  );
  assert.equal(q.isEmpty, true);
});

test('FrameRenderQueue: dedupes, enforces the byte cap, evicts prefetch first, cancels', () => {
  // Budget fits exactly two 1080p frames (8,294,400 bytes each).
  const q = new FrameRenderQueue(2 * estimateFrameBytes(1920, 1080));
  assert.equal(q.enqueue({ frameIdx: 10, priority: 'prefetch', width: 1920, height: 1080 }), true);
  assert.equal(q.enqueue({ frameIdx: 10, priority: 'prefetch', width: 1920, height: 1080 }), false, 'duplicate');
  assert.equal(q.enqueue({ frameIdx: 11, priority: 'prefetch', width: 1920, height: 1080 }), true);
  assert.equal(q.size, 2);
  // A preview frame needs room: the highest-frame prefetch must be evicted.
  assert.equal(q.enqueue({ frameIdx: 12, priority: 'preview', width: 1920, height: 1080 }), true);
  assert.equal(q.stats().droppedJobs, 1);
  assert.equal(q.dequeue().priority, 'preview');
  // A single 4K frame is larger than the whole budget: refused, not queued.
  assert.equal(q.enqueue({ frameIdx: 13, priority: 'export', width: 3840, height: 2160 }), false);
  assert.equal(q.cancel(10), true);
  assert.equal(q.cancel(999), false);
  assert.equal(q.size, 0);
});

test('dialogue scheduler: back-to-back turns, gaps, stitching chain, determinism', () => {
  const turns = [
    { turn_id: 't1', voice_id: 'v_aria', text: 'Hello there.', words: [
      { word: 'Hello', script_id: 'a', start_ms: 0, end_ms: 400 },
      { word: 'there.', script_id: 'b', start_ms: 400, end_ms: 800 },
    ] },
    { turn_id: 't2', voice_id: 'v_brian', text: 'General Kenobi.', words: [
      { word: 'General', script_id: 'c', start_ms: 0, end_ms: 500 },
      { word: 'Kenobi.', script_id: 'd', start_ms: 500, end_ms: 900 },
    ] },
  ];
  const a = scheduleDialogueTurns(turns);
  const b = scheduleDialogueTurns(turns);
  assert.deepEqual(a, b, 'scheduling must be deterministic');
  assert.equal(a.turns[0].startMs, 0);
  assert.equal(a.turns[0].endMs, 800);
  assert.equal(a.turns[0].durationMs, 800);
  assert.equal(a.turns[1].startMs, 920, '120ms default gap after turn 1');
  assert.equal(a.turns[1].endMs, 1820);
  assert.equal(a.totalDurationMs, 1820);
  assert.equal(a.overlapsResolved, 0);
  assert.deepEqual(a.turns[0].nextRequestIds, ['tts_req_002']);
  assert.deepEqual(a.turns[1].previousRequestIds, ['tts_req_001']);
  assert.equal(a.turns[0].requestId, 'tts_req_001');
});

test('dialogue scheduler: overlapping requested starts are shifted, never overlapped', () => {
  const s = scheduleDialogueTurns([
    { turn_id: 't1', voice_id: 'v1', text: 'First turn here.' },
    { turn_id: 't2', voice_id: 'v2', text: 'Second turn here.', requestedStartMs: 100 },
  ]);
  assert.equal(s.overlapsResolved, 1);
  assert.ok(s.turns[1].startMs >= s.turns[0].endMs + 120);
  assert.ok(s.turns[1].shiftedMs > 0);
  assert.equal(s.warnings.length, 1);
});

test('dialogue scheduler: estimated durations and the 100k / 200-turn caps', () => {
  assert.equal(estimateTurnDurationMs('x'.repeat(1500)), 100000, '1500 chars at 15 cps = 100s');
  assert.throws(
    () => scheduleDialogueTurns(Array.from({ length: 11 }, (_, i) => (
      { turn_id: `t${i}`, voice_id: 'v1', text: 'x'.repeat(10000) } // 110,000 total
    ))),
    /100_000|100000/,
  );
  assert.throws(
    () => scheduleDialogueTurns(Array.from({ length: MAX_DIALOGUE_TURNS + 1 }, (_, i) => (
      { turn_id: `t${i}`, voice_id: 'v1', text: 'hi' }
    ))),
    /200-turn/,
  );
  assert.throws(
    () => scheduleDialogueTurns([
      { turn_id: 'dup', voice_id: 'v1', text: 'a' },
      { turn_id: 'dup', voice_id: 'v1', text: 'b' },
    ]),
    /duplicate turn_id/,
  );
  // Exactly at the cap is allowed (10 turns x 10,000 chars = 100,000).
  const ok = scheduleDialogueTurns(Array.from({ length: 10 }, (_, i) => (
    { turn_id: `t${i}`, voice_id: 'v1', text: 'x'.repeat(10000) }
  )));
  assert.equal(ok.totalChars, MAX_DIALOGUE_TOTAL_CHARS);
});

test('dialogue scheduler: estimateTurnDurationMs does not stack-overflow at 130k+ words', () => {
  // Overnight performance exploration C3: Math.min(...130k args) threw
  // RangeError at ~125k-130k words. The iterative version must not.
  for (const n of [130_000, 200_000]) {
    const words = [];
    for (let i = 0; i < n; i += 1) {
      words.push({ word: 'w', script_id: `w${i}`, start_ms: i * 250, end_ms: (i + 1) * 250 });
    }
    assert.equal(estimateTurnDurationMs('x', words), n * 250);
  }
  // Unsorted / overlapping words: min start to max end, same as before.
  assert.equal(estimateTurnDurationMs('x', [
    { word: 'b', script_id: 'b', start_ms: 500, end_ms: 900 },
    { word: 'a', script_id: 'a', start_ms: 0, end_ms: 400 },
  ]), 900);
});

test('seek-cache byte accounting is arithmetic and stays within 0.4x-2x of the JSON size', () => {
  const words = makeWords(20000);
  for (const layerCount of [1, 8]) {
    clearSeekCache();
    const layers = Array.from({ length: layerCount }, (_, i) => (
      { layer_id: `l${i}`, template_id: CAPTION_TEMPLATES[i % CAPTION_TEMPLATES.length].id }
    ));
    const state = seekToFrame({ frameIdx: 100, fps: 60, words, layers });
    const actual = JSON.stringify(state).length * 2;
    const estimated = estimateSeekStateBytes(state);
    assert.ok(estimated >= 0.4 * actual && estimated <= 2 * actual,
      `L${layerCount}: estimate ${estimated} vs actual JSON ${actual}`);
    // The live cache must account with the same estimate (no JSON.stringify
    // per set anymore): bytesUsed after one cached seek matches it.
    const stats = seekCacheStats();
    assert.equal(stats.entries, 1);
    assert.equal(stats.bytesUsed, estimated);
  }
});

test('seekToFrame: 60 seconds of 60fps cold seeks over 20k words stays fast at 8 layers', () => {
  const words = makeWords(20000);
  const layers8 = Array.from({ length: 8 }, (_, i) => (
    { layer_id: `l${i}`, template_id: CAPTION_TEMPLATES[i % CAPTION_TEMPLATES.length].id }
  ));
  clearSeekCache();
  const start = performance.now();
  for (let i = 0; i < 3600; i += 1) {
    seekToFrame({ frameIdx: i, fps: 60, words, layers: layers8 });
  }
  const elapsedMs = performance.now() - start;
  // Was ~154 ms before the arithmetic byte estimate (overnight B6); the
  // estimate itself removes ~50-60% of the cold-seek cost. 150 ms is a
  // generous guard band (median ~78 ms on this VM).
  assert.ok(elapsedMs < 150, `8-layer cold seeks took ${elapsedMs.toFixed(1)} ms`);
});
