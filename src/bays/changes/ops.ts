import { api } from "../../ipc/api";
import type { LineSelection } from "../../ipc/types";
import { useApp } from "../../state/app";
import { requestClearance, runDirect } from "../../state/clearance";
import { queryClient } from "../../state/query";
import { keys } from "../../hooks/data";
import { useChanges } from "./store";

const repo = () => useApp.getState().repo!;
const st = () => useChanges.getState();

function selection(): LineSelection | null {
  const s = st();
  if (!s.path) return null;
  if (s.pick && s.pick.lines.length) return { path: s.path, source: s.source, hunk: s.pick.hunk, lines: s.pick.lines };
  if (s.hunkCount === 0) return null;
  return { path: s.path, source: s.source, hunk: Math.min(s.activeHunk, s.hunkCount - 1), lines: [] };
}

export const pickedCount = () => st().pick?.lines.length ?? 0;

/** S: stage selected lines, the active hunk (diff focused) or the whole file (list focused). */
export async function stageSelection() {
  const s = st();
  if (!s.path || s.source !== "unstaged") return;
  if (s.focus === "diff" || s.pick?.lines.length) {
    const sel = selection();
    if (sel) await runDirect(sel.lines.length ? `Staged ${sel.lines.length} lines` : "Staged hunk", () => api.stageLines(repo(), sel), { quiet: true });
  } else await runDirect(`Staged ${s.path}`, () => api.stage(repo(), [s.path!]), { quiet: true });
  st().set({ pick: null });
}

export async function unstageSelection() {
  const s = st();
  if (!s.path || s.source !== "staged") return;
  if (s.focus === "diff" || s.pick?.lines.length) {
    const sel = selection();
    if (sel) await runDirect("Unstaged lines", () => api.unstageLines(repo(), sel), { quiet: true });
  } else await runDirect(`Unstaged ${s.path}`, () => api.unstage(repo(), [s.path!]), { quiet: true });
  st().set({ pick: null });
}

export async function stageHunk(hunk: number) {
  const s = st();
  if (!s.path) return;
  const sel: LineSelection = { path: s.path, source: s.source, hunk, lines: s.pick?.hunk === hunk ? s.pick.lines : [] };
  await runDirect("Staged", () => (s.source === "unstaged" ? api.stageLines(repo(), sel) : api.unstageLines(repo(), sel)), { quiet: true });
  st().set({ pick: null });
}

export async function discardHunk(hunk: number) {
  const s = st();
  if (!s.path || s.source !== "unstaged") return;
  await requestClearance({ kind: "discardLines", selection: { path: s.path, source: "unstaged", hunk, lines: s.pick?.hunk === hunk ? s.pick.lines : [] } });
}

/** X: discard selected lines / active hunk / whole file, always through a clearance. */
export async function discardSelection() {
  const s = st();
  if (!s.path || s.source !== "unstaged") return;
  if (s.focus === "diff" || s.pick?.lines.length) {
    const sel = selection();
    if (sel) await requestClearance({ kind: "discardLines", selection: sel });
  } else await requestClearance({ kind: "discard", paths: [s.path] });
}

export async function stageAll() {
  const status = await queryClient.fetchQuery({ queryKey: keys.status(repo()), queryFn: () => api.workingStatus(repo()) });
  const paths = status.unstaged.map((f) => f.path);
  if (paths.length) await runDirect(`Staged ${paths.length} files`, () => api.stage(repo(), paths), { quiet: true });
}

export async function unstageAll() {
  const status = await queryClient.fetchQuery({ queryKey: keys.status(repo()), queryFn: () => api.workingStatus(repo()) });
  const paths = status.staged.map((f) => f.path);
  if (paths.length) await runDirect(`Unstaged ${paths.length} files`, () => api.unstage(repo(), paths), { quiet: true });
}

export async function commit() {
  const s = st();
  const message = s.body.trim() ? `${s.summary.trim()}\n\n${s.body.trim()}` : s.summary.trim();
  if (!message) {
    document.getElementById("commit-summary")?.focus();
    return;
  }
  const ok = await runDirect(s.amend ? "Amend" : "Commit", () => api.commit(repo(), message, s.amend));
  if (ok) st().set({ summary: "", body: "", amend: false, draft: null });
}

export async function toggleAmend() {
  const s = st();
  if (s.amend) {
    st().set({ amend: false, summary: s.draft?.summary ?? "", body: s.draft?.body ?? "", draft: null });
    return;
  }
  const last = await api.lastCommitMessage(repo());
  const [summary, ...rest] = last.split("\n");
  st().set({ amend: true, draft: { summary: s.summary, body: s.body }, summary: summary ?? "", body: rest.join("\n").trim() });
}
