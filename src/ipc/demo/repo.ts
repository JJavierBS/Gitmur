import type * as T from "../types";
import { BranchColors } from "../../lib/lanes";
import { applyChanges, diffLines } from "./linediff";
import { GRAPH_CSS_BASE, GRAPH_CSS_INDEX, GRAPH_ROWS_BASE, GRAPH_ROWS_WORK, KEYCHAIN_OURS, PATHS, ROW_WINDOW_TEST, mutate, synthFile } from "./content";
import { generateHistory, generateSmall, type DemoHistory } from "./history";
import { layoutRows, type Layout } from "./layout";
import { layoutLines } from "./lines";
import { ME, TEAM, type DCommit } from "./model";
import { fakeOid, int, pick, rngFor } from "./rng";

export class DemoError extends Error {
  readonly ipc: T.IpcError;
  constructor(kind: T.IpcError["kind"], message: string) {
    super(message);
    this.ipc = { kind, message };
  }
}
const fail = (kind: T.IpcError["kind"], message: string): never => {
  throw new DemoError(kind, message);
};

type Lines = string[] | null;
interface WFile {
  head: Lines;
  index: Lines;
  work: Lines;
}
interface DStash {
  oid: string;
  message: string;
  branch: string | null;
  time: number;
  files: Map<string, WFile>;
}
interface ConflictHunkState {
  ours: string[];
  base: string[];
  theirs: string[];
  pick: string[] | null;
}
interface ConflictState {
  oursLabel: string;
  theirsLabel: string;
  parts: (string[] | ConflictHunkState)[];
  resolved: boolean;
}
interface Snapshot {
  refs: Map<string, string>;
  head: { branch: string | null; oid: string | null };
  work: Map<string, WFile>;
  stashes: DStash[];
  upstreams: Map<string, string>;
}
interface Sequence {
  kind: "merge" | "rebase";
  before: Snapshot;
  /** Commits still to replay, oldest first (rebase). */
  todo: DCommit[];
  done: number;
  total: number;
  onto: string;
  branch: string | null;
  base: string;
  mergeTarget?: string;
  stoppedAt: string | null;
  title: string;
}
interface Pending {
  clearance: T.Clearance;
  version: number;
  run: (progress: (line: string) => void) => Promise<{ message: string; stopped?: boolean; journal?: boolean }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const same = (a: Lines, b: Lines) => (a === null || b === null ? a === b : a.length === b.length && a.every((l, i) => l === b[i]));
const cloneWork = (m: Map<string, WFile>) => new Map([...m].map(([k, v]) => [k, { head: v.head && [...v.head], index: v.index && [...v.index], work: v.work && [...v.work] }]));
const short = (oid: string | null | undefined) => (oid ? oid.slice(0, 7) : "none");
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const item = (label: string, value: string, tone: T.Tone = "neutral"): T.ReadbackItem => ({ label, value, tone });

export type Emit = (event: "repo-changed" | "op-progress", payload: unknown) => void;

export class DemoRepo {
  readonly path: string;
  readonly name: string;
  private commits = new Map<string, DCommit>();
  private seq = 0;
  private refs: Map<string, string>;
  private head: { branch: string | null; oid: string | null };
  private upstreams: Map<string, string>;
  private remotes: T.RemoteInfo[];
  private work = new Map<string, WFile>();
  private stashes: DStash[] = [];
  private journal: T.JournalEntry[] = [];
  private undoSnapshots = new Map<string, Snapshot>();
  private conflicts = new Map<string, ConflictState>();
  private sequence: Sequence | null = null;
  private generation = 1;
  private version = 0;
  private layouts = new Map<string, { gen: number; layout: Layout }>();
  private pending = new Map<string, Pending>();
  private fetches = 0;
  private now: number;
  private emit: Emit;

  constructor(path: string, kind: "main" | "small" | "empty", emit: Emit, now = Math.floor(Date.now() / 1000)) {
    this.path = path;
    this.name = path.split("/").filter(Boolean).pop() ?? path;
    this.emit = emit;
    this.now = now;
    const h: DemoHistory =
      kind === "main" ? generateHistory({ target: 5000, now, name: this.name }) : kind === "small" ? generateSmall(this.name, 42, now) : { commits: [], refs: new Map(), head: { branch: "main", oid: null }, upstreams: new Map() };
    for (const c of h.commits) this.commits.set(c.oid, c);
    this.seq = h.commits.length;
    this.refs = h.refs;
    this.head = h.head;
    this.upstreams = h.upstreams;
    this.remotes =
      kind === "empty"
        ? []
        : [{ name: "origin", url: `git@github.com:gitmur-dev/${this.name}.git`, forge: { kind: "github", owner: "gitmur-dev", repo: this.name } }];
    if (kind === "main") this.seedWorkingState();
  }

  private seedWorkingState() {
    const lanes = synthFile("crates/git/src/graph/lanes.rs", "seed");
    this.work.set("src/ui/GraphRows.tsx", { head: GRAPH_ROWS_BASE, index: GRAPH_ROWS_BASE, work: GRAPH_ROWS_WORK });
    this.work.set("crates/git/src/graph/lanes.rs", { head: lanes, index: lanes, work: mutate(lanes, "wip-lanes", 1) });
    this.work.set("src/ui/rowWindow.test.ts", { head: null, index: null, work: ROW_WINDOW_TEST });
    this.work.set("src/ui/graph.css", { head: GRAPH_CSS_BASE, index: GRAPH_CSS_INDEX, work: GRAPH_CSS_INDEX });
    const win = synthFile("src/ui/useRowWindow.ts", "stash");
    this.stashes.push({
      oid: fakeOid("stash0"),
      message: "WIP on feature/graph-virtualization: overscan experiments",
      branch: "feature/graph-virtualization",
      time: this.now - 3 * 3600,
      files: new Map([["src/ui/useRowWindow.ts", { head: win, index: win, work: mutate(win, "stash0", 3) }]]),
    });
    const tip = this.head.oid!;
    const parent = this.commits.get(tip)!.parents[0]!;
    const fb = "refs/heads/feature/graph-virtualization";
    this.journal.push(
      { id: "j-seed-3", time: this.now - 3 * 3600, title: "stash push", kind: "stashPush", headBefore: "feature/graph-virtualization", headAfter: "feature/graph-virtualization", refsBefore: [], refsAfter: [{ name: "refs/stash", oid: this.stashes[0]!.oid }], worktreeBackup: null, undoable: false, undone: false },
      { id: "j-seed-2", time: this.now - 3600 - 600, title: "checkout feature/graph-virtualization", kind: "checkout", headBefore: "main", headAfter: "feature/graph-virtualization", refsBefore: [], refsAfter: [], worktreeBackup: null, undoable: true, undone: false },
      { id: "j-seed-1", time: this.now - 4 * 60, title: `commit ${short(tip)}`, kind: "commit", headBefore: "feature/graph-virtualization", headAfter: "feature/graph-virtualization", refsBefore: [{ name: fb, oid: parent }], refsAfter: [{ name: fb, oid: tip }], worktreeBackup: null, undoable: true, undone: false },
    );
    const snap = this.snapshot();
    this.undoSnapshots.set("j-seed-2", { ...this.snapshot(), head: { branch: "main", oid: this.refs.get("refs/heads/main")! } });
    const s1 = this.snapshot();
    s1.refs.set(fb, parent);
    s1.head = { branch: "feature/graph-virtualization", oid: parent };
    this.undoSnapshots.set("j-seed-1", s1);
    void snap;
  }

  // ---------- ref helpers

  private snapshot(): Snapshot {
    return { refs: new Map(this.refs), head: { ...this.head }, work: cloneWork(this.work), stashes: [...this.stashes], upstreams: new Map(this.upstreams) };
  }

  private restore(s: Snapshot) {
    this.refs = new Map(s.refs);
    this.head = { ...s.head };
    if (this.head.branch) this.head.oid = this.refs.get(`refs/heads/${this.head.branch}`) ?? null;
    this.work = cloneWork(s.work);
    this.stashes = [...s.stashes];
    this.upstreams = new Map(s.upstreams);
  }

  private headOid(): string | null {
    return this.head.branch ? (this.refs.get(`refs/heads/${this.head.branch}`) ?? null) : this.head.oid;
  }

