import type { Account, ChecksSummary, ForgeKind, PrColumn, PullRequest } from "../../ipc/types";
import { age } from "../../lib/time";

export type Provider = "all" | ForgeKind;

export const BOARD_COLUMNS: { id: Exclude<PrColumn, "closed">; title: string }[] = [
  { id: "draft", title: "Draft" },
  { id: "awaitingReview", title: "Awaiting review" },
  { id: "changesRequested", title: "Changes requested" },
  { id: "approved", title: "Approved · ready" },
];

export const FORGE_LABEL: Record<ForgeKind, string> = { github: "GitHub", bitbucket: "Bitbucket" };
export const FORGE_SHORT: Record<ForgeKind, string> = { github: "GH", bitbucket: "BB" };

/** Stable identity of a PR across refreshes and forges (numbers repeat between forges). */
export const prKey = (pr: Pick<PullRequest, "forge" | "number">) => `${pr.forge}:${pr.number}`;

export function parsePrKey(key: string): { forge: ForgeKind; number: number } | null {
  const m = /^(github|bitbucket):(\d+)$/.exec(key);
  return m ? { forge: m[1] as ForgeKind, number: Number(m[2]) } : null;
}

/**
 * Order inside a column: what changed since you looked first, then what waits on you, then the
 * most recently updated. Ties fall back to the number so the order is total and stable.
 */
export function rankPrs(list: readonly PullRequest[]): PullRequest[] {
  return [...list].sort(
    (a, b) =>
      Number(b.changedSinceSeen) - Number(a.changedSinceSeen) ||
      Number(b.reviews.requestedFromMe) - Number(a.reviews.requestedFromMe) ||
      b.updatedAt - a.updatedAt ||
      b.number - a.number ||
      a.forge.localeCompare(b.forge),
  );
}

export function byProvider(list: readonly PullRequest[], provider: Provider): PullRequest[] {
  return provider === "all" ? [...list] : list.filter((p) => p.forge === provider);
}

/** The four board columns, each ranked. Closed and merged PRs are not on the board. */
export function groupColumns(list: readonly PullRequest[], provider: Provider = "all"): Record<Exclude<PrColumn, "closed">, PullRequest[]> {
  const out = { draft: [], awaitingReview: [], changesRequested: [], approved: [] } as Record<Exclude<PrColumn, "closed">, PullRequest[]>;
  for (const p of byProvider(list, provider)) if (p.column !== "closed") out[p.column].push(p);
  for (const k of Object.keys(out) as (keyof typeof out)[]) out[k] = rankPrs(out[k]);
  return out;
}

/** Grid position of `key` among `columns` (arrays of keys), or null. */
export function locate(columns: readonly string[][], key: string | null): { col: number; row: number } | null {
  if (!key) return null;
  for (let c = 0; c < columns.length; c++) {
    const r = columns[c]!.indexOf(key);
    if (r >= 0) return { col: c, row: r };
  }
  return null;
}

/** j/k inside a column; past either end it stays put. Starts at the first strip when nothing is selected. */
export function moveVertical(columns: readonly string[][], key: string | null, delta: number): string | null {
  const at = locate(columns, key);
  if (!at) return columns.find((c) => c.length)?.[0] ?? null;
  const col = columns[at.col]!;
  return col[Math.max(0, Math.min(col.length - 1, at.row + delta))] ?? key;
}

/** h/l to the nearest non-empty column in that direction, keeping the row where possible. */
export function moveHorizontal(columns: readonly string[][], key: string | null, delta: -1 | 1): string | null {
  const at = locate(columns, key);
  if (!at) return columns.find((c) => c.length)?.[0] ?? null;
  for (let c = at.col + delta; c >= 0 && c < columns.length; c += delta) {
    const col = columns[c]!;
    if (col.length) return col[Math.min(at.row, col.length - 1)]!;
  }
  return key;
}

/** Keeps a selection alive across refreshes: same PR if still there, else the strip at its old place. */
export function reconcileSelection(prev: readonly string[][], next: readonly string[][], key: string | null): string | null {
  if (key && locate(next, key)) return key;
  const at = locate(prev, key);
  if (at) {
    const col = next[at.col] ?? [];
    if (col.length) return col[Math.min(at.row, col.length - 1)]!;
  }
  return next.find((c) => c.length)?.[0] ?? null;
}

export function checksText(c: ChecksSummary): { text: string; tone: "good" | "bad" | "wait" | "none" } {
  if (c.state === "none" || !c.total) return { text: "no checks", tone: "none" };
  if (c.state === "failed") return { text: `${c.failed} failing`, tone: "bad" };
  if (c.state === "pending") return { text: `running ${c.passed}/${c.total}`, tone: "wait" };
  if (c.state === "skipped") return { text: "skipped", tone: "none" };
  return { text: `${c.passed}/${c.total} passed`, tone: "good" };
}

export function reviewText(pr: PullRequest): { text: string; tone: "bad" | "me" | "plain" } {
  if (pr.state === "draft") return { text: "draft", tone: "plain" };
  if (pr.state === "merged") return { text: "merged", tone: "plain" };
  if (pr.state === "closed") return { text: "closed", tone: "plain" };
  if (pr.reviews.changesRequested) return { text: "changes requested", tone: "bad" };
  if (pr.reviews.requestedFromMe) return { text: "you are requested", tone: "me" };
  const n = pr.reviews.approvals;
  return { text: n ? `${n} approval${n === 1 ? "" : "s"}` : "no reviews yet", tone: "plain" };
}

/** "you" for the connected account on that forge, the login otherwise. */
export function who(login: string, forge: ForgeKind, accounts: readonly Account[] | undefined): string {
  return accounts?.some((a) => a.kind === forge && a.username === login) ? "you" : login;
}

/** "12m ago", "just now". */
export function ago(time: number, now?: number): string {
  const a = age(time, now);
  return a === "now" ? "just now" : `${a} ago`;
}
