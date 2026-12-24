import { useQuery } from "@tanstack/react-query";
import { api } from "../../ipc/api";
import type { ForgeKind, IssueFilter, PrFilter } from "../../ipc/types";
import { useApp } from "../../state/app";
import { queryClient } from "../../state/query";

/**
 * Forge reads live under ["forge", repo, ...] rather than ["repo", repo, ...]: local writes
 * refresh every repo query, and those must not turn into network round trips to the forge.
 */
export const forgeKeys = {
  all: (repo: string) => ["forge", repo] as const,
  prs: (repo: string, filter: PrFilter) => ["forge", repo, "prs", filter] as const,
  pr: (repo: string, forge: ForgeKind, n: number) => ["forge", repo, "pr", forge, n] as const,
  prDiff: (repo: string, forge: ForgeKind, n: number) => ["forge", repo, "prDiff", forge, n] as const,
  issues: (repo: string, filter: IssueFilter) => ["forge", repo, "issues", filter] as const,
  issueBoard: (repo: string) => ["forge", repo, "issues", "board"] as const,
  issue: (repo: string, forge: ForgeKind, n: number) => ["forge", repo, "issue", forge, n] as const,
};

const noRetry = { retry: false as const, refetchOnWindowFocus: false };

function useRefetchInterval(): number | false {
  const minutes = useApp((s) => s.settings?.fetchIntervalMinutes ?? 0);
  return minutes > 0 ? minutes * 60_000 : false;
}

export function usePrList(repo: string, filter: PrFilter, enabled = true) {
  const interval = useRefetchInterval();
  return useQuery({ queryKey: forgeKeys.prs(repo, filter), queryFn: () => api.listPrs(repo, filter), staleTime: 60_000, refetchInterval: interval, enabled, ...noRetry });
}

export function usePrDetail(repo: string, forge: ForgeKind, n: number) {
  return useQuery({ queryKey: forgeKeys.pr(repo, forge, n), queryFn: () => api.prDetail(repo, forge, n), staleTime: 30_000, ...noRetry });
}

export function usePrDiff(repo: string, forge: ForgeKind, n: number) {
  return useQuery({ queryKey: forgeKeys.prDiff(repo, forge, n), queryFn: () => api.prDiff(repo, forge, n), staleTime: 5 * 60_000, ...noRetry });
}

export function useIssueList(repo: string, filter: IssueFilter, enabled = true) {
  const interval = useRefetchInterval();
  return useQuery({ queryKey: forgeKeys.issues(repo, filter), queryFn: () => api.listIssues(repo, filter), staleTime: 60_000, refetchInterval: interval, enabled, ...noRetry });
}

export function useIssueBoard(repo: string) {
  const interval = useRefetchInterval();
  return useQuery({ queryKey: forgeKeys.issueBoard(repo), queryFn: () => api.issueBoard(repo), staleTime: 60_000, refetchInterval: interval, ...noRetry });
}

export function useIssueDetail(repo: string, forge: ForgeKind | null, n: number | null) {
  return useQuery({
    queryKey: forgeKeys.issue(repo, forge ?? "github", n ?? -1),
    queryFn: () => api.issueDetail(repo, forge!, n!),
    enabled: !!forge && n !== null,
    staleTime: 30_000,
    ...noRetry,
  });
}

export function refreshForge(repo: string, what?: "prs" | "issues") {
  return queryClient.invalidateQueries({ queryKey: what ? ["forge", repo, what] : forgeKeys.all(repo) });
}

/** After an account change every forge read may answer differently. */
export function accountsChanged() {
  void queryClient.invalidateQueries({ queryKey: ["accounts"] });
  void queryClient.invalidateQueries({ queryKey: ["forge"] });
}
