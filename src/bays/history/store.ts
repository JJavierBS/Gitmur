import { create } from "zustand";
import type { GraphScope, Oid } from "../../ipc/types";

export type HistoryLayout = "vertical" | "horizontal";
const LAYOUT_KEY = "gitmur.historyLayout";

function storedLayout(): HistoryLayout {
  return typeof localStorage !== "undefined" && localStorage.getItem(LAYOUT_KEY) === "horizontal" ? "horizontal" : "vertical";
}

interface HistoryState {
  layout: HistoryLayout;
  scope: GraphScope;
  row: number;
  oid: Oid | null;
  /** Commits marked with Space (cherry-pick several). */
  marked: Set<Oid>;
  /** Rows that arrived with a fetch or pull and have not been selected yet. */
  fresh: Set<Oid>;
  /** A commit to scroll to once its row is known (palette, search). */
  jump: Oid | null;
  file: string | null;
  /** The selected file takes over the graph area. */
  diffOpen: boolean;
  /** The uncommitted row is selected instead of a commit. */
  wip: boolean;
  diffMode: "unified" | "split";
  setLayout(l: HistoryLayout): void;
  setScope(s: GraphScope): void;
  select(row: number, oid: Oid | null): void;
  toggleMark(oid: Oid): void;
  clearMarks(): void;
  addFresh(oids: Oid[]): void;
  jumpTo(oid: Oid | null): void;
  setFile(p: string | null): void;
  openDiff(path: string | null): void;
  closeDiff(): void;
  selectWip(): void;
  setDiffMode(m: "unified" | "split"): void;
}

export const useHistory = create<HistoryState>((set, get) => ({
  layout: storedLayout(),
  scope: "all",
  row: 0,
  oid: null,
  marked: new Set(),
  fresh: new Set(),
  jump: null,
  file: null,
  diffOpen: false,
  wip: false,
  diffMode: "unified",
  setLayout: (layout) => {
    localStorage.setItem(LAYOUT_KEY, layout);
    set({ layout, diffOpen: false });
  },
  setScope: (scope) => set({ scope, row: 0, oid: null, jump: get().oid, diffOpen: false }),
  select: (row, oid) => {
    const fresh = get().fresh;
    if (oid && fresh.has(oid)) {
      const next = new Set(fresh);
      next.delete(oid);
      set({ fresh: next });
    }
    const same = oid === get().oid;
    if (row !== get().row || !same || get().wip) set({ row, oid, wip: false, file: same ? get().file : null, diffOpen: same && get().diffOpen });
  },
  toggleMark: (oid) => {
    const m = new Set(get().marked);
    if (m.has(oid)) m.delete(oid);
    else m.add(oid);
    set({ marked: m });
  },
  clearMarks: () => set({ marked: new Set() }),
  addFresh: (oids) => set({ fresh: new Set([...get().fresh, ...oids]) }),
  jumpTo: (jump) => set({ jump }),
  setFile: (file) => set({ file }),
  openDiff: (path) => set({ file: path ?? get().file, diffOpen: true }),
  closeDiff: () => set({ diffOpen: false }),
  selectWip: () => set({ wip: true, oid: null, file: null, diffOpen: get().wip && get().diffOpen }),
  setDiffMode: (diffMode) => set({ diffMode }),
}));
