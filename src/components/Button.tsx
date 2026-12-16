import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { Kbd } from "./Kbd";

export type ButtonVariant = "bay" | "solid" | "ink" | "inkSolid" | "danger" | "quiet";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** "bay": quiet fill (default); "solid": the current branch color; "ink"/"inkSolid": inside cards; "danger": isolated destructive. */
  variant?: ButtonVariant;
  icon?: IconName;
  /** Shortcut shown as a key cap before the label. */
  combo?: string;
  keyLabel?: string;
  loading?: boolean;
  size?: "md" | "sm";
  children?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "bay", icon, combo, keyLabel, loading, size = "md", className = "", children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={`btn btn-${variant} btn-${size} ${loading ? "is-loading" : ""} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {(combo || keyLabel) && <Kbd combo={combo}>{keyLabel}</Kbd>}
      {icon && !loading && <Icon name={icon} size={14} />}
      {loading && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
});
