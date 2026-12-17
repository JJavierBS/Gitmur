import { create } from "zustand";
import { api, onEvent } from "../ipc/api";
import type { Clearance, IpcError, Operation, OpOutcome } from "../ipc/types";
import { useApp } from "./app";
import { errorMessage, refreshRepo } from "./query";

export type ClearancePhase = "idle" | "planning" | "preview" | "review" | "running" | "done" | "error";

export interface Outcome {
  message: string;
  tone: "good" | "danger" | "neutral";
  journalId: string | null;
  stopped: boolean;
}

interface ClearanceState {
  phase: ClearancePhase;
  clearance: Clearance | null;
  progress: string[];
  outcome: Outcome | null;
  error: string | null;
  last: Outcome | null;
  set(p: Partial<ClearanceState>): void;
}

export const useClearanceStore = create<ClearanceState>((set) => ({
  phase: "idle",
  clearance: null,
  progress: [],
  outcome: null,
  error: null,
  last: null,
  set: (p) => set(p),
}));

const S = () => useClearanceStore.getState();
let doneTimer: ReturnType<typeof setTimeout> | undefined;
let previewSeq = 0;
const STOPPED_BAY = "conflict";
const DONE_MS = 4500;
const DONE_DANGER_MS = 9000;

/** Operations that always ask first, whatever the backend flags and whatever the settings say. */
const ALWAYS_CONFIRM = new Set<Operation["kind"]>(["discard", "discardLines", "stashDrop", "deleteRemoteBranch", "abort", "skip", "mergePullRequest"]);

/** True when the operation can lose work or rewrite shared history, so it must be confirmed. */
export function needsConfirmation(c: Pick<Clearance, "operation" | "destructive">): boolean {
  const op = c.operation;
  if (c.destructive || ALWAYS_CONFIRM.has(op.kind)) return true;
  if (op.kind === "reset") return op.mode === "hard";
  if (op.kind === "push") return op.force !== "none";
  if (op.kind === "deleteBranch") return op.force;
  if (op.kind === "interactiveRebase") return op.todo.some((t) => t.action === "drop");
  return false;
}

/**
 * Whether a planned operation runs without a confirmation step: never when it is blocked or needs
 * confirmation; otherwise unless the user turned on "preview safe operations". `direct` overrides
 * that setting for one run (an explicit action such as a recovery button).
 */
export function shouldRunDirectly(c: Clearance, direct = false): boolean {
  if (c.blocked || needsConfirmation(c)) return false;
  return direct || !useApp.getState().settings?.confirmBeforeRun;
}

function repoPath(): string {
  const r = useApp.getState().repo;
  if (!r) throw { kind: "invalid", message: "Open a repository first." } satisfies IpcError;
  return r;
}

function finish(outcome: Outcome) {
  clearTimeout(doneTimer);
  S().set({ phase: "done", outcome, last: outcome });
  doneTimer = setTimeout(
    () => {
      if (S().phase === "done") S().set({ phase: "idle", clearance: null, outcome: null, progress: [] });
    },
    outcome.tone === "danger" ? DONE_DANGER_MS : DONE_MS,
  );
}

function fail(err: unknown) {
  clearTimeout(doneTimer);
  S().set({ phase: "error", error: errorMessage(err) });
}

async function execute(c: Clearance): Promise<boolean> {
  const repo = repoPath();
  clearTimeout(doneTimer);
  S().set({ phase: "running", clearance: c, progress: [], outcome: null, error: null });
  const unlisten = await onEvent<unknown>("op-progress", (p) => {
    const line = typeof p === "string" ? p : ((p as { line?: string; message?: string })?.line ?? (p as { message?: string })?.message ?? "");
    if (line) S().set({ progress: [...S().progress.slice(-40), line] });
  });
  try {
    const out: OpOutcome = await api.execute(repo, c.id);
    useApp.getState().setInfo(out.repo);
    const kind = c.operation.kind;
    refreshRepo(repo, kind === "fetch" || kind === "pull" ? "remote" : "local");
    finish({ message: out.message, tone: out.stopped ? "danger" : "good", journalId: kind === "undo" ? null : out.journalId, stopped: out.stopped });
    if (out.stopped) useApp.getState().setBay(STOPPED_BAY);
    return true;
  } catch (e) {
    refreshRepo(repo);
    fail(e);
    return false;
  } finally {
    unlisten();
  }
}

