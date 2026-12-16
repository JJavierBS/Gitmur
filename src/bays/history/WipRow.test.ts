import { describe, expect, it } from "vitest";
import type { FileChange, GraphRow, WorkingStatus } from "../../ipc/types";
import { headLink, summarizeStatus } from "./WipRow";

const file = (path: string, status: FileChange["status"]) => ({ path, status, oldPath: null, additions: 0, deletions: 0, binary: false }) as FileChange;

describe("summarizeStatus", () => {
  it("counts a file with staged and unstaged changes once, as new when it was added", () => {
    const status: WorkingStatus = {
      staged: [file("a", "added"), file("b", "modified")],
      unstaged: [file("a", "modified"), file("c", "untracked"), file("d", "deleted")],
      conflicted: [],
    };
    expect(summarizeStatus(status)).toEqual({ files: 4, added: 2, edited: 1, deleted: 1, conflicted: 0, staged: 2 });
  });
  it("is empty without a status", () => {
    expect(summarizeStatus(undefined).files).toBe(0);
  });
});

describe("headLink", () => {
  const row = (oid: string, lane: number, lanes: number[] = []) => ({ oid, lane, upper: lanes.map((l) => ({ from: l, to: l, color: 0 })), lower: [] }) as unknown as GraphRow;
  it("is clear only when no newer row uses HEAD's lane", () => {
    const free = [row("x", 1), row("head", 0)];
    expect(headLink((i) => free[i], "head", 2)).toEqual({ row: 1, lane: 0, clear: true });
    const busy = [row("x", 1, [0]), row("head", 0)];
    expect(headLink((i) => busy[i], "head", 2)?.clear).toBe(false);
  });
  it("gives up when HEAD is not loaded", () => {
    expect(headLink(() => undefined, "head", 5)).toBeNull();
  });
});
