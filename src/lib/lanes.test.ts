import { describe, expect, it } from "vitest";
import { BranchColors, branchColor, fnv1a64 } from "./lanes";

describe("branchColor (port of gitmur-git branch_color)", () => {
  it("hashes with 64-bit FNV-1a over UTF-8 bytes", () => {
    expect(fnv1a64("")).toBe(0xcbf29ce484222325n);
    expect(fnv1a64("a")).toBe(0xaf63dc4c8601ec8cn);
    expect(fnv1a64("foobar")).toBe(0x85944171f73967e8n);
  });
  it("puts only main, master and trunk on lane 0", () => {
    for (const n of ["main", "master", "trunk"]) expect(branchColor(n)).toBe(0);
    expect(branchColor("develop")).toBe(1 + Number(fnv1a64("develop") % 11n));
    expect(branchColor("origin/main")).not.toBe(0);
  });
  it("is 1 + hash % 11 and handles non-ASCII names by bytes", () => {
    for (const n of ["feature/x", "fix/keychain-tokens", "feat/señal", "rama/ñandú"]) {
      const c = branchColor(n);
      expect(c).toBe(1 + Number(fnv1a64(n) % 11n));
      expect(c).toBeGreaterThanOrEqual(1);
      expect(c).toBeLessThanOrEqual(11);
    }
  });
  it("matches values computed by the Rust implementation", () => {
    expect(branchColor("feature/graph-virtualization")).toBe(11);
    expect(branchColor("fix/keychain-tokens")).toBe(4);
    expect(branchColor("feat/señal")).toBe(5);
    expect(branchColor("develop")).toBe(10);
    expect(branchColor("release/0.4")).toBe(8);
  });
});

describe("BranchColors (port of gitmur-git BranchColors)", () => {
  it("never repeats a color between local branches while slots last", () => {
    const names = Array.from({ length: 11 }, (_, i) => `feature/${i}`);
    const c = new BranchColors([...names, "main"], null);
    expect(new Set(names.map((n) => c.of(n))).size).toBe(11);
    expect(c.of("main")).toBe(0);
  });
  it("keeps the checked-out color unique after slots run out", () => {
    const names = Array.from({ length: 30 }, (_, i) => `feature/${i}`);
    for (const head of names) {
      const c = new BranchColors(names, head);
      const others = [...names.filter((n) => n !== head), ...Array.from({ length: 100 }, (_, i) => `old/${i}`)];
      expect(others.map((n) => c.of(n))).not.toContain(c.of(head));
    }
  });
  it("keeps other lines off the colors locals hold", () => {
    const c = new BranchColors(["dev", "feature/x"], null);
    const held = [c.of("dev"), c.of("feature/x")];
    for (let i = 0; i < 200; i++) expect(held).not.toContain(c.of(`old/${i}`));
  });
  it("matches values computed by the Rust implementation", () => {
    const c = new BranchColors(["feature/graph-virtualization", "fix/keychain-tokens", "release/0.4"], null);
    expect(c.of("feature/graph-virtualization")).toBe(11);
    expect(c.of("fix/keychain-tokens")).toBe(4);
    expect(c.of("release/0.4")).toBe(8);
    expect(c.of("feat/diff-themes")).toBe(9);
  });
  it("colors remote refs by the branch part and tags as the trunk", () => {
    const c = new BranchColors(["fix/a"], "fix/a");
    expect(c.ofRef("remote", "origin/main")).toBe(0);
    expect(c.ofRef("remote", "origin/fix/a")).toBe(c.of("fix/a"));
    expect(c.ofRef("tag", "v1.0")).toBe(0);
  });
});
