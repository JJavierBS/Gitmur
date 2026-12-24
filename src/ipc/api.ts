// Typed IPC surface. Every function maps 1:1 to a Tauri command in src-tauri/src/commands.rs.
// In a plain browser (no Tauri), calls go to the in-memory demo backend in ./mock.

import type * as T from "./types";

type Args = Record<string, unknown>;
type Backend = (cmd: string, args: Args) => Promise<unknown>;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

/** Set by the Tauri CLI, so installers leave the demo backend out of the bundle. */
const BUNDLED = !!import.meta.env.TAURI_ENV_PLATFORM;

export const isTauri = BUNDLED || (typeof window !== "undefined" && !!window.__TAURI_INTERNALS__);

let backend: Backend | null = null;

async function getBackend(): Promise<Backend> {
  if (backend) return backend;
  if (BUNDLED || isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    backend = (cmd, args) => invoke(cmd, args);
  } else {
    const { mockInvoke } = await import("./mock");
    backend = mockInvoke;
  }
  return backend;
}

function call<R>(cmd: string, args: Args = {}): Promise<R> {
  return getBackend().then((b) => b(cmd, args) as Promise<R>);
}

export const api = {
  // repository
  openRepo: (path: string) => call<T.RepoInfo>("open_repo", { path }),
  initRepo: (path: string) => call<T.RepoInfo>("init_repo", { path }),
  cloneRepo: (url: string, dest: string) => call<T.RepoInfo>("clone_repo", { url, dest }),
  closeRepo: (repo: string) => call<void>("close_repo", { repo }),
  repoInfo: (repo: string) => call<T.RepoInfo>("repo_info", { repo }),
  listRefs: (repo: string) => call<T.RefInfo[]>("list_refs", { repo }),
  graphChunk: (repo: string, scope: T.GraphScope, start: number, count: number) =>
    call<T.GraphChunk>("graph_chunk", { repo, scope, start, count }),
  graphLines: (repo: string, scope: T.GraphScope, start: number, count: number) =>
    call<T.LineChunk>("graph_lines", { repo, scope, start, count }),
  searchCommits: (repo: string, scope: T.GraphScope, query: string, limit: number) =>
    call<{ row: number; oid: T.Oid }[]>("search_commits", { repo, scope, query, limit }),
  rowOfCommit: (repo: string, scope: T.GraphScope, oid: T.Oid) => call<number | null>("row_of_commit", { repo, scope, oid }),
  commitDetail: (repo: string, oid: T.Oid) => call<T.CommitDetail>("commit_detail", { repo, oid }),
  commitFileDiff: (repo: string, oid: T.Oid, path: string) => call<T.FileDiff>("commit_file_diff", { repo, oid, path }),

  // working tree
  workingStatus: (repo: string) => call<T.WorkingStatus>("working_status", { repo }),
  workingDiff: (repo: string, path: string, source: T.DiffSource) =>
    call<T.FileDiff>("working_diff", { repo, path, source }),
  openFile: (repo: string, path: string, source: T.DiffSource) => call<T.EditableFile>("open_file", { repo, path, source }),
  saveFile: (repo: string, path: string, text: string, version: string, source: T.DiffSource) =>
    call<T.EditableFile>("save_file", { repo, path, text, version, source }),
  stage: (repo: string, paths: string[]) => call<void>("stage", { repo, paths }),
  unstage: (repo: string, paths: string[]) => call<void>("unstage", { repo, paths }),
  stageLines: (repo: string, selection: T.LineSelection) => call<void>("stage_lines", { repo, selection }),
  unstageLines: (repo: string, selection: T.LineSelection) => call<void>("unstage_lines", { repo, selection }),
  commit: (repo: string, message: string, amend: boolean) => call<T.OpOutcome>("commit", { repo, message, amend }),
  lastCommitMessage: (repo: string) => call<string>("last_commit_message", { repo }),

  // stash
  listStashes: (repo: string) => call<T.StashEntry[]>("list_stashes", { repo }),
  stashFileDiff: (repo: string, index: number, path: string) => call<T.FileDiff>("stash_file_diff", { repo, index, path }),

  // conflicts and rebase
  conflictFile: (repo: string, path: string) => call<T.ConflictFile>("conflict_file", { repo, path }),
  pickConflict: (repo: string, path: string, hunk: number, pick: T.ConflictPick) =>
    call<T.ConflictFile>("pick_conflict", { repo, path, hunk, pick }),
  resolveConflict: (repo: string, path: string, content: string) => call<void>("resolve_conflict", { repo, path, content }),
  rebaseTodo: (repo: string, onto: string) => call<T.TodoItem[]>("rebase_todo", { repo, onto }),

  // clearances
  plan: (repo: string, operation: T.Operation) => call<T.Clearance>("plan", { repo, operation }),
  execute: (repo: string, clearanceId: string) => call<T.OpOutcome>("execute", { repo, clearanceId }),
  journal: (repo: string) => call<T.JournalEntry[]>("journal", { repo }),

  // forges
  accounts: () => call<T.Account[]>("accounts"),
  setToken: (kind: T.ForgeKind, username: string, token: string) => call<T.Account>("set_token", { kind, username, token }),
  removeAccount: (kind: T.ForgeKind) => call<void>("remove_account", { kind }),
  importGhCli: () => call<T.Account | null>("import_gh_cli"),
  listPrs: (repo: string, filter: T.PrFilter) => call<T.Cached<T.PullRequest[]>>("list_prs", { repo, filter }),
  prDetail: (repo: string, forge: T.ForgeKind, number: number) => call<T.PrDetail>("pr_detail", { repo, forge, number }),
  prDiff: (repo: string, forge: T.ForgeKind, number: number) => call<T.FileDiff[]>("pr_diff", { repo, forge, number }),
  markPrSeen: (repo: string, forge: T.ForgeKind, number: number) => call<void>("mark_pr_seen", { repo, forge, number }),
  submitReview: (repo: string, forge: T.ForgeKind, number: number, event: T.ReviewEvent, body: string) =>
    call<void>("submit_review", { repo, forge, number, event, body }),
  prComment: (
    repo: string,
    forge: T.ForgeKind,
    number: number,
    body: string,
    path: string | null,
    line: number | null,
    threadId: string | null,
  ) => call<T.Comment>("pr_comment", { repo, forge, number, body, path, line, threadId }),
  listIssues: (repo: string, filter: T.IssueFilter) => call<T.Cached<T.Issue[]>>("list_issues", { repo, filter }),
  issueBoard: (repo: string) => call<T.Cached<T.IssueBoard[]>>("issue_board", { repo }),
  moveIssue: (repo: string, forge: T.ForgeKind, to: T.BoardMove) => call<void>("move_issue", { repo, forge, to }),
  issueDetail: (repo: string, forge: T.ForgeKind, number: number) => call<T.IssueDetail>("issue_detail", { repo, forge, number }),
  issueComment: (repo: string, forge: T.ForgeKind, number: number, body: string) =>
    call<T.Comment>("issue_comment", { repo, forge, number, body }),
  setIssueState: (repo: string, forge: T.ForgeKind, number: number, state: T.IssueState) =>
    call<void>("set_issue_state", { repo, forge, number, state }),

  // changing the app itself
  customization: () => call<T.Customization>("customization"),
  setGitmurSource: (path: string) => call<T.Customization>("set_gitmur_source", { path }),
  startGitmurChange: (request: string, command: string) => call<T.Customization>("start_gitmur_change", { request, command }),
  fixGitmurChange: (command: string) => call<T.Customization>("fix_gitmur_change", { command }),
  buildGitmurChange: () => call<T.Customization>("build_gitmur_change"),
  discardGitmurChange: () => call<T.Customization>("discard_gitmur_change"),
  useGitmurVersion: (id: string | null, repo: string | null) => call<void>("use_gitmur_version", { id, repo }),

  // app
  appReady: () => call<void>("app_ready"),
  terminalWrite: (id: number, data: string) => call<void>("terminal_write", { id, data }),
  terminalResize: (id: number, cols: number, rows: number) => call<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: number) => call<void>("terminal_close", { id }),
  launchRepo: () => call<string | null>("launch_repo"),
  recentRepos: () => call<T.RecentRepo[]>("recent_repos"),
  getSettings: () => call<T.Settings>("get_settings"),
  saveSettings: (settings: T.Settings) => call<void>("save_settings", { settings }),
  pickDirectory: () => call<string | null>("pick_directory"),
  openExternal: (url: string) => call<void>("open_external", { url }),
};

