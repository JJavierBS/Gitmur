import type { Operation, RepoInfo, Settings } from "../ipc/types";

export interface ActionContext {
  repo: string | null;
  info: RepoInfo | null;
  settings: Settings | null;
  /** Id of the active bay. */
  bay: string;
  /** Another bay whose panel is embedded in the active one, so its shortcuts work there too. */
  panel?: string;
}

export interface PickItem {
  id: string;
  label: string;
  detail?: string;
  /** Render the label in the mono face (branch names, SHAs, paths). */
  mono?: boolean;
  value: string;
}

export type ActionArg =
  | { kind: "pick"; prompt: string; items: (ctx: ActionContext) => Promise<PickItem[]> | PickItem[]; expand?: boolean }
  | { kind: "text"; prompt: string; placeholder?: string; initial?: (ctx: ActionContext) => string };

export interface Action {
  /** Stable id, e.g. "git.fetch" or "pulls.open". */
  id: string;
  title: string;
  /** Palette section: "Repository", "Branch", "Navigate", "View"… */
  group: string;
  /** One or more shortcuts in the grammar of lib/platform (e.g. "mod+k", "shift+g", "s"). */
  shortcut?: string | string[];
  /** Only active while this bay is shown; bay-scoped bindings win over global ones. */
  bay?: string;
  keywords?: string;
  /** Hidden from the palette (navigation keys, internal bindings). */
  hidden?: boolean;
  /** Fire even when focus is in a text field (only for modifier shortcuts). */
  allowInInput?: boolean;
  enabled?: (ctx: ActionContext) => boolean;
  /** Ask for an argument first (palette argument step). */
  arg?: ActionArg;
  /**
   * The git operation this action plans. When present the palette previews its read-back live
   * and running the action requests a clearance for it; `run` is then optional.
   */
  operation?: (ctx: ActionContext, arg?: string) => Operation | null;
  run?: (ctx: ActionContext, arg?: string) => unknown;
}

const actions = new Map<string, Action>();
const listeners = new Set<() => void>();
let version = 0;
let contextProvider: () => ActionContext = () => ({ repo: null, info: null, settings: null, bay: "history" });
let clearanceRunner: (op: Operation, direct?: boolean) => Promise<unknown> = async () => {};
let argOpener: (actionId: string) => void = () => {};
const usage = new Map<string, number>();

function changed() {
  version++;
  for (const l of listeners) l();
}

/** Registers one or more actions; returns a function that unregisters them. Ids must be unique. */
export function registerAction(a: Action | Action[]): () => void {
  const list = Array.isArray(a) ? a : [a];
  for (const x of list) actions.set(x.id, x);
  changed();
  return () => {
    for (const x of list) if (actions.get(x.id) === x) actions.delete(x.id);
    changed();
  };
}

export function getAction(id: string): Action | undefined {
  return actions.get(id);
}

export function listActions(): Action[] {
  return [...actions.values()];
}

export function subscribeActions(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const actionsVersion = () => version;

export function configureActions(opts: {
  context: () => ActionContext;
  requestClearance: (op: Operation, direct?: boolean) => Promise<unknown>;
  openArgument: (actionId: string) => void;
}) {
  contextProvider = opts.context;
  clearanceRunner = opts.requestClearance;
  argOpener = opts.openArgument;
}

export const getActionContext = () => contextProvider();

export function isEnabled(a: Action, ctx: ActionContext = contextProvider()): boolean {
  if (a.bay && a.bay !== ctx.bay && a.bay !== ctx.panel) return false;
  try {
    return a.enabled ? a.enabled(ctx) : true;
  } catch {
    return false;
  }
}

export function shortcutsOf(a: Action): string[] {
  return a.shortcut ? (Array.isArray(a.shortcut) ? a.shortcut : [a.shortcut]) : [];
}

/** The enabled action bound to `combo`, preferring the active bay's binding over global ones. */
export function findByShortcut(combo: string, ctx: ActionContext = contextProvider()): Action | undefined {
  let global: Action | undefined;
  for (const a of actions.values()) {
    if (!shortcutsOf(a).includes(combo) || !isEnabled(a, ctx)) continue;
    if (a.bay) return a;
    global ??= a;
  }
  return global;
}

export function recordUse(id: string) {
  usage.set(id, Date.now());
}

/** Recency boost for palette ranking: recently used actions float up. */
export function recencyBoost(id: string, now = Date.now()): number {
  const t = usage.get(id);
  if (!t) return 0;
  return Math.max(0, 8 - (now - t) / 60_000);
}

/**
 * Runs an action. With an argument step and no argument, it opens the palette at that step.
 * With an operation, it goes through a clearance: safe operations run at once, destructive ones ask first (`direct` also skips the preview when the user turned it on).
 */
export async function runAction(id: string, arg?: string, opts: { direct?: boolean } = {}): Promise<boolean> {
  const a = actions.get(id);
  const ctx = contextProvider();
  if (!a || !isEnabled(a, ctx)) return false;
  if (a.arg && arg === undefined) {
    argOpener(id);
    return true;
  }
  recordUse(id);
  const op = a.operation?.(ctx, arg);
  if (op) await clearanceRunner(op, opts.direct);
  else await a.run?.(ctx, arg);
  return true;
}
