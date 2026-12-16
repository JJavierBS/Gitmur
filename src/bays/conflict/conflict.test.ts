import { beforeEach, describe, expect, it } from "vitest";
import type * as T from "../../ipc/types";
import { DemoRepo } from "../../ipc/demo/repo";
import { applyPick, hasMarkers, lineTints, markerBlocks, stepStates } from "./model";

const TEXT = ["a", "<<<<<<< main", "ours 1", "=======", "theirs 1", "theirs 2", ">>>>>>> 3c51e8a", "b", "<<<<<<< main", "o2", "||||||| base", "b2", "=======", "t2", ">>>>>>> 3c51e8a", "c"].join("\n");

describe("conflict markers", () => {
  it("finds blocks with and without a diff3 base", () => {
    const b = markerBlocks(TEXT);
    expect(b).toHaveLength(2);
    expect(b[0]).toMatchObject({ start: 1, mid: 3, end: 6, base: null, ours: ["ours 1"], theirs: ["theirs 1", "theirs 2"] });
    expect(b[1]).toMatchObject({ base: 10, ours: ["o2"], theirs: ["t2"] });
  });

  it("applies each pick to one block and keeps everything else", () => {
    expect(applyPick(TEXT, 0, "ours").split("\n").slice(0, 3)).toEqual(["a", "ours 1", "b"]);
    expect(applyPick(TEXT, 0, "theirs").split("\n").slice(0, 4)).toEqual(["a", "theirs 1", "theirs 2", "b"]);
    expect(applyPick(TEXT, 0, "bothOursFirst").split("\n").slice(1, 4)).toEqual(["ours 1", "theirs 1", "theirs 2"]);
    expect(applyPick(TEXT, 0, "bothTheirsFirst").split("\n").slice(1, 4)).toEqual(["theirs 1", "theirs 2", "ours 1"]);
    const both = applyPick(applyPick(TEXT, 1, "theirs"), 0, "ours");
    expect(both).toBe(["a", "ours 1", "b", "t2", "c"].join("\n"));
    expect(hasMarkers(both)).toBe(false);
    expect(applyPick(TEXT, 5, "ours")).toBe(TEXT);
  });

  it("keeps manual edits outside the picked block", () => {
    const edited = TEXT.replace("a\n", "a edited\n");
    expect(applyPick(edited, 1, "ours").startsWith("a edited\n")).toBe(true);
  });

  it("tints ours, base, theirs and marker lines", () => {
    const t = lineTints(TEXT);
    expect(t.slice(0, 8)).toEqual([null, "marker", "ours", "marker", "theirs", "theirs", "marker", null]);
    expect(t[11]).toBe("base");
  });

  it("derives rebase step states from the stop", () => {
    expect(stepStates(["a", "b", "c"], "b", 2)).toEqual(["replayed", "stopped", "pending"]);
    expect(stepStates(["a", "b", "c"], null, 1)).toEqual(["stopped", "pending", "pending"]);
    expect(stepStates(["a", "b", "c"], "zzz", 3)).toEqual(["replayed", "replayed", "stopped"]);
  });
});

describe("conflict picks in the demo backend", () => {
  let repo: DemoRepo;
  const PATH = "crates/forge/src/keychain.rs";

  beforeEach(async () => {
    repo = new DemoRepo("/demo/conflict", "main", () => {}, 1_700_000_000);
    const c = repo.plan({ kind: "rebase", onto: "fix/keychain-tokens" });
    expect(c.blocked).toBeNull();
    const out = await repo.execute(c.id);
    expect(out.stopped).toBe(true);
  });

  it("stops the rebase with a conflicted file and its hunks", () => {
    const info = repo.info();
    expect(info.state.kind).toBe("rebasing");
    expect(repo.workingStatus().conflicted.map((f) => f.path)).toEqual([PATH]);
    const f: T.ConflictFile = repo.conflictFile(PATH);
    expect(f.hunks).toHaveLength(2);
    expect(markerBlocks(f.merged)).toHaveLength(2);
  });

  it("applies a pick the same way the UI applies it to an edited buffer", () => {
    const before = repo.conflictFile(PATH);
    const after = repo.pickConflict(PATH, before.hunks[0]!.index, "theirs");
    expect(after.hunks).toHaveLength(1);
    expect(after.merged).toBe(applyPick(before.merged, 0, "theirs"));
    const both = repo.pickConflict(PATH, after.hunks[0]!.index, "bothOursFirst");
    expect(both.hunks).toHaveLength(0);
    expect(hasMarkers(both.merged)).toBe(false);
    expect(both.merged).toContain("entry.set_password(token)?;\n    entry.set_password(token).map_err(Error::keychain)?;");
  });

  it("refuses to resolve while markers remain, then clears the file", () => {
    const f = repo.conflictFile(PATH);
    expect(() => repo.resolveConflict(PATH, f.merged)).toThrow(/conflict markers/);
    repo.resolveConflict(PATH, applyPick(applyPick(f.merged, 1, "ours"), 0, "ours"));
    expect(repo.workingStatus().conflicted).toEqual([]);
  });
});
