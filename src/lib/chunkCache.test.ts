import { describe, expect, it, vi } from "vitest";
import type { GraphChunk, GraphRow } from "../ipc/types";
import { ChunkCache } from "./chunkCache";

const row = (i: number): GraphRow => ({ oid: String(i), shortOid: String(i), summary: "", authorName: "", authorEmail: "", time: 0, parents: [], lane: 0, color: 0, upper: [], lower: [], refs: [], isMerge: false });
const chunk = (start: number, count: number, total: number, generation: number): GraphChunk => ({
  start,
  rows: Array.from({ length: Math.max(0, Math.min(count, total - start)) }, (_, k) => row(start + k)),
  total,
  maxLanes: 3,
  generation,
});

describe("ChunkCache", () => {
  it("computes the chunks covering a range and clamps to total", async () => {
    const fetcher = vi.fn((s: number, c: number) => Promise.resolve(chunk(s, c, 1000, 1)));
    const cache = new ChunkCache(fetcher, 400);
    expect(cache.chunksFor(0, 10)).toEqual([0]);
    await cache.ensure(0, 10);
    expect(cache.getSnapshot().total).toBe(1000);
    expect(cache.chunksFor(390, 2000)).toEqual([0, 1, 2]);
  });

  it("dedupes in-flight requests and serves rows", async () => {
    const fetcher = vi.fn((s: number, c: number) => Promise.resolve(chunk(s, c, 1_000_000, 1)));
    const cache = new ChunkCache(fetcher, 400);
    await Promise.all([cache.ensure(800, 900), cache.ensure(850, 860)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.getRow(812)!.oid).toBe("812");
    expect(cache.getRow(0)).toBeUndefined();
  });

  it("drops every chunk when a newer generation arrives and ignores older ones", () => {
    const cache = new ChunkCache(() => Promise.reject(new Error("unused")), 400);
    cache.accept(0, chunk(0, 400, 2000, 1));
    cache.accept(1, chunk(400, 400, 2000, 1));
    cache.accept(2, chunk(800, 400, 2001, 2));
    expect(cache.loadedChunks).toEqual([2]);
    expect(cache.getSnapshot().generation).toBe(2);
    cache.accept(0, chunk(0, 400, 2000, 1));
    expect(cache.hasChunk(0)).toBe(false);
  });

  it("evicts least recently used chunks past the cap", async () => {
    const cache = new ChunkCache((s, c) => Promise.resolve(chunk(s, c, 1_000_000, 1)), 400, 3);
    await cache.ensure(0, 0);
    await cache.ensure(400, 400);
    await cache.ensure(800, 800);
    await cache.ensure(0, 0);
    await cache.ensure(1200, 1200);
    expect(cache.loadedChunks.sort()).toEqual([0, 2, 3]);
  });

  it("records failures per chunk", async () => {
    const cache = new ChunkCache(() => Promise.reject({ kind: "io", message: "boom" }), 400);
    await cache.ensure(0, 10);
    expect(cache.errorOf(0)).toEqual({ kind: "io", message: "boom" });
  });
});
