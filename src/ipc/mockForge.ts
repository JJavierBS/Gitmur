// Demo forge backend (GitHub and Bitbucket) for the browser build. Everything here is synthetic
// and stateful for the session: reviews move PRs between columns, comments append, merges go
// through plan/execute and fetch the demo repository afterwards, like the app layer does.
import type * as T from "./types";
import type { MockHost } from "./mock";
import { diffLines } from "./demo/linediff";
import { GRAPH_ROWS_BASE, GRAPH_ROWS_WORK, KEYCHAIN_OURS, ROW_WINDOW_TEST, mutate, synthFile } from "./demo/content";

const NOW = Math.floor(Date.now() / 1000);
const M = 60;
const H = 3600;
const D = 86400;
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const OWNER = "gitmur-dev";
const REPO = "tauri-git-client";
const ME: Record<T.ForgeKind, string> = { github: "alexm", bitbucket: "alex.moreno" };
const FORGE_NAME: Record<T.ForgeKind, string> = { github: "GitHub", bitbucket: "Bitbucket" };

/** `?forge=` flags for screenshots and manual checks: both, none, stale, error, project. */
function flags(): Set<string> {
  try {
    return new Set((new URLSearchParams(globalThis.location?.search ?? "").get("forge") ?? "").split(",").filter(Boolean));
  } catch {
    return new Set();
  }
}

class ForgeError {
  constructor(
    readonly kind: T.IpcError["kind"],
    readonly message: string,
  ) {}
}
const fail = (kind: T.IpcError["kind"], message: string): never => {
  throw new ForgeError(kind, message);
};

// accounts

let accounts: T.Account[] = [];
function initAccounts() {
  const f = flags();
  accounts = f.has("none") ? [] : [{ kind: "github", username: ME.github, source: "keychain" }];
  if (f.has("both")) accounts.push({ kind: "bitbucket", username: ME.bitbucket, source: "keychain" });
}
initAccounts();
const connected = (k: T.ForgeKind) => accounts.some((a) => a.kind === k);
function requireAccount(k: T.ForgeKind) {
  if (!connected(k)) fail("noAccount", `No ${FORGE_NAME[k]} account is connected. Add a token in Settings.`);
}

// pull requests

interface DemoPr {
  forge: T.ForgeKind;
  number: number;
  title: string;
  state: T.PrState;
  author: string;
  source: string;
  target: string;
  createdAt: number;
  updatedAt: number;
  checks: T.Check[];
  reviewers: T.Reviewer[];
  requestedFromMe: boolean;
  involvesMe: boolean;
  changedSinceSeen: boolean;
  changeNote: string | null;
  body: string;
  commits: number;
  threads: T.ReviewThread[];
  mergeable: boolean | null;
  mergeMethods: T.MergeMethod[];
  diff: () => T.FileDiff[];
}

const GH_CHECKS = ["build-macos", "build-linux", "lint", "test", "bundle-size"];
const BB_CHECKS = ["pipeline: build", "pipeline: test", "pipeline: lint", "pipeline: package"];
function checks(names: string[], states: T.CheckState[], detail: Record<string, string> = {}): T.Check[] {
  return names.map((name, i) => ({ name, state: states[i] ?? "passed", url: `https://ci.example.invalid/${encodeURIComponent(name)}`, detail: detail[name] ?? null }));
}
const allPassed = (names: string[]) => checks(names, names.map(() => "passed"));

let commentSeq = 1;
const comment = (author: string, body: string, ago: number): T.Comment => ({ id: `c${commentSeq++}`, author, body, createdAt: NOW - ago });
let threadSeq = 1;
const thread = (path: string | null, line: number | null, comments: T.Comment[], extra: Partial<T.ReviewThread> = {}): T.ReviewThread => ({
  id: `t${threadSeq++}`,
  path,
  line,
  resolved: false,
  outdated: false,
  comments,
  ...extra,
});

function fileDiff(path: string, before: string[] | null, after: string[] | null): T.FileDiff {
  return {
    path,
    oldPath: null,
    status: before === null ? "added" : after === null ? "deleted" : "modified",
    binary: false,
    tooLarge: false,
    hunks: diffLines(before ?? [], after ?? []),
  };
}
const synthEdit = (path: string, seed: string, regions = 2) => {
  const base = synthFile(path, `pr:${seed}`);
  return fileDiff(path, base, mutate(base, `pr:${seed}`, regions));
};

const RANK_BASE = `import { fuzzy } from "./fuzzy";
import type { Item } from "./types";

/**
 * Ranks palette items for a query. Exact prefix matches come first, then fuzzy
 * matches by score. Groups keep their order (actions, branches, commits).
 */

const GROUP_ORDER = ["actions", "branches", "pullRequests", "issues", "commits"];

function groupIndex(item: Item): number {
  const i = GROUP_ORDER.indexOf(item.group);
  return i < 0 ? GROUP_ORDER.length : i;
}

export function prefixFirst(a: Item, b: Item, q: string): number {
  return Number(b.label.startsWith(q)) - Number(a.label.startsWith(q));
}

export function rank(items: Item[], q: string) {
  const scored = items.map(item => ({
    item,
    score: fuzzy(item.label, q),
  }));
  scored.sort((a, b) => b.score - a.score);

  return scored.map(s => s.item);
}
`.split("\n");

