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
  /** Destructive runs need the isolated Run button focused; Enter elsewhere arms it first. */
  armed: boolean;
  last: Outcome | null;
  set(p: Partial<ClearanceState>): void;
}

export const useClearanceStore = create<ClearanceState>((set) => ({
  phase: "idle",
  clearance: null,
  progress: [],
  outcome: null,
  error: null,
  armed: false,
  last: null,
  set: (p) => set(p),
}));

const S = () => useClearanceStore.getState();
let doneTimer: ReturnType<typeof setTimeout> | undefined;
let previewSeq = 0;
const STOPPED_BAY = "conflict";

function repoPath(): string {
  const r = useApp.getState().repo;
  if (!r) throw { kind: "invalid", message: "Open a repository first." } satisfies IpcError;
  return r;
}

function finish(outcome: Outcome) {
  clearTimeout(doneTimer);
  S().set({ phase: "done", outcome, last: outcome, armed: false });
  doneTimer = setTimeout(() => {
    if (S().phase === "done") S().set({ phase: "idle", clearance: null, outcome: null, progress: [] });
  }, outcome.tone === "danger" ? 9000 : 5000);
}

function fail(err: unknown) {
  clearTimeout(doneTimer);
  S().set({ phase: "error", error: errorMessage(err), armed: false });
}

function shouldSkipReadback(c: Clearance): boolean {
  return !!useApp.getState().settings?.skipReadback && !c.destructive && !c.blocked;
}

/** Plans `op` and shows its read-back in the clearance bar. Runs directly only when allowed. */
export async function requestClearance(op: Operation, opts: { direct?: boolean } = {}): Promise<void> {
  clearTimeout(doneTimer);
  previewSeq++;
  S().set({ phase: "planning", clearance: null, progress: [], outcome: null, error: null, armed: false });
  try {
    const c = await api.plan(repoPath(), op);
    S().set({ phase: "review", clearance: c });
    if ((opts.direct && !c.destructive && !c.blocked) || shouldSkipReadback(c)) await runClearance();
  } catch (e) {
    fail(e);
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

export function confirmPreview(): boolean {
  if (S().phase !== "preview" || !S().clearance) return false;
  S().set({ phase: "review", armed: false });
  return true;
}

export async function runClearance(): Promise<void> {
  const { clearance, phase } = S();
  if (!clearance || phase !== "review" || clearance.blocked) return;
  const repo = repoPath();
  S().set({ phase: "running", progress: [], armed: false });
  const unlisten = await onEvent<unknown>("op-progress", (p) => {
    const line = typeof p === "string" ? p : ((p as { line?: string; message?: string })?.line ?? (p as { message?: string })?.message ?? "");
    if (line) S().set({ progress: [...S().progress.slice(-40), line] });
  });
  try {
    const out: OpOutcome = await api.execute(repo, clearance.id);
    useApp.getState().setInfo(out.repo);
    const kind = clearance.operation.kind;
    refreshRepo(repo, kind === "fetch" || kind === "pull" ? "remote" : "local");
    finish({ message: out.message, tone: out.stopped ? "danger" : "good", journalId: out.journalId, stopped: out.stopped });
    if (out.stopped) useApp.getState().setBay(STOPPED_BAY);
  } catch (e) {
    refreshRepo(repo);
    fail(e);
  } finally {
    unlisten();
  }
}

export function cancelClearance(): boolean {
  const { phase } = S();
  if (phase === "running" || phase === "idle") return false;
  clearTimeout(doneTimer);
  previewSeq++;
  S().set({ phase: "idle", clearance: null, outcome: null, error: null, progress: [], armed: false });
  return true;
}

export function armClearance(armed = true) {
  S().set({ armed });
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
