import { describe, expect, it } from "vitest";
import type { BranchLine, LineNode } from "../ipc/types";
import { COLUMN, forkPath, labelRoom, labelX, linkPath, neighborTrack, rowX, runPath, trackY } from "./trackGeometry";

const w = { total: 100, first: 60, width: 40 * COLUMN };
const line = (over: Partial<BranchLine> = {}): BranchLine => ({
  id: 1,
  name: "feature/x",
  color: 3,
  track: 2,
  tip: 5,
  root: 20,
  end: 5,
  fork: { row: 25, oid: "a", shortOid: "a", summary: "base", track: 0, name: "main" },
  ...over,
});

describe("track geometry", () => {
  it("puts newer commits further right", () => {
    expect(rowX(0, w) - rowX(1, w)).toBe(COLUMN);
    expect(rowX(39, w)).toBe(COLUMN / 2);
  });

  it("starts a branch at the commit it came from and ends on its own track", () => {
    const p = forkPath(line(), w);
    expect(p.startsWith(`M${rowX(25, w)} ${trackY(0)}V`)).toBe(true);
    expect(p.endsWith(` ${trackY(2)}`)).toBe(true);
    expect(runPath(line(), w).endsWith(`H${rowX(5, w)}`)).toBe(true);
  });

  it("cuts lines that start far outside the window", () => {
    const old = line({ root: 90_000, fork: { ...line().fork!, row: 90_001 } });
    expect(forkPath(old, w)).toBe("");
    expect(runPath(old, w).startsWith("M-60 ")).toBe(true);
  });

  it("ends every merge at the merge commit, on or beside the branch's track", () => {
    const base = { fromRow: 10, fromTrack: 2, toRow: 4, toTrack: 0, color: 1 };
    const tip = linkPath({ ...base, fromTip: true }, w);
    expect(tip).toContain(`M${rowX(10, w)} ${trackY(2)}H`);
    expect(tip.endsWith(`V${trackY(0)}`)).toBe(true);
    const middle = linkPath({ ...base, fromTip: false }, w);
    expect(middle).not.toContain(`${trackY(2)}H`);
    expect(middle.endsWith(`V${trackY(0)}`)).toBe(true);
  });

  it("keeps the label in view while the line runs on, but never past its end", () => {
    const l = line();
    const start = labelX(l, w, 0);
    expect(start).toBeGreaterThan(rowX(25, w));
    expect(labelX(l, w, start + 100)).toBe(start + 108);
    expect(labelX(l, w, 1e6)).toBe(rowX(5, w) - 40);
  });

  it("lets a label grow up to the next one on its track", () => {
    expect(labelRoom(100, [100, 320, 900], 2000)).toBe(210);
    expect(labelRoom(900, [100, 500, 900], 2000)).toBe(280);
    expect(labelRoom(900, [], 1138)).toBe(230);
  });

  it("moves to the closest commit of the nearest track", () => {
    const tracks = [0, 2, 1, 0, 1, 2];
    const at = (i: number) => (tracks[i] === undefined ? undefined : ({ track: tracks[i] } as LineNode));
    expect(neighborTrack(at, 3, 1, 0, 5)).toBe(2);
    expect(neighborTrack(at, 5, -1, 0, 5)).toBe(4);
    expect(neighborTrack(at, 0, -1, 0, 5)).toBeNull();
  });
});
