import { create } from "zustand";

export interface AgentTab {
  id: number;
  repo: string;
  /** File the question is about. */
  title: string;
  prompt: string;
  ended: boolean;
}

interface AgentPanelState {
  tabs: AgentTab[];
  active: number | null;
  open: boolean;
  height: number;
  ask(repo: string, title: string, prompt: string): void;
  select(id: number): void;
  close(id: number): void;
  end(id: number): void;
  toggle(): void;
  resize(height: number): void;
}

const HEIGHT = "gitmur.agentHeight";
const MIN = 160;
/** Keeps room for the view above it. */
const clamp = (h: number) => Math.round(Math.max(MIN, Math.min(h, (typeof window === "undefined" ? 900 : window.innerHeight) - 300)));
const stored = () => Number(typeof localStorage === "undefined" ? 0 : localStorage.getItem(HEIGHT)) || 360;

let next = 1;

export const useAgentPanel = create<AgentPanelState>((set, get) => ({
  tabs: [],
  active: null,
  open: false,
  height: stored(),
  ask: (repo, title, prompt) => {
    const id = next++;
    set({ tabs: [...get().tabs, { id, repo, title, prompt, ended: false }], active: id, open: true, height: clamp(get().height) });
  },
  select: (active) => set({ active, open: true }),
  close: (id) => {
    const { tabs, active } = get();
    const at = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    const beside = rest.filter((t) => t.repo === tabs[at]?.repo);
    set({ tabs: rest, active: active === id ? ((rest[at] ?? beside[beside.length - 1])?.id ?? null) : active, open: get().open && beside.length > 0 });
  },
  end: (id) => set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, ended: true } : t)) }),
  toggle: () => set({ open: !get().open && get().tabs.length > 0 }),
  resize: (height) => {
    set({ height: clamp(height) });
    localStorage.setItem(HEIGHT, String(get().height));
  },
}));
