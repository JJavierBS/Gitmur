import { create } from "zustand";
import type { IssueFilter, IssueState } from "../../ipc/types";

interface IssuesState {
  filter: IssueFilter;
  /** "github:244" style key of the selected issue. */
  selected: string | null;
  setState(s: IssueState): void;
  toggleMine(): void;
  setLabel(l: string | null): void;
  setSearch(q: string | null): void;
  select(key: string | null): void;
}

export const useIssues = create<IssuesState>((set) => ({
  filter: { state: "open", assignedToMe: false, label: null, search: null },
  selected: null,
  setState: (state) => set((s) => ({ filter: { ...s.filter, state } })),
  toggleMine: () => set((s) => ({ filter: { ...s.filter, assignedToMe: !s.filter.assignedToMe } })),
  setLabel: (label) => set((s) => ({ filter: { ...s.filter, label } })),
  setSearch: (search) => set((s) => ({ filter: { ...s.filter, search: search?.trim() ? search.trim() : null } })),
  select: (selected) => set({ selected }),
}));

export const issueKey = (i: { forge: string; number: number }) => `${i.forge}:${i.number}`;
