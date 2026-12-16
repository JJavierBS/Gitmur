import type { GraphRow, Oid, Seg } from "../types";
import type { BranchColors } from "../../lib/lanes";
import type { DCommit } from "./model";

export interface Layout {
  rows: GraphRow[];
  maxLanes: number;
  rowOf: Map<Oid, number>;
}

/**
 * Lane allocation over commits in display order (newest first, children before parents).
 * Lanes keep fixed columns; a freed column is reused by the next new line. Lane 0 is held for
 * the base branch until its tip appears so main reads as the trunk.
 */
export function layoutRows(ordered: readonly DCommit[], refsAt: (oid: Oid) => string[], palette: BranchColors, parentsOf: (c: DCommit) => Oid[] = (c) => c.parents): Layout {
  const lanes: (Oid | null)[] = [];
  const colors: number[] = [];
  const rows: GraphRow[] = [];
  const rowOf = new Map<Oid, number>();
  let maxLanes = 1;
  let baseSeen = false;
  const byOid = new Map(ordered.map((c) => [c.oid, c]));
  const colorOf = (c: DCommit | undefined) => (c ? palette.of(c.branch) : 0);

  const alloc = (forBase: boolean): number => {
    const from = !baseSeen && !forBase ? 1 : 0;
    for (let i = from; i < lanes.length; i++) if (lanes[i] === null) return i;
    while (lanes.length < from) {
      lanes.push(null);
      colors.push(0);
    }
    lanes.push(null);
    colors.push(0);
    return lanes.length - 1;
  };

  for (const c of ordered) {
    const parents = parentsOf(c).filter((p) => byOid.has(p));
    const myColor = colorOf(c);
    const isBase = myColor === 0;
    const expecting: number[] = [];
    lanes.forEach((l, i) => l === c.oid && expecting.push(i));
    let node: number;
    if (expecting.length) node = expecting.find((i) => colors[i] === myColor) ?? expecting[0]!;
    else node = alloc(isBase);
    if (isBase) baseSeen = true;

    const upper: Seg[] = [];
    lanes.forEach((l, i) => {
      if (l === null) return;
      upper.push(l === c.oid ? { from: i, to: node, color: colors[i]! } : { from: i, to: i, color: colors[i]! });
    });
    for (const i of expecting) lanes[i] = null;
    lanes[node] = null;
    colors[node] = myColor;

    const lower: Seg[] = [];
    const merges: number[] = [];
    const fresh: number[] = [];
    parents.forEach((p, k) => {
      if (k === 0) {
        lanes[node] = p;
        return;
      }
      const existing = lanes.indexOf(p);
      if (existing >= 0) {
        merges.push(existing);
        return;
      }
      const lane = alloc(colorOf(byOid.get(p)) === 0);
      lanes[lane] = p;
      colors[lane] = colorOf(byOid.get(p));
      merges.push(lane);
      fresh.push(lane);
    });
    lanes.forEach((l, i) => {
      if (l === null) return;
      if (i === node) lower.push({ from: node, to: node, color: myColor });
      else if (!fresh.includes(i)) lower.push({ from: i, to: i, color: colors[i]! });
    });
    for (const m of merges) lower.push({ from: node, to: m, color: colors[m]! });
    while (lanes.length && lanes[lanes.length - 1] === null) {
      lanes.pop();
      colors.pop();
    }
    const width = Math.max(node + 1, ...upper.map((s) => Math.max(s.from, s.to) + 1), ...lower.map((s) => Math.max(s.from, s.to) + 1));
    maxLanes = Math.max(maxLanes, width);
    rowOf.set(c.oid, rows.length);
    rows.push({
      oid: c.oid,
      shortOid: c.oid.slice(0, 7),
      summary: c.summary,
      authorName: c.author.name,
      authorEmail: c.author.email,
      time: c.time,
      parents: c.parents,
      lane: node,
      color: myColor,
      upper,
      lower,
      refs: refsAt(c.oid),
      isMerge: c.parents.length > 1,
    });
  }
  return { rows, maxLanes, rowOf };
}
