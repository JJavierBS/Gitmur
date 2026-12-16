import { describe, expect, it } from "vitest";
import type { TodoItem } from "../../ipc/types";
import { actionForKey, moveItem, setAction, setMessage, summarize, validate } from "./model";

const todo = (n: number): TodoItem[] => Array.from({ length: n }, (_, i) => ({ action: "pick", oid: `${i}`.repeat(40).slice(0, 40), summary: `commit ${i}`, message: null }));

describe("interactive rebase todo", () => {
  it("moves items by drag or Alt+j/k and clamps at the ends", () => {
    const l = todo(4);
    expect(moveItem(l, 0, 2).map((t) => t.summary)).toEqual(["commit 1", "commit 2", "commit 0", "commit 3"]);
    expect(moveItem(l, 3, 0).map((t) => t.summary)).toEqual(["commit 3", "commit 0", "commit 1", "commit 2"]);
    expect(moveItem(l, 0, -1)).toEqual(l);
    expect(moveItem(l, 3, 9)).toEqual(l);
    expect(moveItem(l, 7, 0)).toEqual(l);
  });

  it("sets actions by key and seeds reword with the summary", () => {
    let l = todo(3);
    l = setAction(l, 1, actionForKey("r")!);
    expect(l[1]).toMatchObject({ action: "reword", message: "commit 1" });
    l = setMessage(l, 1, "Better message\n\nWith a body");
    l = setAction(l, 1, "pick");
    expect(l[1]!.message).toBeNull();
    expect(actionForKey("f")).toBe("fixup");
    expect(actionForKey("x")).toBeNull();
  });

  it("summarizes the result and notices reorders", () => {
    const orig = todo(5);
    let l = setAction(orig, 1, "squash");
    l = setAction(l, 2, "fixup");
    l = setAction(l, 4, "drop");
    const s = summarize(l, orig);
    expect(s.counts).toMatchObject({ pick: 2, squash: 1, fixup: 1, drop: 1 });
    expect(s.result).toBe(2);
    expect(s.reordered).toBe(false);
    expect(summarize(moveItem(orig, 0, 1), orig).reordered).toBe(true);
    expect(summarize(orig, orig).changed).toBe(false);
  });

  it("blocks plans git would refuse", () => {
    expect(validate([])).toMatch(/nothing to rebase/);
    expect(validate(setAction(todo(2), 0, "squash"))).toMatch(/cannot squash/);
    expect(validate(setAction(setAction(todo(2), 0, "drop"), 1, "fixup"))).toMatch(/cannot fixup/);
    expect(validate(setAction(setAction(todo(2), 0, "drop"), 1, "drop"))).toMatch(/Every commit is dropped/);
    expect(validate(setMessage(setAction(todo(2), 1, "reword"), 1, "  "))).toMatch(/message is empty/);
    expect(validate(setAction(todo(3), 2, "squash"))).toBeNull();
  });
});
