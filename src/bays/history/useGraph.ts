import { useEffect, useSyncExternalStore } from "react";
import { api } from "../../ipc/api";
import type { GraphScope } from "../../ipc/types";
import { ChunkCache, type ChunkCacheSnapshot } from "../../lib/chunkCache";
import { onRepoRefresh } from "../../state/query";
import { useHistory } from "./store";

const CHUNK = 400;
const caches = new Map<string, ChunkCache>();
const visible = new Map<string, [number, number]>();

export function graphCache(repo: string, scope: GraphScope): ChunkCache {
  const key = `${repo}\u0000${scope}`;
  let c = caches.get(key);
  if (!c) {
    c = new ChunkCache((start, count) => api.graphChunk(repo, scope, start, count), CHUNK);
    caches.set(key, c);
  }
  return c;
}

export function setVisibleRange(repo: string, scope: GraphScope, from: number, to: number) {
  visible.set(`${repo}\u0000${scope}`, [from, to]);
}

onRepoRefresh((path, reason) => {
  for (const [key, cache] of caches) {
    if (!key.startsWith(`${path}\u0000`)) continue;
    const [from, to] = visible.get(key) ?? [0, CHUNK - 1];
    const before = new Set<string>();
    for (let i = 0; i < Math.min(60, cache.getSnapshot().total ?? 0); i++) {
      const r = cache.getRow(i);
      if (r) before.add(r.oid);
    }
    const chunks = cache.chunksFor(Math.max(0, from), Math.max(from, to));
    void cache.refresh(chunks.length ? chunks : [0]).then(() => {
      if (reason !== "remote" || !before.size) return;
      const fresh: string[] = [];
      for (let i = 0; i < 60; i++) {
        const r = cache.getRow(i);
        if (r && !before.has(r.oid)) fresh.push(r.oid);
      }
      if (fresh.length) useHistory.getState().addFresh(fresh);
    });
  }
});

export function useGraph(repo: string, scope: GraphScope): { cache: ChunkCache; snap: ChunkCacheSnapshot } {
  const cache = graphCache(repo, scope);
  const snap = useSyncExternalStore(cache.subscribe, cache.getSnapshot);
  useEffect(() => {
    if (snap.total === null) void cache.ensure(0, CHUNK - 1);
  }, [cache, snap.total]);
  return { cache, snap };
}
