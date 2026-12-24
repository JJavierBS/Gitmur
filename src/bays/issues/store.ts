import { create } from "zustand";
import type { IssueFilter, IssueState } from "../../ipc/types";

export type IssuesView = "board" | "list";
const VIEW_KEY = "gitmur.issuesView";
const SOURCE_KEY = "gitmur.issueBoardSource";

function stored(key: string): string | null {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
}

function storedSources(): Record<string, string> {
  try {
    return JSON.parse(stored(SOURCE_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

interface IssuesState {
  view: IssuesView;
  /** Per repository: the project whose columns the board shows, or AUTO. */
  sources: Record<string, string>;
  /** The board shows the selected issue beside it. */
  dockOpen: boolean;
  filter: IssueFilter;
  /** "github:244" style key of the selected issue. */
  selected: string | null;
  setState(s: IssueState): void;
  toggleMine(): void;
  setLabel(l: string | null): void;
  setSearch(q: string | null): void;
  select(key: string | null): void;
  setView(v: IssuesView): void;
  setSource(repo: string, source: string): void;
  openIssue(key: string): void;
  closeDock(): void;
}

export const useIssues = create<IssuesState>((set, get) => ({
  view: stored(VIEW_KEY) === "list" ? "list" : "board",
  sources: storedSources(),
  dockOpen: false,
  filter: { state: "open", assignedToMe: false, label: null, search: null },
  selected: null,
  setState: (state) => set((s) => ({ filter: { ...s.filter, state } })),
  toggleMine: () => set((s) => ({ filter: { ...s.filter, assignedToMe: !s.filter.assignedToMe } })),
  setLabel: (label) => set((s) => ({ filter: { ...s.filter, label } })),
  setSearch: (search) => set((s) => ({ filter: { ...s.filter, search: search?.trim() ? search.trim() : null } })),
  select: (selected) => set({ selected }),
  setView: (view) => {
    localStorage.setItem(VIEW_KEY, view);
    set({ view });
  },
  setSource: (repo, source) => {
    const sources = { ...get().sources, [repo]: source };
    localStorage.setItem(SOURCE_KEY, JSON.stringify(sources));
    set({ sources });
  },
  openIssue: (selected) => set({ selected, dockOpen: true }),
  closeDock: () => set({ dockOpen: false }),
}));

export const issueKey = (i: { forge: string; number: number }) => `${i.forge}:${i.number}`;

/** Commands of the view on screen, for the bay-scoped shortcuts in register.tsx. */
export interface IssueCommands {
  work(): void;
  comment(): void;
  toggleState(): void;
  browser(): void;
  search(): void;
  column?(delta: -1 | 1): void;
  shift?(delta: -1 | 1): void;
}
export const issueCommands: { current: IssueCommands | null } = { current: null };
