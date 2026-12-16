import type { ConflictPick } from "../../ipc/types";

export interface MarkerBlock {
  /** Line index of `<<<<<<<`. */
  start: number;
  /** Line index of `|||||||` (diff3 base), if present. */
  base: number | null;
  /** Line index of `=======`. */
  mid: number;
  /** Line index of `>>>>>>>`. */
  end: number;
  ours: string[];
  theirs: string[];
}

const OPEN = /^<{7}(?: |$)/;
const BASE = /^\|{7}(?: |$)/;
const MID = /^={7}$/;
const CLOSE = /^>{7}(?: |$)/;

/** Conflict marker blocks in a merged text, in order. Incomplete blocks are ignored. */
export function markerBlocks(text: string): MarkerBlock[] {
  const lines = text.split("\n");
  const out: MarkerBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i]!)) continue;
    let base: number | null = null;
    let mid = -1;
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (OPEN.test(l)) break;
      if (base === null && mid < 0 && BASE.test(l)) base = j;
      else if (mid < 0 && MID.test(l)) mid = j;
      else if (mid >= 0 && CLOSE.test(l)) {
        end = j;
        break;
      }
    }
    if (mid < 0 || end < 0) continue;
    out.push({ start: i, base, mid, end, ours: lines.slice(i + 1, base ?? mid), theirs: lines.slice(mid + 1, end) });
    i = end;
  }
  return out;
}

export function hasMarkers(text: string): boolean {
  return markerBlocks(text).length > 0;
}

export function pickLines(b: Pick<MarkerBlock, "ours" | "theirs">, pick: ConflictPick): string[] {
  switch (pick) {
    case "ours":
      return [...b.ours];
    case "theirs":
      return [...b.theirs];
    case "bothOursFirst":
      return [...b.ours, ...b.theirs];
    case "bothTheirsFirst":
      return [...b.theirs, ...b.ours];
  }
}

/** Replaces marker block `index` with the picked side(s); other text, including manual edits, is kept. */
export function applyPick(text: string, index: number, pick: ConflictPick): string {
  const b = markerBlocks(text)[index];
  if (!b) return text;
  const lines = text.split("\n");
  lines.splice(b.start, b.end - b.start + 1, ...pickLines(b, pick));
  return lines.join("\n");
}

export type LineTint = "marker" | "ours" | "base" | "theirs" | null;

/** Per-line tint for the result editor: ours and theirs in their branch colors, markers dimmed. */
export function lineTints(text: string): LineTint[] {
  const n = text.split("\n").length;
  const out: LineTint[] = new Array(n).fill(null);
  for (const b of markerBlocks(text)) {
    out[b.start] = "marker";
    out[b.mid] = "marker";
    out[b.end] = "marker";
    if (b.base !== null) out[b.base] = "marker";
    for (let i = b.start + 1; i < (b.base ?? b.mid); i++) out[i] = "ours";
    if (b.base !== null) for (let i = b.base + 1; i < b.mid; i++) out[i] = "base";
    for (let i = b.mid + 1; i < b.end; i++) out[i] = "theirs";
  }
  return out;
}

export type StepState = "replayed" | "stopped" | "pending";

/** Rebase progress per commit (oldest first): everything before the stop is replayed. */
export function stepStates(oids: readonly string[], stoppedAt: string | null, step: number): StepState[] {
  let at = stoppedAt ? oids.indexOf(stoppedAt) : -1;
  if (at < 0) at = Math.max(0, Math.min(oids.length - 1, step - 1));
  return oids.map((_, i) => (i < at ? "replayed" : i === at ? "stopped" : "pending"));
}
