import { describe, expect, it } from "vitest";
import { formatShortcut } from "./platform";
import { nextZoom } from "./zoom";

describe("zoom", () => {
  it("steps through fixed factors and stops at both ends", () => {
    expect(nextZoom(1, 1)).toBe(1.1);
    expect(nextZoom(1, -1)).toBe(0.9);
    expect(nextZoom(2, 1)).toBe(2);
    expect(nextZoom(0.8, -1)).toBe(0.8);
  });
  it("labels the plus key", () => {
    expect(formatShortcut("mod++", false)).toBe("Ctrl++");
    expect(formatShortcut("mod++", true)).toBe("⌘+");
  });
});
