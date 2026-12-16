import { beforeAll, describe, expect, it } from "vitest";
import type * as T from "../types";
import { DemoRepo } from "./repo";
import { applyChanges, diffLines } from "./linediff";

const noop = () => {};

describe("line diff", () => {
  it("round-trips: applying every change yields the new side", () => {
    const a = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const b = ["a", "B", "c", "d", "e", "f", "g", "h", "x", "y", "i", "j"];
    const hunks = diffLines(a, b, 1);
    expect(applyChanges(a, hunks, () => true)).toEqual(b);
    expect(applyChanges(a, hunks, () => false)).toEqual(a);
  });
  it("adds word emphasis to paired lines", () => {
    const [h] = diffLines(["const win = useRowWindow(rows, 200);"], ["const win = useRowWindow(rows, over);"]);
    const add = h!.lines.find((l) => l.kind === "add")!;
    expect(add.text.slice(add.emphasis[0]![0], add.emphasis[0]![1])).toBe("over");
  });
});

describe("demo repository", () => {
  let repo: DemoRepo;
  const run = async (op: T.Operation) => {
    const c = repo.plan(op);
    expect(c.blocked).toBeNull();
    return repo.execute(c.id);
  };
  beforeAll(() => {
    repo = new DemoRepo("/demo/tauri-git-client", "main", noop, 1_800_000_000);
  });

  it("has a few thousand commits and a consistent lane layout", () => {
    const info = repo.info();
    expect(info.commitCount).toBeGreaterThan(4900);
    expect(info.head.branch).toBe("feature/graph-virtualization");
    expect(info.ahead).toBe(3);
    const chunk = repo.graphChunk("all", 0, 400);
    expect(chunk.rows[0]!.refs).toContain("HEAD");
    expect(chunk.rows[0]!.shortOid).toBe("a41f2c9");
    // Lanes leaving a row's bottom must enter the next row's top.
    for (let i = 0; i + 1 < chunk.rows.length; i++) {
      const out = new Set(chunk.rows[i]!.lower.map((s) => s.to));
      const inn = new Set(chunk.rows[i + 1]!.upper.map((s) => s.from));
      expect([...inn].sort()).toEqual([...out].sort());
    }
  });

  it("stages a single line and leaves the rest unstaged", () => {
    const before = repo.workingDiff("src/ui/GraphRows.tsx", "unstaged");
    const h = before.hunks[0]!;
    const li = h.lines.findIndex((l) => l.kind === "add");
    repo.stageLines({ path: "src/ui/GraphRows.tsx", source: "unstaged", hunk: 0, lines: [li] });
    const staged = repo.workingDiff("src/ui/GraphRows.tsx", "staged");
    expect(staged.hunks.flatMap((x) => x.lines).filter((l) => l.kind !== "context")).toHaveLength(1);
    repo.unstage(["src/ui/GraphRows.tsx"]);
    expect(repo.workingStatus().staged.map((f) => f.path)).not.toContain("src/ui/GraphRows.tsx");
  });

  it("commits staged files and undoes the commit through the journal", async () => {
    const tip = repo.info().head.oid;
    repo.stage(["src/ui/rowWindow.test.ts"]);
    const out = repo.commit("Add row window tests", false);
    expect(out.repo.head.oid).not.toBe(tip);
    expect(repo.workingStatus().unstaged.map((f) => f.path)).not.toContain("src/ui/rowWindow.test.ts");
    await run({ kind: "undo", journalId: out.journalId! });
    expect(repo.info().head.oid).toBe(tip);
  });

  it("checks out, creates and deletes branches", async () => {
    await run({ kind: "createBranch", name: "spike/x", from: "HEAD", checkout: true });
    expect(repo.info().head.branch).toBe("spike/x");
    expect(repo.plan({ kind: "deleteBranch", name: "spike/x", force: false }).blocked).toMatch(/checked out/);
    await run({ kind: "checkout", target: "feature/graph-virtualization" });
    await run({ kind: "deleteBranch", name: "spike/x", force: false });
    expect(repo.listRefs().some((r) => r.short === "spike/x")).toBe(false);
  });

  it("rebases by replaying commits with new ids", async () => {
    await run({ kind: "stashPush", message: null, includeUntracked: true });
    const old = repo.info().head.oid;
    await run({ kind: "rebase", onto: "feat/palette-recency" });
    const info = repo.info();
    expect(info.head.oid).not.toBe(old);
    expect(repo.plan({ kind: "rebase", onto: "feat/palette-recency" }).blocked).toMatch(/already on top/);
    expect(repo.graphChunk("current", 0, 1).rows[0]!.summary).toBe("Virtualize graph rows past 10k commits");
  });

  it("stops a conflicting merge and finishes it after resolving", async () => {
    const out = await run({ kind: "merge", target: "fix/keychain-tokens", noFf: false });
    expect(out.stopped).toBe(true);
    expect(repo.info().state.kind).toBe("merging");
    expect(repo.plan({ kind: "continue" }).blocked).toMatch(/conflicted/);
    const f = repo.conflictFile("crates/forge/src/keychain.rs");
    expect(f.hunks).toHaveLength(2);
    repo.pickConflict(f.path, 0, "ours");
    const after = repo.pickConflict(f.path, 1, "theirs");
    repo.resolveConflict(f.path, after.merged);
    await run({ kind: "continue" });
    expect(repo.info().state.kind).toBe("clean");
    expect(repo.graphChunk("current", 0, 1).rows[0]!.isMerge).toBe(true);
  });

  it("rejects stale clearances", async () => {
    const c = repo.plan({ kind: "createTag", name: "v9", target: "HEAD", message: null });
    repo.stage([]);
    await expect(repo.execute(c.id)).rejects.toMatchObject({ ipc: { kind: "staleClearance" } });
  });

  it("blocks a non-fast-forward push without force", async () => {
    await run({ kind: "reset", target: "feat/palette-recency", mode: "hard" });
    const c = repo.plan({ kind: "push", remote: "origin", branch: "feature/graph-virtualization", force: "none", setUpstream: false });
    expect(c.blocked).toMatch(/Pull first|force/);
    const f = repo.plan({ kind: "push", remote: "origin", branch: "feature/graph-virtualization", force: "withLease", setUpstream: false });
    expect(f.blocked).toBeNull();
  });
});
