import { useSyncExternalStore, type ComponentType } from "react";
import type { RepoInfo } from "../ipc/types";

export interface BayProps {
  /** Absolute path of the open repository. */
  repo: string;
  info: RepoInfo;
}

export interface BayDef {
  /** "history", "changes", "pulls", "issues", "stash", "branches", "conflict", "rebase", "settings"… */
  id: string;
  title: string;
  /** Renders everything right of the rail (center bay and its dock). */
  component: ComponentType<BayProps>;
  /** Hook returning the count shown in the rail (e.g. open PRs). Called on every rail render. */
  useCount?: (repo: string) => number | string | null;
}

/** The six rail slots, keys 1-6. Other bays (conflict, rebase, settings) are opened by actions. */
export const RAIL_SLOTS = [
  { id: "history", title: "History", key: "1", icon: "commit" },
  { id: "changes", title: "Changes", key: "2", icon: "edit" },
  { id: "pulls", title: "Pull requests", key: "3", icon: "merge" },
  { id: "issues", title: "Issues", key: "4", icon: "issue" },
  { id: "stash", title: "Stash", key: "5", icon: "stash" },
  { id: "branches", title: "Branches", key: "6", icon: "branch" },
] as const;

const bays = new Map<string, BayDef>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, BayDef> = new Map();

function changed() {
  snapshot = new Map(bays);
  for (const l of listeners) l();
}

/** Registers a bay component under its id; a later registration for the same id replaces it. */
export function registerBay(def: BayDef): () => void {
  bays.set(def.id, def);
  changed();
  return () => {
    if (bays.get(def.id) === def) {
      bays.delete(def.id);
      changed();
    }
  };
}

export function getBay(id: string): BayDef | undefined {
  return bays.get(id);
}

export function useBays(): ReadonlyMap<string, BayDef> {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}

export function bayTitle(id: string): string {
  return bays.get(id)?.title ?? RAIL_SLOTS.find((s) => s.id === id)?.title ?? id.charAt(0).toUpperCase() + id.slice(1);
}
