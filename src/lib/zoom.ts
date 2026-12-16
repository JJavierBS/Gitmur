import { create } from "zustand";
import { isTauri } from "../ipc/api";

const KEY = "gitmur.zoom";
const STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.75, 2];

function stored(): number {
  const n = Number(typeof localStorage === "undefined" ? 1 : localStorage.getItem(KEY));
  return STEPS.includes(n) ? n : 1;
}

/** Interface zoom, remembered between sessions. The graph canvas reads it to stay sharp. */
export const useZoom = create<{ factor: number }>(() => ({ factor: stored() }));

export function nextZoom(factor: number, direction: 1 | -1): number {
  const i = STEPS.indexOf(factor) + direction;
  return STEPS[Math.max(0, Math.min(STEPS.length - 1, i))]!;
}

export async function applyZoom(factor = useZoom.getState().factor): Promise<void> {
  useZoom.setState({ factor });
  localStorage.setItem(KEY, String(factor));
  if (!isTauri) return;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  await getCurrentWebview().setZoom(factor);
}
