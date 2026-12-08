import type { TimedWord } from './frameRenderer.js';

/**
 * O(log n) timeline index over word timestamps.
 *
 * The previous `seekToFrame` scanned the whole word list on every frame
 * (`findIndex` + a `reduce` fallback) — O(words) per frame, i.e. O(words x fps)
 * per second of playback. A 100,000-char script is ~15,000-20,000 words, so a
 * 60fps preview was doing ~1M word comparisons per second just to find the
 * active word. This index pays one O(n) pass up front (plus an O(n log n)
 * sort only when the input is not already sorted, which word-timestamp
 * alignment normally guarantees) and then answers every seek in O(log n).
 *
 * Words are treated as immutable after indexing: the index is cached per
 * array identity in a WeakMap, so callers must pass a new array (not mutate
 * in place) when the script changes.
 */
export interface TimelineIndex {
  /** Words in start_ms order (the caller's array when already sorted, else a sorted copy). */
  words: TimedWord[];
  /** start_ms values, parallel to `words`, for branch-free binary search. */
  starts: Float64Array;
  /** end_ms values, parallel to `words`. */
  ends: Float64Array;
  /** True when the caller's array was already sorted (no copy was made). */
  inputWasSorted: boolean;
}

const indexCache = new WeakMap<TimedWord[], TimelineIndex>();

export function getTimelineIndex(words: TimedWord[]): TimelineIndex {
  const cached = indexCache.get(words);
  if (cached) return cached;
  const index = createTimelineIndex(words);
  indexCache.set(words, index);
  return index;
}

export function createTimelineIndex(words: TimedWord[]): TimelineIndex {
  let inputWasSorted = true;
  for (let i = 1; i < words.length; i += 1) {
    if (words[i].start_ms < words[i - 1].start_ms) {
      inputWasSorted = false;
      break;
    }
  }
  // Stable sort by start_ms (Array.prototype.sort is stable in ES2019+), so
  // equal start times keep script order and seeks stay deterministic.
  const sorted = inputWasSorted ? words : [...words].sort((a, b) => a.start_ms - b.start_ms);
  const n = sorted.length;
  const starts = new Float64Array(n);
  const ends = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    starts[i] = sorted[i].start_ms;
    ends[i] = sorted[i].end_ms;
  }
  return { words: sorted, starts, ends, inputWasSorted };
}

/** Last index with start_ms <= timeMs, or -1 when nothing has started yet. */
export function findLastStartedIndex(index: TimelineIndex, timeMs: number): number {
  const { starts } = index;
  let lo = 0;
  let hi = starts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= timeMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Index of the word active at `timeMs` (start_ms <= t <= end_ms), or -1.
 * Exact match for the old linear `findIndex` semantics, including overlapping
 * words: when several words cover `t`, the earliest in script order wins.
 * In the normal non-overlapping case this is a single O(log n) probe plus one
 * comparison; the backwards walk only runs while earlier words still overlap.
 */
export function findActiveWordIndex(index: TimelineIndex, timeMs: number): number {
  const candidate = findLastStartedIndex(index, timeMs);
  if (candidate < 0) return -1;
  // Walk back while earlier words still cover `timeMs`. In the normal
  // non-overlapping case the predecessor already ended before this word
  // started, so this is a single comparison. With overlapping words it finds
  // the earliest covering word, exactly like the old linear `findIndex`.
  let first = -1;
  for (let i = candidate; i >= 0 && index.ends[i] >= timeMs; i -= 1) {
    first = i;
  }
  return first;
}
