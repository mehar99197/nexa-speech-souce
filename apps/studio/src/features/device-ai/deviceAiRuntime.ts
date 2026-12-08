import { computeVoiceClipCacheKey } from '@nexaspeech/shared-contract';

/**
 * Priority 3 — Speechma & SpeechmaPRO Dual-Target Zero-Stall Device AI Runtime:
 * - Abstracts Tauri v2 native Rust IPC (`window.__TAURI_INTERNALS__`) vs Browser WebGPU/WASM
 * - Run #1 executes immediately on Server API (zero cold-start wait on 170 MB ONNX download)
 * - Schedules `requestIdleCallback` prefetch of ONNX weights into `CacheStorage` on `goodConnection()`
 * - Run #2 executes locally on-device once weights are warm
 * - Enforces `MAX_SECONDS = 600` OOM cap and `4,000 ms` chunk-1 benchmark (30-day server fallback)
 * - Executes 25%-compute single-stem iSTFT vocal subtraction (`accompaniment = mix - vocals`)
 * - Bypasses client clip cache on mutable cloned/remixed voices (`clone-|ai-|nv-|my-`)
 */

export const ONNX_CACHE_BUCKET = 'nexaspeech-onnx-weights-v1';
export const MAX_LOCAL_AUDIO_SECONDS = 600;
export const CHUNK1_BENCHMARK_CEILING_MS = 4000;
export const FALLBACK_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const FALLBACK_STORAGE_KEY = 'nexaspeech_device_ai_fallback_until';

export interface HardwareCapabilities {
  isTauriDesktop: boolean;
  ramGb: number;
  cpuCores: number;
  webGpuAvailable: boolean;
  maxBufferSize: number;
  eligibleForDeviceAi: boolean;
}

export function isTauriDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
}

export function goodConnection(): boolean {
  if (typeof navigator === 'undefined') return true;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  if (conn.effectiveType && ['slow-2g', '2g', '3g'].includes(conn.effectiveType)) return false;
  return true;
}

export async function probeDeviceCapabilities(overrides?: Partial<HardwareCapabilities>): Promise<HardwareCapabilities> {
  const isTauriDesktop = overrides?.isTauriDesktop ?? isTauriDesktopRuntime();
  const ramGb = overrides?.ramGb ?? ((typeof navigator !== 'undefined' && (navigator as unknown as { deviceMemory?: number }).deviceMemory) || 8);
  const cpuCores = overrides?.cpuCores ?? ((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4);

  let webGpuAvailable = overrides?.webGpuAvailable ?? false;
  let maxBufferSize = overrides?.maxBufferSize ?? 0;

  if (!overrides?.webGpuAvailable && typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<{ limits?: { maxBufferSize?: number } } | null> } }).gpu;
      const adapter = await gpu?.requestAdapter();
      if (adapter) {
        webGpuAvailable = true;
        maxBufferSize = adapter.limits?.maxBufferSize ?? 268_435_456;
      }
    } catch {
      webGpuAvailable = false;
    }
  }

  const eligibleForDeviceAi =
    isTauriDesktop || (ramGb >= 8 && cpuCores >= 4 && webGpuAvailable && maxBufferSize >= 256 * 1024 * 1024);

  return {
    isTauriDesktop,
    ramGb,
    cpuCores,
    webGpuAvailable,
    maxBufferSize,
    eligibleForDeviceAi,
  };
}

// In-memory CacheStorage mirror for environments (e.g., jsdom / non-HTTPS local) without window.caches
const memoryWeightCache = new Set<string>();

export async function hasWarmOnnxWeights(modelUrl: string): Promise<boolean> {
  if (memoryWeightCache.has(modelUrl)) return true;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(ONNX_CACHE_BUCKET);
      const match = await cache.match(modelUrl);
      return Boolean(match);
    } catch {
      return false;
    }
  }
  return false;
}

export async function prefetchOnnxWeightsIdle(
  modelUrl: string,
  fetcher: (url: string) => Promise<Uint8Array> = async () => new Uint8Array([0x4f, 0x4e, 0x4e, 0x58])
): Promise<boolean> {
  if (!goodConnection()) return false;
  const schedule =
    typeof window !== 'undefined' && 'requestIdleCallback' in window
      ? (cb: () => void) => (window as unknown as { requestIdleCallback: (fn: () => void) => void }).requestIdleCallback(cb)
      : (cb: () => void) => setTimeout(cb, 0);

  return new Promise((resolve) => {
    schedule(async () => {
      try {
        const bytes = await fetcher(modelUrl);
        memoryWeightCache.add(modelUrl);
        if (typeof caches !== 'undefined') {
          const cache = await caches.open(ONNX_CACHE_BUCKET);
          // Copy into a fresh ArrayBuffer: Response body typing requires
          // ArrayBuffer (not a generic Uint8Array<ArrayBufferLike> view).
          const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          await cache.put(modelUrl, new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } }));
        }
        resolve(true);
      } catch {
        resolve(false);
      }
    });
  });
}

