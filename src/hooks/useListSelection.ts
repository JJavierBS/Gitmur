import { useEffect, useRef } from "react";
import { registerNav, setActiveNav, type NavTarget } from "../actions/nav";

/**
 * Wires a list into the keyboard layer: j/k/arrows, g/G, Enter, Space act on it while it is the
 * active list of `bay`. Returns props for the list container (focus marks it active).
 */
export function useNavList(id: string, bay: string, target: NavTarget, primary = false) {
  const ref = useRef(target);
  ref.current = target;
  useEffect(
    () =>
      registerNav(
        id,
        bay,
        {
          move: (d) => ref.current.move(d),
          edge: (w) => ref.current.edge(w),
          open: () => ref.current.open?.(),
          toggle: () => ref.current.toggle?.(),
        },
        primary,
      ),
    [id, bay, primary],
  );
  return {
    onFocus: () => setActiveNav(id),
    onPointerDown: () => setActiveNav(id),
  };
}

/** Clamped index arithmetic for list navigation. */
export function step(index: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  return Math.max(0, Math.min(count - 1, (index < 0 ? (delta > 0 ? -1 : count) : index) + delta));
}
