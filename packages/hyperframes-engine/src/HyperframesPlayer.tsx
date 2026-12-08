import React, { useEffect, useMemo, useState } from 'react';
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
 * 60fps `<nexa-hyperframes>` Kinetic Caption & Lower-Third Overlay Engine.
 * Supports both direct inline SVG overlay and opaque-origin `<iframe sandbox="allow-scripts">`
 * isolation with explicit theme propagation (for Safari iframe color-scheme parity).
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

  useEffect(() => {
    setInternalMs(currentTimeMs);
  }, [currentTimeMs]);

  useEffect(() => {
    if (!playing) return undefined;
    let rafId = 0;
    let lastTs = performance.now();
    const maxEndMs = words.length > 0 ? Math.max(...words.map((w) => w.end_ms)) + 500 : 5000;

    const tick = (now: number) => {
      const delta = now - lastTs;
      lastTs = now;
      setInternalMs((prev) => (prev + delta > maxEndMs ? 0 : prev + delta));
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, words]);

  const frameIdx = Math.floor((internalMs / 1000) * fps);
  const svgMarkup = useMemo(() => {
    const state = seekToFrame({ frameIdx, fps, words, layers });
    return renderFrameToSvg(state, width, height);
  }, [frameIdx, fps, words, layers, width, height]);

  if (sandboxIframe) {
    const srcDoc = `<!doctype html>
<html class="${theme}" style="color-scheme:${theme};margin:0;padding:0;background:transparent;overflow:hidden;">
<head><meta charset="utf-8"><meta name="color-scheme" content="light dark"></head>
<body style="margin:0;padding:0;background:transparent;display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">
${svgMarkup}
</body></html>`;
    return (
      <iframe
        title="NexaSpeech Hyperframes Overlay"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        data-hyperframes-frame={frameIdx}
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
