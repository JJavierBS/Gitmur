const nav = typeof navigator !== "undefined" ? navigator : undefined;

export const isMac = !!nav && /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent);

/**
 * Shortcut grammar: modifiers joined with "+", then the key. "mod" is Cmd on macOS and Ctrl
 * elsewhere. Keys are lowercase `KeyboardEvent.key` values, e.g. "mod+k", "shift+g", "enter".
 */
export function comboFromEvent(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, mac = isMac): string {
  const parts: string[] = [];
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push("mod");
  if (mac && e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  let key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  if (key === " ") key = "space";
  if (key === "esc") key = "escape";
  // Shift is part of a printed character already ("?" or "G"); only keep it as a modifier for
  // letters and named keys, where the binding spells it out.
  const printable = e.key.length === 1;
  if (e.shiftKey && (!printable || /[a-z]/i.test(e.key))) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

const MAC_NAMES: Record<string, string> = { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
const PC_NAMES: Record<string, string> = { mod: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift" };
const KEY_NAMES: Record<string, string> = {
  enter: "Enter",
  escape: "Esc",
  space: "Space",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  backspace: "Backspace",
  delete: "Del",
  tab: "Tab",
  "/": "/",
};

/** Human label for a shortcut: "⌘K" on macOS, "Ctrl+K" elsewhere. */
export function formatShortcut(combo: string, mac = isMac): string {
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).split("+");
  const key = plus ? "+" : (parts.pop() ?? "");
  const names = mac ? MAC_NAMES : PC_NAMES;
  const mods = parts.map((p) => names[p] ?? p);
  const k = KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (!mods.length) return k;
  return mac ? `${mods.join("")}${k}` : `${mods.join("+")}+${k}`;
}

export function isEditableTarget(t: EventTarget | null): boolean {
  if (!t || !(t as HTMLElement).tagName) return false;
  const el = t as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit"].includes(type);
  }
  return false;
}
