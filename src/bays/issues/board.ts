import type { Account, BoardCard, BoardMove, BoardProject, IssueBoard, IssueFilter } from "../../ipc/types";

/** Board source: columns worked out from branches, pull requests and assignees. */
export const AUTO = "auto";
/** Column for issues without a status in the project. */
export const NO_STATUS = "none";

export type AutoStatus = "backlog" | "todo" | "progress" | "review" | "done";

const AUTO_COLUMNS: { id: AutoStatus; title: string }[] = [
  { id: "backlog", title: "Backlog" },
  { id: "todo", title: "To do" },
  { id: "progress", title: "In progress" },
  { id: "review", title: "In review" },
  { id: "done", title: "Done" },
];

export interface Column {
  id: string;
  title: string;
  cards: BoardCard[];
}

export type Move = { kind: "status"; to: BoardMove } | { kind: "close" } | { kind: "reopen" } | { kind: "branch" };

export function autoStatus({ issue, pull }: BoardCard): AutoStatus {
  if (issue.state === "closed") return "done";
  if (pull && !pull.draft) return "review";
  if (pull || issue.linkedBranch) return "progress";
  return issue.assignees.length || issue.milestone ? "todo" : "backlog";
}

/** The stored choice while it still exists, else the first project. */
export function pickProject(boards: readonly IssueBoard[], source: string | undefined): BoardProject | null {
  if (source === AUTO) return null;
  const projects = boards.flatMap((b) => b.projects);
  return projects.find((p) => p.id === source) ?? projects[0] ?? null;
}

const placementIn = (card: BoardCard, project: BoardProject) => card.placements.find((p) => p.project === project.id);

/** Column of a card, or null when it stays off the board: closed and never given a status. */
export function columnOf(card: BoardCard, project: BoardProject | null): string | null {
  if (!project) return autoStatus(card);
  const status = placementIn(card, project)?.status;
  if (status && project.statuses.some((s) => s.id === status)) return status;
  return card.issue.state === "open" ? NO_STATUS : null;
}

export function matches({ issue }: BoardCard, filter: IssueFilter, accounts: readonly Account[] | undefined): boolean {
  if (filter.assignedToMe && !accounts?.some((a) => a.kind === issue.forge && issue.assignees.includes(a.username))) return false;
  if (filter.label && !issue.labels.some((l) => l.name === filter.label)) return false;
  const q = filter.search?.toLowerCase();
  return !q || issue.title.toLowerCase().includes(q) || String(issue.number) === q.replace(/^#/, "");
}

export function buildColumns(boards: readonly IssueBoard[], project: BoardProject | null, keep: (c: BoardCard) => boolean = () => true): Column[] {
  const shown = project ? boards.filter((b) => b.projects.some((p) => p.id === project.id)) : boards;
  const columns: Column[] = (project ? [{ id: NO_STATUS, title: "No status" }, ...project.statuses.map((s) => ({ id: s.id, title: s.name }))] : AUTO_COLUMNS).map((c) => ({ ...c, cards: [] }));
  for (const card of shown.flatMap((b) => b.cards)) {
    if (!keep(card)) continue;
    const id = columnOf(card, project);
    columns.find((c) => c.id === id)?.cards.push(card);
  }
  for (const c of columns) c.cards.sort((a, b) => b.issue.updatedAt - a.issue.updatedAt || b.issue.number - a.issue.number);
  return columns.filter((c) => c.id !== NO_STATUS || c.cards.length);
}

/** What dropping `card` on `column` does, or null when the column cannot take it. */
export function planMove(card: BoardCard, column: string, project: BoardProject | null): Move | null {
  const from = columnOf(card, project);
  if (from === column) return null;
  if (project) {
    if (!project.canEdit || !card.nodeId) return null;
    return {
      kind: "status",
      to: { project: project.id, statusField: project.statusField, nodeId: card.nodeId, item: placementIn(card, project)?.item || null, status: column === NO_STATUS ? null : column },
    };
  }
  if (from === "done") return column === autoStatus({ ...card, issue: { ...card.issue, state: "open" } }) ? { kind: "reopen" } : null;
  if (column === "done") return { kind: "close" };
  return column === "progress" && from !== "review" ? { kind: "branch" } : null;
}

/** The card as it will look once the move lands; the board shows it before the forge answers. */
export function applyMove(card: BoardCard, move: Move): BoardCard {
  if (move.kind === "close") return { ...card, issue: { ...card.issue, state: "closed" } };
  if (move.kind === "reopen") return { ...card, issue: { ...card.issue, state: "open" } };
  if (move.kind === "branch") return card;
  const { project, item, status } = move.to;
  return { ...card, placements: [...card.placements.filter((p) => p.project !== project), { project, item: item ?? "", status }] };
}
