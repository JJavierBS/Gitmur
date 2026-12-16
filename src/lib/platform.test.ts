import { describe, expect, it } from "vitest";
import { comboFromEvent, formatShortcut } from "./platform";

const ev = (key: string, m: Partial<KeyboardEvent> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m });

describe("shortcuts", () => {
  it("maps mod to Cmd on mac and Ctrl elsewhere", () => {
    expect(comboFromEvent(ev("k", { metaKey: true }), true)).toBe("mod+k");
    expect(comboFromEvent(ev("k", { ctrlKey: true }), false)).toBe("mod+k");
    expect(comboFromEvent(ev("K", { shiftKey: true }), false)).toBe("shift+k");
    expect(comboFromEvent(ev("?", { shiftKey: true }), false)).toBe("?");
  });
  it("formats per platform", () => {
    expect(formatShortcut("mod+k", true)).toBe("⌘K");
    expect(formatShortcut("mod+k", false)).toBe("Ctrl+K");
    expect(formatShortcut("mod+enter", false)).toBe("Ctrl+Enter");
    expect(formatShortcut("s", false)).toBe("S");
  });
});