const RANK_HEAD = `import { fuzzy } from "./fuzzy";
import { recency } from "./recency";
import type { Item } from "./types";

/**
 * Ranks palette items for a query. Exact prefix matches come first, then fuzzy
 * matches by score, nudged by how recently each item was used.
 */

const GROUP_ORDER = ["actions", "branches", "pullRequests", "issues", "commits"];

function groupIndex(item: Item): number {
  const i = GROUP_ORDER.indexOf(item.group);
  return i < 0 ? GROUP_ORDER.length : i;
}

export function prefixFirst(a: Item, b: Item, q: string): number {
  return Number(b.label.startsWith(q)) - Number(a.label.startsWith(q));
}

export function rank(items: Item[], q: string, lastUsed: Record<string, number> = {}) {
  const scored = items.map(item => ({
    item,
    score: fuzzy(item.label, q) * 0.8 + recency(item.id, lastUsed) * 0.2,
  }));
  // Ties broken by last use, so repeated actions stay on top
  scored.sort((a, b) => b.score - a.score || (lastUsed[b.item.id] ?? 0) - (lastUsed[a.item.id] ?? 0));

  return scored.map(s => s.item);
}
`.split("\n");

const RECENCY = `const HALF_LIFE = 1000 * 60 * 60 * 24 * 3;

/**
 * 1 for an item used just now, halving every three days. Items never used score 0,
 * so recency only reorders items the user has actually run.
 */
export function recency(id: string, lastUsed: Record<string, number>, at = Date.now()): number {
  const last = lastUsed[id];
  if (!last) return 0;
  return Math.exp(-(at - last) / HALF_LIFE);
}
`.split("\n");

const RANK_TEST = `import { describe, expect, it } from "vitest";
import { rank } from "./rank";

const item = (id: string, label: string) => ({ id, label, group: "actions" });

describe("rank", () => {
  it("keeps exact matches first", () => {
    const out = rank([item("a", "Rename branch"), item("b", "Rebase onto")], "reb");
    expect(out[0]!.id).toBe("b");
  });
  it("floats recently used items among equals", () => {
    const now = Date.now();
    const out = rank([item("a", "Fetch"), item("b", "Fetch all")], "fe", { b: now });
    expect(out[0]!.id).toBe("b");
  });
});
`.split("\n");

const KEYCHAIN_HEAD = `pub fn store_token(kind: ForgeKind, user: &str, token: &str) -> Result<()> {
    let entry = Entry::new_with_target(&target_for(kind), SERVICE, user)?;
    entry.set_password(token).map_err(Error::keychain)?;
    store_index(kind, user)?;
    Ok(())
}

fn target_for(kind: ForgeKind) -> String {
    // Secret Service on Linux keys entries by target; macOS ignores it.
    format!("gitmur.{}", kind.as_str())
}
`.split("\n");

const lineOf = (lines: string[], needle: string) => lines.findIndex((l) => l.includes(needle)) + 1;

