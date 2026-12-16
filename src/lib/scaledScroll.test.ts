import { describe, expect, it } from "vitest";
import { MAX_SPACER_PX, offsetFromScroll, offsetToReveal, rowTop, scaledMetrics, scrollFromOffset, visibleRows } from "./scaledScroll";

const STRIDE = 30;
const VIEW = 780;

describe("scaled virtualization mapping", () => {
  it("is the identity while the content fits under the cap", () => {
    const m = scaledMetrics(5_000, STRIDE, VIEW);
    expect(m.ratio).toBe(1);
    expect(m.spacer).toBe(150_000);
    expect(offsetFromScroll(1234, m)).toBe(1234);
    expect(scrollFromOffset(1234, m)).toBe(1234);
  });

  it("caps the spacer for linux.git-size histories and maps the ends exactly", () => {
    const count = 1_350_000;
    const m = scaledMetrics(count, STRIDE, VIEW);
    expect(m.spacer).toBe(MAX_SPACER_PX);
    expect(m.ratio).toBeGreaterThan(1);
    expect(offsetFromScroll(0, m)).toBe(0);
    expect(offsetFromScroll(m.scrollMax, m)).toBe(m.realMax);
    expect(offsetFromScroll(m.scrollMax + 500, m)).toBe(m.realMax);
    const end = visibleRows(m.realMax, m);
    expect(end.last).toBe(count - 1);
    expect(visibleRows(0, m).first).toBe(0);
  });

  it("is monotonic and round-trips within one scroll pixel", () => {
    const m = scaledMetrics(2_000_000, STRIDE, VIEW);
    let prev = -1;
    for (let s = 0; s <= m.scrollMax; s += 997_331) {
      const o = offsetFromScroll(s, m);
      expect(o).toBeGreaterThan(prev);
      prev = o;
      expect(Math.abs(scrollFromOffset(o, m) - s)).toBeLessThan(1e-6);
    }
  });

  it("reveals any row exactly with keyboard steps, including the very last one", () => {
    const count = 1_300_001;
    const m = scaledMetrics(count, STRIDE, VIEW);
    let offset = 0;
    for (const target of [1, 25, 26, 700_000, count - 2, count - 1]) {
      const next = offsetToReveal(target, offset, m);
      if (next !== null) offset = next;
      const scrollTop = scrollFromOffset(offset, m);
      const top = rowTop(target, scrollTop, offset, m) - scrollTop;
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top + STRIDE).toBeLessThanOrEqual(VIEW);
      const { first, last } = visibleRows(offset, m);
      expect(target).toBeGreaterThanOrEqual(first);
      expect(target).toBeLessThanOrEqual(last);
    }
  });

  it("scrolls the least for auto and centres on request", () => {
    const m = scaledMetrics(1_500_000, STRIDE, VIEW);
    expect(offsetToReveal(3, 0, m)).toBeNull();
    expect(offsetToReveal(30, 0, m)).toBe(31 * STRIDE - VIEW);
    expect(offsetToReveal(1000, 0, m, "center")).toBe(1000 * STRIDE - (VIEW - STRIDE) / 2);
    expect(offsetToReveal(0, 500, m, "center")).toBe(0);
  });

  it("lays rows exactly one stride apart regardless of the ratio", () => {
    const m = scaledMetrics(1_400_000, STRIDE, VIEW);
    const scrollTop = 4_000_000;
    const offset = offsetFromScroll(scrollTop, m);
    const { first } = visibleRows(offset, m);
    expect(rowTop(first + 1, scrollTop, offset, m) - rowTop(first, scrollTop, offset, m)).toBe(STRIDE);
    expect(rowTop(first, scrollTop, offset, m) - scrollTop).toBeLessThanOrEqual(0);
    expect(rowTop(first, scrollTop, offset, m) - scrollTop).toBeGreaterThan(-STRIDE);
  });

  it("handles an empty list", () => {
    const m = scaledMetrics(0, STRIDE, VIEW);
    expect(visibleRows(0, m)).toEqual({ first: 0, last: -1 });
    expect(offsetFromScroll(100, m)).toBe(0);
  });
});
