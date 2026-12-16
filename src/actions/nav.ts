/** A keyboard-navigable list. Bays register theirs; j/k/g/G/Enter/Space act on the active one. */
export interface NavTarget {
  move(delta: number): void;
  edge(which: "top" | "bottom"): void;
  open?(): void;
  toggle?(): void;
}

interface Entry {
  target: NavTarget;
  bay: string;
  primary: boolean;
}

const targets = new Map<string, Entry>();
let active: string | null = null;

export function registerNav(id: string, bay: string, target: NavTarget, primary = false): () => void {
  targets.set(id, { target, bay, primary });
  return () => {
    if (targets.get(id)?.target === target) targets.delete(id);
    if (active === id) active = null;
  };
}

export function setActiveNav(id: string) {
  if (targets.has(id)) active = id;
}

export function activeNavId(): string | null {
  return active;
}

/** The focused list, else the bay's primary list. */
export function currentNav(bay: string): NavTarget | null {
  const a = active ? targets.get(active) : undefined;
  if (a && a.bay === bay) return a.target;
  for (const e of targets.values()) if (e.bay === bay && e.primary) return e.target;
  return null;
}
