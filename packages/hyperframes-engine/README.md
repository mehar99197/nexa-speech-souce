# @nexaspeech/hyperframes-engine

60fps deterministic kinetic-caption & motion-overlay engine: 80 caption
templates, 64 lower-third templates, `seekToFrame(frameIdx)` SVG/Canvas 2D
rendering up to 4K (3840×2160).

## API

| Export | What it does |
|---|---|
| `seekToFrame({ frameIdx, fps, words, layers })` | Deterministic frame state. O(log n) word lookup via a cached timeline index, O(1) template lookup, bounded LRU memoisation (128 frames / 64 MiB). Treat returned states as immutable. |
| `renderFrameToSvg(state, width?, height?)` | Transparent SVG for Canvas 2D `drawImage` / FFmpeg RGBA overlay. Memoised per (state, resolution). |
| `CAPTION_TEMPLATES` / `LOWER_THIRD_TEMPLATES` / `findHyperframesTemplate(id)` | 80 + 64 templates; unknown ids fall back to the first caption. |
| `createTimelineIndex` / `getTimelineIndex` / `findActiveWordIndex` | Binary-search word lookup. Input is sorted once; unsorted input is copied and stably sorted. Words are treated as immutable after indexing. |
| `LruCache`, `estimateFrameBytes`, `MAX_4K_FRAME_BYTES` | Bounded cache with entry + byte caps; one 4K RGBA frame = 33,177,600 bytes. |
| `RenderPriorityQueue` / `FrameRenderQueue` | Binary-heap render queue: `preview` > `export` > `prefetch`, deduped, byte-capped (default 8 × 4K frames ≈ 256 MiB), prefetch evicted first. |
| `scheduleDialogueTurns(turns)` | Deterministic multi-voice dialogue schedule: overlap-free, 120 ms default turn gap, 100,000-char total / 200-turn / 10,000-char-per-turn caps, `previous/next_request_ids` stitching chain. Consumes chunks from shared-contract's `splitTextForProsodyStitching`; it does not duplicate the splitter. |
| `HyperframesPlayer` | React 60fps player. Inline SVG mode or sandboxed `<iframe sandbox="allow-scripts">` mode (static `srcDoc` per theme; frames pushed via `postMessage`, no per-frame reload). Drift-free anchored rAF clock. |

## Performance notes

- 3,600 seeks (60 s of 60fps) over a 20,000-word timeline: ~285 ms on the
  dev VM (regression-guarded in `test/perf.test.mjs`).
- Cross-package reviews (render queue, device-AI runtime, TTS stitching):
  `notes/performance-reviews.md`.

## Tests

```bash
corepack pnpm --filter @nexaspeech/hyperframes-engine test
```
