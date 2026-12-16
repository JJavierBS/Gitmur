import { useLayoutEffect, useRef } from "react";

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * FLIP: when keyed children of `container` change position between renders (a strip reranks),
 * animate them from their old place so they keep identity. Children need `data-flip-key`.
 */
export function useFlip(container: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const now = new Map<string, number>();
    const nodes = el.querySelectorAll<HTMLElement>("[data-flip-key]");
    nodes.forEach((n) => now.set(n.dataset.flipKey!, n.offsetTop));
    if (!reduced()) {
      nodes.forEach((n) => {
        const before = last.current.get(n.dataset.flipKey!);
        const after = now.get(n.dataset.flipKey!)!;
        if (before === undefined || before === after) return;
        n.animate([{ transform: `translateY(${before - after}px)` }, { transform: "translateY(0)" }], { duration: 180, easing: "cubic-bezier(.2,.7,.3,1)" });
      });
    }
    last.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
