import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../ipc/types";
import { parseInline, parseMarkdown, safeHref } from "./markdownLite";
import { checksText, groupColumns, moveHorizontal, moveVertical, prKey, rankPrs, reconcileSelection, reviewText } from "./model";

let t = 1_000;
function pr(number: number, over: Partial<PullRequest> = {}): PullRequest {
  return {
    forge: "github",
    number,
    title: `PR ${number}`,
    state: "open",
    column: "awaitingReview",
    author: "ana",
    sourceBranch: `feat/${number}`,
    targetBranch: "main",
    url: "",
    createdAt: 0,
    updatedAt: t++,
    checks: { state: "passed", total: 5, passed: 5, failed: 0, pending: 0 },
    reviews: { approvals: 0, changesRequested: 0, requestedFromMe: false },
    mine: false,
    changedSinceSeen: false,
    changeNote: null,
    ...over,
  };
}

const keysOf = (cols: ReturnType<typeof groupColumns>) => Object.values(cols).map((c) => c.map(prKey));

describe("PR board grouping", () => {
  it("groups by column, filters by provider and leaves closed PRs off the board", () => {
    const list = [
      pr(1, { column: "draft", state: "draft" }),
      pr(2),
      pr(3, { column: "approved" }),
      pr(4, { column: "changesRequested" }),
      pr(5, { column: "closed", state: "merged" }),
      pr(2, { forge: "bitbucket", column: "approved" }),
    ];
    const all = groupColumns(list);
    expect(all.draft.map((p) => p.number)).toEqual([1]);
    expect(all.awaitingReview.map(prKey)).toEqual(["github:2"]);
    expect(all.approved.map(prKey).sort()).toEqual(["bitbucket:2", "github:3"]);
    expect(Object.values(all).flat().some((p) => p.number === 5)).toBe(false);
    expect(groupColumns(list, "bitbucket").approved.map(prKey)).toEqual(["bitbucket:2"]);
    expect(groupColumns(list, "github").approved.map(prKey)).toEqual(["github:3"]);
  });

  it("ranks changed, then waiting on you, then most recent", () => {
    const a = pr(10, { updatedAt: 50 });
    const b = pr(11, { updatedAt: 40, reviews: { approvals: 0, changesRequested: 0, requestedFromMe: true } });
    const c = pr(12, { updatedAt: 10, changedSinceSeen: true });
    const d = pr(13, { updatedAt: 60 });
    expect(rankPrs([a, b, c, d]).map((p) => p.number)).toEqual([12, 11, 13, 10]);
  });

  it("keeps strip identity across a rerank: same keys, new order, selection follows the PR", () => {
    const before = [pr(20, { updatedAt: 5 }), pr(21, { updatedAt: 4 }), pr(22, { updatedAt: 3, column: "approved" })];
    const prevCols = keysOf(groupColumns(before));
    const after = [
      { ...before[0]! },
      { ...before[1]!, updatedAt: 9, changedSinceSeen: true, column: "approved" as const },
      { ...before[2]! },
    ];
    const nextCols = keysOf(groupColumns(after));
    expect(nextCols.flat().sort()).toEqual(prevCols.flat().sort());
    expect(nextCols[3]).toEqual(["github:21", "github:22"]);
    expect(reconcileSelection(prevCols, nextCols, "github:21")).toBe("github:21");
  });

  it("moves the selection to a neighbour when the selected PR leaves the board", () => {
    const prev = [[], ["a", "b", "c"], [], []];
    const next = [[], ["a", "c"], [], []];
    expect(reconcileSelection(prev, next, "b")).toBe("c");
    expect(reconcileSelection(prev, [[], [], [], []], "b")).toBeNull();
  });

  it("navigates j/k within a column and h/l across non-empty columns", () => {
    const cols = [["d1"], ["a1", "a2", "a3"], [], ["r1", "r2"]];
    expect(moveVertical(cols, "a1", 1)).toBe("a2");
    expect(moveVertical(cols, "a3", 1)).toBe("a3");
    expect(moveVertical(cols, null, 1)).toBe("d1");
    expect(moveHorizontal(cols, "a3", 1)).toBe("r2");
    expect(moveHorizontal(cols, "r1", -1)).toBe("a1");
    expect(moveHorizontal(cols, "d1", -1)).toBe("d1");
  });

  it("summarizes checks and reviews like the strips read", () => {
    expect(checksText({ state: "pending", total: 5, passed: 3, failed: 0, pending: 2 }).text).toBe("running 3/5");
    expect(checksText({ state: "failed", total: 5, passed: 4, failed: 1, pending: 0 })).toEqual({ text: "1 failing", tone: "bad" });
    expect(reviewText(pr(1, { reviews: { approvals: 0, changesRequested: 1, requestedFromMe: true } })).text).toBe("changes requested");
    expect(reviewText(pr(1, { reviews: { approvals: 0, changesRequested: 0, requestedFromMe: true } })).tone).toBe("me");
    expect(reviewText(pr(1, { reviews: { approvals: 2, changesRequested: 0, requestedFromMe: false } })).text).toBe("2 approvals");
  });
});

describe("markdown-lite", () => {
  it("parses paragraphs, lists, code fences and headings", () => {
    const blocks = parseMarkdown("# Title\n\nFirst line\nsame paragraph.\n\n- one\n- two\n\n1. a\n2. b\n\n```ts\nconst x = 1;\n```\n\n> quoted");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "p", "list", "list", "code", "quote"]);
    expect(blocks[1]).toEqual({ kind: "p", inlines: [{ kind: "text", text: "First line same paragraph." }] });
    expect(blocks[3]).toMatchObject({ kind: "list", ordered: true });
    expect(blocks[4]).toEqual({ kind: "code", lang: "ts", text: "const x = 1;" });
  });

  it("keeps raw HTML as literal text and never produces markup", () => {
    const src = '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">';
    const blocks = parseMarkdown(src);
    const text = JSON.stringify(blocks);
    expect(blocks.every((b) => b.kind === "p")).toBe(true);
    expect(blocks[0]).toEqual({ kind: "p", inlines: [{ kind: "text", text: "<script>alert(1)</script>" }] });
    expect(text).not.toContain('"kind":"html"');
  });

  it("only links http(s) URLs", () => {
    expect(parseInline("[click](javascript:alert(1))").some((i) => i.kind === "link")).toBe(false);
    expect(parseInline("[click](javascript:void0)")).toEqual([{ kind: "text", text: "click" }]);
    expect(parseInline("[x](data:text/html;base64,AAA)")).toEqual([{ kind: "text", text: "x" }]);
    expect(parseInline("[docs](https://example.com/a)")).toEqual([{ kind: "link", text: "docs", href: "https://example.com/a" }]);
    expect(safeHref("vbscript:x")).toBeNull();
    expect(safeHref('https://a.b/"onmouseover=')).toBeNull();
  });

  it("parses inline code, strong and emphasis without eating identifiers", () => {
    expect(parseInline("use `fetch --prune` **now** and *later*, snake_case_name stays")).toEqual([
      { kind: "text", text: "use " },
      { kind: "code", text: "fetch --prune" },
      { kind: "text", text: " " },
      { kind: "strong", text: "now" },
      { kind: "text", text: " and " },
      { kind: "em", text: "later" },
      { kind: "text", text: ", snake_case_name stays" },
    ]);
  });

  it("links bare URLs without trailing punctuation", () => {
    expect(parseInline("see https://github.com/a/b/pull/1.")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", text: "https://github.com/a/b/pull/1", href: "https://github.com/a/b/pull/1" },
      { kind: "text", text: "." },
    ]);
  });
});
