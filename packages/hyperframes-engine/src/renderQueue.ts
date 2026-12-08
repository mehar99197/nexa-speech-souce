/**
 * Memory-bounded priority queue for frame rendering work (live preview and
 * headless 4K export).
 *
 * Priorities — lower rank renders first:
 *   0 `preview`  — the frame currently on screen; starving it drops the
 *                  visible frame rate, so it always jumps the queue.
 *   1 `export`   — headless export frames, in frame order.
 *   2 `prefetch` — look-ahead frames; first to be evicted under memory
 *                  pressure and never allowed to push out preview/export.
 *
 * OOM caps: every job declares its raster cost up front
 * (`width * height * 4` bytes; a 4K frame is 33,177,600 bytes). The queue
 * refuses to hold more than `maxBytes` of pending work (default 8 x 4K
 * frames ≈ 256 MiB) and evicts lowest-priority work first, so a burst of
 * prefetch enqueues can never grow the queue without bound.
 *
 * The heap itself is a binary heap: push/pop are O(log n), peek O(1).
 * `cancel` / eviction drain through the heap in O(n log n) but the queue is
 * small (tens of frames) and those paths are not hot.
 */

import { estimateFrameBytes, MAX_4K_FRAME_BYTES } from './frameCache.js';

export type RenderJobPriority = 'preview' | 'export' | 'prefetch';

export const RENDER_PRIORITY_RANK: Record<RenderJobPriority, number> = {
  preview: 0,
  export: 1,
  prefetch: 2,
};

export interface FrameRenderJob {
  /** Deterministic frame index at the job's fps. */
  frameIdx: number;
  priority: RenderJobPriority;
  width: number;
  height: number;
  /** Caller-supplied payload (layer set, scene id, ...). Kept opaque. */
  ref?: string;
}

interface HeapEntry {
  job: FrameRenderJob;
  /** Bytes of raster output this job will produce. */
  bytes: number;
  /** Monotonic tie-breaker: FIFO within equal (rank, frameIdx). */
  seq: number;
}

function compareEntries(a: HeapEntry, b: HeapEntry): number {
  const rankDiff =
    RENDER_PRIORITY_RANK[a.job.priority] - RENDER_PRIORITY_RANK[b.job.priority];
  if (rankDiff !== 0) return rankDiff;
  const frameDiff = a.job.frameIdx - b.job.frameIdx;
  if (frameDiff !== 0) return frameDiff;
  return a.seq - b.seq;
}

/** Minimal binary-heap priority queue (min-heap on `compareEntries`). */
export class RenderPriorityQueue {
  private heap: HeapEntry[] = [];
  private seqCounter = 0;

  get size(): number {
    return this.heap.length;
  }

  get isEmpty(): boolean {
    return this.heap.length === 0;
  }

  push(job: FrameRenderJob): void {
    const entry: HeapEntry = {
      job,
      bytes: estimateFrameBytes(job.width, job.height),
      seq: this.seqCounter,
    };
    this.seqCounter += 1;
    this.heap.push(entry);
    this.bubbleUp(this.heap.length - 1);
  }

  peek(): FrameRenderJob | undefined {
    return this.heap[0]?.job;
  }

  pop(): FrameRenderJob | undefined {
    if (this.heap.length === 0) return undefined;
    const top = this.heap[0];
    const last = this.heap.pop();
    if (this.heap.length > 0 && last) {
      this.heap[0] = last;
      this.bubbleDown(0);
    }
    return top.job;
  }

  /** Snapshot of pending jobs in drain order (does not mutate the queue). */
  toSortedArray(): FrameRenderJob[] {
    return [...this.heap].sort(compareEntries).map((e) => e.job);
  }

  clear(): void {
    this.heap.length = 0;
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compareEntries(this.heap[idx], this.heap[parent]) >= 0) break;
      [this.heap[idx], this.heap[parent]] = [this.heap[parent], this.heap[idx]];
      idx = parent;
    }
  }

  private bubbleDown(idx: number): void {
    for (;;) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < this.heap.length && compareEntries(this.heap[left], this.heap[smallest]) < 0) {
        smallest = left;
      }
      if (right < this.heap.length && compareEntries(this.heap[right], this.heap[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === idx) break;
      [this.heap[idx], this.heap[smallest]] = [this.heap[smallest], this.heap[idx]];
      idx = smallest;
    }
  }
}

/** Default queue budget: 8 pending 4K RGBA frames (~256 MiB). */
export const DEFAULT_RENDER_QUEUE_MAX_BYTES = 8 * MAX_4K_FRAME_BYTES;