function seedPrs(): DemoPr[] {
  const base = {
    target: "main",
    requestedFromMe: false,
    involvesMe: true,
    changedSinceSeen: false,
    changeNote: null,
    commits: 2,
    threads: [] as T.ReviewThread[],
    mergeable: true as boolean | null,
  };
  const gh = { forge: "github" as const, mergeMethods: ["merge", "squash", "rebase"] as T.MergeMethod[] };
  const bb = { forge: "bitbucket" as const, mergeMethods: ["merge", "squash"] as T.MergeMethod[] };
  return [
    {
      ...base,
      ...gh,
      number: 231,
      title: "Virtualize graph rows past 10k commits",
      state: "open",
      author: ME.github,
      source: "feature/graph-virtualization",
      createdAt: NOW - 3 * H,
      updatedAt: NOW - 4 * M,
      checks: checks(GH_CHECKS, ["passed", "passed", "passed", "pending", "pending"]),
      reviewers: [
        { login: "ana", state: "pending" },
        { login: "marc", state: "pending" },
      ],
      commits: 3,
      body: "Render only the rows inside the viewport plus an overscan that adapts to the window height.\n\nLane geometry is computed in the core and streamed in windows of 2,000 commits, so the graph stays responsive on 100k+ histories.\n\n- `clampOverscan` keeps at least 40 rows above and below\n- rows are keyed by oid, not sha (the field was renamed)\n\nTested on linux.git (1.3M commits).",
      diff: () => [
        fileDiff("src/ui/GraphRows.tsx", GRAPH_ROWS_BASE, GRAPH_ROWS_WORK),
        synthEdit("crates/git/src/graph/lanes.rs", "231", 2),
        fileDiff("src/ui/rowWindow.test.ts", null, ROW_WINDOW_TEST),
      ],
    },
    {
      ...base,
      ...gh,
      number: 229,
      title: "Diff viewer: syntax themes from the strip palette",
      state: "open",
      author: "lucia",
      source: "feat/diff-themes",
      createdAt: NOW - 26 * H,
      updatedAt: NOW - 40 * M,
      checks: allPassed(GH_CHECKS),
      reviewers: [
        { login: ME.github, state: "pending" },
        { login: "ana", state: "commented" },
      ],
      requestedFromMe: true,
      body: "Maps syntax token classes onto the lane ink colors so the diff reads like the rest of the board.\n\nNo new colors: every token uses an existing `--lane-*` variable.",
      threads: [thread("src/diff/theme.ts", 4, [comment("ana", "Could keywords use lane 0 instead of lane 1? Blue on blue paper is a bit faint.", 5 * H)])],
      diff: () => [synthEdit("src/diff/theme.ts", "229a", 3), synthEdit("src/diff/DiffLine.tsx", "229b", 1), synthEdit("src/styles/diff.css", "229c", 2)],
    },
    {
      ...base,
      ...gh,
      number: 228,
      title: "Store forge tokens in the OS keychain",
      state: "open",
      author: "marc",
      source: "fix/keychain-tokens",
      createdAt: NOW - 2 * D,
      updatedAt: NOW - 12 * M,
      checks: checks(GH_CHECKS, ["passed", "passed", "passed", "failed", "passed"], { test: "1 failed: keychain::tests::stores_token_linux (Secret Service not running in CI)" }),
      reviewers: [
        { login: "ana", state: "changesRequested" },
        { login: ME.github, state: "commented" },
      ],
      changedSinceSeen: true,
      changeNote: "checks went from passing to 1 failing",
      body: "Tokens move from the settings file into the keychain: Keychain on macOS, Secret Service on Linux.\n\nExisting tokens are migrated on first start and removed from the file.",
      threads: [
        thread("crates/forge/src/keychain.rs", 3, [
          comment("ana", "If `store_index` fails the password is already written. Can we write the index first?", 20 * H),
          comment("marc", "Good point, swapping them.", 18 * H),
        ]),
        thread("crates/forge/src/keychain.rs", 2, [comment(ME.github, "Does this still find tokens stored by 0.3?", 30 * H)], { outdated: true }),
      ],
      diff: () => [fileDiff("crates/forge/src/keychain.rs", KEYCHAIN_OURS, KEYCHAIN_HEAD), synthEdit("crates/forge/src/accounts.rs", "228", 2)],
    },
    {
      ...base,
      ...gh,
      number: 226,
      title: "Command palette: rank by recency",
      state: "open",
      author: "lucia",
      source: "feat/palette-recency",
      createdAt: NOW - 2.2 * D,
      updatedAt: NOW - 2 * H,
      checks: allPassed(GH_CHECKS),
      reviewers: [
        { login: "ana", state: "approved" },
        { login: "marc", state: "approved" },
      ],
      commits: 4,
      body: "Items you ran recently float up among matches of similar quality.\n\n```ts\nscore = fuzzy * 0.8 + recency * 0.2\n```\n\nRecency halves every three days, so the boost fades for things you stopped using. Exact prefix matches still win.",
      threads: [
        thread("src/palette/rank.ts", lineOf(RANK_HEAD, "scored.sort("), [
          comment("ana", 'Is 0.2 enough? Rebase was buried under "Rename branch" in my tests.', 3 * H),
          comment("lucia", "Bumped the test corpus; 0.2 keeps exact matches first. Added cases in rank.test.ts.", 2 * H),
        ]),
      ],
      diff: () => [fileDiff("src/palette/rank.ts", RANK_BASE, RANK_HEAD), fileDiff("src/palette/recency.ts", null, RECENCY), fileDiff("src/palette/rank.test.ts", null, RANK_TEST)],
    },
    {
      ...base,
      ...gh,
      number: 222,
      title: "Tag editor with annotation preview",
      state: "open",
      author: "jordi",
      source: "feat/tag-editor",
      createdAt: NOW - 3 * D,
      updatedAt: NOW - 20 * H,
      involvesMe: false,
      checks: allPassed(GH_CHECKS),
      reviewers: [{ login: "lucia", state: "pending" }],
      body: "Annotated tags get a message editor and a preview of the tag object before it is created.",
      diff: () => [synthEdit("src/bays/branches/TagEditor.tsx", "222", 3)],
    },
    {
      ...base,
      ...bb,
      number: 225,
      title: "Remote list with prune preview",
      state: "open",
      author: "ana",
      source: "feat/remotes-prune",
      createdAt: NOW - 30 * H,
      updatedAt: NOW - 3 * H,
      checks: allPassed(BB_CHECKS),
      reviewers: [
        { login: ME.bitbucket, state: "pending" },
        { login: "lucia", state: "pending" },
      ],
      requestedFromMe: true,
      body: "Lists remotes with their branches and shows what `fetch --prune` would remove before it runs.",
      diff: () => [synthEdit("src/bays/remotes/RemotesBay.tsx", "225", 3), synthEdit("crates/ops/src/fetch.rs", "225b", 1)],
    },
    {
      ...base,
      ...bb,
      number: 219,
      title: "Bitbucket pipelines in PR view",
      state: "draft",
      author: "jordi",
      source: "feat/bb-pipelines",
      createdAt: NOW - 5 * D,
      updatedAt: NOW - 1 * D,
      checks: [],
      reviewers: [{ login: ME.bitbucket, state: "pending" }],
      body: "Work in progress. Maps pipeline steps onto checks.\n\nTODO:\n- step logs link\n- manual steps",
      mergeable: null,
      diff: () => [synthEdit("crates/forge/src/bitbucket/pipelines.rs", "219", 2)],
    },
    {
      ...base,
      ...bb,
      number: 217,
      title: "Stash preview before apply",
      state: "open",
      author: "ana",
      source: "feat/stash-preview",
      createdAt: NOW - 6 * D,
      updatedAt: NOW - 2 * D,
      involvesMe: false,
      checks: allPassed(BB_CHECKS),
      reviewers: [{ login: "marc", state: "approved" }],
      body: "Shows the files a stash touches and predicts conflicts before applying it.",
      diff: () => [synthEdit("src/bays/stash/StashBay.tsx", "217", 2)],
    },
    {
      ...base,
      ...gh,
      number: 214,
      title: "Respect core.hooksPath when committing",
      state: "merged",
      author: "jordi",
      source: "fix/hooks-path",
      createdAt: NOW - 1 * D,
      updatedAt: NOW - 2.5 * H,
      checks: allPassed(GH_CHECKS),
      reviewers: [{ login: ME.github, state: "approved" }],
      body: "Commits run hooks from `core.hooksPath` when it is set.",
      diff: () => [synthEdit("crates/ops/src/staging.rs", "214", 1)],
    },
    {
      ...base,
      ...gh,
      number: 212,
      title: "Release 0.4",
      state: "merged",
      author: "ana",
      source: "release/0.4",
      createdAt: NOW - 2 * D,
      updatedAt: NOW - 5 * H,
      checks: allPassed(GH_CHECKS),
      reviewers: [{ login: "marc", state: "approved" }],
      body: "Rebase preview fix on detached HEAD and the 0.4.0 changelog.",
      diff: () => [synthEdit("CHANGELOG.md", "212", 2)],
    },
    {
      ...base,
      ...bb,
      number: 208,
      title: "Poll pipeline status every 30 s while a PR is open",
      state: "merged",
      author: "jordi",
      source: "feat/pipeline-poll",
      createdAt: NOW - 8 * D,
      updatedAt: NOW - 4 * D,
      checks: allPassed(BB_CHECKS),
      reviewers: [{ login: ME.bitbucket, state: "approved" }],
      body: "Polls only while the PR view is open.",
      diff: () => [synthEdit("crates/forge/src/bitbucket/poll.rs", "208", 1)],
    },
  ];
}

