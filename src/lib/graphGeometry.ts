import type { GraphRow, Seg } from "../ipc/types";
import { laneColor } from "./lanes";

export interface GraphGeometry {
  /** Row stride in CSS pixels. */
  rowHeight: number;
  /** X of lane 0's center. */
  originX: number;
  /** Distance between lane centers. */
  laneWidth: number;
}

export const DEFAULT_GEOMETRY: GraphGeometry = { rowHeight: 34, originX: 22, laneWidth: 22 };

export function laneX(lane: number, g: GraphGeometry): number {
  return g.originX + lane * g.laneWidth;
}

/** Width the graph column needs for `maxLanes`, clamped so messages keep room. */
export function graphColumnWidth(maxLanes: number, g: GraphGeometry = DEFAULT_GEOMETRY, min = 132, max = 396): number {
  const want = g.originX + Math.max(0, maxLanes - 1) * g.laneWidth + g.originX;
  return Math.max(min, Math.min(max, Math.ceil(want)));
}

export interface SegmentPath {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Where the horizontal run meets the elbow; equal to the node end for straight segments. */
  elbowX: number;
  straight: boolean;
  color: string;
}

/**
 * Upper segments run from the row's top edge (y = 0) to node level (y = h/2); lower ones from
 * node level to the bottom edge. A segment that changes lane leaves node level horizontally and
 * turns through one rounded elbow, so it always meets the next row's straight line vertically.
 */
export function segmentPath(seg: Seg, half: "upper" | "lower", g: GraphGeometry): SegmentPath {
  const mid = g.rowHeight / 2;
  const x1 = laneX(seg.from, g);
  const x2 = laneX(seg.to, g);
  const straight = seg.from === seg.to;
  const dir = Math.sign(x2 - x1);
  const radius = Math.min(Math.abs(x2 - x1), mid);
  return {
    x1,
    y1: half === "upper" ? 0 : mid,
    x2,
    y2: half === "upper" ? mid : g.rowHeight,
    elbowX: straight ? x1 : half === "upper" ? x1 + dir * radius : x2 - dir * radius,
    straight,
    color: laneColor(seg.color),
  };
}

/** The segment as SVG path commands after the move to (x1, y1), shifted down by `dy`. */
export function segmentCommands(p: SegmentPath, half: "upper" | "lower", dy = 0): string {
  if (p.straight) return `L${p.x2} ${p.y2 + dy}`;
  if (half === "upper") return `Q${p.x1} ${p.y2 + dy} ${p.elbowX} ${p.y2 + dy}L${p.x2} ${p.y2 + dy}`;
  return `L${p.elbowX} ${p.y1 + dy}Q${p.x2} ${p.y1 + dy} ${p.x2} ${p.y2 + dy}`;
}

export type NodeShape = "dot" | "ring";

export interface NodeMark {
  x: number;
  y: number;
  shape: NodeShape;
  isHead: boolean;
  color: string;
  radius: number;
}

export function nodeMark(row: Pick<GraphRow, "lane" | "color" | "isMerge" | "refs">, g: GraphGeometry): NodeMark {
  const isHead = row.refs.includes("HEAD");
  return {
    x: laneX(row.lane, g),
    y: g.rowHeight / 2,
    shape: row.isMerge ? "ring" : "dot",
    isHead,
    color: laneColor(row.color),
    radius: isHead ? 8 : 6,
  };
}

export const GROUND = "#1D1824";
export const HEAD_CORE = "#FCF9FF";
const LINE_WIDTH = 4;

