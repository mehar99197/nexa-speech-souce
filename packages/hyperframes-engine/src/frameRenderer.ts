import { findHyperframesTemplate, type HyperframesTemplate } from './templates.js';
import { getTimelineIndex, findActiveWordIndex, findLastStartedIndex } from './timelineIndex.js';
import {
  LruCache,
  DEFAULT_FRAME_CACHE_MAX_BYTES,
  DEFAULT_FRAME_CACHE_MAX_ENTRIES,
} from './frameCache.js';

export interface TimedWord {
  word: string;
  script_id: string;
  start_ms: number;
  end_ms: number;
}

export interface HyperframesLayerInput {
  layer_id: string;
  template_id: string;
  props?: {
    title?: string;
    subtitle?: string;
    highlightColor?: string;
    windowSize?: number;
  };
}

export interface ComputedWordRender {
  word: string;
  script_id: string;
  isActive: boolean;
  isPast: boolean;
  scale: number;
  opacity: number;
}

export interface ComputedFrameState {
  frameIdx: number;
  fps: number;
  timeMs: number;
  activeLayerStates: Array<{
    layer_id: string;
    template: HyperframesTemplate;
    highlightColor: string;
    visibleWords: ComputedWordRender[];
    title?: string;
    subtitle?: string;
    entranceProgress: number;
  }>;
}

function escapeXml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
// Seek memoisation
//
// Headless export and scrubbing re-request the same frames repeatedly
// (preview loop, re-renders, export retries). A bounded LRU (128 frames /
// 64 MiB of retained state) makes repeat seeks O(1) instead of recomputing
// the whole layer state, while the caps keep a long export from growing
// memory without bound. Returned states are treated as immutable —
// `renderFrameToSvg` never mutates them, and the SVG cache below keys off
// state identity, so callers must not mutate a returned state.
// ---------------------------------------------------------------------------

/**
 * Arithmetic byte estimate for a computed frame state, used for seek-cache
 * cap accounting. The old accounting ran `JSON.stringify(state).length * 2`
 * on EVERY cache set — measured 4.1 µs (L1, 884 B state) / 26 µs (L8,
 * 6,975 B state), i.e. ~50–60% of the whole cold-seek cost (overnight
 * performance exploration B6/H12). This sums the same ingredients
 * arithmetically in O(visible words): string lengths x2 (UTF-16) plus a
 * fixed per-field JSON overhead per word/layer, calibrated so the estimate
 * stays within ~0.5x–2x of the true JSON size (see perf test). The cap
 * logic is unchanged; only the measurement got cheaper.
 */
export function estimateSeekStateBytes(state: ComputedFrameState): number {
  let bytes = 120; // frameIdx/fps/timeMs keys + braces, JSON overhead
  for (const layer of state.activeLayerStates) {
    bytes += 220; // layer object keys, entranceProgress, template ref overhead
    bytes += layer.layer_id.length * 2;
    bytes += layer.highlightColor.length * 2;
    // The state embeds the WHOLE template object (id, kind, label,
    // colours, font, anchors, animation), not just its id — ~650 B of
    // JSON per layer at current template shapes.
    bytes += 650 + layer.template.id.length * 2;
    if (layer.title) bytes += layer.title.length * 2;
    if (layer.subtitle) bytes += layer.subtitle.length * 2;
    for (const w of layer.visibleWords) {
      // word + script_id strings (UTF-16) + per-word JSON overhead for
      // isActive/isPast/scale/opacity keys and punctuation (~80 B).
      bytes += w.word.length * 2 + w.script_id.length * 2 + 80;
    }
  }
  return bytes;
}

const seekCache = new LruCache<ComputedFrameState>({
  maxEntries: DEFAULT_FRAME_CACHE_MAX_ENTRIES,
  maxBytes: DEFAULT_FRAME_CACHE_MAX_BYTES,
  byteSize: (state) => estimateSeekStateBytes(state as ComputedFrameState),
});

/** Monotonic ids for word arrays, so cache keys stay O(1) to build. */
const wordsIds = new WeakMap<TimedWord[], number>();
let nextWordsId = 1;