let prs: DemoPr[] = seedPrs();
const diffCache = new Map<string, T.FileDiff[]>();
let evolved = false;

function summarize(list: T.Check[]): T.ChecksSummary {
  const count = (s: T.CheckState) => list.filter((c) => c.state === s).length;
  const passed = count("passed");
  const failed = count("failed");
  const pending = count("pending");
  const skipped = count("skipped");
  const total = list.length;
  const state: T.CheckState = !total ? "none" : failed ? "failed" : pending ? "pending" : passed ? "passed" : skipped ? "skipped" : "none";
  return { state, total, passed, failed, pending };
}

function column(state: T.PrState, approvals: number, changesRequested: number): T.PrColumn {
  if (state === "draft") return "draft";
  if (state === "merged" || state === "closed") return "closed";
  if (changesRequested > 0) return "changesRequested";
  if (approvals > 0) return "approved";
  return "awaitingReview";
}

function toPr(d: DemoPr): T.PullRequest {
  const approvals = d.reviewers.filter((r) => r.state === "approved").length;
  const changesRequested = d.reviewers.filter((r) => r.state === "changesRequested").length;
  return {
    forge: d.forge,
    number: d.number,
    title: d.title,
    state: d.state,
    column: column(d.state, approvals, changesRequested),
    author: d.author,
    sourceBranch: d.source,
    targetBranch: d.target,
    url: d.forge === "github" ? `https://github.com/${OWNER}/${REPO}/pull/${d.number}` : `https://bitbucket.org/${OWNER}/${REPO}/pull-requests/${d.number}`,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    checks: summarize(d.checks),
    reviews: { approvals, changesRequested, requestedFromMe: d.requestedFromMe },
    mine: d.author === ME[d.forge],
    changedSinceSeen: d.changedSinceSeen,
    changeNote: d.changeNote,
  };
}

function findPr(forge: T.ForgeKind, number: number): DemoPr {
  requireAccount(forge);
  return prs.find((p) => p.forge === forge && p.number === number) ?? fail("notFound", `${FORGE_NAME[forge]} has no pull request #${number} in ${OWNER}/${REPO}.`);
}

function diffOf(d: DemoPr): T.FileDiff[] {
  const key = `${d.forge}:${d.number}`;
  let v = diffCache.get(key);
  if (!v) {
    v = d.diff();
    diffCache.set(key, v);
  }
  return v;
}

function changeOf(f: T.FileDiff): T.FileChange {
  let additions = 0;
  let deletions = 0;
  for (const h of f.hunks) for (const l of h.lines) l.kind === "add" ? additions++ : l.kind === "del" ? deletions++ : 0;
  return { path: f.path, oldPath: f.oldPath, status: f.status, additions, deletions, binary: f.binary };
}

/** A while into the session, refreshes bring news: CI on #231 finishes and #229 gets approved. */
function evolve() {
  if (evolved || now() - NOW < 45) return;
  evolved = true;
  const p231 = prs.find((p) => p.number === 231);
  if (p231) {
    p231.checks = allPassed(GH_CHECKS);
    p231.reviewers = [{ login: "ana", state: "approved" }, { login: "marc", state: "pending" }];
    p231.updatedAt = now();
    p231.changedSinceSeen = true;
    p231.changeNote = "checks went from running to passing; 1 new approval";
  }
  const p229 = prs.find((p) => p.number === 229);
  if (p229) {
    p229.threads.push(thread(null, null, [comment("lucia", "Switched keywords to lane 0 as suggested.", 0)]));
    p229.updatedAt = now();
    p229.changedSinceSeen = true;
    p229.changeNote = "new commits pushed; 1 new comment";
  }
}

function listPrs(filter: T.PrFilter): T.Cached<T.PullRequest[]> {
  if (!accounts.length) fail("noAccount", "Connect a GitHub or Bitbucket account to load pull requests.");
  evolve();
  const f = flags();
  const items = prs
    .filter((p) => connected(p.forge))
    .filter((p) => (filter === "merged" ? p.state === "merged" : (p.state === "open" || p.state === "draft") && (filter === "open" || p.involvesMe || p.author === ME[p.forge])))
    .map(toPr);
  const notes: string[] = [];
  if (f.has("error") && connected("bitbucket")) notes.push("Bitbucket answered 503 (service unavailable); its pull requests are from the last successful fetch");
  if (f.has("stale")) return { items, fetchedAt: now() - 12 * M, stale: true, error: "network: could not reach api.github.com" };
  return { items, fetchedAt: now() - 2 * M, stale: false, error: notes.length ? notes.join("; ") : null };
}