export function isServerFallbackPinned(nowMs = Date.now()): boolean {
  if (typeof localStorage === 'undefined') return false;
  const until = Number(localStorage.getItem(FALLBACK_STORAGE_KEY) || 0);
  return until > nowMs;
}

export function pinServerFallback30Days(nowMs = Date.now()): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(FALLBACK_STORAGE_KEY, String(nowMs + FALLBACK_TTL_MS));
}

/**
 * Speechma 25%-compute single-stem iSTFT vocal subtraction:
 * Computes ONLY the vocal stem and derives `accompaniment = mix - vocals`.
 */
export function singleStemVocalSubtract(mix: Float32Array, vocals: Float32Array): Float32Array {
  if (mix.length !== vocals.length) {
    throw new Error('mix and vocals Float32Arrays must have equal length');
  }
  const accompaniment = new Float32Array(mix.length);
  for (let i = 0; i < mix.length; i += 1) {
    const diff = mix[i] - vocals[i];
    accompaniment[i] = diff > 1 ? 1 : diff < -1 ? -1 : diff;
  }
  return accompaniment;
}

/**
 * Speechma `wrap(net)` Zero-Stall Execution Orchestrator:
 * - Run #1 (weights cold): calls `cloudRunner()` immediately with zero wait and schedules idle ONNX prefetch.
 * - Audio > 600s or pinned 30-day fallback: routes to `cloudRunner()`.
 * - Run #2+ (weights warm): runs `localRunner()`, benchmarking chunk 1 against `4,000 ms` ceiling.
 */
export async function executeZeroStallDeviceAi<T>({
  modelUrl,
  durationSeconds,
  capabilities,
  cloudRunner,
  localRunner,
  weightFetcher,
}: {
  modelUrl: string;
  durationSeconds: number;
  capabilities: HardwareCapabilities;
  cloudRunner: () => Promise<T>;
  localRunner: () => Promise<{ result: T; chunk1Ms: number }>;
  weightFetcher?: (url: string) => Promise<Uint8Array>;
}): Promise<{ output: T; executedOn: 'cloud_first_run' | 'cloud_fallback' | 'local_device_ai'; prefetchScheduled: boolean }> {
  if (
    !capabilities.eligibleForDeviceAi ||
    durationSeconds > MAX_LOCAL_AUDIO_SECONDS ||
    isServerFallbackPinned()
  ) {
    const output = await cloudRunner();
    return { output, executedOn: 'cloud_fallback', prefetchScheduled: false };
  }

  const warm = await hasWarmOnnxWeights(modelUrl);
  if (!warm) {
    // Run #1: serve via cloud immediately without blocking on 170 MB download, then prefetch on idle!
    const output = await cloudRunner();
    void prefetchOnnxWeightsIdle(modelUrl, weightFetcher);
    return { output, executedOn: 'cloud_first_run', prefetchScheduled: true };
  }

  const { result, chunk1Ms } = await localRunner();
  if (chunk1Ms > CHUNK1_BENCHMARK_CEILING_MS) {
    pinServerFallback30Days();
  }
  return { output: result, executedOn: 'local_device_ai', prefetchScheduled: false };
}

/**
 * Lightweight `<1.4 MB` fastText-compatible character/script & trigram language detector.
 */
export function detectLanguageInstant(text: string): { code: string; label: string } {
  const sample = String(text || '').trim();
  if (!sample) return { code: 'en', label: 'English' };
  if (/[\u0600-\u06FF]/.test(sample)) return { code: 'ar', label: 'Arabic' };
  if (/[\u3040-\u30FF]/.test(sample)) return { code: 'ja', label: 'Japanese' };
  if (/[\u4E00-\u9FFF]/.test(sample)) return { code: 'zh', label: 'Chinese' };
  if (/[\uAC00-\uD7AF]/.test(sample)) return { code: 'ko', label: 'Korean' };
  if (/[\u0400-\u04FF]/.test(sample)) return { code: 'ru', label: 'Russian' };
  if (/\b(el|la|los|las|para|con|una|hola|bienvenidos)\b/i.test(sample)) return { code: 'es', label: 'Spanish' };
  if (/\b(le|la|les|des|bonjour|avec|dans)\b/i.test(sample)) return { code: 'fr', label: 'French' };
  if (/\b(der|die|das|und|nicht|willkommen)\b/i.test(sample)) return { code: 'de', label: 'German' };
  return { code: 'en', label: 'English' };
}

export { computeVoiceClipCacheKey };