  private setHeadTarget(oid: string) {
    if (this.head.branch) this.refs.set(`refs/heads/${this.head.branch}`, oid);
    this.head.oid = oid;
  }

  resolve(target: string): string | null {
    if (target === "HEAD") return this.headOid();
    for (const n of [target, `refs/heads/${target}`, `refs/remotes/${target}`, `refs/tags/${target}`]) {
      const o = this.refs.get(n);
      if (o) return o;
    }
    if (/^[0-9a-f]{4,40}$/.test(target)) {
      if (this.commits.has(target)) return target;
      for (const oid of this.commits.keys()) if (oid.startsWith(target)) return oid;
    }
    return null;
  }

  private must(target: string): string {
    return this.resolve(target) ?? fail("notFound", `No branch, tag or commit named "${target}".`);
  }

  private ancestors(oid: string | null, limit = Infinity): Set<string> {
    const seen = new Set<string>();
    if (!oid) return seen;
    const stack = [oid];
    while (stack.length && seen.size < limit) {
      const o = stack.pop()!;
      if (seen.has(o)) continue;
      seen.add(o);
      const c = this.commits.get(o);
      if (c) for (const p of c.parents) if (!seen.has(p)) stack.push(p);
    }
    return seen;
  }

  /** Commits reachable from `a` but not from `b`, oldest first. */
  private only(a: string | null, b: string | null): DCommit[] {
    const nb = this.ancestors(b);
    return [...this.ancestors(a)].filter((o) => !nb.has(o)).map((o) => this.commits.get(o)!).sort((x, y) => x.seq - y.seq);
  }

  private aheadBehind(a: string | null, b: string | null): [number, number] {
    if (!a || !b) return [0, 0];
    const A = this.ancestors(a);
    const B = this.ancestors(b);
    let ahead = 0;
    let behind = 0;
    for (const o of A) if (!B.has(o)) ahead++;
    for (const o of B) if (!A.has(o)) behind++;
    return [ahead, behind];
  }

  private refsAt(): Map<string, string[]> {
    const m = new Map<string, string[]>();
    const add = (oid: string, name: string) => (m.get(oid) ?? m.set(oid, []).get(oid)!).push(name);
    const h = this.headOid();
    if (h) add(h, "HEAD");
    const order = ["refs/heads/", "refs/remotes/", "refs/tags/"];
    for (const prefix of order) for (const [n, o] of this.refs) if (n.startsWith(prefix)) add(o, n.slice(prefix.length));
    return m;
  }

  private newCommit(parents: string[], summary: string, body: string, branch: string, author = ME, diffs?: T.FileDiff[]): DCommit {
    const time = Math.max(Math.floor(Date.now() / 1000), ...parents.map((p) => (this.commits.get(p)?.time ?? 0) + 1));
    const c: DCommit = { oid: fakeOid(`${this.name}:new:${this.seq}:${summary}:${Date.now()}`), parents, author, time, summary, body, branch, seq: this.seq++, diffs };
    this.commits.set(c.oid, c);
    return c;
  }

  private copyCommit(c: DCommit, parent: string, branch: string, summary = c.summary, body = c.body): DCommit {
    return this.newCommit([parent], summary, body, branch, c.author, this.commitDiffs(c));
  }

  private changed(refs: boolean) {
    this.version++;
    if (refs) this.generation++;
    this.emit("repo-changed", { path: this.path, refs, index: true, worktree: true } satisfies T.RepoChanged);
  }

  // ---------- reads

  info(): T.RepoInfo {
    const h = this.headOid();
    const up = this.head.branch ? (this.upstreams.get(this.head.branch) ?? null) : null;
    const [ahead, behind] = up ? this.aheadBehind(h, this.refs.get(`refs/remotes/${up}`) ?? null) : [0, 0];
    return {
      path: this.path,
      name: this.name,
      head: { branch: this.head.branch, detached: !this.head.branch, oid: h, unborn: !h },
      state: this.repoState(),
      upstream: up,
      ahead,
      behind,
      remotes: this.remotes,
      commitCount: this.layout("all").rows.length,
    };
  }

  private repoState(): T.RepoState {
    const s = this.sequence;
    if (!s) return { kind: "clean" };
    if (s.kind === "merge") return { kind: "merging", head: s.mergeTarget ?? null };
    return { kind: "rebasing", step: s.done + 1, total: s.total, onto: s.onto, branch: s.branch, stoppedAt: s.stoppedAt };
  }

  private palette(): BranchColors {
    return new BranchColors([...this.refs.keys()].filter((n) => n.startsWith("refs/heads/")).map((n) => n.slice("refs/heads/".length)), this.head.branch);
  }

