import { create } from "zustand";

/** A file open in the editor. `text` is null until it differs from the one on disk. */
export interface Draft {
  text: string | null;
  /** Version of the file the edit started from. */
  version: string | null;
}

interface EditorState {
  files: Record<string, Draft>;
  open(repo: string, path: string): void;
  edit(repo: string, path: string, draft: Draft): void;
  close(repo: string, path: string): void;
}

const STORAGE = "gitmur.drafts";
const SEPARATOR = "\u0000";
export const draftKey = (repo: string, path: string) => `${repo}${SEPARATOR}${path}`;

function restore(): Record<string, Draft> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) ?? "{}") as Record<string, Draft>;
  } catch {
    return {};
  }
}

export const useEditor = create<EditorState>((set, get) => ({
  files: restore(),
  open: (repo, path) => {
    const key = draftKey(repo, path);
    if (!get().files[key]) set({ files: { ...get().files, [key]: { text: null, version: null } } });
  },
  edit: (repo, path, draft) => set({ files: { ...get().files, [draftKey(repo, path)]: draft } }),
  close: (repo, path) => {
    const files = { ...get().files };
    delete files[draftKey(repo, path)];
    set({ files });
  },
}));

/** Paths of `repo` with edits that were never saved. */
export function unsavedPaths(files: Record<string, Draft>, repo: string): string[] {
  const prefix = repo + SEPARATOR;
  return Object.entries(files)
    .filter(([key, d]) => d.text !== null && key.startsWith(prefix))
    .map(([key]) => key.slice(prefix.length))
    .sort();
}

// Unsaved text outlives the window: closing or quitting must not lose it.
let timer: ReturnType<typeof setTimeout> | undefined;
function persist() {
  clearTimeout(timer);
  timer = undefined;
  const unsaved = Object.fromEntries(Object.entries(useEditor.getState().files).filter(([, d]) => d.text !== null));
  try {
    localStorage.setItem(STORAGE, JSON.stringify(unsaved));
  } catch {
    // Over the storage quota: the draft still lives in memory.
  }
}
if (typeof window !== "undefined") {
  useEditor.subscribe(() => {
    timer ??= setTimeout(persist, 400);
  });
  window.addEventListener("pagehide", persist);
}
