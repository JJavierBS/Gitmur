import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Kbd } from "./Kbd";

export interface MenuItem {
  label: string;
  combo?: string;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Draw a rule above this item. */
  separated?: boolean;
}

interface MenuState {
  menu: { x: number; y: number; items: MenuItem[]; label: string } | null;
  open(x: number, y: number, items: MenuItem[], label?: string): void;
  close(): void;
}

export const useMenu = create<MenuState>((set) => ({
  menu: null,
  open: (x, y, items, label = "Actions") => set({ menu: { x, y, items, label } }),
  close: () => set({ menu: null }),
}));

/** Opens a context menu at the pointer, or under the element for keyboard (Shift+F10, menu key). */
export function openContextMenu(e: React.MouseEvent | { clientX: number; clientY: number }, items: MenuItem[], label?: string) {
  if ("preventDefault" in e) e.preventDefault();
  useMenu.getState().open(e.clientX, e.clientY, items, label);
}

export function ContextMenu() {
  const menu = useMenu((s) => s.menu);
  const close = useMenu((s) => s.close);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [active, setActive] = useState(0);
  const restore = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    restore.current = document.activeElement as HTMLElement | null;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 8), y: Math.min(menu.y, window.innerHeight - r.height - 8) });
    const first = menu.items.findIndex((i) => !i.disabled);
    setActive(first);
    ref.current.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("blur", close);
    };
  }, [menu, close]);

  if (!menu) return null;
  const finish = () => {
    close();
    restore.current?.focus?.();
  };
  const choose = (i: number) => {
    const it = menu.items[i];
    if (!it || it.disabled) return;
    finish();
    it.run();
  };
  const step = (d: number) => {
    const n = menu.items.length;
    let i = active;
    for (let k = 0; k < n; k++) {
      i = (i + d + n) % n;
      if (!menu.items[i]!.disabled) break;
    }
    setActive(i);
  };
  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={menu.label}
      tabIndex={-1}
      style={{ left: pos.x, top: pos.y }}
      aria-activedescendant={active >= 0 ? `menu-item-${active}` : undefined}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "ArrowDown" || e.key === "j") (e.preventDefault(), step(1));
        else if (e.key === "ArrowUp" || e.key === "k") (e.preventDefault(), step(-1));
        else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), choose(active));
        else if (e.key === "Escape" || e.key === "Tab") (e.preventDefault(), finish());
      }}
    >
      {menu.items.map((it, i) => (
        <div
          key={i}
          id={`menu-item-${i}`}
          role="menuitem"
          aria-disabled={it.disabled || undefined}
          className={`menu-item ${i === active ? "active" : ""} ${it.danger ? "danger" : ""} ${it.separated ? "separated" : ""}`}
          onPointerEnter={() => !it.disabled && setActive(i)}
          onClick={() => choose(i)}
        >
          <span>{it.label}</span>
          {it.combo && <Kbd combo={it.combo} />}
        </div>
      ))}
    </div>
  );
}