  listRefs(): T.RefInfo[] {
    const palette = this.palette();
    const out: T.RefInfo[] = [];
    const h = this.headOid();
    for (const [name, target] of this.refs) {
      const kind: T.RefKind = name.startsWith("refs/heads/") ? "local" : name.startsWith("refs/remotes/") ? "remote" : "tag";
      const s = name.replace(/^refs\/(heads|remotes|tags)\//, "");
      const up = kind === "local" ? (this.upstreams.get(s) ?? null) : null;
      const ab = up && this.refs.get(`refs/remotes/${up}`) ? this.aheadBehind(target, this.refs.get(`refs/remotes/${up}`)!) : null;
      out.push({
        name,
        short: s,
        kind,
        target,
        upstream: up,
        ahead: ab ? ab[0] : null,
        behind: ab ? ab[1] : null,
        isHead: kind === "local" && this.head.branch === s,
        color: palette.ofRef(kind, s),
        lastCommitTime: this.commits.get(target)?.time ?? null,
      });
    }
    if (this.stashes.length) {
      const s = this.stashes[0]!;
      out.push({ name: "refs/stash", short: "stash", kind: "stash", target: s.oid, upstream: null, ahead: null, behind: null, isHead: false, color: 0, lastCommitTime: s.time });
    }
    void h;
    return out;
  }

  private layout(scope: T.GraphScope): Layout {
    const key = scope;
    const cached = this.layouts.get(key);
    if (cached && cached.gen === this.generation) return cached.layout;
    const tips = scope === "current" ? [this.headOid()] : [this.headOid(), ...[...this.refs.entries()].filter(([n]) => !n.startsWith("refs/stash")).map(([, o]) => o)];
    const reach = new Set<string>();
    for (const t of tips) if (t) for (const o of this.ancestors(t)) reach.add(o);
    let ordered = [...reach].map((o) => this.commits.get(o)!).sort((a, b) => b.seq - a.seq);
    const at = this.refsAt();
    let parentsOf: ((c: DCommit) => string[]) | undefined;
    if (scope === "mine") {
      const mine = new Set(ordered.filter((c) => c.author.email === ME.email).map((c) => c.oid));
      ordered = ordered.filter((c) => mine.has(c.oid));
      parentsOf = (c) => {
        const out: string[] = [];
        for (const p of c.parents) {
          let cur: string | undefined = p;
          for (let i = 0; cur && i < 200 && !mine.has(cur); i++) cur = this.commits.get(cur)?.parents[0];
          if (cur && mine.has(cur) && !out.includes(cur)) out.push(cur);
        }
        return out;
      };
    }
    const layout = layoutRows(ordered, (o) => at.get(o) ?? [], this.palette(), parentsOf);
    this.layouts.set(key, { gen: this.generation, layout });
    return layout;
  }

  graphChunk(scope: T.GraphScope, start: number, count: number): T.GraphChunk {
    const l = this.layout(scope);
    return { start, rows: l.rows.slice(start, start + count), total: l.rows.length, maxLanes: l.maxLanes, generation: this.generation };
  }

  graphLines(scope: T.GraphScope, start: number, count: number): T.LineChunk {
    const branches = scope === "mine" ? [] : this.listRefs().filter((r) => r.kind === "local" || r.kind === "remote");
    return { ...layoutLines(this.layout(scope), branches, start, count, scope === "mine"), generation: this.generation };
  }

  searchCommits(scope: T.GraphScope, query: string, limit: number): { row: number; oid: string }[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out: { row: number; oid: string }[] = [];
    const rows = this.layout(scope).rows;
    for (let i = 0; i < rows.length && out.length < limit; i++) {
      const r = rows[i]!;
      if (r.oid.startsWith(q) || r.summary.toLowerCase().includes(q) || r.authorName.toLowerCase().includes(q) || r.refs.some((x) => x.toLowerCase().includes(q))) out.push({ row: i, oid: r.oid });
    }
    return out;
  }

  rowOf(scope: T.GraphScope, oid: string): number | null {
    return this.layout(scope).rowOf.get(oid) ?? null;
  }

  private commitDiffs(c: DCommit): T.FileDiff[] {
    if (c.diffs) return c.diffs;
    const r = rngFor(`files:${c.oid}`);
    const n = c.parents.length > 1 ? int(r, 1, 2) : int(r, 1, 5);
    const paths = new Set<string>();
    while (paths.size < n) paths.add(pick(r, PATHS));
    c.diffs = [...paths].map((path, i) => {
      const root = c.parents.length === 0;
      const added = root || (i > 0 && r() < 0.12);
      const before = added ? [] : synthFile(path, c.oid);
      const deleted = !added && r() < 0.04;
      const after = deleted ? [] : added ? synthFile(path, `${c.oid}:new`) : mutate(before, `${c.oid}:${path}`, int(r, 1, 3));
      return { path, oldPath: null, status: added ? "added" : deleted ? "deleted" : "modified", binary: false, tooLarge: false, hunks: diffLines(before, after) } as T.FileDiff;
    });
    return c.diffs;
  }

  commitDetail(oid: string): T.CommitDetail {
    const c = this.commits.get(this.must(oid)) ?? fail("notFound", `Commit ${short(oid)} is not in this repository.`);
    const at = this.refsAt();
    return {
      oid: c.oid,
      summary: c.summary,
      body: c.body,
      author: { ...c.author, time: c.time },
      committer: { ...c.author, time: c.time },
      parents: c.parents,
      files: this.commitDiffs(c).map(toChange),
      refs: at.get(c.oid) ?? [],
      signed: c.author.email === ME.email ? true : null,
    };
  }

  commitFileDiff(oid: string, path: string): T.FileDiff {
    const c = this.commits.get(this.must(oid))!;
    return this.commitDiffs(c).find((d) => d.path === path) ?? fail("notFound", `${path} did not change in ${short(oid)}.`);
  }

  lastCommitMessage(): string {
    const c = this.commits.get(this.headOid() ?? "");
    return c ? (c.body ? `${c.summary}\n\n${c.body}` : c.summary) : "";
  }

  // ---------- working tree

  workingStatus(): T.WorkingStatus {
    const staged: T.FileChange[] = [];
    const unstaged: T.FileChange[] = [];
    const conflicted: T.FileChange[] = [];
    for (const [path, f] of this.work) {
      if (this.conflicts.has(path) && !this.conflicts.get(path)!.resolved) {
        conflicted.push({ path, oldPath: null, status: "conflicted", additions: 0, deletions: 0, binary: false });
        continue;
      }
      if (!same(f.head, f.index)) staged.push(fileChange(path, f.head, f.index, f.head === null ? "added" : f.index === null ? "deleted" : "modified"));
      if (!same(f.index, f.work)) unstaged.push(fileChange(path, f.index, f.work, f.index === null && f.head === null ? "untracked" : f.index === null ? "added" : f.work === null ? "deleted" : "modified"));
    }
    return { staged, unstaged, conflicted };
  }

  private changeCount(): number {
    const s = this.workingStatus();
    return new Set([...s.staged, ...s.unstaged, ...s.conflicted].map((f) => f.path)).size;
  }

  workingDiff(path: string, source: T.DiffSource): T.FileDiff {
    const f = this.work.get(path) ?? fail("notFound", `${path} has no changes.`);
    const [a, b] = source === "staged" ? [f.head, f.index] : [f.index, f.work];
    const status: T.ChangeStatus = a === null && f.head === null && source === "unstaged" ? "untracked" : a === null ? "added" : b === null ? "deleted" : "modified";
    return { path, oldPath: null, status, binary: false, tooLarge: false, hunks: diffLines(a ?? [], b ?? []) };
  }

  openFile(path: string, source: T.DiffSource): T.EditableFile {
    const f = this.work.get(path);
    if (f && !f.work) fail("notFound", `${path} is not in the working tree`);
    const text = (f?.work ?? GRAPH_ROWS_BASE).join("\n") + "\n";
    const base = f ? (source === "staged" ? f.head : (f.index ?? f.head)) : GRAPH_ROWS_BASE;
    return { path, text, base: base && base.join("\n") + "\n", version: String(text.length) + [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7), crlf: false };
  }

  saveFile(path: string, text: string, version: string, source: T.DiffSource): T.EditableFile {
    if (this.openFile(path, source).version !== version) fail("blocked", `${path} changed on disk since you opened it`);
    const f = this.work.get(path) ?? { head: [...GRAPH_ROWS_BASE], index: [...GRAPH_ROWS_BASE], work: null };
    f.work = text.replace(/\n$/, "").split("\n");
    this.work.set(path, f);
    this.tidy(path);
    this.changed(false);
    return this.openFile(path, source);
  }

  private tidy(path: string) {
    const f = this.work.get(path);
    if (f && same(f.head, f.index) && same(f.index, f.work)) this.work.delete(path);
  }

  stage(paths: string[]) {
    for (const p of paths) {
      const f = this.work.get(p);
      if (!f) continue;
      f.index = f.work && [...f.work];
      const c = this.conflicts.get(p);
      if (c) c.resolved = true;
      this.tidy(p);
    }
    this.changed(false);
  }

  unstage(paths: string[]) {
    for (const p of paths) {
      const f = this.work.get(p);
      if (!f) continue;
      f.index = f.head && [...f.head];
      this.tidy(p);
    }
    this.changed(false);
  }

  private selectionOf(sel: T.LineSelection) {
    return (h: number, l: number) => h === sel.hunk && (sel.lines.length === 0 || sel.lines.includes(l));
  }

  stageLines(sel: T.LineSelection) {
    const f = this.work.get(sel.path) ?? fail("notFound", `${sel.path} has no changes.`);
    const hunks = diffLines(f.index ?? [], f.work ?? []);
    if (!hunks[sel.hunk]) fail("invalid", "That hunk no longer exists; the file changed. Refresh and select again.");
    f.index = applyChanges(f.index ?? [], hunks, this.selectionOf(sel));
    this.tidy(sel.path);
    this.changed(false);
  }

  unstageLines(sel: T.LineSelection) {
    const f = this.work.get(sel.path) ?? fail("notFound", `${sel.path} has no staged changes.`);
    const hunks = diffLines(f.head ?? [], f.index ?? []);
    if (!hunks[sel.hunk]) fail("invalid", "That hunk no longer exists; the file changed. Refresh and select again.");
    const pick = this.selectionOf(sel);
    f.index = applyChanges(f.head ?? [], hunks, (h, l) => !pick(h, l));
    if (f.head === null && f.index.length === 0) f.index = null;
    this.tidy(sel.path);
    this.changed(false);
  }

  commit(message: string, amend: boolean): T.OpOutcome {
    const msg = message.trim();
    if (!msg) fail("invalid", "Write a summary before committing.");
    if (this.sequence) fail("blocked", "Finish or abort the current rebase or merge first.");
    const [summary, ...rest] = msg.split("\n");
    const body = rest.join("\n").trim();
    const staged = [...this.work].filter(([, f]) => !same(f.head, f.index));
    const head = this.headOid();
    if (!staged.length && !amend) fail("invalid", "Nothing is staged. Stage files with S, or turn on amend to only change the message.");
    if (amend && !head) fail("invalid", "There is no commit to amend yet.");
    const before = this.snapshot();
    const diffs: T.FileDiff[] = staged.map(([path, f]) => ({ path, oldPath: null, status: f.head === null ? "added" : f.index === null ? "deleted" : "modified", binary: false, tooLarge: false, hunks: diffLines(f.head ?? [], f.index ?? []) }));
    const prev = amend ? this.commits.get(head!)! : null;
    const parents = prev ? prev.parents : head ? [head] : [];
    const c = this.newCommit(parents, summary!.trim(), body, this.head.branch ?? "detached", ME, prev ? [...this.commitDiffs(prev), ...diffs] : diffs);
    for (const [p, f] of staged) {
      f.head = f.index && [...f.index];
      this.tidy(p);
    }
    this.setHeadTarget(c.oid);
    const j = this.record(`${amend ? "amend" : "commit"} ${short(c.oid)}`, amend ? "amend" : "commit", before);
    this.changed(true);
    return { journalId: j.id, message: `${amend ? "Amended" : "Committed"} ${short(c.oid)} on ${this.head.branch ?? "detached HEAD"}: ${c.summary}`, stopped: false, repo: this.info() };
  }

  listStashes(): T.StashEntry[] {
    return this.stashes.map((s, index) => ({
      index,
      oid: s.oid,
      message: s.message,
      branch: s.branch,
      time: s.time,
      files: [...s.files].map(([p, f]) => fileChange(p, f.head, f.work, f.head === null ? "added" : f.work === null ? "deleted" : "modified")),
    }));
  }

  stashFileDiff(index: number, path: string): T.FileDiff {
    const s = this.stashes[index] ?? fail("notFound", `stash@{${index}} does not exist.`);
    const f = s.files.get(path) ?? fail("notFound", `${path} is not in stash@{${index}}.`);
    return { path, oldPath: null, status: f.head === null ? "added" : "modified", binary: false, tooLarge: false, hunks: diffLines(f.head ?? [], f.work ?? []) };
  }

  // ---------- conflicts

  private conflictView(path: string): T.ConflictFile {
    const c = this.conflicts.get(path) ?? fail("notFound", `${path} is not conflicted.`);
    const merged: string[] = [];
    const hunks: T.ConflictHunk[] = [];
    let n = 0;
    for (const part of c.parts) {
      if (Array.isArray(part)) {
        merged.push(...part);
        continue;
      }
      if (part.pick) merged.push(...part.pick);
      else {
        hunks.push({ index: n, startLine: merged.length + 1, ours: part.ours, base: part.base, theirs: part.theirs });
        merged.push(`<<<<<<< ${c.oursLabel}`, ...part.ours, "=======", ...part.theirs, `>>>>>>> ${c.theirsLabel}`);
      }
      n++;
    }
    return { path, oursLabel: c.oursLabel, theirsLabel: c.theirsLabel, merged: merged.join("\n"), hunks, binary: false };
  }

  conflictFile(path: string) {
    return this.conflictView(path);
  }

  pickConflict(path: string, hunk: number, pickWhich: T.ConflictPick): T.ConflictFile {
    const c = this.conflicts.get(path) ?? fail("notFound", `${path} is not conflicted.`);
    const hs = c.parts.filter((p): p is ConflictHunkState => !Array.isArray(p));
    const h = hs[hunk] ?? fail("invalid", `Conflict ${hunk + 1} does not exist in ${path}.`);
    h.pick = pickWhich === "ours" ? h.ours : pickWhich === "theirs" ? h.theirs : pickWhich === "bothOursFirst" ? [...h.ours, ...h.theirs] : [...h.theirs, ...h.ours];
    const view = this.conflictView(path);
    const f = this.work.get(path);
    if (f) f.work = view.merged.split("\n");
    this.changed(false);
    return view;
  }

  resolveConflict(path: string, content: string) {
    const c = this.conflicts.get(path) ?? fail("notFound", `${path} is not conflicted.`);
    if (/^(<<<<<<<|>>>>>>>) /m.test(content)) fail("invalid", `${path} still has conflict markers.`);
    c.resolved = true;
    const f = this.work.get(path);
    if (f) {
      f.work = content.split("\n");
      f.index = [...f.work];
    }
    this.changed(false);
  }

  rebaseTodo(onto: string): T.TodoItem[] {
    return this.only(this.headOid(), this.must(onto))
      .filter((c) => c.parents.length < 2)
      .map((c) => ({ action: "pick", oid: c.oid, summary: c.summary, message: null }));
  }

  private startConflict(theirsLabel: string) {
    const path = "crates/forge/src/keychain.rs";
    const base = KEYCHAIN_OURS;
    const ours = ["    let entry = Entry::new(SERVICE, &account_key(kind, user))?;"];
    const theirs = ["    let entry = Entry::new_with_target(&target_for(kind), SERVICE, user)?;"];
    const ours2 = ["    entry.set_password(token)?;"];
    const theirs2 = ["    entry.set_password(token).map_err(Error::keychain)?;", "    store_index(kind, user)?;"];
    this.conflicts.set(path, {
      oursLabel: this.head.branch ?? short(this.headOid()),
      theirsLabel,
      parts: [[base[0]!], { ours, base: [base[1]!], theirs, pick: null }, { ours: ours2, base: [base[2]!], theirs: theirs2, pick: null }, base.slice(3)],
      resolved: false,
    });
    const f: WFile = { head: base, index: base, work: null };
    this.work.set(path, f);
    f.work = this.conflictView(path).merged.split("\n");
  }

  private touchesKeychain(commits: DCommit[]): boolean {
    return commits.some((c) => c.branch === "fix/keychain-tokens");
  }

  // ---------- clearances

  private record(title: string, kind: string, before: Snapshot, undoable = true): T.JournalEntry {
    const diff = (a: Map<string, string>, b: Map<string, string>) => {
      const names = new Set([...a.keys(), ...b.keys()]);
      return [...names].filter((n) => a.get(n) !== b.get(n));
    };
    const changedRefs = diff(before.refs, this.refs);
    const entry: T.JournalEntry = {
      id: `j-${Date.now().toString(36)}-${this.journal.length}`,
      time: Math.floor(Date.now() / 1000),
      title,
      kind,
      headBefore: before.head.branch ?? before.head.oid,
      headAfter: this.head.branch ?? this.headOid(),
      refsBefore: changedRefs.map((name) => ({ name, oid: before.refs.get(name) ?? null })),
      refsAfter: changedRefs.map((name) => ({ name, oid: this.refs.get(name) ?? null })),
      worktreeBackup: kind === "discard" || kind === "resetHard" ? fakeOid(`backup:${Date.now()}`) : null,
      undoable,
      undone: false,
    };
    this.journal.push(entry);
    this.undoSnapshots.set(entry.id, before);
    return entry;
  }

  listJournal(): T.JournalEntry[] {
    return [...this.journal].reverse();
  }

  plan(op: T.Operation): T.Clearance {
    const id = `c-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    const p = this.planOp(op);
    const clearance: T.Clearance = { id, operation: op, title: p.title, readback: p.readback, undo: p.undo, blocked: p.blocked ?? null, destructive: !!p.destructive, needsNetwork: !!p.network };
    this.pending.set(id, { clearance, version: this.version, run: p.run });
    return clearance;
  }

  async execute(clearanceId: string): Promise<T.OpOutcome> {
    const p = this.pending.get(clearanceId) ?? fail("staleClearance", "This clearance expired. Plan the operation again.");
    this.pending.delete(clearanceId);
    if (p.version !== this.version) fail("staleClearance", "The repository changed since this read-back. Review it again before running.");
    if (p.clearance.blocked) fail("blocked", p.clearance.blocked);
    const progress = (line: string) => this.emit("op-progress", { line });
    const before = this.snapshot();
    const before2 = this.journal.length;
    const res = await p.run(progress);
    let journalId: string | null = null;
    if (res.journal !== false && !res.stopped) {
      const j = this.journal.length > before2 ? this.journal[this.journal.length - 1]! : this.record(p.clearance.title.toLowerCase(), p.clearance.operation.kind, before, p.clearance.operation.kind !== "undo");
      journalId = j.id;
    }
    this.changed(true);
    return { journalId, message: res.message, stopped: !!res.stopped, repo: this.info() };
  }

  private requireClean(what: string): string | null {
    return this.sequence ? `A ${this.sequence.kind} is in progress. Continue or abort it before you ${what}.` : null;
  }

  private planOp(op: T.Operation): PlanResult {
    const head = this.headOid();
    const cur = this.head.branch;
    const curLabel = cur ?? `detached ${short(head)}`;
    const dirty = this.changeCount();
    const dirtyItem = dirty ? item("working tree", `${plural(dirty, "changed file")} carried over`, "warn") : item("working tree", "clean", "good");
    switch (op.kind) {
      case "checkout": {
        const isBranch = this.refs.has(`refs/heads/${op.target}`);
        const remote = !isBranch && this.refs.has(`refs/remotes/${op.target}`) ? op.target : null;
        const target = this.must(op.target);
        const local = remote ? remote.split("/").slice(1).join("/") : null;
        const createLocal = !!local && !this.refs.has(`refs/heads/${local}`);
        return {
          title: `Check out ${createLocal ? local : op.target}`,
          readback: [
            item("moves HEAD", `${curLabel} → ${isBranch || createLocal ? (local ?? op.target) : `detached ${short(target)}`}`),
            ...(createLocal ? [item("creates", `${local} tracking ${remote}`, "good")] : []),
            ...(!isBranch && !createLocal ? [item("detached HEAD", "new commits will not be on any branch", "warn")] : []),
            dirtyItem,
          ],
          undo: `Undo returns HEAD to ${curLabel}.`,
          blocked: this.requireClean("switch branches") ?? (head === target && cur === (local ?? op.target) ? `Already on ${op.target}.` : null),
          run: async () => {
            if (createLocal) {
              this.refs.set(`refs/heads/${local}`, target);
              this.upstreams.set(local!, remote!);
              this.head = { branch: local, oid: target };
            } else if (isBranch) this.head = { branch: op.target, oid: target };
            else this.head = { branch: null, oid: target };
            return { message: `Checked out ${this.head.branch ?? short(target)}` };
          },
        };
      }
      case "createBranch": {
        const from = this.must(op.from || "HEAD");
        const bad = !/^[\w.\-/]+$/.test(op.name) || op.name.endsWith("/") || op.name.includes("..");
        return {
          title: `Create ${op.name}${op.checkout ? " and check out" : ""}`,
          readback: [item("new branch", op.name, "good"), item("from", `${op.from || "HEAD"} (${short(from)})`), ...(op.checkout ? [dirtyItem] : [])],
          undo: `Undo deletes ${op.name}${op.checkout ? ` and returns to ${curLabel}` : ""}.`,
          blocked: !op.name ? "Give the branch a name." : bad ? `"${op.name}" is not a valid branch name.` : this.refs.has(`refs/heads/${op.name}`) ? `${op.name} already exists.` : null,
          run: async () => {
            this.refs.set(`refs/heads/${op.name}`, from);
            if (op.checkout) this.head = { branch: op.name, oid: from };
            return { message: `Created ${op.name} at ${short(from)}` };
          },
        };
      }
      case "deleteBranch": {
        const tip = this.refs.get(`refs/heads/${op.name}`);
        const lost = tip ? this.only(tip, head).length : 0;
        const upstream = this.upstreams.get(op.name);
        return {
          title: `Delete ${op.name}`,
          readback: [
            item("deletes", `${op.name} at ${short(tip)}`, "danger"),
            lost ? item("not on HEAD", `${plural(lost, "commit")} only on this branch`, op.force ? "danger" : "warn") : item("merged", `fully merged into ${curLabel}`, "good"),
            ...(upstream ? [item("remote", `${upstream} is kept`)] : []),
          ],
          undo: `Undo recreates ${op.name} at ${short(tip)}.`,
          destructive: true,
          blocked: !tip ? `${op.name} does not exist.` : op.name === cur ? `${op.name} is checked out. Check out another branch first.` : lost && !op.force ? `${op.name} has ${plural(lost, "commit")} not on ${curLabel}. Use "Force-delete branch" to drop them.` : null,
          run: async () => {
            this.refs.delete(`refs/heads/${op.name}`);
            this.upstreams.delete(op.name);
            return { message: `Deleted ${op.name} (was ${short(tip)})` };
          },
        };
      }
      case "renameBranch": {
        const tip = this.refs.get(`refs/heads/${op.from}`);
        return {
          title: `Rename ${op.from} to ${op.to}`,
          readback: [item("renames", `${op.from} → ${op.to}`), item("upstream", this.upstreams.get(op.from) ? `${this.upstreams.get(op.from)} kept; remote branch not renamed` : "none", "neutral")],
          undo: `Undo renames it back to ${op.from}.`,
          blocked: !tip ? `${op.from} does not exist.` : !op.to ? "Give the new name." : this.refs.has(`refs/heads/${op.to}`) ? `${op.to} already exists.` : null,
          run: async () => {
            this.refs.delete(`refs/heads/${op.from}`);
            this.refs.set(`refs/heads/${op.to}`, tip!);
            const up = this.upstreams.get(op.from);
            this.upstreams.delete(op.from);
            if (up) this.upstreams.set(op.to, up);
            if (cur === op.from) this.head.branch = op.to;
            return { message: `Renamed ${op.from} to ${op.to}` };
          },
        };
      }
      case "deleteRemoteBranch": {
        const name = `refs/remotes/${op.remote}/${op.branch}`;
        const tip = this.refs.get(name);
        return {
          title: `Delete ${op.remote}/${op.branch}`,
          readback: [item("deletes on remote", `${op.remote}/${op.branch} at ${short(tip)}`, "danger"), item("affects", "everyone who fetches from this remote", "warn")],
          undo: "Undo pushes the branch back to the remote from your copy.",
          destructive: true,
          network: true,
          blocked: !tip ? `${op.remote}/${op.branch} does not exist.` : null,
          run: async (progress) => {
            progress(`To ${op.remote}`);
            await sleep(500);
            progress(` - [deleted]         ${op.branch}`);
            this.refs.delete(name);
            return { message: `Deleted ${op.remote}/${op.branch}` };
          },
        };
      }
      case "merge": {
        const target = this.must(op.target);
        const incoming = this.only(target, head);
        const ff = this.ancestors(target).has(head ?? "");
        const conflict = this.touchesKeychain(incoming) || (op.target.includes("keychain") && incoming.length > 0);
        const ffOnly = ff && !op.noFf;
        return {
          title: `Merge ${op.target} into ${curLabel}`,
          readback: [
            item("brings in", plural(incoming.length, "commit"), incoming.length ? "neutral" : "warn"),
            item("result", ffOnly ? "fast-forward, no merge commit" : "merge commit"),
            conflict ? item("conflicts", "1 file predicted: crates/forge/src/keychain.rs (merge-tree dry run)", "danger") : item("conflicts", "0 predicted (merge-tree dry run)", "good"),
            dirtyItem,
          ],
          undo: `Undo moves ${curLabel} back to ${short(head)}.`,
          blocked: this.requireClean("merge") ?? (!incoming.length ? `${curLabel} already contains ${op.target}.` : null),
          run: async (progress) => {
            progress(`Merging ${op.target} (${short(target)})`);
            await sleep(250);
            if (conflict) {
              this.sequence = { kind: "merge", before: this.snapshot(), todo: [], done: 0, total: 1, onto: op.target, branch: cur, base: head!, mergeTarget: target, stoppedAt: null, title: `Merge ${op.target}` };
              this.startConflict(op.target);
              progress("CONFLICT (content): Merge conflict in crates/forge/src/keychain.rs");
              return { message: "Merge stopped: 1 file has conflicts. Resolve it, then continue.", stopped: true };
            }
            if (ffOnly) this.setHeadTarget(target);
            else this.setHeadTarget(this.newCommit([head!, target], `Merge branch '${op.target}' into ${curLabel}`, "", cur ?? "detached").oid);
            return { message: ffOnly ? `Fast-forwarded ${curLabel} to ${short(target)}` : `Merged ${op.target} into ${curLabel}` };
          },
        };
      }
      case "rebase":
      case "interactiveRebase": {
        const onto = this.must(op.onto);
        const todo: T.TodoItem[] = op.kind === "interactiveRebase" ? op.todo : this.rebaseTodo(op.onto);
        const replay = todo.filter((t) => t.action !== "drop");
        const commits = todo.map((t) => this.commits.get(t.oid)!).filter(Boolean);
        const conflict = this.touchesKeychain(commits) !== this.touchesKeychain(this.only(onto, head)) && (this.touchesKeychain(commits) || this.touchesKeychain(this.only(onto, head)));
        const up = cur ? this.upstreams.get(cur) : undefined;
        const pushed = up ? this.ancestors(this.refs.get(`refs/remotes/${up}`) ?? null) : new Set<string>();
        const rewritesPushed = commits.some((c) => pushed.has(c.oid));
        const drops = todo.filter((t) => t.action === "drop").length;
        const squashes = todo.filter((t) => t.action === "squash" || t.action === "fixup").length;
        return {
          title: `${op.kind === "interactiveRebase" ? "Interactive rebase" : "Rebase"} ${curLabel} onto ${op.onto}`,
          readback: [
            item("replays", plural(replay.length, "commit"), replay.length ? "neutral" : "warn"),
            ...(drops ? [item("drops", plural(drops, "commit"), "danger")] : []),
            ...(squashes ? [item("squashes", plural(squashes, "commit"))] : []),
            conflict ? item("conflicts", "1 predicted in crates/forge/src/keychain.rs (merge-tree dry run)", "danger") : item("conflicts", "0 predicted (merge-tree dry run)", "good"),
            rewritesPushed ? item("pushed commits", `rewritten; next push needs force-with-lease`, "warn") : item("push", "branch not pushed past fork: no force-push", "good"),
            dirty ? item("working tree", `${plural(dirty, "changed file")} stashed and restored around the rebase`, "warn") : item("working tree", "clean", "good"),
          ],
          undo: `Undo moves ${curLabel} back to ${short(head)}; kept 30 days.`,
          destructive: drops > 0,
          blocked: this.requireClean("rebase") ?? (!todo.length || this.ancestors(head).has(onto) ? `${curLabel} is already on top of ${op.onto}.` : null),
          run: async (progress) => {
            const before = this.snapshot();
            let base = onto;
            let prev: DCommit | null = null;
            const queue = todo.map((t) => ({ t, c: this.commits.get(t.oid)! }));
            let i = 0;
            for (const { t, c } of queue) {
              i++;
              progress(`Rebasing (${i}/${queue.length}) ${short(c.oid)} ${c.summary}`);
              await sleep(90);
              if (conflict && (c.branch === "fix/keychain-tokens" || !this.touchesKeychain(commits))) {
                this.sequence = { kind: "rebase", before, todo: queue.slice(i - 1).map((q) => q.c), done: i - 1, total: queue.length, onto: op.onto, branch: cur, base, stoppedAt: c.oid, title: `Rebase onto ${op.onto}` };
                this.head = { branch: null, oid: base };
                this.startConflict(short(c.oid));
                return { message: `Rebase stopped at ${short(c.oid)}: crates/forge/src/keychain.rs has conflicts.`, stopped: true };
              }
              if (t.action === "drop") continue;
              if ((t.action === "squash" || t.action === "fixup") && prev) {
                const msg = t.action === "squash" ? `${prev.body ? `${prev.body}\n\n` : ""}${c.summary}` : prev.body;
                const merged = this.newCommit(prev.parents, prev.summary, msg, cur ?? "detached", prev.author, [...this.commitDiffs(prev), ...this.commitDiffs(c)]);
                this.commits.delete(prev.oid);
                prev = merged;
              } else {
                const [s, ...b] = (t.action === "reword" && t.message ? t.message : c.summary).split("\n");
                prev = this.copyCommit(c, base, cur ?? "detached", s, t.action === "reword" ? b.join("\n").trim() : c.body);
              }
              base = prev.oid;
            }
            this.setHeadTarget(base);
            return { message: `Rebased ${curLabel} onto ${op.onto}: ${plural(replay.length, "commit")} replayed` };
          },
        };
      }
      case "cherryPick": {
        const commits = op.oids.map((o) => this.commits.get(this.must(o))!).sort((a, b) => a.seq - b.seq);
        const merges = commits.filter((c) => c.parents.length > 1).length;
        return {
          title: commits.length === 1 ? `Cherry-pick ${short(commits[0]!.oid)} onto ${curLabel}` : `Cherry-pick ${commits.length} commits onto ${curLabel}`,
          readback: [
            item("applies", commits.map((c) => `${short(c.oid)} ${c.summary}`).slice(0, 3).join("; ") + (commits.length > 3 ? ` and ${commits.length - 3} more` : "")),
            item("conflicts", "0 predicted (merge-tree dry run)", "good"),
            dirtyItem,
          ],
          undo: `Undo moves ${curLabel} back to ${short(head)}.`,
          blocked: this.requireClean("cherry-pick") ?? (merges ? "Merge commits cannot be cherry-picked without choosing a parent." : !head ? "There is no commit to apply onto yet." : null),
          run: async (progress) => {
            let base = head!;
            for (const c of commits) {
              progress(`Applying ${short(c.oid)} ${c.summary}`);
              await sleep(80);
              base = this.newCommit([base], c.summary, `${c.body ? `${c.body}\n\n` : ""}(cherry picked from commit ${c.oid})`, cur ?? "detached", c.author, this.commitDiffs(c)).oid;
            }
            this.setHeadTarget(base);
            return { message: `Cherry-picked ${plural(commits.length, "commit")} onto ${curLabel}` };
          },
        };
      }
      case "revert": {
        const c = this.commits.get(this.must(op.oid))!;
        return {
          title: `Revert ${short(c.oid)}`,
          readback: [item("new commit", `Revert "${c.summary}"`), item("on", curLabel), item("conflicts", "0 predicted (merge-tree dry run)", "good")],
          undo: `Undo removes the revert commit from ${curLabel}.`,
          blocked: this.requireClean("revert") ?? (c.parents.length > 1 ? "Reverting a merge needs a mainline parent; use the terminal for now." : null),
          run: async () => {
            const r = this.newCommit([head!], `Revert "${c.summary}"`, `This reverts commit ${c.oid}.`, cur ?? "detached");
            this.setHeadTarget(r.oid);
            return { message: `Reverted ${short(c.oid)} as ${short(r.oid)}` };
          },
        };
      }
      case "reset": {
        const target = this.must(op.target);
        const leaving = this.only(head, target);
        const hard = op.mode === "hard";
        return {
          title: `Reset ${curLabel} to ${short(target)} (${op.mode})`,
          readback: [
            item("moves", `${curLabel} ${short(head)} → ${short(target)}`),
            leaving.length ? item("leaves branch", plural(leaving.length, "commit"), "warn") : item("leaves branch", "no commits"),
            op.mode === "soft" ? item("changes", "kept staged") : op.mode === "mixed" ? item("changes", "kept, unstaged") : item("discards", dirty ? `${plural(dirty, "changed file")} in the working tree` : "nothing uncommitted", dirty ? "danger" : "neutral"),
          ],
          undo: hard && dirty ? "Undo restores the branch; discarded files come back from the journal backup." : `Undo moves ${curLabel} back to ${short(head)}.`,
          destructive: hard || leaving.length > 0,
          blocked: this.requireClean("reset"),
          run: async () => {
            this.setHeadTarget(target);
            if (op.mode === "mixed") for (const [p, f] of this.work) (f.index = f.head && [...f.head]), this.tidy(p);
            if (hard) for (const [p, f] of [...this.work]) if (f.head !== null || f.index !== null) this.work.delete(p);
            return { message: `Reset ${curLabel} to ${short(target)} (${op.mode})` };
          },
        };
      }
      case "fetch": {
        const remote = op.remote ?? "origin";
        return {
          title: `Fetch ${op.remote ?? "all remotes"}`,
          readback: [item("from", this.remotes.map((r) => r.name).join(", ") || "no remotes"), item("prune", op.prune ? "deleted remote branches are removed" : "off"), item("local branches", "unchanged", "good")],
          undo: "Fetching only updates remote-tracking branches; nothing local to undo.",
          network: true,
          blocked: !this.remotes.length ? "This repository has no remotes. Add one first." : null,
          run: async (progress) => {
            progress(`Fetching ${remote}`);
            await sleep(350);
            progress("remote: Enumerating objects: 24, done.");
            await sleep(250);
            let note = "already up to date";
            if (this.fetches++ === 0 && this.refs.has("refs/remotes/origin/main")) {
              const m = this.refs.get("refs/remotes/origin/main")!;
              const c = this.newCommit([m], "Show stash file counts in the rail", "", "main", TEAM[1]);
              this.refs.set("refs/remotes/origin/main", c.oid);
              const b1 = this.newCommit([m], "Show Bitbucket pipelines in PR view", "", "feat/bb-pipelines", TEAM[4]);
              this.refs.set("refs/remotes/origin/feat/bb-pipelines", b1.oid);
              progress(`   ${short(m)}..${short(c.oid)}  main       -> origin/main`);
              progress(" * [new branch]      feat/bb-pipelines -> origin/feat/bb-pipelines");
              note = "origin/main moved 1 commit; 1 new branch";
            }
            return { message: `Fetched ${remote}: ${note}`, journal: false };
          },
        };
      }
      case "pull": {
        const up = cur ? this.upstreams.get(cur) : undefined;
        const upOid = up ? this.refs.get(`refs/remotes/${up}`) : undefined;
        const [ahead, behind] = this.aheadBehind(head, upOid ?? null);
        const ff = ahead === 0;
        return {
          title: `Pull ${up ?? "upstream"} into ${curLabel}`,
          readback: [
            item("fetches", up ? up.split("/")[0]! : "no upstream"),
            item("brings in", `${plural(behind, "commit")} known now; more after fetch`),
            item("then", behind === 0 ? "nothing to integrate yet" : ff ? "fast-forward" : op.rebase ? `rebase ${plural(ahead, "local commit")}` : "merge commit"),
            dirtyItem,
          ],
          undo: `Undo moves ${curLabel} back to ${short(head)}.`,
          network: true,
          blocked: this.requireClean("pull") ?? (!cur ? "HEAD is detached; check out a branch to pull." : !up ? `${cur} has no upstream. Push with "set upstream" first.` : null),
          run: async (progress) => {
            progress(`Fetching ${up!.split("/")[0]}`);
            await sleep(400);
            const tip = this.refs.get(`refs/remotes/${up}`)!;
            const [a, b] = this.aheadBehind(this.headOid(), tip);
            if (b === 0) return { message: `${cur} is up to date with ${up}` };
            if (a === 0) this.setHeadTarget(tip);
            else if (op.rebase) {
              let base = tip;
              for (const c of this.only(this.headOid(), tip)) base = this.copyCommit(c, base, cur!).oid;
              this.setHeadTarget(base);
            } else this.setHeadTarget(this.newCommit([this.headOid()!, tip], `Merge branch '${up}' into ${cur}`, "", cur!).oid);
            progress(`Updating ${short(head)}..${short(this.headOid())}`);
            return { message: `Pulled ${plural(b, "commit")} from ${up}` };
          },
        };
      }
      case "push": {
        const local = this.refs.get(`refs/heads/${op.branch}`);
        const remoteRef = `refs/remotes/${op.remote}/${op.branch}`;
        const remoteOid = this.refs.get(remoteRef) ?? null;
        const [ahead, behind] = this.aheadBehind(local ?? null, remoteOid);
        const diverged = !!remoteOid && behind > 0;
        const force = op.force === "withLease";
        return {
          title: `Push ${op.branch} to ${op.remote}${force ? " (force with lease)" : ""}`,
          readback: [
            item("sends", remoteOid ? plural(ahead, "commit") : `new branch, ${plural(this.only(local ?? null, this.refs.get("refs/remotes/origin/main") ?? null).length, "commit")} past origin/main`),
            diverged ? item("remote has", `${plural(behind, "commit")} you do not have`, force ? "danger" : "warn") : item("force", "not needed", "good"),
            ...(op.setUpstream ? [item("sets upstream", `${op.remote}/${op.branch}`)] : []),
          ],
          undo: diverged && force ? `Undo pushes ${short(remoteOid)} back with force-with-lease.` : "Undo moves the remote branch back with a force-with-lease push.",
          destructive: diverged && force,
          network: true,
          blocked: !local ? `${op.branch} does not exist.` : remoteOid && ahead === 0 && !diverged ? `${op.remote}/${op.branch} is already up to date.` : diverged && !force ? `${op.remote}/${op.branch} has ${plural(behind, "commit")} you do not have. Pull first, or push with force-with-lease.` : null,
          run: async (progress) => {
            progress(`To ${this.remotes.find((r) => r.name === op.remote)?.url ?? op.remote}`);
            await sleep(500);
            progress(`   ${short(remoteOid)}..${short(local)}  ${op.branch} -> ${op.branch}`);
            this.refs.set(remoteRef, local!);
            if (op.setUpstream || !this.upstreams.has(op.branch)) this.upstreams.set(op.branch, `${op.remote}/${op.branch}`);
            return { message: `Pushed ${op.branch} to ${op.remote}` };
          },
        };
      }
      case "stashPush": {
        const files = [...this.work].filter(([, f]) => (op.includeUntracked ? true : f.head !== null || f.index !== null));
        return {
          title: "Stash changes",
          readback: [item("stashes", plural(files.length, "file")), item("untracked", op.includeUntracked ? "included" : "left in place"), item("message", op.message || `WIP on ${curLabel}`)],
          undo: "Undo restores the files and removes the stash entry.",
          blocked: this.requireClean("stash") ?? (!files.length ? "There is nothing to stash." : null),
          run: async () => {
            this.stashes.unshift({ oid: fakeOid(`stash:${Date.now()}`), message: op.message || `WIP on ${curLabel}: ${short(head)}`, branch: cur, time: Math.floor(Date.now() / 1000), files: new Map(files.map(([p, f]) => [p, { ...f }])) });
            for (const [p] of files) this.work.delete(p);
            return { message: `Stashed ${plural(files.length, "file")}` };
          },
        };
      }
      case "stashApply": {
        const s = this.stashes[op.index];
        const clash = s ? [...s.files.keys()].filter((p) => this.work.has(p)) : [];
        return {
          title: `${op.pop ? "Pop" : "Apply"} stash@{${op.index}}`,
          readback: [item("restores", s ? plural(s.files.size, "file") : "nothing"), item("stash entry", op.pop ? "removed after applying" : "kept", op.pop ? "warn" : "neutral"), clash.length ? item("overlaps", clash.join(", "), "danger") : item("conflicts", "none with your changes", "good")],
          undo: op.pop ? "Undo puts the stash entry back and restores your working tree." : "Undo restores your working tree as it was.",
          blocked: !s ? `stash@{${op.index}} does not exist.` : clash.length ? `Local changes to ${clash[0]} would be overwritten. Commit or stash them first.` : null,
          run: async () => {
            for (const [p, f] of s!.files) this.work.set(p, { head: f.head, index: f.head, work: f.work && [...f.work] });
            if (op.pop) this.stashes.splice(op.index, 1);
            return { message: `${op.pop ? "Popped" : "Applied"} stash@{${op.index}}` };
          },
        };
      }
      case "stashDrop": {
        const s = this.stashes[op.index];
        return {
          title: `Drop stash@{${op.index}}`,
          readback: [item("deletes", s ? `"${s.message}"` : "nothing", "danger"), item("files", s ? plural(s.files.size, "file") : "0")],
          undo: "Undo brings the entry back; the commit stays recoverable for 30 days.",
          destructive: true,
          blocked: !s ? `stash@{${op.index}} does not exist.` : null,
          run: async () => {
            this.stashes.splice(op.index, 1);
            return { message: `Dropped stash@{${op.index}}` };
          },
        };
      }
      case "discard": {
        const paths = op.paths.filter((p) => this.work.has(p));
        const untracked = paths.filter((p) => this.work.get(p)!.index === null && this.work.get(p)!.head === null);
        return {
          title: paths.length === 1 ? `Discard changes to ${paths[0]}` : `Discard changes to ${plural(paths.length, "file")}`,
          readback: [item("discards", `unstaged edits in ${plural(paths.length, "file")}`, "danger"), ...(untracked.length ? [item("deletes", `${plural(untracked.length, "untracked file")}`, "danger")] : []), item("staged changes", "kept")],
          undo: "Undo restores the discarded edits from the journal backup.",
          destructive: true,
          blocked: !paths.length ? "Those files have no changes." : null,
          run: async () => {
            for (const p of paths) {
              const f = this.work.get(p)!;
              if (f.index === null && f.head === null) this.work.delete(p);
              else {
                f.work = f.index && [...f.index];
                this.tidy(p);
              }
            }
            return { message: `Discarded changes to ${plural(paths.length, "file")}` };
          },
        };
      }
      case "discardLines": {
        const sel = op.selection;
        const f = this.work.get(sel.path);
        const n = sel.lines.length;
        return {
          title: `Discard ${n ? plural(n, "line") : "hunk"} in ${sel.path}`,
          readback: [item("discards", n ? `${plural(n, "selected line")} of hunk ${sel.hunk + 1}` : `hunk ${sel.hunk + 1}`, "danger"), item("rest of file", "kept")],
          undo: "Undo restores the discarded lines from the journal backup.",
          destructive: true,
          blocked: !f ? `${sel.path} has no changes.` : null,
          run: async () => {
            const hunks = diffLines(f!.index ?? [], f!.work ?? []);
            const pick = this.selectionOf(sel);
            f!.work = applyChanges(f!.index ?? [], hunks, (h, l) => !pick(h, l));
            this.tidy(sel.path);
            return { message: `Discarded ${n ? plural(n, "line") : "a hunk"} in ${sel.path}` };
          },
        };
      }
      case "createTag": {
        const target = this.must(op.target || "HEAD");
        return {
          title: `Tag ${short(target)} as ${op.name}`,
          readback: [item("new tag", op.name, "good"), item("points at", short(target)), item("kind", op.message ? "annotated" : "lightweight"), item("remote", "not pushed")],
          undo: `Undo deletes the tag ${op.name}.`,
          blocked: !op.name ? "Give the tag a name." : this.refs.has(`refs/tags/${op.name}`) ? `Tag ${op.name} already exists.` : null,
          run: async () => {
            this.refs.set(`refs/tags/${op.name}`, target);
            return { message: `Tagged ${short(target)} as ${op.name}` };
          },
        };
      }
      case "deleteTag": {
        const t = this.refs.get(`refs/tags/${op.name}`);
        return {
          title: `Delete tag ${op.name}`,
          readback: [item("deletes", `${op.name} at ${short(t)}`, "danger"), item("remote", "copies on remotes are kept")],
          undo: `Undo recreates ${op.name} at ${short(t)}.`,
          destructive: true,
          blocked: !t ? `Tag ${op.name} does not exist.` : null,
          run: async () => {
            this.refs.delete(`refs/tags/${op.name}`);
            return { message: `Deleted tag ${op.name}` };
          },
        };
      }
      case "addRemote":
        return {
          title: `Add remote ${op.name}`,
          readback: [item("name", op.name), item("url", op.url)],
          undo: `Undo removes ${op.name}.`,
          blocked: !op.name || !op.url ? "Give the remote a name and URL." : this.remotes.some((r) => r.name === op.name) ? `${op.name} already exists.` : null,
          run: async () => {
            this.remotes = [...this.remotes, { name: op.name, url: op.url, forge: null }];
            return { message: `Added remote ${op.name}` };
          },
        };
      case "removeRemote":
        return {
          title: `Remove remote ${op.name}`,
          readback: [item("removes", op.name, "danger"), item("remote-tracking branches", "deleted locally", "warn")],
          undo: `Undo adds ${op.name} back.`,
          destructive: true,
          blocked: !this.remotes.some((r) => r.name === op.name) ? `${op.name} does not exist.` : null,
          run: async () => {
            this.remotes = this.remotes.filter((r) => r.name !== op.name);
            for (const n of [...this.refs.keys()]) if (n.startsWith(`refs/remotes/${op.name}/`)) this.refs.delete(n);
            return { message: `Removed remote ${op.name}` };
          },
        };
      case "continue":
      case "skip": {
        const s = this.sequence;
        const left = [...this.conflicts.values()].filter((c) => !c.resolved).length;
        const remaining = s ? s.todo.length - (op.kind === "skip" ? 1 : 0) : 0;
        return {
          title: s ? `${op.kind === "skip" ? "Skip commit and continue" : "Continue"} ${s.kind}` : "Continue",
          readback: s
            ? [
                left && op.kind === "continue" ? item("still conflicted", plural(left, "file"), "danger") : item("conflicts", "all resolved", "good"),
                s.kind === "rebase" ? item("then replays", plural(Math.max(0, remaining - (op.kind === "continue" ? 0 : 0)), "commit")) : item("then", "creates the merge commit"),
              ]
            : [],
          undo: s ? `Undo returns ${s.branch ?? "HEAD"} to ${short(s.base)}.` : "",
          destructive: op.kind === "skip",
          blocked: !s ? "No merge or rebase is in progress." : left && op.kind === "continue" ? `${plural(left, "file")} still conflicted. Resolve ${left === 1 ? "it" : "them"} first.` : null,
          run: async (progress) => {
            const seq = s!;
            const before = seq.before;
            for (const [p, c] of this.conflicts) {
              if (op.kind === "skip") this.work.delete(p);
              else {
                const f = this.work.get(p);
                if (f) f.head = f.index && [...f.index];
                this.tidy(p);
              }
              void c;
            }
            this.conflicts.clear();
            if (seq.kind === "merge") {
              this.setHeadTarget(this.newCommit([this.headOid()!, seq.mergeTarget!], `Merge branch '${seq.onto}' into ${seq.branch ?? "HEAD"}`, "", seq.branch ?? "detached").oid);
            } else {
              let base = this.headOid()!;
              const [first, ...rest] = seq.todo;
              if (first && op.kind === "continue") base = this.copyCommit(first, base, seq.branch ?? "detached").oid;
              for (const c of rest) {
                progress(`Rebasing ${short(c.oid)} ${c.summary}`);
                await sleep(80);
                base = this.copyCommit(c, base, seq.branch ?? "detached").oid;
              }
              if (seq.branch) {
                this.refs.set(`refs/heads/${seq.branch}`, base);
                this.head = { branch: seq.branch, oid: base };
              } else this.setHeadTarget(base);
            }
            this.sequence = null;
            const kind = seq.kind;
            this.record(`${seq.title.toLowerCase()}`, kind, before);
            return { message: `${kind === "merge" ? "Merge" : "Rebase"} finished` };
          },
        };
      }
      case "abort": {
        const s = this.sequence;
        return {
          title: s ? `Abort ${s.kind}` : "Abort",
          readback: s ? [item("restores", `${s.branch ?? "HEAD"} to ${short(s.base)}`), item("drops", "conflict resolutions made so far", "danger")] : [],
          undo: "Nothing to undo afterwards: the branch is back where it started.",
          destructive: true,
          blocked: !s ? "No merge or rebase is in progress." : null,
          run: async () => {
            this.restore(s!.before);
            this.conflicts.clear();
            this.sequence = null;
            return { message: `${s!.kind === "merge" ? "Merge" : "Rebase"} aborted; ${s!.branch ?? "HEAD"} is back at ${short(s!.base)}`, journal: false };
          },
        };
      }
      case "undo": {
        const j = this.journal.find((e) => e.id === op.journalId);
        const snap = this.undoSnapshots.get(op.journalId);
        const moved = j ? j.refsBefore.map((r) => `${r.name.replace(/^refs\/(heads|remotes|tags)\//, "")} → ${short(r.oid)}`) : [];
        return {
          title: j ? `Undo ${j.title}` : "Undo",
          readback: j
            ? [
                ...(moved.length ? [item("moves", moved.slice(0, 3).join("; "))] : []),
                ...(j.headBefore !== j.headAfter ? [item("HEAD", `back to ${j.headBefore && /^[0-9a-f]{40}$/.test(j.headBefore) ? short(j.headBefore) : j.headBefore}`)] : []),
                item("working tree", j.worktreeBackup ? "restored from backup" : "restored to how it was", "warn"),
              ]
            : [],
          undo: "The undo is journaled too; you can redo by undoing it.",
          blocked: !j ? "That journal entry no longer exists." : j.undone ? "Already undone." : !j.undoable || !snap ? "This entry cannot be undone." : this.requireClean("undo"),
          run: async () => {
            const before = this.snapshot();
            this.restore(snap!);
            j!.undone = true;
            this.record(`undo ${j!.title}`, "undo", before, true);
            return { message: `Undid ${j!.title}` };
          },
        };
      }
      case "mergePullRequest":
        return fail("invalid", "Pull request merges are planned by the forge backend.");
    }
  }
}

interface PlanResult {
  title: string;
  readback: T.ReadbackItem[];
  undo: string;
  blocked?: string | null;
  destructive?: boolean;
  network?: boolean;
  run: Pending["run"];
}

function toChange(d: T.FileDiff): T.FileChange {
  let additions = 0;
  let deletions = 0;
  for (const h of d.hunks) for (const l of h.lines) l.kind === "add" ? additions++ : l.kind === "del" ? deletions++ : 0;
  return { path: d.path, oldPath: d.oldPath, status: d.status, additions, deletions, binary: d.binary };
}

function fileChange(path: string, a: Lines, b: Lines, status: T.ChangeStatus): T.FileChange {
  return toChange({ path, oldPath: null, status, binary: false, tooLarge: false, hunks: diffLines(a ?? [], b ?? []) });
}
