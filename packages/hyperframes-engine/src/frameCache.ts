/**
 * Bounded LRU cache with byte accounting — the caching layer for computed
 * frames and rendered SVG strings.
 *
 * 4K frames are big: one 3840x2160 RGBA frame is 33,177,600 bytes, and an SVG
 * string for a wordy caption layer can be several KiB. An unbounded cache
 * (or a `Map` that only grows) would OOM a long headless export, so every
 * cache here enforces both an entry cap and a byte cap and evicts
 * least-recently-used entries first. Byte sizes are supplied by the caller
 * (e.g. `svg.length * 2` for a UTF-16 JS string, `width * height * 4` for a
 * raster frame) so the accounting matches what is actually retained.
 */

export interface LruCacheOptions {
  maxEntries: number;
  /** Byte cap; defaults to Infinity (entry cap only). */
  maxBytes?: number;
  /** Byte size of a value; defaults to 0 (entry cap only). */
  byteSize?: (value: unknown) => number;
}

export class LruCache<V> {
  readonly maxEntries: number;
  readonly maxBytes: number;
  private readonly byteSize: (value: V) => number;
  private readonly map = new Map<string, { value: V; bytes: number }>();
  private bytes = 0;

  constructor(options: LruCacheOptions) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.byteSize = (options.byteSize as (value: V) => number) ?? (() => 0);
  }

  get size(): number {
    return this.map.size;
  }

  get bytesUsed(): number {
    return this.bytes;
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, value: V): void {
    const bytes = Math.max(0, Math.floor(this.byteSize(value)));
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.map.delete(key);
    }
    // A single value larger than the whole budget cannot be retained; store
    // nothing rather than evicting the entire cache for one entry.
    if (bytes > this.maxBytes && this.maxBytes !== Number.POSITIVE_INFINITY) return;
    this.map.set(key, { value, bytes });
    this.bytes += bytes;
    this.evict();
  }

  delete(key: string): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  keys(): string[] {
    return [...this.map.keys()];
  }

  private evict(): void {
    while (
      (this.map.size > this.maxEntries || this.bytes > this.maxBytes) &&
      this.map.size > 0
    ) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      const entry = this.map.get(oldest.value);
      if (entry) this.bytes -= entry.bytes;
      this.map.delete(oldest.value);
    }
  }
}

/** Bytes of one RGBA raster frame at the given resolution. */
export function estimateFrameBytes(width: number, height: number, bytesPerPixel = 4): number {
  return Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)) * bytesPerPixel;
}

export const MAX_4K_FRAME_BYTES = estimateFrameBytes(3840, 2160); // 33,177,600
export const MAX_1080P_FRAME_BYTES = estimateFrameBytes(1920, 1080); // 8,294,400

/** Default budget for the seek-state cache: 128 frames, 64 MiB of SVG text. */
export const DEFAULT_FRAME_CACHE_MAX_ENTRIES = 128;
export const DEFAULT_FRAME_CACHE_MAX_BYTES = 64 * 1024 * 1024;