function prDetail(forge: T.ForgeKind, number: number): T.PrDetail {
  const d = findPr(forge, number);
  return {
    pr: toPr(d),
    body: d.body,
    commits: d.commits,
    headOid: null,
    files: diffOf(d).map(changeOf),
    checks: d.checks,
    reviewers: d.reviewers,
    threads: d.threads,
    mergeable: d.state === "open" ? d.mergeable : null,
    mergeMethods: d.mergeMethods,
  };
}

function submitReview(forge: T.ForgeKind, number: number, event: T.ReviewEvent, body: string) {
  const d = findPr(forge, number);
  const me = ME[forge];
  if (d.state === "merged" || d.state === "closed") fail("forge", `#${number} is ${d.state}; reviews are closed.`);
  if (d.author === me && event !== "comment") fail("forge", `You cannot ${event === "approve" ? "approve" : "request changes on"} your own pull request #${number}.`);
  if (event !== "approve" && !body.trim()) fail("invalid", event === "comment" ? "Write a comment first." : "Say what needs to change before requesting changes.");
  const state: T.ReviewState = event === "approve" ? "approved" : event === "requestChanges" ? "changesRequested" : "commented";
  const r = d.reviewers.find((x) => x.login === me);
  if (r) r.state = state;
  else d.reviewers.push({ login: me, state });
  d.requestedFromMe = false;
  d.involvesMe = true;
  if (body.trim()) d.threads.push(thread(null, null, [{ id: `c${commentSeq++}`, author: me, body: body.trim(), createdAt: now() }]));
  d.updatedAt = now();
}

function prComment(forge: T.ForgeKind, number: number, body: string, path: string | null, line: number | null, threadId: string | null): T.Comment {
  const d = findPr(forge, number);
  if (!body.trim()) fail("invalid", "The comment is empty.");
  const c: T.Comment = { id: `c${commentSeq++}`, author: ME[forge], body: body.trim(), createdAt: now() };
  if (threadId) {
    const t = d.threads.find((x) => x.id === threadId) ?? fail("notFound", "That thread no longer exists.");
    t.comments.push(c);
  } else d.threads.push(thread(path, path ? line : null, [c]));
  d.involvesMe = true;
  d.updatedAt = now();
  return c;
}

// merge through plan/execute

interface PendingMerge {
  clearance: T.Clearance;
  repo: string;
}
const pendingMerges = new Map<string, PendingMerge>();
let mergeSeq = 0;
const METHOD_NAME: Record<T.MergeMethod, string> = { merge: "merge commit", squash: "squash", rebase: "rebase" };
const item = (label: string, value: string, tone: T.Tone = "neutral"): T.ReadbackItem => ({ label, value, tone });

/** Mirrors the app layer's read-back for a PR merge (src-tauri merge.rs `assess`). */
export function assessMerge(detail: T.PrDetail, method: T.MergeMethod, deleteBranch: boolean): { readback: T.ReadbackItem[]; blocked: string | null } {
  const pr = detail.pr;
  let blocked: string | null = null;
  const block = (why: string) => {
    blocked ??= why;
  };
  const rb = [item("Pull request", `#${pr.number} ${pr.title}`), item("Into", `${pr.targetBranch} from ${pr.sourceBranch}`)];
  if (pr.state === "merged") block(`#${pr.number} is already merged`);
  else if (pr.state === "closed") block(`#${pr.number} is closed`);
  else if (pr.state === "draft") block(`#${pr.number} is still a draft`);
  if (!detail.mergeMethods.length || detail.mergeMethods.includes(method)) rb.push(item("Method", METHOD_NAME[method]));
  else {
    rb.push(item("Method", `${METHOD_NAME[method]} is not allowed here`, "danger"));
    block(`the ${METHOD_NAME[method]} method is not allowed on this repository`);
  }
  const c = pr.checks;
  if (c.state === "failed") {
    rb.push(item("Checks", `${c.failed} of ${c.total} failing`, "danger"));
    block(`checks on #${pr.number} are failing`);
  } else if (c.state === "pending") rb.push(item("Checks", `${c.pending} still running`, "warn"));
  else if (c.state === "passed") rb.push(item("Checks", `${c.passed} of ${c.total} passed`, "good"));
  else rb.push(item("Checks", "none reported"));
  const r = pr.reviews;
  if (r.changesRequested > 0) {
    rb.push(item("Reviews", r.changesRequested === 1 ? "1 reviewer requests changes" : `${r.changesRequested} reviewers request changes`, "danger"));
    block(`changes were requested on #${pr.number}`);
  } else if (r.approvals > 0) rb.push(item("Reviews", r.approvals === 1 ? "1 approval" : `${r.approvals} approvals`, "good"));
  else rb.push(item("Reviews", "no approvals yet", "warn"));
  if (detail.mergeable === false) {
    rb.push(item("Mergeable", "conflicts with the target branch", "danger"));
    block(`#${pr.number} has conflicts with ${pr.targetBranch}`);
  } else if (detail.mergeable === true) rb.push(item("Mergeable", "yes", "good"));
  else rb.push(item("Mergeable", "the forge has not decided yet", "warn"));
  rb.push(deleteBranch ? item("Branch", `${pr.sourceBranch} is deleted on the forge`, "warn") : item("Branch", `${pr.sourceBranch} is kept`));
  return { readback: rb, blocked };
}

