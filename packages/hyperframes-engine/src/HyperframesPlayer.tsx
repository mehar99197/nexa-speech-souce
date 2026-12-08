import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  seekToFrame,
  renderFrameToSvg,
  type TimedWord,
  type HyperframesLayerInput,
} from './frameRenderer.js';

export interface HyperframesPlayerProps {
  words: TimedWord[];
  layers: HyperframesLayerInput[];
  fps?: number;
  currentTimeMs?: number;
  playing?: boolean;
  width?: number;
  height?: number;
  sandboxIframe?: boolean;
  theme?: 'dark' | 'light';
  className?: string;
}

/**
 * Static sandboxed document for `sandboxIframe` mode, built once per theme.
 *
 * Previous behaviour rebuilt `srcDoc` on every frame, which reloads the
 * whole iframe document ~60x/sec — layout thrash, flicker, and no chance of
 * holding 60fps. The document is now static per theme and the parent pushes
 * each new frame's SVG in with `postMessage`; the iframe swaps `innerHTML`
 * in place. The iframe stays `sandbox="allow-scripts"` with an opaque
 * origin, so the parent cannot reach into its DOM — the message channel is
 * the only path.
 */
function buildSandboxSrcDoc(theme: 'dark' | 'light'): string {
  return `<!doctype html>
<html class="${theme}" style="color-scheme:${theme};margin:0;padding:0;background:transparent;overflow:hidden;">
<head><meta charset="utf-8"><meta name="color-scheme" content="light dark"></head>
<body style="margin:0;padding:0;background:transparent;display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">
<div id="hf" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;"></div>
<script>
window.addEventListener('message', function (e) {
  if (!e.data || e.data.type !== 'nexa-hyperframes-frame') return;
  document.getElementById('hf').innerHTML = e.data.svg;
});
</script>
</body></html>`;
}

/**
 * 60fps `<nexa-hyperframes>` Kinetic Caption & Lower-Third Overlay Engine.
 * Supports both direct inline SVG overlay and opaque-origin `<iframe sandbox="allow-scripts">`
 * isolation with explicit theme propagation (for Safari iframe color-scheme parity).
 *
 * Perf notes:
 * - The rAF clock is anchored to a start timestamp instead of accumulating
 *   per-tick deltas, so playback does not drift over long sessions.
 * - `svgMarkup` is memoised on `frameIdx` (not on wall-clock ms), so React
 *   re-renders on frames that land inside the same 1/60s bucket for free.
 * - `maxEndMs` is computed with a single loop — the old
 *   `Math.max(...words.map(...))` allocated a throwaway array and could
 *   overflow the stack on very long scripts.
 */
export function HyperframesPlayer({
  words,
  layers,
  fps = 60,
  currentTimeMs = 0,
  playing = false,
  width = 1920,
  height = 1080,
  sandboxIframe = false,
  theme = 'dark',
  className = '',
}: HyperframesPlayerProps) {
  const [internalMs, setInternalMs] = useState(currentTimeMs);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // Anchor for drift-free playback: wall-clock start + timeline start.
  const anchorRef = useRef({ wallStart: 0, msStart: 0 });

  useEffect(() => {
    setInternalMs(currentTimeMs);
    anchorRef.current = { wallStart: performance.now(), msStart: currentTimeMs };
  }, [currentTimeMs]);

  useEffect(() => {
    if (!playing) return undefined;
    let rafId = 0;
    let maxEndMs = 5000;
    for (const w of words) {
      if (w.end_ms + 500 > maxEndMs) maxEndMs = w.end_ms + 500;
    }
    anchorRef.current = { wallStart: performance.now(), msStart: internalMs };

    const tick = (now: number) => {
      const { wallStart, msStart } = anchorRef.current;
      const next = msStart + (now - wallStart);
      setInternalMs(next > maxEndMs ? 0 : next);
      if (next > maxEndMs) {
        anchorRef.current = { wallStart: now, msStart: 0 };
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // `internalMs` intentionally excluded: re-anchoring on every tick would
    // defeat the drift-free clock. The anchor is reset by the effect above
    // when `playing` or `words` change, and by `currentTimeMs` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, words]);

  const frameIdx = Math.floor((internalMs / 1000) * fps);
  const sandboxSrcDoc = useMemo(() => buildSandboxSrcDoc(theme), [theme]);
  const svgMarkup = useMemo(() => {
    const state = seekToFrame({ frameIdx, fps, words, layers });
    return renderFrameToSvg(state, width, height);
  }, [frameIdx, fps, words, layers, width, height]);

  // Push frames into the sandboxed iframe without reloading its document.
  useEffect(() => {
    if (!sandboxIframe) return;
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'nexa-hyperframes-frame', svg: svgMarkup },
      '*',
    );
  }, [sandboxIframe, svgMarkup]);

  if (sandboxIframe) {
    return (
      <iframe
        ref={iframeRef}
        title="NexaSpeech Hyperframes Overlay"
        sandbox="allow-scripts"
        srcDoc={sandboxSrcDoc}
        data-hyperframes-frame={frameIdx}
        data-theme={theme}
        className={className}
        style={{
          width: '100%',
          height: '100%',
          border: 'none',
          pointerEvents: 'none',
          background: 'transparent',
        }}
      />
    );
  }

  return (
    <div
      data-testid="nexa-hyperframes-player"
      data-hyperframes-frame={frameIdx}
      className={className}
      style={{
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      dangerouslySetInnerHTML={{ __html: svgMarkup }}
    />
  );
}
