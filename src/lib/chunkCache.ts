import type { GraphChunk, GraphRow } from "../ipc/types";

export type ChunkFetcher = (start: number, count: number) => Promise<GraphChunk>;

export interface ChunkCacheSnapshot {
  generation: number | null;
  total: number | null;
  maxLanes: number;
  version: number;
}

/**
 * Sparse cache of graph rows fetched in fixed-size chunks. A chunk that arrives with a newer
 * generation drops everything else (the layout was rebuilt); chunks from an older generation are
 * discarded. Least recently used chunks are evicted past `maxChunks` so a 1M-row history stays
 * bounded in memory.
 */
export class ChunkCache {
  readonly chunkSize: number;
  readonly maxChunks: number;
  private fetcher: ChunkFetcher;
  private chunks = new Map<number, GraphRow[]>();
  private inflight = new Map<number, Promise<void>>();
  private failed = new Map<number, unknown>();
  private listeners = new Set<() => void>();
  private snap: ChunkCacheSnapshot = { generation: null, total: null, maxLanes: 1, version: 0 };
  private epoch = 0;

  constructor(fetcher: ChunkFetcher, chunkSize = 400, maxChunks = 64) {
    this.fetcher = fetcher;
    this.chunkSize = chunkSize;
    this.maxChunks = maxChunks;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): ChunkCacheSnapshot => this.snap;

  private bump(patch: Partial<ChunkCacheSnapshot> = {}) {
    this.snap = { ...this.snap, ...patch, version: this.snap.version + 1 };
    for (const l of this.listeners) l();
  }

  chunkIndexOf(row: number): number {
    return Math.floor(row / this.chunkSize);
  }

  /** Chunk indices covering rows [from, to], clamped to the known total. */
  chunksFor(from: number, to: number): number[] {
    const total = this.snap.total;
    const last = total === null ? to : Math.min(to, total - 1);
    if (last < from || from < 0) return from === 0 && total === null ? [0] : [];
    const out: number[] = [];
    for (let c = this.chunkIndexOf(from); c <= this.chunkIndexOf(last); c++) out.push(c);
    return out;
  }

  getRow(index: number): GraphRow | undefined {
    const c = this.chunks.get(this.chunkIndexOf(index));
    return c?.[index % this.chunkSize];
  }

  hasChunk(c: number): boolean {
    return this.chunks.has(c);
  }

  errorOf(c: number): unknown {
    return this.failed.get(c);
  }

  get loadedChunks(): number[] {
    return [...this.chunks.keys()];
  }

  /** Loads every chunk touching rows [from, to] that is not cached or in flight. */
  ensure(from: number, to: number): Promise<void> {
    const wanted = this.chunksFor(from, to);
    for (const c of wanted) {
      const rows = this.chunks.get(c);
      if (rows) {
        this.chunks.delete(c);
        this.chunks.set(c, rows);
      }
    }
    return Promise.all(wanted.filter((c) => !this.chunks.has(c)).map((c) => this.load(c))).then(() => undefined);
  }

  private load(c: number): Promise<void> {
    const existing = this.inflight.get(c);
    if (existing) return existing;
    const epoch = this.epoch;
    const p = this.fetcher(c * this.chunkSize, this.chunkSize)
      .then((chunk) => {
        if (epoch !== this.epoch) return;
        this.accept(c, chunk);
      })
      .catch((err: unknown) => {
        if (epoch !== this.epoch) return;
        this.failed.set(c, err);
        this.bump();
      })
      .finally(() => {
        if (this.inflight.get(c) === p) this.inflight.delete(c);
      });
    this.inflight.set(c, p);
    return p;
  }

  /** Stores a fetched chunk, applying the generation rules. Exposed for tests. */
  accept(c: number, chunk: GraphChunk): void {
    const gen = this.snap.generation;
    if (gen !== null && chunk.generation < gen) return;
    if (gen !== null && chunk.generation > gen) {
      this.chunks.clear();
      this.failed.clear();
    }
    this.failed.delete(c);
    this.chunks.set(c, chunk.rows);
    while (this.chunks.size > this.maxChunks) {
      const oldest = this.chunks.keys().next().value as number;
      this.chunks.delete(oldest);
    }
    this.bump({ generation: chunk.generation, total: chunk.total, maxLanes: Math.max(1, chunk.maxLanes) });
  }

  /** Forgets everything; the next `ensure` refetches. Keeps total so the list does not collapse. */
  reset(): void {
    this.epoch++;
    this.chunks.clear();
    this.inflight.clear();
    this.failed.clear();
    this.bump();
  }

  /**
   * Refetches the given chunks without clearing first, so rows stay on screen until the new
   * generation lands. Used after the backend reports a ref change.
   */
  refresh(visible: number[]): Promise<void> {
    this.epoch++;
    this.inflight.clear();
    const targets = visible.length ? visible : [0];
    return Promise.all(targets.map((c) => this.load(c))).then(() => {
      for (const c of [...this.chunks.keys()]) if (!targets.includes(c)) this.chunks.delete(c);
      this.bump();
    });
  }
}
