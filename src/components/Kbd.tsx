import { formatShortcut } from "../lib/platform";

/** A key cap. Pass `combo` in shortcut grammar ("mod+k") or literal `children` ("Esc"). */
export function Kbd({ combo, children }: { combo?: string; children?: React.ReactNode }) {
  return <kbd className="kbd">{combo ? formatShortcut(combo) : children}</kbd>;
}
