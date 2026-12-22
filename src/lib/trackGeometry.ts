import type { BranchLine, LineLink, LineNode } from "../ipc/types";

/** The horizontal graph: one column per commit, oldest on the left, and one track per branch. */
export const COLUMN = 44;
export const TRACK = 66;
/** Room above the first track for the dates. */
const TOP = 62;
const RADIUS = 14;
const LABEL_MAX = 280;
const LABEL_MIN = 200;
/** Stretch of line that must remain for its label to stay with it. */
const LABEL_HOLD = 40;

export const trackY = (track: number) => TOP + track * TRACK;

/** Maps rows, which count from the newest commit, to X inside a window that starts at column `first`. */
export interface TrackWindow {
  total: number;
  first: number;
  /** Lines are cut a little outside the window, so coordinates stay small in long histories. */
  width: number;
}

const CUT = 60;
export const rowX = (row: number, w: TrackWindow) => (w.total - 1 - row - w.first) * COLUMN + COLUMN / 2;
const cutX = (row: number, w: TrackWindow) => Math.max(-CUT, Math.min(w.width + CUT, rowX(row, w)));

/** Leaves the commit it branched from vertically and turns into its own track. */
export function forkPath(line: BranchLine, w: TrackWindow): string {
  if (!line.fork) return "";
  const x = rowX(line.fork.row, w);
  if (x < -CUT || x > w.width + CUT) return "";
  const y = trackY(line.track);
  const dir = Math.sign(y - trackY(line.fork.track));
  return `M${x} ${trackY(line.fork.track)}V${y - dir * RADIUS}Q${x} ${y} ${x + RADIUS} ${y}`;
}

/** The straight run of a branch along its track, up to its tip. */
export function runPath(line: BranchLine, w: TrackWindow): string {
  const from = line.fork ? Math.max(-CUT, Math.min(w.width + CUT, rowX(line.fork.row, w) + RADIUS)) : cutX(line.root, w);
  const to = cutX(line.tip, w);
  return to > from ? `M${from} ${trackY(line.track)}H${to}` : "";
}

/**
 * A merge follows the merged branch's own track and turns into the merge commit. When the branch
 * went on after the merge, its track is taken, so the merge runs in the gap beside it.
 */
export function linkPath(link: LineLink, w: TrackWindow): string {
  const x1 = cutX(link.fromRow, w);
  const x2 = rowX(link.toRow, w);
  const y1 = trackY(link.fromTrack);
  const y2 = trackY(link.toTrack);
  const cut = x2 > w.width + CUT;
  if (link.fromTip && link.fromTrack !== link.toTrack) {
    const dir = Math.sign(y2 - y1);
    return cut ? `M${x1} ${y1}H${w.width + CUT}` : `M${x1} ${y1}H${x2 - RADIUS}Q${x2} ${y1} ${x2} ${y1 + dir * RADIUS}V${y2}`;
  }
  const out = y2 > y1 ? 1 : -1;
  const gap = y1 + (out * TRACK) / 2;
  const into = Math.sign(y2 - gap);
  const start = `M${x1} ${y1}V${gap - out * RADIUS}Q${x1} ${gap} ${x1 + RADIUS} ${gap}`;
  return cut ? `${start}H${w.width + CUT}` : `${start}H${x2 - RADIUS}Q${x2} ${gap} ${x2} ${gap + into * RADIUS}V${y2}`;
}

/** Left edge of a branch's label: at the start of its line, or at the view's edge while the line runs on. */
export function labelX(line: BranchLine, w: TrackWindow, viewLeft: number): number {
  const start = rowX(line.fork?.row ?? line.root, w) + (line.fork ? RADIUS : -COLUMN / 2 + 6);
  return Math.max(start, Math.min(viewLeft + 8, rowX(line.end, w) - LABEL_HOLD));
}

/** Width a label can take before the view's right edge and the next label on its track, given where those start. */
export function labelRoom(x: number, starts: number[], viewRight: number): number {
  return Math.min(LABEL_MAX, Math.max(LABEL_MIN, viewRight - x - 8), ...starts.filter((s) => s > x).map((s) => s - x - 10));
}

/** Closest commit on the nearest track above (-1) or below (1), among rows `first..last`. */
export function neighborTrack(nodeOf: (row: number) => LineNode | undefined, row: number, direction: 1 | -1, first: number, last: number): number | null {
  const from = nodeOf(row);
  if (!from) return null;
  let best: { row: number; tracks: number; columns: number } | null = null;
  for (let i = first; i <= last; i++) {
    const n = nodeOf(i);
    const tracks = n ? (n.track - from.track) * direction : 0;
    if (tracks <= 0) continue;
    const columns = Math.abs(i - row);
    if (!best || tracks < best.tracks || (tracks === best.tracks && columns < best.columns)) best = { row: i, tracks, columns };
  }
  return best?.row ?? null;
}
