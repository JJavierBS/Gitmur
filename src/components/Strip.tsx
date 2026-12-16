import { forwardRef, type CSSProperties, type HTMLAttributes } from "react";
import { laneVar } from "../lib/lanes";

export interface StripProps extends HTMLAttributes<HTMLDivElement> {
  /** Line color index for the node at the left edge; omit for rows that belong to no branch. */
  lane?: number | null;
  /** Explicit node color (CSS), e.g. var(--alert) for conflicts. */
  holder?: string;
  surface?: "plain" | "pr" | "fail";
  selected?: boolean;
  /** Waiting on you, or where you stand (HEAD, review requested): filled with the line color. */
  cocked?: boolean;
  /** Changed since last seen: ringed and badged until seen. */
  changed?: boolean;
  dim?: boolean;
}

/** The shared row: a rounded surface with its branch color. Layout inside is up to the caller (usually a grid). */
export const Strip = forwardRef<HTMLDivElement, StripProps>(function Strip(
  { lane, holder, surface = "plain", selected, cocked, changed, dim, className = "", style, children, ...rest },
  ref,
) {
  const h = holder ?? (lane === null || lane === undefined ? undefined : laneVar(lane));
  return (
    <div
      ref={ref}
      className={`strip surface-${surface} ${h ? "has-line" : ""} ${selected ? "sel" : ""} ${cocked ? "cock" : ""} ${changed ? "changed" : ""} ${dim ? "dim" : ""} ${className}`}
      style={{ ...(h ? ({ "--h": h } as CSSProperties) : {}), ...style }}
      {...rest}
    >
      <i className="holder" aria-hidden />
      {children}
      {changed && <i className="news" role="img" aria-label="changed since you last looked" />}
    </div>
  );
});
