import { describe, expect, it } from "vitest";
import type { BoardCard, BoardProject, Issue, IssueBoard } from "../../ipc/types";
import { applyMove, AUTO, autoStatus, buildColumns, matches, NO_STATUS, pickProject, planMove } from "./board";

function card(number: number, issue: Partial<Issue> = {}, over: Partial<BoardCard> = {}): BoardCard {
  return {
    issue: { forge: "github", number, title: `Issue ${number}`, state: "open", labels: [], assignees: [], author: "ana", milestone: null, comments: 0, url: "", createdAt: 0, updatedAt: number, linkedBranch: null, ...issue },
    nodeId: `I${number}`,
    pull: null,
    placements: [],
    ...over,
  };
}
const pull = (draft: boolean) => ({ number: 9, title: "", url: "", draft, branch: "x" });
const project: BoardProject = { id: "P1", title: "Roadmap", url: "", canEdit: true, statusField: "F1", statuses: [{ id: "a", name: "Backlog" }, { id: "b", name: "Doing" }] };
const at = (status: string | null) => [{ project: "P1", item: "IT", status }];
const board = (cards: BoardCard[], projects: BoardProject[] = []): IssueBoard => ({ forge: "github", projects, cards, openTotal: cards.length, projectAccess: true });
const shape = (cols: ReturnType<typeof buildColumns>) => cols.map((c) => [c.title, c.cards.map((x) => x.issue.number)]);

describe("automatic status", () => {
  it("follows assignees, branches and pull requests", () => {
    expect(autoStatus(card(1))).toBe("backlog");
    expect(autoStatus(card(1, { assignees: ["ana"] }))).toBe("todo");
    expect(autoStatus(card(1, { milestone: "0.5" }))).toBe("todo");
    expect(autoStatus(card(1, { linkedBranch: "fix/1" }))).toBe("progress");
    expect(autoStatus(card(1, {}, { pull: pull(true) }))).toBe("progress");
    expect(autoStatus(card(1, { linkedBranch: "fix/1" }, { pull: pull(false) }))).toBe("review");
    expect(autoStatus(card(1, { state: "closed" }, { pull: pull(false) }))).toBe("done");
  });

  it("only offers moves that something real can back", () => {
    const open = card(1, { assignees: ["ana"] });
    expect(planMove(open, "progress", null)).toEqual({ kind: "branch" });
    expect(planMove(open, "done", null)).toEqual({ kind: "close" });
    expect(planMove(open, "review", null)).toBeNull();
    expect(planMove(open, "todo", null)).toBeNull();
    const closed = card(1, { assignees: ["ana"], state: "closed" });
    expect(planMove(closed, "todo", null)).toEqual({ kind: "reopen" });
    expect(planMove(closed, "backlog", null)).toBeNull();
  });
});

describe("project columns", () => {
  it("uses the project's statuses and hides closed issues without one", () => {
    const cards = [card(1, {}, { placements: at("a") }), card(2, {}, { placements: at("a") }), card(3), card(4, { state: "closed" }), card(5, { state: "closed" }, { placements: at("b") })];
    expect(shape(buildColumns([board(cards, [project])], project))).toEqual([["No status", [3]], ["Backlog", [2, 1]], ["Doing", [5]]]);
    expect(shape(buildColumns([board([], [project])], project)).map(([t]) => t)).toEqual(["Backlog", "Doing"]);
  });

  it("puts an issue whose status was deleted under no status", () => {
    expect(shape(buildColumns([board([card(1, {}, { placements: at("gone") })], [project])], project))[0]).toEqual(["No status", [1]]);
  });

  it("plans a status change, adding the issue when it is not in the project", () => {
    const base = { project: "P1", statusField: "F1", nodeId: "I1" };
    expect(planMove(card(1, {}, { placements: at("a") }), "b", project)).toEqual({ kind: "status", to: { ...base, item: "IT", status: "b" } });
    expect(planMove(card(1, {}, { placements: at("a") }), NO_STATUS, project)).toEqual({ kind: "status", to: { ...base, item: "IT", status: null } });
    const added = planMove(card(1), "a", project)!;
    expect(added).toEqual({ kind: "status", to: { ...base, item: null, status: "a" } });
    expect(planMove(applyMove(card(1), added), "b", project)).toEqual({ kind: "status", to: { ...base, item: null, status: "b" } });
    expect(planMove(card(1), "a", { ...project, canEdit: false })).toBeNull();
  });

  it("falls back to the first project unless automatic was chosen", () => {
    const boards = [board([], [project])];
    expect(pickProject(boards, undefined)?.id).toBe("P1");
    expect(pickProject(boards, "gone")?.id).toBe("P1");
    expect(pickProject(boards, AUTO)).toBeNull();
    expect(pickProject([board([])], undefined)).toBeNull();
  });
});

it("filters by assignee, label and text", () => {
  const c = card(12, { title: "Graph jumps", assignees: ["me"], labels: [{ name: "bug", color: null }] });
  const f = { state: "open" as const, assignedToMe: false, label: null, search: null };
  const me = [{ kind: "github" as const, username: "me", source: "keychain" }] as Parameters<typeof matches>[2];
  expect(matches(c, { ...f, assignedToMe: true }, me)).toBe(true);
  expect(matches(c, { ...f, assignedToMe: true }, [])).toBe(false);
  expect(matches(c, { ...f, label: "ux" }, me)).toBe(false);
  expect(matches(c, { ...f, search: "GRAPH" }, me)).toBe(true);
  expect(matches(c, { ...f, search: "#12" }, me)).toBe(true);
  expect(matches(c, { ...f, search: "1" }, me)).toBe(false);
});
