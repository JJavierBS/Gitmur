import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureActions, findByShortcut, getAction, listActions, registerAction, runAction, type ActionContext } from "./registry";

const ctx: ActionContext = { repo: "/r", info: null, settings: null, bay: "history" };

describe("action registry", () => {
  const clearance = vi.fn(async () => {});
  const openArg = vi.fn();
  let off: () => void;
  beforeEach(() => {
    off?.();
    clearance.mockClear();
    openArg.mockClear();
    configureActions({ context: () => ctx, requestClearance: clearance, openArgument: openArg });
  });

  it("registers and unregisters", () => {
    off = registerAction({ id: "t.a", title: "A", group: "Test", run: () => {} });
    expect(getAction("t.a")).toBeDefined();
    off();
    expect(getAction("t.a")).toBeUndefined();
    expect(listActions().some((a) => a.id === "t.a")).toBe(false);
  });

  it("prefers the active bay's binding and skips disabled actions", () => {
    off = registerAction([
      { id: "g.s", title: "Global S", group: "T", shortcut: "s", run: () => {} },
      { id: "h.s", title: "History S", group: "T", shortcut: "s", bay: "history", run: () => {} },
      { id: "c.s", title: "Changes S", group: "T", shortcut: "s", bay: "changes", run: () => {} },
      { id: "off", title: "Off", group: "T", shortcut: "x", enabled: () => false, run: () => {} },
    ]);
    expect(findByShortcut("s", ctx)!.id).toBe("h.s");
    expect(findByShortcut("s", { ...ctx, bay: "stash" })!.id).toBe("g.s");
    expect(findByShortcut("x", ctx)).toBeUndefined();
  });

  it("routes operations through a clearance", async () => {
    off = registerAction({ id: "git.fetch", title: "Fetch", group: "T", operation: () => ({ kind: "fetch", remote: null, prune: false }) });
    await runAction("git.fetch");
    expect(clearance).toHaveBeenCalledWith({ kind: "fetch", remote: null, prune: false }, undefined);
  });

  it("opens the argument step when an argument is missing", async () => {
    const run = vi.fn();
    off = registerAction({ id: "b.new", title: "New branch", group: "T", arg: { kind: "text", prompt: "Name" }, run });
    await runAction("b.new");
    expect(openArg).toHaveBeenCalledWith("b.new");
    expect(run).not.toHaveBeenCalled();
    await runAction("b.new", "spike");
    expect(run).toHaveBeenCalledWith(ctx, "spike");
  });
});
