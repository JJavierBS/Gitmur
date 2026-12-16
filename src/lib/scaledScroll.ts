/**
 * Scaled virtualization for fixed-height rows. Browsers cap an element's height (Chrome ~33.5M px,
 * WebKit and Firefox lower), so a spacer of `count * stride` px stops working past about a million
 * rows. The spacer is capped instead, and the scrollbar position maps proportionally onto the real
 * content offset; rows are then laid out exactly `stride` apart relative to the viewport.
 */

/** Conservative cap that every engine we ship on can lay out. */
export const MAX_SPACER_PX = 8_000_000;

export interface ScaledMetrics {
  count: number;
  stride: number;
  viewport: number;
  /** Height of the real content: count * stride. */
  real: number;
  /** Height of the spacer element actually rendered. */
  spacer: number;
  /** Largest real offset (content scrolled to the end). */
  realMax: number;
  /** Largest scrollTop of the spacer. */
  scrollMax: number;
  /** realMax / scrollMax; 1 when the content fits under the cap. */
  ratio: number;
}

export function scaledMetrics(count: number, stride: number, viewport: number, cap = MAX_SPACER_PX): ScaledMetrics {
  const real = Math.max(0, count) * stride;
  const spacer = Math.min(real, cap);
  const realMax = Math.max(0, real - viewport);
  const scrollMax = Math.max(0, spacer - viewport);
  const ratio = scrollMax > 0 && real > cap ? realMax / scrollMax : 1;
  return { count, stride, viewport, real, spacer, realMax, scrollMax, ratio };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Real content offset for a scrollTop of the (possibly capped) spacer. */
export function offsetFromScroll(scrollTop: number, m: ScaledMetrics): number {
  return clamp(clamp(scrollTop, 0, m.scrollMax) * m.ratio, 0, m.realMax);
}

/** scrollTop that shows the real content offset `offset`. */
export function scrollFromOffset(offset: number, m: ScaledMetrics): number {
  return clamp(clamp(offset, 0, m.realMax) / m.ratio, 0, m.scrollMax);
}

/** Rows that intersect the viewport at `offset`, widened by `overscan` on each side. */
export function visibleRows(offset: number, m: ScaledMetrics, overscan = 0): { first: number; last: number } {
  if (m.count <= 0) return { first: 0, last: -1 };
  const first = clamp(Math.floor(offset / m.stride) - overscan, 0, m.count - 1);
  const last = clamp(Math.ceil((offset + m.viewport) / m.stride) - 1 + overscan, 0, m.count - 1);
  return { first, last };
}

/** Top of row `index` inside the spacer, given the current scrollTop and the real offset it maps to. */
export function rowTop(index: number, scrollTop: number, offset: number, m: ScaledMetrics): number {
  return scrollTop + index * m.stride - offset;
}

/**
 * Real offset that brings row `index` into view. "auto" scrolls the least (null when already fully
 * visible), "center" centres it, "start" aligns it to the top.
 */
export function offsetToReveal(index: number, offset: number, m: ScaledMetrics, align: "auto" | "center" | "start" = "auto"): number | null {
  const top = index * m.stride;
  const bottom = top + m.stride;
  let next: number;
  if (align === "center") next = top - (m.viewport - m.stride) / 2;
  else if (align === "start") next = top;
  else if (top < offset) next = top;
  else if (bottom > offset + m.viewport) next = bottom - m.viewport;
  else return null;
  return clamp(next, 0, m.realMax);
}
