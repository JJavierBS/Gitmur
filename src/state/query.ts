import { QueryClient } from "@tanstack/react-query";
import type { IpcError } from "../ipc/types";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => count < 1 && (err as Partial<IpcError>)?.kind === "network",
    },
  },
});

type Listener = (path: string, reason: RefreshReason) => void;
export type RefreshReason = "local" | "external" | "remote";
const listeners = new Set<Listener>();

/** Subscribe to "repository data is stale" notifications (graph caches use it). */
export function onRepoRefresh(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Marks every cached read of the repository stale and tells non-query caches to refetch. */
export function refreshRepo(path: string, reason: RefreshReason = "local"): void {
  void queryClient.invalidateQueries({ queryKey: ["repo", path] });
  for (const l of listeners) l(path, reason);
}

export function errorMessage(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  const e = err as Partial<IpcError> & { message?: string };
  return e.message ?? String(err);
}

export function errorKind(err: unknown): IpcError["kind"] | null {
  return ((err as Partial<IpcError>)?.kind as IpcError["kind"]) ?? null;
}