/** Draws one row's lines and node into a 2D context whose origin is the row's top-left. */
export function drawRow(ctx: CanvasRenderingContext2D, row: GraphRow, g: GraphGeometry): void {
  ctx.lineWidth = LINE_WIDTH;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  const segments = [
    ...row.upper.map((s) => ({ half: "upper" as const, p: segmentPath(s, "upper", g) })),
    ...row.lower.map((s) => ({ half: "lower" as const, p: segmentPath(s, "lower", g) })),
  ];
  // Bends first, straight lines over them, so crossings keep the through line unbroken.
  segments.sort((a, b) => Number(a.p.straight) - Number(b.p.straight));
  for (const { half, p } of segments) {
    ctx.strokeStyle = p.color;
    ctx.beginPath();
    ctx.moveTo(p.x1, p.y1);
    if (p.straight) ctx.lineTo(p.x2, p.y2);
    else if (half === "upper") {
      ctx.quadraticCurveTo(p.x1, p.y2, p.elbowX, p.y2);
      ctx.lineTo(p.x2, p.y2);
    } else {
      ctx.lineTo(p.elbowX, p.y1);
      ctx.quadraticCurveTo(p.x2, p.y1, p.x2, p.y2);
    }
    ctx.stroke();
  }
  const n = nodeMark(row, g);
  const disc = (r: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  disc(n.radius + 2.5, GROUND);
  disc(n.radius, n.color);
  if (n.isHead) disc(3.5, HEAD_CORE);
  else if (n.shape === "ring") disc(2.8, GROUND);
}

export interface BranchTrace {
  /** Path from the starting node toward newer commits; empty at the tip. */
  up: string;
  /** Path from the starting node toward its base; empty at the root. */
  down: string;
}

/**
 * Follows the line that passes through row `start` in both directions while it keeps its color,
 * within loaded rows `first..last`. Coordinates are relative to row `start`'s top-left.
 */
export function traceBranch(getRow: (i: number) => GraphRow | undefined, start: number, first: number, last: number, g: GraphGeometry = DEFAULT_GEOMETRY): BranchTrace {
  const origin = getRow(start);
  if (!origin) return { up: "", down: "" };
  const color = origin.color;
  const mid = g.rowHeight / 2;
  const pick = (segs: Seg[], match: (s: Seg) => boolean) => segs.find((s) => match(s) && s.from === s.to && s.color === color) ?? segs.find((s) => match(s) && s.color === color);

  let down = "";
  let lane = origin.lane;
  for (let i = start; i <= last; i++) {
    const row = getRow(i);
    if (!row) break;
    const dy = (i - start) * g.rowHeight;
    if (i > start) {
      const s = pick(row.upper, (x) => x.from === lane);
      if (!s) break;
      down += segmentCommands(segmentPath(s, "upper", g), "upper", dy);
      lane = s.to;
      if (row.lane === lane && row.color !== color) break;
    }
    const s = pick(row.lower, (x) => x.from === lane);
    if (!s) break;
    down += segmentCommands(segmentPath(s, "lower", g), "lower", dy);
    lane = s.to;
  }

  let up = "";
  lane = origin.lane;
  for (let i = start; i >= first; i--) {
    const row = getRow(i);
    if (!row) break;
    const dy = (i - start) * g.rowHeight;
    if (i < start) {
      const s = pick(row.lower, (x) => x.to === lane);
      if (!s) break;
      up += reversed(segmentPath(s, "lower", g), "lower", dy);
      lane = s.from;
      if (row.lane === lane && row.color !== color) break;
    }
    const s = pick(row.upper, (x) => x.to === lane);
    if (!s) break;
    up += reversed(segmentPath(s, "upper", g), "upper", dy);
    lane = s.from;
  }

  const head = `M${laneX(origin.lane, g)} ${mid}`;
  return { up: up && head + up, down: down && head + down };
}

function reversed(p: SegmentPath, half: "upper" | "lower", dy: number): string {
  if (p.straight) return `L${p.x1} ${p.y1 + dy}`;
  if (half === "upper") return `L${p.elbowX} ${p.y2 + dy}Q${p.x1} ${p.y2 + dy} ${p.x1} ${p.y1 + dy}`;
  return `Q${p.x2} ${p.y1 + dy} ${p.elbowX} ${p.y1 + dy}L${p.x1} ${p.y1 + dy}`;
}
