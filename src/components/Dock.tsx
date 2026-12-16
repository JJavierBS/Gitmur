import type { ReactNode } from "react";

/** Right-hand detail column. Width comes from the bay grid; it scrolls on its own. */
export function Dock({ children, label, className = "", lane }: { children: ReactNode; label: string; className?: string; /** Line shown in the dock; its color replaces the current branch color inside. */ lane?: number }) {
  return (
    <aside className={`dock ${className}`} aria-label={label} style={lane !== undefined ? ({ "--live": `var(--lane-${lane})` } as React.CSSProperties) : undefined}>
      {children}
    </aside>
  );
}

/** Card inside a dock. With a lane it is flooded in that branch color (commit, PR, branch headers). */
export function Card({ children, lane, surface = "plain", className = "" }: { children: ReactNode; lane?: number; surface?: "plain" | "pr"; className?: string }) {
  return (
    <div className={`card surface-${surface} ${lane !== undefined ? "flood" : ""} ${className}`} style={lane !== undefined ? ({ "--h": `var(--lane-${lane})` } as React.CSSProperties) : undefined}>
      {children}
    </div>
  );
}
