import { create } from "zustand";

export type ToastTone = "neutral" | "good" | "danger";
export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: { label: string; run: () => void };
}

interface ToastState {
  items: ToastItem[];
  push(t: Omit<ToastItem, "id">, ttl?: number): number;
  dismiss(id: number): void;
}

let next = 1;
export const useToasts = create<ToastState>((set, get) => ({
  items: [],
  push: (t, ttl = 5000) => {
    const id = next++;
    set({ items: [...get().items.slice(-3), { ...t, id }] });
    if (ttl > 0) setTimeout(() => get().dismiss(id), ttl);
    return id;
  },
  dismiss: (id) => set({ items: get().items.filter((t) => t.id !== id) }),
}));

export const toast = (message: string, tone: ToastTone = "neutral", action?: ToastItem["action"]) => useToasts.getState().push({ message, tone, action });
