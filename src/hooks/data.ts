import { useQuery } from "@tanstack/react-query";
import { api } from "../ipc/api";
import type { DiffSource, GraphScope, Oid, RefInfo } from "../ipc/types";
import { BranchColors } from "../lib/lanes";
import { useApp } from "../state/app";

export const keys = {
  info: (r: string) => ["repo", r, "info"] as const,
  refs: (r: string) => ["repo", r, "refs"] as const,
  status: (r: string) => ["repo", r, "status"] as const,
  stashes: (r: string) => ["repo", r, "stashes"] as const,
  journal: (r: string) => ["repo", r, "journal"] as const,
  lines: (r: string, scope: GraphScope, start: number, generation: number | null) => ["repo", r, "lines", scope, start, generation] as const,
  commit: (r: string, oid: Oid) => ["repo", r, "commit", oid] as const,
  commitDiff: (r: string, oid: Oid, path: string) => ["repo", r, "commitDiff", oid, path] as const,
  workingDiff: (r: string, path: string, source: DiffSource) => ["repo", r, "workingDiff", path, source] as const,
  stashDiff: (r: string, index: number, path: string) => ["repo", r, "stashDiff", index, path] as const,
};

export const useRepoInfo = (repo: string) => useQuery({ queryKey: keys.info(repo), queryFn: () => api.repoInfo(repo) });
export const useRefs = (repo: string) => useQuery({ queryKey: keys.refs(repo), queryFn: () => api.listRefs(repo) });
export const useStatus = (repo: string) => useQuery({ queryKey: keys.status(repo), queryFn: () => api.workingStatus(repo) });
export const useStashes = (repo: string) => useQuery({ queryKey: keys.stashes(repo), queryFn: () => api.listStashes(repo) });
export const useJournal = (repo: string) => useQuery({ queryKey: keys.journal(repo), queryFn: () => api.journal(repo) });

export const useCommitDetail = (repo: string, oid: Oid | null) =>
  useQuery({ queryKey: keys.commit(repo, oid ?? ""), queryFn: () => api.commitDetail(repo, oid!), enabled: !!oid, staleTime: Infinity });

export const useCommitFileDiff = (repo: string, oid: Oid | null, path: string | null) =>
  useQuery({ queryKey: keys.commitDiff(repo, oid ?? "", path ?? ""), queryFn: () => api.commitFileDiff(repo, oid!, path!), enabled: !!oid && !!path, staleTime: Infinity });

export const useWorkingDiff = (repo: string, path: string | null, source: DiffSource) =>
  useQuery({ queryKey: keys.workingDiff(repo, path ?? "", source), queryFn: () => api.workingDiff(repo, path!, source), enabled: !!path, staleTime: 0 });

export const useStashDiff = (repo: string, index: number | null, path: string | null) =>
  useQuery({ queryKey: keys.stashDiff(repo, index ?? -1, path ?? ""), queryFn: () => api.stashFileDiff(repo, index!, path!), enabled: index !== null && !!path });

export const useSettings = () => useQuery({ queryKey: ["settings"], queryFn: api.getSettings, staleTime: Infinity });
export const useRecents = () => useQuery({ queryKey: ["recents"], queryFn: api.recentRepos });
export const useAccounts = () => useQuery({ queryKey: ["accounts"], queryFn: api.accounts, retry: false, staleTime: 60_000 });

const paletteOf = new WeakMap<readonly RefInfo[], BranchColors>();
const NO_REFS: readonly RefInfo[] = [];

/** Line colors of the open repository, the same ones the graph uses. */
export function useBranchColors(): BranchColors {
  const repo = useApp((s) => s.repo);
  const refs = useQuery({ queryKey: keys.refs(repo ?? ""), queryFn: () => api.listRefs(repo!), enabled: !!repo }).data ?? NO_REFS;
  let colors = paletteOf.get(refs);
  if (!colors) {
    colors = new BranchColors(refs.filter((r) => r.kind === "local").map((r) => r.short), refs.find((r) => r.isHead)?.short ?? null);
    paletteOf.set(refs, colors);
  }
  return colors;
}