/**
 * Plans `op`. Safe operations run at once; destructive or blocked ones (and every operation when
 * "preview safe operations" is on) wait in the confirmation dialog. Resolves true when the
 * operation ran, false when it was held for confirmation, blocked, cancelled or failed.
 */
export async function requestClearance(op: Operation, opts: { direct?: boolean } = {}): Promise<boolean> {
  if (S().phase === "running") return false;
  clearTimeout(doneTimer);
  const seq = ++previewSeq;
  S().set({ phase: "planning", clearance: null, progress: [], outcome: null, error: null });
  try {
    const c = await api.plan(repoPath(), op);
    if (seq !== previewSeq) return false;
    if (shouldRunDirectly(c, opts.direct)) return await execute(c);
    S().set({ phase: "review", clearance: c });
    return false;
  } catch (e) {
    if (seq === previewSeq) fail(e);
    return false;
  }
}

/** Shows a live read-back without arming it (palette highlight). `null` clears the preview. */
export async function previewClearance(op: Operation | null): Promise<void> {
  const seq = ++previewSeq;
  const phase = S().phase;
  if (phase === "running" || phase === "review") return;
  if (!op) {
    if (phase === "preview" || phase === "planning") S().set({ phase: "idle", clearance: null });
    return;
  }
  try {
    const c = await api.plan(repoPath(), op);
    if (seq !== previewSeq || ["running", "review"].includes(S().phase)) return;
    S().set({ phase: "preview", clearance: c, outcome: null, error: null });
  } catch (e) {
    if (seq === previewSeq) S().set({ phase: "preview", clearance: null, error: errorMessage(e) });
  }
}

/** Turns the palette's live preview into the confirmation dialog without planning again. */
export function confirmPreview(): boolean {
  if (S().phase !== "preview" || !S().clearance) return false;
  S().set({ phase: "review" });
  return true;
}

/** Runs the operation shown in the confirmation dialog. */
export async function runClearance(): Promise<boolean> {
  const { clearance, phase } = S();
  if (!clearance || phase !== "review" || clearance.blocked) return false;
  return execute(clearance);
}

export function cancelClearance(): boolean {
  const { phase } = S();
  if (phase === "running" || phase === "idle") return false;
  clearTimeout(doneTimer);
  previewSeq++;
  S().set({ phase: "idle", clearance: null, outcome: null, error: null, progress: [] });
  return true;
}

/** The label of the button that runs a confirmed operation, in plain git words. */
export function confirmLabel(op: Operation): string {
  switch (op.kind) {
    case "discard":
    case "discardLines":
      return "Discard changes";
    case "reset":
      return op.mode === "hard" ? "Reset hard" : "Reset";
    case "push":
      return op.force === "none" ? "Push" : "Force push";
    case "stashDrop":
      return "Drop stash";
    case "deleteBranch":
      return op.force ? "Force delete" : "Delete branch";
    case "deleteRemoteBranch":
      return "Delete remote branch";
    case "deleteTag":
      return "Delete tag";
    case "mergePullRequest":
      return "Merge PR";
    case "abort":
      return "Abort";
    case "skip":
      return "Skip commit";
    case "undo":
      return "Undo";
    case "rebase":
    case "interactiveRebase":
      return "Start rebase";
    case "removeRemote":
      return "Remove remote";
    default:
      return "Confirm";
  }
}

export type RecoveryKind = "pullMerge" | "pullRebase" | "forcePush" | "stashContinue" | "forceDelete" | "pushUpstream";

