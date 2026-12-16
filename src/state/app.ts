import { create } from "zustand";
import type { RepoInfo, Settings } from "../ipc/types";

export interface PaletteRequest {
  /** Open straight into an action's argument step. */
  actionId?: string;
  query?: string;
}

export interface TextPrompt {
  title: string;
  placeholder?: string;
  initial?: string;
  hint?: string;
  resolve: (value: string | null) => void;
}

interface AppState {
  repo: string | null;
  info: RepoInfo | null;
  settings: Settings | null;
  bay: string;
  /** Bay to return to when a transient bay (conflict, settings) closes. */
  previousBay: string;
  palette: PaletteRequest | null;
  prompt: TextPrompt | null;
  dockOpen: boolean;
  shortcuts: boolean;
  setShortcuts(open: boolean): void;
  setRepo(path: string | null): void;
  setInfo(info: RepoInfo | null): void;
  setSettings(s: Settings | null): void;
  setBay(id: string): void;
  openPalette(req?: PaletteRequest): void;
  closePalette(): void;
  setPrompt(p: TextPrompt | null): void;
  toggleDock(open?: boolean): void;
}

export const useApp = create<AppState>((set, get) => ({
  repo: null,
  info: null,
  settings: null,
  bay: "history",
  previousBay: "history",
  palette: null,
  prompt: null,
  dockOpen: true,
  shortcuts: false,
  setShortcuts: (shortcuts) => set({ shortcuts }),
  setRepo: (repo) => set({ repo, info: null, bay: "history" }),
  setInfo: (info) => set({ info }),
  setSettings: (settings) => set({ settings }),
  setBay: (id) => {
    const cur = get().bay;
    if (cur !== id) set({ bay: id, previousBay: cur });
  },
  openPalette: (req = {}) => set({ palette: req }),
  closePalette: () => set({ palette: null }),
  setPrompt: (prompt) => set({ prompt }),
  toggleDock: (open) => set((s) => ({ dockOpen: open ?? !s.dockOpen })),
}));

/** Asks for one line of text in the palette (branch names, tag names). Resolves null on Esc. */
export function promptText(p: Omit<TextPrompt, "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    useApp.getState().setPrompt({
      ...p,
      resolve: (v) => {
        useApp.getState().setPrompt(null);
        resolve(v);
      },
    });
  });
}
