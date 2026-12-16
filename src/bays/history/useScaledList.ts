import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { offsetFromScroll, offsetToReveal, rowTop, scaledMetrics, scrollFromOffset, visibleRows } from "../../lib/scaledScroll";

export interface ScaledItem {
  index: number;
  /** Top inside the spacer element, in px. */
  top: number;
}

/**
 * Fixed-row virtualization that keeps working past the browser's maximum element height
 * (see lib/scaledScroll). Programmatic scrolls remember the exact real offset they asked for, so
 * keyboard navigation lands on whole rows even when one scroll pixel spans several rows.
 */
export function useScaledList({ count, stride, overscan, el }: { count: number; stride: number; overscan: number; el: HTMLElement | null }) {
  const [viewport, setViewport] = useState(0);
  const [pos, setPos] = useState({ top: 0, offset: 0 });
  const intended = useRef<{ top: number; offset: number } | null>(null);
  const m = useMemo(() => scaledMetrics(count, stride, viewport), [count, stride, viewport]);
  const metrics = useRef(m);
  metrics.current = m;

  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => setViewport(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);

  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      const top = el.scrollTop;
      const want = intended.current;
      if (want && Math.abs(want.top - top) < 1.5) {
        setPos({ top, offset: want.offset });
        return;
      }
      intended.current = null;
      setPos({ top, offset: offsetFromScroll(top, metrics.current) });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [el]);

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
      el.scrollTop = scrollFromOffset(next, mm);
      const top = el.scrollTop;
      intended.current = { top, offset: next };
      setPos({ top, offset: next });
    },
    [el, pos.offset],
  );

  return { items, totalSize: m.spacer, first: items[0]?.index ?? 0, last: items[items.length - 1]?.index ?? 0, scrollToIndex };
}
