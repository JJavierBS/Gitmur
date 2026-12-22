import type { BranchLine, LineChunk, LineFork, LineLink, LineNode, RefInfo } from "../types";
import type { Layout } from "./layout";

interface Line {
  name: string | null;
  color: number;
  tip: number;
  root: number;
  fork: number | null;
  end: number;
  merge: number | null;
  track: number;
}

const LABEL_COLUMNS = 8;
const RANKS: Record<string, number> = { main: 0, master: 0, trunk: 0, develop: 1, development: 1, dev: 1, next: 1, staging: 1 };
const rank = (name: string) => RANKS[name] ?? 2;
const start = (l: Line) => l.fork ?? l.root;

function mergedBranch(summary: string): string | null {
  return /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(summary)?.[1] ?? /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(summary)?.[1] ?? null;
}

/** Same rules as gitmur-git's `graph/lines.rs`, over the demo's in-memory layout. `chain` treats the rows as one line. */
export function layoutLines({ rows, rowOf }: Layout, branches: RefInfo[], first: number, count: number, chain: boolean): Omit<LineChunk, "generation"> {
  const parents = (row: number) => (chain ? (row + 1 < rows.length ? [row + 1] : []) : rows[row]!.parents.map((p) => rowOf.get(p) ?? null));
  const owner: (number | undefined)[] = new Array(rows.length);
  const newer: (number | null)[] = new Array(rows.length).fill(null);
  const lines: Line[] = [];
  const claim = (tip: number, name: string | null, color: number) => {
    let row = tip;
    let fork: number | null = null;
    for (;;) {
      owner[row] = lines.length;
      const p = parents(row)[0] ?? null;
      if (p === null || owner[p] !== undefined) {
        fork = p;
        break;
      }
      newer[p] = row;
      row = p;
    }
    lines.push({ name, color, tip, root: row, fork, end: tip, merge: null, track: 0 });
  };

  const tips = branches.flatMap((b) => {
    const row = rowOf.get(b.target);
    return row === undefined ? [] : [{ row, short: b.short, remote: b.kind === "remote", color: b.color, name: b.kind === "remote" ? b.short.slice(b.short.indexOf("/") + 1) : b.short }];
  });
  const newest = new Map<string, number>();
  for (const t of tips) newest.set(t.name, Math.min(newest.get(t.name) ?? Infinity, t.row));
  tips.sort((a, b) => rank(a.name) - rank(b.name) || newest.get(b.name)! - newest.get(a.name)! || a.name.localeCompare(b.name) || a.row - b.row || Number(a.remote) - Number(b.remote));
  for (const t of tips) if (owner[t.row] === undefined) claim(t.row, t.short, t.color);
  const trunk = tips.length > 0 && rank(tips[0]!.name) === 0 ? 1 : 0;
  rows.forEach((r, i) => owner[i] === undefined && claim(i, null, chain ? 0 : r.color));

  const links: LineLink[] = [];
  const at = (row: number) => lines[owner[row]!]!;
  rows.forEach((_, i) => {
    for (const p of parents(i).slice(1)) {
      if (p === null) continue;
      const line = at(p);
      if (line.tip === p) {
        line.end = Math.min(line.end, i);
        line.merge = i;
      }
      links.push({ fromRow: p, fromTrack: 0, toRow: i, toTrack: 0, color: line.color, fromTip: line.tip === p });
    }
  });

  const busyUntil: number[] = [];
  for (const l of lines.slice(trunk).sort((a, b) => start(b) - start(a))) {
    const free = busyUntil.findIndex((e) => e > start(l));
    const track = free < 0 ? busyUntil.length : free;
    busyUntil[track] = Math.min(l.end, start(l) - LABEL_COLUMNS);
    l.track = track + trunk;
  }

  const nameOf = (l: Line) => l.name ?? (l.merge === null ? null : mergedBranch(rows[l.merge]!.summary));
  const forkOf = (l: Line): LineFork | null => {
    if (l.fork === null) return null;
    const r = rows[l.fork]!;
    return { row: l.fork, oid: r.oid, shortOid: r.shortOid, summary: r.summary, track: at(l.fork).track, name: nameOf(at(l.fork)) };
  };
  const to = Math.min(first + count, rows.length);
  const crosses = (from: number, until: number) => from < to && until >= first;
  const nodes: LineNode[] = [];
  for (let i = first; i < to; i++) nodes.push({ line: owner[i]!, track: at(i).track, color: at(i).color, older: parents(i)[0] ?? null, newer: newer[i] ?? (at(i).tip === i ? at(i).merge : null) });
  return {
    start: first,
    nodes,
    lines: lines.flatMap((l, id): BranchLine[] => (crosses(l.end, start(l)) ? [{ id, name: nameOf(l), color: l.color, track: l.track, tip: l.tip, root: l.root, end: l.end, fork: forkOf(l) }] : [])),
    links: links.filter((l) => crosses(l.toRow, l.fromRow)).map((l) => ({ ...l, fromTrack: at(l.fromRow).track, toTrack: at(l.toRow).track })),
    total: rows.length,
  };
}