export type Api = typeof api;

export type EventName = "repo-changed" | "op-progress" | "menu";

/**
 * Subscribes to backend events. Payloads: `repo-changed` RepoChanged, `op-progress` { line },
 * `menu` an action id string (`file.open`, `file.clone`, `file.recent:<path>`, `app.settings`,
 * `view.bay.1`..`view.bay.6` in rail order, `help.shortcuts`). Returns an unsubscribe function.
 */
export async function onEvent<P>(name: EventName, handler: (payload: P) => void): Promise<() => void> {
  if (BUNDLED || isTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<P>(name, (e) => handler(e.payload));
  }
  const { mockListen } = await import("./mock");
  return mockListen(name, handler as (p: unknown) => void);
}

/** What a terminal prints, then the exit status of its program. */
export type TerminalOutput = Uint8Array | { ended: number };

/** Opens the agent from Settings on a terminal and streams what it prints. Returns its id. */
export async function openAgentTerminal(repo: string, prompt: string, cols: number, rows: number, onOutput: (o: TerminalOutput) => void): Promise<number> {
  if (BUNDLED || isTauri) {
    const { Channel, invoke } = await import("@tauri-apps/api/core");
    const channel = new Channel<ArrayBuffer | { ended: number }>();
    channel.onmessage = (m) => onOutput(m instanceof ArrayBuffer ? new Uint8Array(m) : m);
    return invoke<number>("ask_agent", { repo, prompt, cols, rows, onOutput: channel });
  }
  const { mockAgentTerminal } = await import("./mock");
  return mockAgentTerminal(prompt, onOutput);
}
