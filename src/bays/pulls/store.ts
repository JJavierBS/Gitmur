import { create } from "zustand";
import type { ForgeKind, MergeMethod, PrFilter } from "../../ipc/types";
import type { Provider } from "./model";

export interface OpenPr {
  forge: ForgeKind;
  number: number;
}

interface PullsState {
  provider: Provider;
  filter: PrFilter;
  /** prKey of the selected strip. */
  selected: string | null;
  /** The PR shown in the review route; null shows the board. */
  open: OpenPr | null;
  file: string | null;
  diffMode: "unified" | "split";
  method: MergeMethod | null;
  deleteBranch: boolean;
  setProvider(p: Provider): void;
  setFilter(f: PrFilter): void;
  select(key: string | null): void;
  openPr(pr: OpenPr | null): void;
  setFile(path: string | null): void;
  setDiffMode(m: "unified" | "split"): void;
  setMethod(m: MergeMethod | null): void;
  setDeleteBranch(v: boolean): void;
}

export const usePulls = create<PullsState>((set) => ({
  provider: "all",
  filter: "involvesMe",
  selected: null,
  open: null,
  file: null,
  diffMode: "unified",
  method: null,
  deleteBranch: true,
  setProvider: (provider) => set({ provider }),
  setFilter: (filter) => set({ filter }),
  select: (selected) => set({ selected }),
  openPr: (open) => set((s) => ({ open, file: null, method: null, selected: open ? `${open.forge}:${open.number}` : s.selected })),
  setFile: (file) => set({ file }),
  setDiffMode: (diffMode) => set({ diffMode }),
  setMethod: (method) => set({ method }),
  setDeleteBranch: (deleteBranch) => set({ deleteBranch }),
}));
