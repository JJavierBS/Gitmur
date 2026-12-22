import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { offsetFromScroll, offsetToReveal, rowTop, scaledMetrics, scrollFromOffset, visibleRows } from "../../lib/scaledScroll";

export interface ScaledItem {
  index: number;
  /** Start inside the spacer element, in px along the scroll axis. */
  top: number;
}

interface Options {
  count: number;
  stride: number;
  overscan: number;
  el: HTMLElement | null;
  axis?: "x" | "y";
}

const NOWHERE = { el: null as HTMLElement | null, top: 0, offset: 0 };

/**
 * Fixed-size virtualization that keeps working past the browser's maximum element size
 * (see lib/scaledScroll). Programmatic scrolls remember the exact real offset they asked for, so
 * keyboard navigation lands on whole rows even when one scroll pixel spans several rows.
 */
export function useScaledList({ count, stride, overscan, el, axis = "y" }: Options) {
  const side = axis === "x" ? "scrollLeft" : "scrollTop";
  // Measurements belong to one element: after a switch the old ones must not place the new list.
  const [size, setSize] = useState({ el: null as HTMLElement | null, px: 0 });
  const [placed, setPlaced] = useState(NOWHERE);
  const viewport = size.el === el ? size.px : 0;
  const pos = placed.el === el ? placed : NOWHERE;
  const intended = useRef<{ top: number; offset: number } | null>(null);
  const m = useMemo(() => scaledMetrics(count, stride, viewport), [count, stride, viewport]);
  const metrics = useRef(m);
  metrics.current = m;

  useLayoutEffect(() => {
    if (!el) return;
    intended.current = null;
    const measure = () => setSize({ el, px: axis === "x" ? el.clientWidth : el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, axis]);

  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      const top = el[side];
      const want = intended.current;
      if (want && Math.abs(want.top - top) < 1.5) {
        setPlaced((p) => (p.el === el && p.top === top && p.offset === want.offset ? p : { el, top, offset: want.offset }));
        return;
      }
      intended.current = null;
      setPlaced({ el, top, offset: offsetFromScroll(top, metrics.current) });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [el, side]);

  const offset = Math.min(pos.offset, m.realMax);
  const { first, last } = visibleRows(offset, m, overscan);
  const items: ScaledItem[] = [];
  if (viewport > 0) for (let i = first; i <= last; i++) items.push({ index: i, top: rowTop(i, pos.top, offset, m) });

  const scrollToIndex = useCallback(
    (index: number, align: "auto" | "center" = "auto") => {
      if (!el) return;
      const mm = metrics.current;
      const next = offsetToReveal(index, Math.min(pos.offset, mm.realMax), mm, align);
      if (next === null) return;
      el[side] = scrollFromOffset(next, mm);
      const top = el[side];
      intended.current = { top, offset: next };
      setPlaced({ el, top, offset: next });
    },
    [el, side, pos.offset],
  );

  return { items, totalSize: m.spacer, viewport, offset, atEnd: offset >= m.realMax - 1, first: items[0]?.index ?? 0, last: items[items.length - 1]?.index ?? 0, scrollToIndex };
}
