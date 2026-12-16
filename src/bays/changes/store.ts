import { create } from "zustand";
import type { DiffSource } from "../../ipc/types";

export interface LinePick {
  hunk: number;
  lines: number[];
  anchor: number;
}

interface ChangesState {
  path: string | null;
  source: DiffSource;
  focus: "files" | "diff";
  granularity: "hunks" | "lines";
  diffMode: "unified" | "split";
  activeHunk: number;
  hunkCount: number;
  pick: LinePick | null;
  summary: string;
  body: string;
  amend: boolean;
  /** Message typed before amend loaded the last one, restored when amend is turned off. */
  draft: { summary: string; body: string } | null;
  set(p: Partial<ChangesState>): void;
  selectFile(path: string | null, source: DiffSource): void;
}

export const useChanges = create<ChangesState>((set) => ({
  path: null,
  source: "unstaged",
  focus: "files",
  granularity: "hunks",
  diffMode: "unified",
  activeHunk: 0,
  hunkCount: 0,
  pick: null,
  summary: "",
  body: "",
  amend: false,
  draft: null,
  set: (p) => set(p),
  selectFile: (path, source) => set({ path, source, activeHunk: 0, pick: null }),
}));