export interface FrameRenderQueueStats {
  pendingJobs: number;
  pendingBytes: number;
  maxBytes: number;
  droppedJobs: number;
}

/**
 * Deduplicating, memory-bounded frame render queue.
 * Same (frameIdx, width, height, priority) enqueued twice renders once —
 * export loops and preview scrubbing both re-request the current frame.
 */
export class FrameRenderQueue {
  readonly maxBytes: number;
  private readonly queue = new RenderPriorityQueue();
  private readonly keys = new Set<string>();
  private pendingBytes = 0;
  private droppedJobs = 0;

  constructor(maxBytes: number = DEFAULT_RENDER_QUEUE_MAX_BYTES) {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
  }

  get size(): number {
    return this.queue.size;
  }

  get bytesUsed(): number {
    return this.pendingBytes;
  }

  /**
   * Enqueue a job. Returns true when the job is queued, false when it was a
   * duplicate or was dropped (single job larger than the whole budget, or
   * evicted immediately because nothing lower-priority could make room).
   */
  enqueue(job: FrameRenderJob): boolean {
    const key = queueKey(job);
    if (this.keys.has(key)) return false;
    const bytes = estimateFrameBytes(job.width, job.height);
    if (bytes > this.maxBytes) {
      this.droppedJobs += 1;
      return false;
    }
    this.makeRoom(bytes, job.priority);
    // After eviction there may still be no room (queue full of preview jobs
    // that outrank this one): drop rather than exceed the cap.
    if (this.pendingBytes + bytes > this.maxBytes) {
      this.droppedJobs += 1;
      return false;
    }
    this.queue.push(job);
    this.keys.add(key);
    this.pendingBytes += bytes;
    return true;
  }

  /** Next job in priority order, or undefined when empty. */
  dequeue(): FrameRenderJob | undefined {
    const job = this.queue.pop();
    if (!job) return undefined;
    this.keys.delete(queueKey(job));
    this.pendingBytes -= estimateFrameBytes(job.width, job.height);
    return job;
  }

  peek(): FrameRenderJob | undefined {
    return this.queue.peek();
  }

  /** Remove a pending job by frame + dimensions; true when one was removed. */
  cancel(frameIdx: number, width?: number, height?: number): boolean {
    const remaining = this.queue
      .toSortedArray()
      .filter(
        (j) =>
          !(
            j.frameIdx === frameIdx &&
            (width === undefined || j.width === width) &&
            (height === undefined || j.height === height)
          ),
      );
    const removed = remaining.length !== this.queue.size;
    if (!removed) return false;
    this.rebuild(remaining);
    return true;
  }

  clear(): void {
    this.queue.clear();
    this.keys.clear();
    this.pendingBytes = 0;
  }

  stats(): FrameRenderQueueStats {
    return {
      pendingJobs: this.queue.size,
      pendingBytes: this.pendingBytes,
      maxBytes: this.maxBytes,
      droppedJobs: this.droppedJobs,
    };
  }

  /**
   * Evict lowest-priority work until `bytes` fits. Eviction order: prefetch
   * first (highest frameIdx first within a rank, so near-term frames
   * survive), then export, never preview.
   */
  private makeRoom(bytes: number, incoming: RenderJobPriority): void {
    if (this.pendingBytes + bytes <= this.maxBytes) return;
    const incomingRank = RENDER_PRIORITY_RANK[incoming];
    const victims = this.queue
      .toSortedArray()
      .filter((j) => RENDER_PRIORITY_RANK[j.priority] > incomingRank)
      .sort((a, b) => b.frameIdx - a.frameIdx);
    const evicted = new Set<string>();
    let freed = 0;
    for (const victim of victims) {
      if (this.pendingBytes - freed + bytes <= this.maxBytes) break;
      evicted.add(queueKey(victim));
      freed += estimateFrameBytes(victim.width, victim.height);
      this.droppedJobs += 1;
    }
    if (evicted.size === 0) return;
    this.rebuild(this.queue.toSortedArray().filter((j) => !evicted.has(queueKey(j))));
  }

  private rebuild(jobs: FrameRenderJob[]): void {
    this.queue.clear();
    this.keys.clear();
    this.pendingBytes = 0;
    for (const job of jobs) {
      this.queue.push(job);
      this.keys.add(queueKey(job));
      this.pendingBytes += estimateFrameBytes(job.width, job.height);
    }
  }
}

function queueKey(job: FrameRenderJob): string {
  return `${job.priority}:${job.frameIdx}:${job.width}x${job.height}:${job.ref ?? ''}`;
}
