import { findHyperframesTemplate, type HyperframesTemplate } from './templates.js';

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

/**
 * Deterministically computes the exact visual state for `frameIdx` at `fps`
 * (e.g. 60fps), guaranteeing bit-consistent overlays between live Studio preview
 * and headless/FFmpeg 4K frame export.
 */
export function seekToFrame(params: {
  frameIdx: number;
  fps: number;
  words: TimedWord[];
  layers: HyperframesLayerInput[];
}): ComputedFrameState {
  const safeFps = params.fps > 0 ? params.fps : 60;
  const safeFrame = Math.max(0, Math.floor(params.frameIdx));
  const timeMs = (safeFrame / safeFps) * 1000;

  const activeWordIdx = params.words.findIndex(
    (w) => timeMs >= w.start_ms && timeMs <= w.end_ms
  );
  const fallbackIdx =
    activeWordIdx >= 0
      ? activeWordIdx
      : params.words.reduce((acc, w, idx) => (timeMs >= w.start_ms ? idx : acc), 0);

  const activeLayerStates = params.layers.map((layer) => {
    const template = findHyperframesTemplate(layer.template_id);
    const windowSize = Math.max(2, Number(layer.props?.windowSize) || 5);
    const chunkStart = Math.floor(Math.max(0, fallbackIdx) / windowSize) * windowSize;
    const chunkWords = params.words.slice(chunkStart, chunkStart + windowSize);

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

  return {
    frameIdx: safeFrame,
    fps: safeFps,
    timeMs: Number(timeMs.toFixed(3)),
    activeLayerStates,
  };
}

/**
 * Renders a `ComputedFrameState` into a standalone transparent SVG string ready
 * for Canvas 2D `drawImage` or FFmpeg RGBA overlay piping at up to 4K (`3840x2160`).
 */
export function renderFrameToSvg(
  state: ComputedFrameState,
  width = 1920,
  height = 1080
): string {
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