function wordsId(words: TimedWord[]): number {
  let id = wordsIds.get(words);
  if (id === undefined) {
    id = nextWordsId;
    nextWordsId += 1;
    wordsIds.set(words, id);
  }
  return id;
}

/** Clears the seek-state cache (e.g. after a script edit that reuses arrays). */
export function clearSeekCache(): void {
  seekCache.clear();
}

export function seekCacheStats(): { entries: number; bytesUsed: number } {
  return { entries: seekCache.size, bytesUsed: seekCache.bytesUsed };
}

/**
 * Deterministically computes the exact visual state for `frameIdx` at `fps`
 * (e.g. 60fps), guaranteeing bit-consistent overlays between live Studio preview
 * and headless/FFmpeg 4K frame export.
 *
 * Performance: word lookup is O(log n) via the cached timeline index
 * (binary search over start times) instead of the previous O(n) scan per
 * frame, template lookup is O(1), and repeat seeks hit the bounded LRU.
 * Per-frame allocation is limited to the visible word window (default 5
 * words per layer) — the full word list is never copied or scanned.
 */
export function seekToFrame(params: {
  frameIdx: number;
  fps: number;
  words: TimedWord[];
  layers: HyperframesLayerInput[];
}): ComputedFrameState {
  const safeFps = params.fps > 0 ? params.fps : 60;
  const safeFrame = Math.max(0, Math.floor(params.frameIdx));

  const cacheKey = `${safeFps}:${safeFrame}:w${wordsId(params.words)}:${JSON.stringify(params.layers)}`;
  const cached = seekCache.get(cacheKey);
  if (cached) return cached;

  const timeMs = (safeFrame / safeFps) * 1000;
  const index = getTimelineIndex(params.words);
  const activeWordIdx = findActiveWordIndex(index, timeMs);
  // Fallback mirrors the old reduce: the last word that has started, or 0
  // when nothing has started yet.
  const fallbackIdx =
    activeWordIdx >= 0 ? activeWordIdx : Math.max(0, findLastStartedIndex(index, timeMs));

  const activeLayerStates = params.layers.map((layer) => {
    const template = findHyperframesTemplate(layer.template_id);
    const windowSize = Math.max(2, Number(layer.props?.windowSize) || 5);
    const chunkStart = Math.floor(Math.max(0, fallbackIdx) / windowSize) * windowSize;
    const chunkWords = index.words.slice(chunkStart, chunkStart + windowSize);

    const visibleWords: ComputedWordRender[] = chunkWords.map((w) => {
      const isActive = timeMs >= w.start_ms && timeMs <= w.end_ms;
      const isPast = timeMs > w.end_ms;
      const duration = Math.max(1, w.end_ms - w.start_ms);
      const localProgress = isActive ? (timeMs - w.start_ms) / duration : 0;
      const scale =
        isActive && (template.animation === 'pop_scale' || template.animation === 'elastic_bounce')
          ? 1 + 0.14 * Math.sin(localProgress * Math.PI)
          : 1;
      const opacity =
        template.animation === 'typewriter' && !isActive && !isPast ? 0.28 : 1;

      return {
        word: w.word,
        script_id: w.script_id,
        isActive,
        isPast,
        scale: Number(scale.toFixed(4)),
        opacity,
      };
    });

    const entranceProgress = Math.min(1, timeMs / 350);

    return {
      layer_id: layer.layer_id,
      template,
      highlightColor: String(layer.props?.highlightColor || template.accentColor),
      visibleWords,
      title: layer.props?.title,
      subtitle: layer.props?.subtitle,
      entranceProgress: Number(entranceProgress.toFixed(4)),
    };
  });

  const state: ComputedFrameState = {
    frameIdx: safeFrame,
    fps: safeFps,
    timeMs: Number(timeMs.toFixed(3)),
    activeLayerStates,
  };
  seekCache.set(cacheKey, state);
  return state;
}

// SVG strings are memoised per state object (WeakMap: entries die with the
// state, and seek states themselves live in the bounded LRU above).
const svgCache = new WeakMap<ComputedFrameState, Map<string, string>>();

