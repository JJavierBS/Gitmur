import type { ButtonHTMLAttributes, CSSProperties } from "react";
import { useBranchColors } from "../hooks/data";
import { laneVar } from "../lib/lanes";
import { Icon } from "./Icon";

/** Toggle chip for filters and modes (All / Current / Mine, Unified / Split). */
export function Chip({ on, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return <button type="button" className={`chip ${on ? "on" : ""} ${className}`} aria-pressed={on} {...rest} />;
}

/** A group of chips that behaves like a segmented control. */
export function ChipGroup<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <span className="chip-group" role="group" aria-label={label}>
      {options.map((o) => (
        <Chip key={o.value} on={o.value === value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </Chip>
      ))}
    </span>
  );
}

/** Ref pill in its branch color: local and HEAD filled, remotes tinted, tags outlined. */
export function RefChip({ name, label = name, kind, remote, title }: { name: string; /** Shorter text where the color already tells the branch. */ label?: string; kind: "head" | "local" | "remote" | "tag"; remote?: string; title?: string }) {
  const colors = useBranchColors();
  const color = kind === "tag" ? undefined : name === "HEAD" ? "var(--live)" : laneVar(colors.ofRef(kind === "remote" ? "remote" : "local", name));
  return (
    <span className={`ref ref-${kind}`} title={title ?? name} style={color ? ({ "--ref": color } as CSSProperties) : undefined}>
      {kind === "tag" && <Icon name="tag" size={10} />}
      {kind === "head" && name !== "HEAD" && <Icon name="check" size={10} />}
      <span className="ell">{label}</span>
      {remote && <i className="ref-mark" role="img" title={`in sync with ${remote}`} aria-label={`in sync with ${remote}`} />}
    </span>
  );
}