function planMerge(repo: string, op: T.Operation): T.Clearance {
  if (op.kind !== "mergePullRequest") return fail("invalid", "Not a pull request merge.");
  const detail = prDetail(op.forge, op.number);
  const { readback, blocked } = assessMerge(detail, op.method, op.deleteBranch);
  const id = `forge-merge-${++mergeSeq}`;
  const clearance: T.Clearance = {
    id,
    operation: op,
    title: `MERGE PR #${op.number} INTO ${detail.pr.targetBranch} (${METHOD_NAME[op.method].toUpperCase()})`,
    readback,
    undo: `the merge happens on ${FORGE_NAME[op.forge]}; undo it there by reverting the merge, Gitmur cannot move the remote back`,
    blocked,
    destructive: op.deleteBranch,
    needsNetwork: true,
  };
  pendingMerges.set(id, { clearance, repo });
  return clearance;
}

/** What the demo repository offers beyond MockHost; used to fetch after a merge like the app does. */
interface DemoRepoOps {
  info(): T.RepoInfo;
  plan?(op: T.Operation): T.Clearance;
  execute?(id: string): Promise<T.OpOutcome>;
  refs?: Map<string, string>;
}

async function executeMerge(repo: string, id: string, host: MockHost): Promise<T.OpOutcome> {
  const p = pendingMerges.get(id) ?? fail("staleClearance", "This clearance expired. Plan the merge again.");
  pendingMerges.delete(id);
  if (p.repo !== repo) fail("invalid", "This clearance belongs to another repository.");
  if (p.clearance.blocked) fail("blocked", p.clearance.blocked);
  const op = p.clearance.operation as Extract<T.Operation, { kind: "mergePullRequest" }>;
  const d = findPr(op.forge, op.number);
  host.emit("op-progress", { line: `merging #${op.number} on ${FORGE_NAME[op.forge]}` });
  await sleep(450);
  d.state = "merged";
  d.updatedAt = now();
  d.changedSinceSeen = false;
  d.changeNote = null;
  let message = `Merged #${op.number} into ${d.target} (${METHOD_NAME[op.method]})${op.deleteBranch ? `; deleted ${d.source} on ${FORGE_NAME[op.forge]}` : ""}`;
  host.emit("op-progress", { line: "fetching" });
  const r = host.repo(repo) as unknown as DemoRepoOps | null;
  if (r?.plan && r.execute) {
    try {
      const c = r.plan({ kind: "fetch", remote: null, prune: op.deleteBranch });
      await r.execute(c.id);
      // The demo fetch does not prune; drop the remote-tracking ref the forge just deleted.
      if (op.deleteBranch) r.refs?.delete(`refs/remotes/origin/${d.source}`);
    } catch (e) {
      message += ` (fetch afterwards failed: ${(e as { message?: string }).message ?? String(e)})`;
    }
  }
  host.emit("repo-changed", { path: repo, refs: true, index: false, worktree: false } satisfies T.RepoChanged);
  const info = r?.info() ?? host.repo(repo)?.info() ?? fail("notARepo", `${repo} is not open.`);
  return { journalId: null, message, stopped: false, repo: info };
}

// issues

interface DemoIssue {
  forge: T.ForgeKind;
  number: number;
  title: string;
  state: T.IssueState;
  labels: T.Label[];
  assignees: string[];
  author: string;
  milestone: string | null;
  createdAt: number;
  updatedAt: number;
  body: string;
  comments: T.Comment[];
  link?: string;
  pull?: T.BoardPull;
}

const L = {
  bug: { name: "bug", color: "d73a4a" },
  forge: { name: "forge", color: "5319e7" },
  bitbucket: { name: "bitbucket", color: "0052cc" },
  safety: { name: "safety", color: "e99695" },
  git: { name: "git", color: "f1502f" },
  keyboard: { name: "keyboard", color: "c5def5" },
  linux: { name: "linux", color: "fbca04" },
  perf: { name: "perf", color: "0e8a16" },
  ux: { name: "ux", color: "bfdadc" },
  macos: { name: "macos", color: "d4c5f9" },
} satisfies Record<string, T.Label>;

