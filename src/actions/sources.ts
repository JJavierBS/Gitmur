import type { Operation } from "../ipc/types";
import type { ActionContext } from "./registry";

export interface PaletteEntry {
  id: string;
  label: string;
  detail?: string;
  mono?: boolean;
  /** Planned and previewed live while highlighted; Enter reads it back in the clearance bar. */
  operation?: Operation;
  /** Used when there is no operation (navigation: open a PR, jump to a commit). */
  run?: () => void;
}

export interface PaletteSource {
  id: string;
  /** Group label in the palette ("Branches", "Pull requests", "Issues"). */
  title: string;
  /** Lower comes first; actions are 0, branches 10, commits 30. */
  order: number;
  /** Minimum query length before this source is asked (avoid noisy groups on an empty query). */
  minQuery?: number;
  /** Already filtered or not: the palette ranks the result by `label` + `detail` again. */
  search: (query: string, ctx: ActionContext) => Promise<PaletteEntry[]> | PaletteEntry[];
}

const sources = new Map<string, PaletteSource>();

/** Adds a palette group (the forge agent registers pull requests and issues here). */
export function registerPaletteSource(s: PaletteSource): () => void {
  sources.set(s.id, s);
  return () => {
    if (sources.get(s.id) === s) sources.delete(s.id);
  };
}

export function listPaletteSources(): PaletteSource[] {
  return [...sources.values()].sort((a, b) => a.order - b.order);
}