/**
 * Renders a `ComputedFrameState` into a standalone transparent SVG string ready
 * for Canvas 2D `drawImage` or FFmpeg RGBA overlay piping at up to 4K (`3840x2160`).
 *
 * The string is built once per (state, resolution) and then reused — export
 * loops that rasterise the same frame at several resolutions, or re-request
 * a frame, do not rebuild the markup.
 */
export function renderFrameToSvg(
  state: ComputedFrameState,
  width = 1920,
  height = 1080
): string {
  const dimKey = `${width}x${height}`;
  let byDims = svgCache.get(state);
  if (byDims) {
    const hit = byDims.get(dimKey);
    if (hit !== undefined) return hit;
  } else {
    byDims = new Map();
    svgCache.set(state, byDims);
  }

  const svg = buildFrameSvg(state, width, height);
  byDims.set(dimKey, svg);
  return svg;
}

function buildFrameSvg(state: ComputedFrameState, width: number, height: number): string {
  const scaleFactor = width / 1920;
  const elements: string[] = [];

  for (const layer of state.activeLayerStates) {
    const { template } = layer;
    if (template.kind === 'lower_third' && (layer.title || layer.subtitle)) {
      const boxX = Math.round(96 * scaleFactor);
      const boxY = Math.round((height * template.yAnchorPct) / 100);
      const boxW = Math.round(680 * scaleFactor);
      const boxH = Math.round(132 * scaleFactor);
      const slideOffset = Math.round((1 - layer.entranceProgress) * 36 * scaleFactor);

      elements.push(
        `<g data-layer-id="${escapeXml(layer.layer_id)}" transform="translate(0, ${slideOffset})" opacity="${layer.entranceProgress}">`,
        `  <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="${Math.round(16 * scaleFactor)}" fill="${escapeXml(template.backgroundColor)}" />`,
        `  <rect x="${boxX}" y="${boxY}" width="${Math.round(10 * scaleFactor)}" height="${boxH}" rx="${Math.round(5 * scaleFactor)}" fill="${escapeXml(layer.highlightColor)}" />`,
        `  <text x="${boxX + Math.round(32 * scaleFactor)}" y="${boxY + Math.round(56 * scaleFactor)}" fill="${escapeXml(template.primaryColor)}" font-family="${escapeXml(template.fontFamily)}" font-weight="${template.fontWeight}" font-size="${Math.round(38 * scaleFactor)}">${escapeXml(layer.title || '')}</text>`,
        `  <text x="${boxX + Math.round(32 * scaleFactor)}" y="${boxY + Math.round(98 * scaleFactor)}" fill="${escapeXml(layer.highlightColor)}" font-family="${escapeXml(template.fontFamily)}" font-weight="600" font-size="${Math.round(26 * scaleFactor)}">${escapeXml(layer.subtitle || '')}</text>`,
        `</g>`
      );
    } else if (layer.visibleWords.length > 0) {
      const y = Math.round((height * template.yAnchorPct) / 100);
      const fontSize = Math.round(56 * scaleFactor);
      const tspans = layer.visibleWords
        .map((w) => {
          const fill = w.isActive ? layer.highlightColor : template.primaryColor;
          return `<tspan fill="${escapeXml(fill)}" fill-opacity="${w.opacity}">${escapeXml(w.word)} </tspan>`;
        })
        .join('');
      const approxChars = layer.visibleWords.reduce((s, w) => s + w.word.length + 1, 0);
      const pillW = Math.min(width - Math.round(120 * scaleFactor), Math.max(Math.round(320 * scaleFactor), Math.round(approxChars * fontSize * 0.58)));
      const pillH = Math.round(92 * scaleFactor);
      const pillX = Math.round((width - pillW) / 2);
      const pillY = y - Math.round(64 * scaleFactor);

      elements.push(
        `<g data-layer-id="${escapeXml(layer.layer_id)}">`,
        `  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(22 * scaleFactor)}" fill="${escapeXml(template.backgroundColor)}" />`,
        `  <text x="${Math.round(width / 2)}" y="${y}" text-anchor="middle" font-family="${escapeXml(template.fontFamily)}" font-weight="${template.fontWeight}" font-size="${fontSize}">${tspans}</text>`,
        `</g>`
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    ...elements,
    `</svg>`,
  ].join('\n');
}
