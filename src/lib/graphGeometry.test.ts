import { describe, expect, it } from "vitest";
import { DEFAULT_GEOMETRY as g, graphColumnWidth, laneX, nodeMark, segmentPath, traceBranch } from "./graphGeometry";
import type { GraphRow } from "../ipc/types";
import { LANE_COLORS } from "./lanes";

describe("graph geometry", () => {
  it("places lanes at fixed spacing", () => {
    expect(laneX(0, g)).toBe(g.originX);
    expect(laneX(3, g) - laneX(2, g)).toBe(g.laneWidth);
  });

  it("draws upper segments from the top edge to node level", () => {
    const p = segmentPath({ from: 1, to: 1, color: 1 }, "upper", g);
    expect([p.y1, p.y2]).toEqual([0, g.rowHeight / 2]);
    expect(p.straight).toBe(true);
    expect(p.color).toBe(LANE_COLORS[1]);
  });

  it("turns lane changes through one elbow that ends vertical at the row edge", () => {
    const lower = segmentPath({ from: 0, to: 3, color: 2 }, "lower", g);
    expect([lower.y1, lower.y2]).toEqual([g.rowHeight / 2, g.rowHeight]);
    expect(lower.x2 - lower.elbowX).toBe(g.rowHeight / 2);
    const upper = segmentPath({ from: 3, to: 0, color: 2 }, "upper", g);
    expect(upper.x1 - upper.elbowX).toBe(g.rowHeight / 2);
  });

  it("marks merges as rings and HEAD as the larger node", () => {
    const merge = nodeMark({ lane: 0, color: 0, isMerge: true, refs: [] }, g);
    expect(merge.shape).toBe("ring");
    const head = nodeMark({ lane: 1, color: 1, isMerge: false, refs: ["HEAD", "main"] }, g);
    expect(head.isHead).toBe(true);
    expect(head.shape).toBe("dot");
    expect(head.radius).toBeGreaterThan(merge.radius);
  });

  it("traces a branch from its tip to where it lands on another line", () => {
    const row = (lane: number, color: number, upper: GraphRow["upper"], lower: GraphRow["lower"]) => ({ lane, color, upper, lower }) as GraphRow;
    const main = (color = 0) => ({ from: 0, to: 0, color });
    const side = { from: 1, to: 1, color: 4 };
    const rows = [
      row(1, 4, [], [side]),
      row(0, 0, [side], [main(), side]),
      row(1, 4, [main(), side], [main(), side]),
      row(0, 0, [main(), { from: 1, to: 0, color: 4 }], [main()]),
      row(0, 0, [main()], []),
    ];
    const t = traceBranch((i) => rows[i], 2, 0, 4);
    expect(t.down.startsWith(`M${laneX(1, g)} ${g.rowHeight / 2}`)).toBe(true);
    expect(t.down.endsWith(`L${laneX(0, g)} ${g.rowHeight * 1.5}`)).toBe(true);
    expect(t.up.endsWith(`L${laneX(1, g)} ${g.rowHeight * -1.5}`)).toBe(true);
    expect(traceBranch((i) => rows[i], 0, 0, 4).up).toBe("");
    expect(traceBranch(() => undefined, 0, 0, 4)).toEqual({ up: "", down: "" });
  });

  it("wraps lane colors past the palette", () => {
    expect(segmentPath({ from: 0, to: 0, color: 12 }, "upper", g).color).toBe(LANE_COLORS[0]);
  });

  it("sizes the graph column from the lane count within bounds", () => {
    expect(graphColumnWidth(1)).toBe(132);
    expect(graphColumnWidth(8)).toBe(g.originX * 2 + 7 * g.laneWidth);
    expect(graphColumnWidth(200)).toBe(396);
  });
});
