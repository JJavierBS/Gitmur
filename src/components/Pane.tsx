import type { ReactNode } from "react";

/** Section header over a list or dock block: small spaced caps left, tools right. */
export function PaneHeader({ title, tools, id, className = "" }: { title: ReactNode; tools?: ReactNode; id?: string; className?: string }) {
  return (
    <div className={`ph ${className}`}>
      <h2 className="ph-title" id={id}>
        {title}
      </h2>
      {tools && <div className="ph-tools">{tools}</div>}
    </div>
  );
}

/** A vertical column of the bay with its own scroll. */
export function Pane({ children, className = "", label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <section className={`pane ${className}`} aria-label={label}>
      {children}
    </section>
  );
}
