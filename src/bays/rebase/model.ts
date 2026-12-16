import type { TodoAction, TodoItem } from "../../ipc/types";

export const ACTIONS: { action: TodoAction; key: string; label: string; hint: string }[] = [
  { action: "pick", key: "p", label: "pick", hint: "Replay as is" },
  { action: "reword", key: "r", label: "reword", hint: "Replay with a new message" },
  { action: "edit", key: "e", label: "edit", hint: "Stop after replaying, to amend" },
  { action: "squash", key: "s", label: "squash", hint: "Fold into the commit above, keep both messages" },
  { action: "fixup", key: "f", label: "fixup", hint: "Fold into the commit above, drop this message" },
  { action: "drop", key: "d", label: "drop", hint: "Leave this commit out" },
];

export const folds = (a: TodoAction) => a === "squash" || a === "fixup";

/** Moves the item at `from` to index `to` (clamped); returns a new list. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return [...list];
  const target = Math.max(0, Math.min(list.length - 1, to));
  if (target === from) return [...list];
  const out = [...list];
  const [it] = out.splice(from, 1);
  out.splice(target, 0, it!);
  return out;
}

/** Sets the action of item `i`. Reword starts from the commit's own message so it can be edited. */
export function setAction(list: readonly TodoItem[], i: number, action: TodoAction): TodoItem[] {
  return list.map((t, k) => (k !== i ? t : { ...t, action, message: action === "reword" ? (t.message ?? t.summary) : null }));
}

export function setMessage(list: readonly TodoItem[], i: number, message: string): TodoItem[] {
  return list.map((t, k) => (k === i ? { ...t, message } : t));
}

export interface TodoSummary {
  counts: Record<TodoAction, number>;
  /** Commits on top of the base after the rebase. */
  result: number;
  reordered: boolean;
  changed: boolean;
}

export function summarize(list: readonly TodoItem[], original: readonly TodoItem[] = list): TodoSummary {
  const counts = { pick: 0, reword: 0, edit: 0, squash: 0, fixup: 0, drop: 0 } as Record<TodoAction, number>;
  for (const t of list) counts[t.action]++;
  const result = list.filter((t) => t.action !== "drop" && !folds(t.action)).length;
  const reordered = list.some((t, i) => t.oid !== original[i]?.oid);
  const changed = reordered || list.some((t) => t.action !== "pick");
  return { counts, result, reordered, changed };
}

/** The first reason the plan cannot run, or null. */
export function validate(list: readonly TodoItem[]): string | null {
  if (!list.length) return "There is nothing to rebase: the branch has no commits on top of this base.";
  const first = list.find((t) => t.action !== "drop");
  if (!first) return "Every commit is dropped. Use a reset if you want the branch to end at the base.";
  if (folds(first.action)) return `${first.oid.slice(0, 7)} cannot ${first.action}: there is no earlier commit to fold it into.`;
  const blank = list.find((t) => t.action === "reword" && !t.message?.trim());
  if (blank) return `${blank.oid.slice(0, 7)} is set to reword but its message is empty.`;
  return null;
}

export function actionForKey(key: string): TodoAction | null {
  return ACTIONS.find((a) => a.key === key)?.action ?? null;
}