function seedIssues(): DemoIssue[] {
  const gh = (n: number, title: string, labels: T.Label[], assignees: string[], author: string, ageDays: number, body: string, extra: Partial<DemoIssue> = {}): DemoIssue => ({
    forge: "github",
    number: n,
    title,
    state: "open",
    labels,
    assignees,
    author,
    milestone: null,
    createdAt: NOW - ageDays * D,
    updatedAt: NOW - ageDays * D * 0.4,
    body,
    comments: [],
    ...extra,
  });
  return [
    gh(244, "Graph jumps on window resize", [L.bug], [ME.github], "ana", 2, "When the window is resized while scrolled past ~3,000 commits, the selected row jumps by a few hundred rows. Happens on both macOS and GNOME. Expected: the selected commit stays in view.\n\nSteps: open linux.git, scroll to 2019, resize the window narrower.", {
      milestone: "0.5",
      comments: [comment(ME.github, "Probably the row window recomputing from scrollTop before the new height is known.", 1 * D)],
    }),
    gh(240, "Bitbucket: draft PRs not shown", [L.forge, L.bitbucket], [ME.github], "jordi", 3, "Draft pull requests on Bitbucket Cloud never show up in the Draft column. The API returns them with `draft: true` since March.", { link: "feat/bb-pipelines", milestone: "0.5" }),
    gh(237, "Undo for cherry-pick", [L.safety], [ME.github], "marc", 4, "Cherry-picks are journaled but the rail says they cannot be undone. They should restore the branch like a reset does."),
    gh(233, "Respect core.hooksPath when committing", [L.git], ["marc"], "lucia", 5, "Hooks under a custom `core.hooksPath` are skipped by the commit composer.", {
      comments: [comment("marc", "Fixed in #214, waiting for the release.", 2 * H)],
      pull: { number: 214, title: "Respect core.hooksPath when committing", url: `https://github.com/${OWNER}/${REPO}/pull/214`, draft: false, branch: "fix/hooks-path" },
    }),
    gh(230, "Palette: show shortcut next to every action", [L.keyboard], ["lucia"], "ana", 8, "Some actions only show their shortcut in the shortcuts sheet. The palette row should always show it.", {
      link: "feat/palette-recency",
      pull: { number: 226, title: "Command palette: rank by recency", url: `https://github.com/${OWNER}/${REPO}/pull/226`, draft: false, branch: "feat/palette-recency" },
    }),
    gh(221, "AppImage: tray icon missing on GNOME", [L.linux], ["jordi"], "jordi", 9, "GNOME needs the AppIndicator extension; we should say so instead of failing silently."),
    gh(218, "Large diffs (>5 MB) freeze the viewer", [L.perf], ["ana"], "marc", 14, "Opening a 6 MB lockfile diff blocks the UI for several seconds. The guard should kick in before parsing.", { milestone: "0.5" }),
    gh(214, "Signed commits: show GPG / SSH status", [L.git], [], "lucia", 15, "The commit dock could show whether a commit is signed and by whom."),
    gh(209, "Remember last bay per repository", [L.ux], [], "ana", 21, "Switching repositories always lands in History. Reopen the bay that was last used in that repository."),
    gh(205, "Fetch interval setting ignored on macOS", [L.bug, L.macos], ["jordi"], "jordi", 30, "Background fetch never runs on macOS.", { state: "closed" }),
    gh(201, "Show ahead/behind in the branch list", [L.ux], [ME.github], "marc", 40, "Branches bay should show ahead/behind counts.", { state: "closed" }),
    {
      forge: "bitbucket",
      number: 31,
      title: "Pipeline step names truncated in the checks list",
      state: "open",
      labels: [{ name: "component: forge", color: null }, { name: "kind: bug", color: null }],
      assignees: [ME.bitbucket],
      author: "jordi",
      milestone: null,
      createdAt: NOW - 6 * D,
      updatedAt: NOW - 2 * D,
      body: "Long step names lose their suffix, which is usually the part that differs.",
      comments: [],
    },
  ];
}

let issues = seedIssues();

function slugify(title: string, max: number): string {
  let out = "";
  let pendingHyphen = false;
  for (const ch of title) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      if (pendingHyphen && out) out += "-";
      pendingHyphen = false;
      out += ch.toLowerCase();
    } else pendingHyphen = true;
  }
  return out.slice(0, max).replace(/-+$/, "");
}

/** Port of gitmur-forge `suggest_branch_name`. */
export function suggestBranchName(issue: Pick<T.Issue, "number" | "title" | "labels">): string {
  const fix = issue.labels.some((l) => /bug|fix/.test(l.name.toLowerCase()));
  const slug = slugify(issue.title, 40);
  return `${fix ? "fix/" : "feat/"}${issue.number}${slug ? `-${slug}` : ""}`;
}

function localBranches(repo: string, host: MockHost): string[] {
  return host.repo(repo)?.listRefs().filter((r) => r.kind === "local").map((r) => r.short) ?? [];
}

function toIssue(i: DemoIssue, locals: string[]): T.Issue {
  const byNumber = locals.find((b) => new RegExp(`(^|/)${i.number}-`).test(b));
  const linked = byNumber ?? (i.link && locals.includes(i.link) ? i.link : null);
  return {
    forge: i.forge,
    number: i.number,
    title: i.title,
    state: i.state,
    labels: i.labels,
    assignees: i.assignees,
    author: i.author,
    milestone: i.milestone,
    comments: i.comments.length,
    url: i.forge === "github" ? `https://github.com/${OWNER}/${REPO}/issues/${i.number}` : `https://bitbucket.org/${OWNER}/${REPO}/issues/${i.number}`,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    linkedBranch: linked,
  };
}

function findIssue(forge: T.ForgeKind, number: number): DemoIssue {
  requireAccount(forge);
  return issues.find((i) => i.forge === forge && i.number === number) ?? fail("notFound", `${FORGE_NAME[forge]} has no issue #${number} in ${OWNER}/${REPO}.`);
}

