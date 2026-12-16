import { memo, useLayoutEffect, useRef } from "react";
import type { GraphRow } from "../../ipc/types";
import { useZoom } from "../../lib/zoom";
import { DEFAULT_GEOMETRY, drawRow } from "../../lib/graphGeometry";

/** One row's lanes on a canvas; the column is laid over the strips so lanes run through the gaps. */
export const GraphCell = memo(function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = DEFAULT_GEOMETRY.rowHeight;
  const zoom = useZoom((s) => s.factor);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = (window.devicePixelRatio || 1) * zoom;
    c.width = Math.round(width * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);
    drawRow(ctx, row, DEFAULT_GEOMETRY);
  }, [row, width, h, zoom]);
  return (
    <div className="graph-clip" aria-hidden>
      <canvas ref={ref} className="graph-cell" style={{ width, height: h }} />
    </div>
  );
});
