import { beforeEach, describe, expect, it } from "vitest";
import { useAgentPanel } from "./agentPanel";

const s = () => useAgentPanel.getState();
beforeEach(() => useAgentPanel.setState({ tabs: [], active: null, open: false }));

describe("agent panel", () => {
  it("opens on a question and adds a tab for each one", () => {
    s().ask("/r", "a.ts", "why?");
    s().ask("/r", "b.ts", "why?");
    expect(s().open).toBe(true);
    expect(s().tabs.map((t) => t.title)).toEqual(["a.ts", "b.ts"]);
    expect(s().active).toBe(s().tabs[1]!.id);
  });
  it("moves to a neighbor when the active tab closes, and hides with the last one", () => {
    s().ask("/r", "a.ts", "");
    s().ask("/r", "b.ts", "");
    s().close(s().tabs[1]!.id);
    expect(s().active).toBe(s().tabs[0]!.id);
    s().close(s().tabs[0]!.id);
    expect([s().open, s().active]).toEqual([false, null]);
    s().toggle();
    expect(s().open).toBe(false);
  });
});
