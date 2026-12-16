import { useEffect, useRef } from "react";
import { listActions, shortcutsOf } from "../actions/registry";
import { Kbd } from "../components/Kbd";
import { useApp } from "../state/app";

const NAV: [string, string][] = [
  ["j / k", "Next / previous item"],
  ["g / Shift+G", "First / last item"],
  ["Enter", "Open; in a read-back, run it"],
  ["Space", "Mark (several commits)"],
  ["Esc", "Cancel the read-back, close"],
];

/** Every bound action, grouped as in the palette. Opened with ? or Help > Keyboard shortcuts. */
export function Shortcuts() {
  const close = () => useApp.getState().setShortcuts(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const groups = new Map<string, { title: string; combos: string[]; bay?: string }[]>();
  for (const a of listActions()) {
    const combos = shortcutsOf(a);
    if (!combos.length || a.id.startsWith("nav.")) continue;
    const g = groups.get(a.group) ?? groups.set(a.group, []).get(a.group)!;
    g.push({ title: a.title, combos, bay: a.bay });
  }
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabIndex={-1} ref={ref} onKeyDown={(e) => (e.key === "Escape" || e.key === "?") && (e.stopPropagation(), close())}>
        <h2>Keyboard shortcuts</h2>
        <div className="sheet-cols">
          <section>
            <h3 className="label">Lists</h3>
            {NAV.map(([k, t]) => (
              <div key={k} className="sc-row">
                <span>{t}</span>
                <Kbd>{k}</Kbd>
              </div>
            ))}
          </section>
          {[...groups].map(([g, items]) => (
            <section key={g}>
              <h3 className="label">{g}</h3>
              {items.map((i) => (
                <div key={i.title} className="sc-row">
                  <span>
                    {i.title}
                    {i.bay && <span className="faint"> · {i.bay}</span>}
                  </span>
                  <span>{i.combos.map((c) => <Kbd key={c} combo={c} />)}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
