import { useMenu } from "../components/Menu";
import { comboFromEvent, isEditableTarget } from "../lib/platform";
import { useApp } from "../state/app";
import { armClearance, cancelClearance, runClearance, useClearanceStore } from "../state/clearance";
import { findByShortcut, getActionContext, runAction } from "./registry";

const ACTIVATES = new Set(["BUTTON", "A", "SUMMARY"]);

/** The single window-level key handler. Palette and menus own their keys while open. */
export function handleKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing) return;
  const combo = comboFromEvent(e);
  const app = useApp.getState();
  if (app.palette || app.prompt) {
    if (combo === "mod+k") {
      e.preventDefault();
      app.closePalette();
    }
    return;
  }
  if (useMenu.getState().menu || app.shortcuts) return;

  const target = e.target as HTMLElement | null;
  // The terminal owns the keyboard: Esc, Enter and the rest are for the agent.
  if (target?.closest?.(".agent-term") && combo !== "mod+shift+j") return;
  const editable = isEditableTarget(target);
  const onControl = !!target && (ACTIVATES.has(target.tagName) || target.getAttribute("role") === "menuitem");
  const cl = useClearanceStore.getState();

  if (combo === "escape") {
    if (cancelClearance()) {
      e.preventDefault();
      return;
    }
    if (editable) {
      target?.blur();
      return;
    }
  }

  if (cl.phase === "review" && cl.clearance && combo === "enter" && !editable) {
    const isRun = target?.dataset.run === "danger";
    if (onControl && !target?.dataset.run) return;
    e.preventDefault();
    if (cl.clearance.blocked) return;
    if (cl.clearance.destructive && !isRun) {
      armClearance(true);
      document.querySelector<HTMLButtonElement>("[data-run=danger]")?.focus();
      return;
    }
    void runClearance();
    return;
  }

  if ((combo === "enter" || combo === "space") && onControl) return;
  const a = findByShortcut(combo, getActionContext());
  if (!a) return;
  if (editable && !a.allowInInput) return;
  e.preventDefault();
  void runAction(a.id);
}
