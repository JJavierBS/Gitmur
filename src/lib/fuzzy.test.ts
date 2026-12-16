import { describe, expect, it } from "vitest";
import { fuzzyMatch, rank } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("rejects candidates missing a query character", () => {
    expect(fuzzyMatch("rbz", "Rebase onto main")).toBeNull();
  });
  it("matches terms in any order", () => {
    expect(fuzzyMatch("main rebase", "Rebase current branch onto main")).not.toBeNull();
  });
  it("returns highlight indices for a contiguous hit", () => {
    expect(fuzzyMatch("onto", "Rebase onto main")!.indices).toEqual([7, 8, 9, 10]);
  });
});

describe("rank", () => {
  const items = ["Rename branch", "Rebase current branch onto main", "Rebase current branch onto origin/main", "Revert commit", "Interactive rebase from main"];
  it("puts the closest action first for the wireframe query", () => {
    const r = rank(items, "rebase onto ma", (s) => s);
    expect(r[0]!.item).toBe("Rebase current branch onto main");
    expect(r.map((x) => x.item)).not.toContain("Rename branch");
  });
  it("prefers prefix matches over scattered ones", () => {
    const r = rank(["Stash changes", "Show stash list", "Set upstream"], "st", (s) => s);
    expect(r[0]!.item).toBe("Stash changes");
  });
  it("applies boosts and keeps ties stable", () => {
    const r = rank(["Fetch", "Fetch all"], "fetch", (s) => s, (s) => (s === "Fetch all" ? 50 : 0));
    expect(r[0]!.item).toBe("Fetch all");
    expect(rank(["a b", "a c"], "", (s) => s).map((x) => x.item)).toEqual(["a b", "a c"]);
  });
});
