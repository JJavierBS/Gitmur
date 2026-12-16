import type { DiffLine, Hunk } from "../types";
import { utf8Length } from "../../lib/text";

interface Op {
  kind: "context" | "add" | "del";
  a: number;
  b: number;
}

/** Line-level LCS diff; demo files are small, so quadratic memory is fine. */
function lineOps(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) row[j] = a[i] === b[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ kind: "context", a: i++, b: j++ });
    else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) ops.push({ kind: "add", a: i, b: j++ });
    else ops.push({ kind: "del", a: i++, b: j });
  }
  // Prefer "- old / + new" ordering inside a change run, like git.
  for (let k = 0; k < ops.length; k++) {
    if (ops[k]!.kind !== "add") continue;
    let e = k;
    while (e < ops.length && ops[e]!.kind === "add") e++;
    let d = e;
    while (d < ops.length && ops[d]!.kind === "del") d++;
    if (d > e) {
      const adds = ops.slice(k, e);
      const dels = ops.slice(e, d);
      ops.splice(k, d - k, ...dels, ...adds);
      k = d - 1;
    }
  }
  return ops;
}

export function diffLines(a: readonly string[], b: readonly string[], context = 3): Hunk[] {
  const ops = lineOps(a, b);
  const changed = ops.map((o, i) => (o.kind === "context" ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return [];
  const ranges: [number, number][] = [];
  for (const i of changed) {
    const lo = Math.max(0, i - context);
    const hi = Math.min(ops.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  return ranges.map(([lo, hi]) => {
    const slice = ops.slice(lo, hi + 1);
    const first = slice[0]!;
    const oldLines = slice.filter((o) => o.kind !== "add").length;
    const newLines = slice.filter((o) => o.kind !== "del").length;
    const oldStart = oldLines ? first.a + 1 : first.a;
    const newStart = newLines ? first.b + 1 : first.b;
    const lines: DiffLine[] = slice.map((o) => ({
      kind: o.kind,
      oldNo: o.kind === "add" ? null : o.a + 1,
      newNo: o.kind === "del" ? null : o.b + 1,
      text: o.kind === "add" ? b[o.b]! : a[o.a]!,
      emphasis: [],
    }));
    const hunk: Hunk = {
      header: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${sectionOf(a, first.a)}`,
      oldStart,
      oldLines,
      newStart,
      newLines,
      lines,
    };
    addEmphasis(hunk);
    return hunk;
  });
}

function sectionOf(a: readonly string[], at: number): string {
  for (let i = Math.min(at, a.length - 1); i >= 0; i--) {
    const l = a[i]!;
    if (/^(export |pub |fn |function |impl |class |interface |async |const \w+ = \(|\.|#|\[)/.test(l.trimStart()) && !l.startsWith(" ")) {
      return ` ${l.trim().slice(0, 60)}`;
    }
  }
  return "";
}

const isWord = (c: string | undefined) => !!c && /[\w$]/.test(c);

/** Marks the changed middle of paired -/+ lines, widened to whole words. */
export function addEmphasis(h: Hunk): void {
  const L = h.lines;
  for (let i = 0; i < L.length; ) {
    if (L[i]!.kind !== "del") {
      i++;
      continue;
    }
    let d = i;
    while (d < L.length && L[d]!.kind === "del") d++;
    let e = d;
    while (e < L.length && L[e]!.kind === "add") e++;
    const pairs = Math.min(d - i, e - d);
    for (let k = 0; k < pairs; k++) {
      const del = L[i + k]!;
      const add = L[d + k]!;
      const [da, db, aa, ab] = changedSpan(del.text, add.text);
      const ratio = Math.max(db - da, ab - aa) / Math.max(1, Math.max(del.text.length, add.text.length));
      if (ratio > 0 && ratio < 0.7) {
        del.emphasis = [[utf8Length(del.text.slice(0, da)), utf8Length(del.text.slice(0, db))]];
        add.emphasis = [[utf8Length(add.text.slice(0, aa)), utf8Length(add.text.slice(0, ab))]];
      }
    }
    i = e;
  }
}

function changedSpan(x: string, y: string): [number, number, number, number] {
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  let xa = p;
  let ya = p;
  while (xa > 0 && isWord(x[xa - 1]) && isWord(x[xa])) xa--;
  while (ya > 0 && isWord(y[ya - 1]) && isWord(y[ya])) ya--;
  let xb = x.length - s;
  let yb = y.length - s;
  while (xb < x.length && isWord(x[xb - 1]) && isWord(x[xb])) xb++;
  while (yb < y.length && isWord(y[yb - 1]) && isWord(y[yb])) yb++;
  return [xa, xb, ya, yb];
}

/**
 * Rebuilds a file from the diff's old side, applying only the changes `include` accepts.
 * Staging lines applies the chosen changes onto the index; unstaging applies every change except
 * the chosen ones onto HEAD. Hunk positions follow git's convention (oldStart is the line after
 * which a pure insertion goes).
 */
export function applyChanges(
  oldSide: readonly string[],
  hunks: readonly Hunk[],
  include: (hunk: number, line: number) => boolean,
): string[] {
  const out: string[] = [];
  let ptr = 0;
  hunks.forEach((h, hi) => {
    const start = h.oldLines === 0 ? h.oldStart : h.oldStart - 1;
    while (ptr < start) out.push(oldSide[ptr++]!);
    h.lines.forEach((l, li) => {
      if (l.kind === "context") out.push(oldSide[ptr++]!);
      else if (l.kind === "del") {
        if (!include(hi, li)) out.push(oldSide[ptr]!);
        ptr++;
      } else if (include(hi, li)) out.push(l.text);
    });
  });
  while (ptr < oldSide.length) out.push(oldSide[ptr++]!);
  return out;
}
