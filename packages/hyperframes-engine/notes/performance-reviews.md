# Performance Reviews — DSA Expert Notes for Other Owners

> DSA scope owns `packages/hyperframes-engine`. This file reviews the
> queue/scheduler/caching code that lives in other owners' areas. No files
> outside `packages/hyperframes-engine` were edited; each note names the
> owning file and a suggested action for its owner.

## 1. Render queue — `services/control-api/src/models/RenderJobQueue.js` (control-api owner)

What is good (keep):

- Claim query is `ORDER BY priority ASC, id ASC ... FOR UPDATE SKIP LOCKED` —
  correct non-blocking lease claim; workers never pile up on one row.
- `claimLeases` clamps `limit` to 1–20, lease TTL is 2 min, expired leases are
  reclaimable in the same query.
- SSE event history is capped at 200 events per job (`list.shift()`), so the
  in-process ring buffer cannot grow without bound.

Risks / suggestions:

1. **No priority aging → starvation.** A steady stream of `priority < 10`
   jobs can starve a `priority = 10` (default) job indefinitely, because
   ordering is purely `priority ASC, id ASC`. Consider aging: e.g. order by
   `priority ASC, created_at ASC` already approximates FIFO within a tier,
   but a low-priority job that has waited > N minutes should be promoted
   (one extra `UPDATE ... SET priority = priority - 1 WHERE created_at <
   ...` sweep, or a computed effective-priority in the claim query).
2. **Claim batch vs scene fan-out.** `claimLeases` defaults to 2 jobs per
   claim; each job then loads all its scenes (`SELECT ... ORDER BY scene_idx`).
   A many-scene 4K job can hold a worker long past the 2-min lease while
   other workers idle. If long jobs are observed timing out leases, split
   lease renewal (heartbeat `checkpoint`) or claim by scene count, not job
   count.
3. `jobEventsBus.setMaxListeners(200)` — fine for now; if concurrent SSE
   subscribers grow past ~200 jobs, this warns. It is a warning, not a cap.

No change requested for this milestone; (1) is the only item worth a ticket.

## 2. Device AI runtime — `apps/studio/src/features/device-ai/deviceAiRuntime.ts` (studio owner)

What is good (keep):

- `MAX_LOCAL_AUDIO_SECONDS = 600` OOM cap and `CHUNK1_BENCHMARK_CEILING_MS
  = 4000` with a 30-day server fallback pin are implemented exactly as the
  plan specifies, and the Run #1-cloud / Run #2-local split avoids the 170 MB
  ONNX cold-start stall.
- `singleStemVocalSubtract` is a single linear pass with clamping; 25%
  compute claim holds (one stem + subtraction instead of full separation).
- `prefetchOnnxWeightsIdle` respects `goodConnection()` (save-data / slow
  effective types) and degrades to `setTimeout` where `requestIdleCallback`
  is absent.

Risks / suggestions:

1. **`hasWarmOnnxWeights` opens CacheStorage on every call.** `caches.open`
   per invocation is cheap but not free on the hot path (every Run #2
   decision). Cache the opened `Cache` handle in module scope, falling back
   to re-open on error.
2. **Fallback pin is sticky for 30 days with no early re-probe.** If the
   device is upgraded (or the benchmark was a one-off thermal throttle), the
   user stays on cloud for a month. Consider a re-probe affordance (e.g. a
   "Retry on-device" button that clears the pin and re-benchmarks chunk 1).
3. `memoryWeightCache` (the in-memory `Set`) is never pruned. It holds only
   URL strings, so the leak is negligible — no action, just noted.
4. `executeZeroStallDeviceAi` awaits `localRunner()` fully before checking
   `chunk1Ms > 4000`. If chunk 1 is slow but the rest of the job is already
   running locally, the fallback only applies to the *next* run. That
   matches the plan ("benchmark auto-fallback"), but confirm the product
   intent: a slow chunk 1 does not abort the in-flight local job.

## 3. TTS stitching — `packages/shared-contract/src/voiceSettings.ts` (shared-contract owner)

What is good (keep):

- `splitTextForProsodyStitching` splits on sentence/paragraph boundaries,
  keeps 500-char `previous_text`/`next_text` context windows, and caps
  requests with `previous_request_ids`/`next_request_ids` (max 3) — matches
  the 100,000-char stitching requirement. The engine-side scheduler in
  `packages/hyperframes-engine/src/dialogueScheduler.ts` consumes its
  output and enforces the same caps (100k total, 200 turns, 10k/turn).

Risks / suggestions:

1. **Mid-word split fallback.** A single sentence longer than
   `maxChunkChars` with no sentence terminators is hard-sliced every
   `maxChunkChars` characters (`sentence.slice(i, i + maxChunkChars)`),
   which can cut a word — and an acting tag like `[whispers]` — in half.
   Prefer a word-boundary fallback: slice at the last space before the
   limit, and never split inside `[...]` tags.
2. **Regex cost is fine, but `match` allocates the whole sentence array.**
   For a 100,000-char script that is ~40 chunks; negligible. No action.
3. `previous_text`/`next_text` are capped at 500 chars by the splitter
   while the schema allows 5,000 — the tighter bound is the safer one.
   Keep it; do not "fix" to 5,000 without a prosody-quality reason.

## 4. Hyperframes caching strategy (this package — implemented)

- `seekToFrame`: O(log n) binary search over a WeakMap-cached timeline
  index + O(1) template Map + bounded LRU (128 frames / 64 MiB) for
  computed states; SVG strings memoised per state object (WeakMap).
- `FrameRenderQueue`: binary-heap priority queue (preview > export >
  prefetch), dedupe by frame, byte-capped at 8 x 4K RGBA frames
  (~256 MiB); prefetch is evicted first under pressure.
- `HyperframesPlayer`: sandboxed iframe no longer reloads per frame —
  static `srcDoc` per theme, frames pushed via `postMessage`; rAF clock
  anchored to a start timestamp (no delta-accumulation drift).
- `dialogueScheduler`: deterministic multi-voice scheduling with overlap
  shifting, 120 ms default turn gap, 100k-char / 200-turn / 10k-per-turn
  caps, and `previous/next_request_ids` stitching chains.

## 5. Open questions for the user / orchestrator

- Is the 120 ms default dialogue turn gap acceptable, or should it be
  voice-dependent (e.g. longer after `[pause]` / `[breath]` tags)?
- Should the render-queue priority-aging suggestion (§1.1) be a ticket for
  the control-api owner, or is strict priority ordering the intended
  product behaviour?
- Headless 4K export currently rasterises via SVG → Canvas 2D `drawImage`
  in the browser/desktop. True 60fps 4K *export* throughput (frames/sec
  through FFmpeg) still needs a benchmark on the target machine; the
  in-engine guard (3,600 seeks over a 20k-word timeline in ~285 ms on this
  VM) covers seek cost only, not rasterisation.