const NEEDS_CLEAN_TREE = new Set<Operation["kind"]>(["pull", "checkout", "createBranch", "merge", "rebase", "interactiveRebase", "cherryPick", "revert", "stashApply"]);

/** One-click ways out of a blocked operation, chosen from the operation and the reason it was blocked. */
export function recoveryKinds(c: { operation: Operation; blocked: string | null }): RecoveryKind[] {
  const reason = c.blocked;
  const op = c.operation;
  if (!reason) return [];
  if (op.kind === "push" && op.force === "none" && /pull first|behind/i.test(reason)) {
    return /force-push/i.test(reason) ? ["pullMerge", "pullRebase", "forcePush"] : ["pullMerge", "pullRebase"];
  }
  if (NEEDS_CLEAN_TREE.has(op.kind) && /stash/i.test(reason)) return ["stashContinue"];
  if (op.kind === "deleteBranch" && !op.force && /force[- ]delete/i.test(reason)) return ["forceDelete"];
  if (op.kind === "pull" && /no upstream/i.test(reason)) return ["pushUpstream"];
  return [];
}

export const RECOVERY_LABEL: Record<RecoveryKind, string> = {
  pullMerge: "Pull (merge)",
  pullRebase: "Pull (rebase)",
  forcePush: "Force push (with lease)",
  stashContinue: "Stash & continue",
  forceDelete: "Force delete",
  pushUpstream: "Push & set upstream",
};

/** Stashes the uncommitted changes (untracked files included), then runs `op` again. */
export async function stashAndRetry(op: Operation): Promise<boolean> {
  const stashed = await requestClearance({ kind: "stashPush", message: null, includeUntracked: true }, { direct: true });
  if (!stashed) return false;
  // The new stash takes index 0, so an operation naming a stash entry now points one further down.
  const retry: Operation = op.kind === "stashApply" ? { ...op, index: op.index + 1 } : op;
  return requestClearance(retry);
}

export async function runRecovery(kind: RecoveryKind, op: Operation): Promise<boolean> {
  const info = useApp.getState().info;
  switch (kind) {
    case "pullMerge":
      return requestClearance({ kind: "pull", rebase: false }, { direct: true });
    case "pullRebase":
      return requestClearance({ kind: "pull", rebase: true }, { direct: true });
    case "forcePush":
      return op.kind === "push" ? requestClearance({ ...op, force: "withLease" }) : false;
    case "stashContinue":
      return stashAndRetry(op);
    case "forceDelete":
      return op.kind === "deleteBranch" ? requestClearance({ ...op, force: true }) : false;
    case "pushUpstream": {
      const branch = info?.head.branch;
      if (!branch) return false;
      return requestClearance({ kind: "push", remote: info.remotes[0]?.name ?? "origin", branch, force: "none", setUpstream: true }, { direct: true });
    }
  }
}

/** Runs a direct (non-clearance) write such as commit or stage, reporting the result in the bar. */
export async function runDirect(label: string, fn: () => Promise<OpOutcome | void>, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const repo = useApp.getState().repo;
  try {
    const out = await fn();
    if (repo) refreshRepo(repo);
    if (out) {
      useApp.getState().setInfo(out.repo);
      finish({ message: out.message, tone: "good", journalId: out.journalId, stopped: out.stopped });
    } else if (!opts.quiet) finish({ message: label, tone: "good", journalId: null, stopped: false });
    return true;
  } catch (e) {
    if (repo) refreshRepo(repo);
    finish({ message: `${label} failed: ${errorMessage(e)}`, tone: "danger", journalId: null, stopped: false });
    return false;
  }
}

/** Hook-style accessor kept for components: `const { request } = useClearance()`. */
export function useClearance() {
  const phase = useClearanceStore((s) => s.phase);
  return { phase, request: requestClearance, preview: previewClearance, run: runClearance, cancel: cancelClearance };
}