function listIssues(repo: string, filter: T.IssueFilter, host: MockHost): T.Cached<T.Issue[]> {
  if (!accounts.length) fail("noAccount", "Connect a GitHub or Bitbucket account to load issues.");
  const locals = localBranches(repo, host);
  const q = filter.search?.trim().toLowerCase() ?? "";
  const items = issues
    .filter((i) => connected(i.forge) && i.state === filter.state)
    .filter((i) => !filter.assignedToMe || i.assignees.includes(ME[i.forge]))
    .filter((i) => !filter.label || i.labels.some((l) => l.name === filter.label))
    .filter((i) => !q || i.title.toLowerCase().includes(q) || String(i.number) === q.replace(/^#/, "") || i.body.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.number - a.number)
    .map((i) => toIssue(i, locals));
  if (flags().has("stale")) return { items, fetchedAt: now() - 12 * M, stale: true, error: "network: could not reach api.github.com" };
  return { items, fetchedAt: now() - 2 * M, stale: false, error: null };
}

const DEMO_PROJECT: T.BoardProject = {
  id: "P1",
  title: "Gitmur roadmap",
  url: `https://github.com/orgs/${OWNER}/projects/1`,
  canEdit: true,
  statusField: "F1",
  statuses: ["Backlog", "Ready", "In progress", "In review", "Done"].map((name) => ({ id: name.toLowerCase(), name })),
};
const seedStatuses = () => new Map<number, string | null>([[244, "in progress"], [240, "in progress"], [237, "ready"], [233, "in review"], [230, "in review"], [221, "backlog"], [218, "ready"], [209, "backlog"], [205, "done"], [201, "done"]]);
let statuses = seedStatuses();

function issueBoard(repo: string, host: MockHost): T.Cached<T.IssueBoard[]> {
  if (!accounts.length) fail("noAccount", "Connect a GitHub or Bitbucket account to load issues.");
  const locals = localBranches(repo, host);
  const withProject = flags().has("project");
  const items = accounts.map((a): T.IssueBoard => {
    const mine = issues.filter((i) => i.forge === a.kind).sort((x, y) => y.updatedAt - x.updatedAt);
    return {
      forge: a.kind,
      projects: withProject && a.kind === "github" ? [DEMO_PROJECT] : [],
      openTotal: mine.filter((i) => i.state === "open").length,
      projectAccess: true,
      cards: mine.map((i) => ({
        issue: toIssue(i, locals),
        nodeId: `I${i.number}`,
        pull: i.pull ?? null,
        placements: withProject && i.forge === "github" && statuses.has(i.number) ? [{ project: "P1", item: `IT${i.number}`, status: statuses.get(i.number) ?? null }] : [],
      })),
    };
  });
  const stale = flags().has("stale");
  return { items, fetchedAt: now() - (stale ? 12 : 2) * M, stale, error: stale ? "network: could not reach api.github.com" : null };
}

// accounts

async function setToken(kind: T.ForgeKind, username: string, token: string): Promise<T.Account> {
  await sleep(350);
  const t = token.trim();
  if (!t) fail("invalid", "the token is empty");
  if (kind === "bitbucket" && !username.trim()) fail("invalid", "Bitbucket needs the email of your Atlassian account");
  if (kind === "bitbucket" && !username.includes("@")) fail("invalid", "Use the email of your Atlassian account, not the Bitbucket username.");
  if (t.length < 12) fail("forge", `${FORGE_NAME[kind]} rejected the token (401). Check that it was copied whole and has not expired.`);
  const account: T.Account = { kind, username: ME[kind], source: "keychain" };
  accounts = [...accounts.filter((a) => a.kind !== kind), account];
  return account;
}

// dispatch

export async function mockForgeInvoke(cmd: string, a: Record<string, unknown>, host: MockHost): Promise<unknown> {
  try {
    return await run(cmd, a, host);
  } catch (e) {
    if (e instanceof ForgeError) throw { kind: e.kind, message: e.message } satisfies T.IpcError;
    throw e;
  }
}

async function run(cmd: string, a: Record<string, unknown>, host: MockHost): Promise<unknown> {
  const forge = a.forge as T.ForgeKind;
  const number = Number(a.number);
  const repo = String(a.repo ?? "");
  switch (cmd) {
    case "accounts":
      return accounts;
    case "set_token":
      return setToken(a.kind as T.ForgeKind, String(a.username ?? ""), String(a.token ?? ""));
    case "remove_account":
      accounts = accounts.filter((x) => x.kind !== a.kind);
      return undefined;
    case "import_gh_cli": {
      await sleep(250);
      if (connected("github")) return accounts.find((x) => x.kind === "github") ?? null;
      const acc: T.Account = { kind: "github", username: ME.github, source: "gh" };
      accounts = [...accounts, acc];
      return acc;
    }
    case "list_prs":
      await sleep(180);
      return listPrs(a.filter as T.PrFilter);
    case "pr_detail":
      await sleep(120);
      return prDetail(forge, number);
    case "pr_diff":
      await sleep(120);
      return diffOf(findPr(forge, number));
    case "mark_pr_seen": {
      const d = findPr(forge, number);
      d.changedSinceSeen = false;
      d.changeNote = null;
      return undefined;
    }
    case "submit_review":
      await sleep(250);
      return submitReview(forge, number, a.event as T.ReviewEvent, String(a.body ?? ""));
    case "pr_comment":
      await sleep(200);
      return prComment(forge, number, String(a.body ?? ""), (a.path as string | null) ?? null, a.line === null || a.line === undefined ? null : Number(a.line), (a.threadId as string | null) ?? null);
    case "list_issues":
      await sleep(160);
      return listIssues(repo, a.filter as T.IssueFilter, host);
    case "issue_board":
      await sleep(160);
      return issueBoard(repo, host);
    case "move_issue": {
      await sleep(200);
      const to = a.to as T.BoardMove;
      statuses.set(Number(to.nodeId.slice(1)), to.status);
      return undefined;
    }
    case "issue_detail": {
      await sleep(100);
      const i = findIssue(forge, number);
      return { issue: toIssue(i, localBranches(repo, host)), body: i.body, comments: i.comments, suggestedBranch: suggestBranchName(i) } satisfies T.IssueDetail;
    }
    case "issue_comment": {
      await sleep(200);
      const i = findIssue(forge, number);
      const body = String(a.body ?? "").trim();
      if (!body) fail("invalid", "The comment is empty.");
      const c: T.Comment = { id: `c${commentSeq++}`, author: ME[forge], body, createdAt: now() };
      i.comments.push(c);
      i.updatedAt = now();
      return c;
    }
    case "set_issue_state": {
      await sleep(200);
      const i = findIssue(forge, number);
      i.state = a.state as T.IssueState;
      i.updatedAt = now();
      return undefined;
    }
    case "plan":
      return planMerge(repo, a.operation as T.Operation);
    case "execute":
      return executeMerge(repo, String(a.clearanceId), host);
  }
  return fail("invalid", `Unknown forge command ${cmd}`);
}

/** Restores the seeded state (tests). */
export function resetForgeDemo() {
  initAccounts();
  prs = seedPrs();
  issues = seedIssues();
  statuses = seedStatuses();
  diffCache.clear();
  pendingMerges.clear();
  evolved = false;
}
