// In-memory demo backend used when the UI runs in a plain browser (no Tauri). Everything here is
// synthetic demo data; the UI labels it as such.
import type * as T from "./types";
import * as forge from "./mockForge";
import { DemoError, DemoRepo } from "./demo/repo";

type Handler = (payload: unknown) => void;
const listeners = new Map<string, Set<Handler>>();

function emit(event: string, payload: unknown) {
  for (const h of listeners.get(event) ?? []) setTimeout(() => h(payload), 0);
}

export function mockListen(name: string, handler: Handler): () => void {
  const set = listeners.get(name) ?? listeners.set(name, new Set()).get(name)!;
  set.add(handler);
  return () => set.delete(handler);
}

export const DEMO_HOME = "/home/demo/code";
const KNOWN: Record<string, "main" | "small"> = {
  [`${DEMO_HOME}/tauri-git-client`]: "main",
  [`${DEMO_HOME}/gitmur-docs`]: "small",
  [`${DEMO_HOME}/keyring-rs`]: "small",
};

const repos = new Map<string, DemoRepo>();
const now = () => Math.floor(Date.now() / 1000);
let recents: T.RecentRepo[] = [
  { path: `${DEMO_HOME}/tauri-git-client`, name: "tauri-git-client", openedAt: now() - 600 },
  { path: `${DEMO_HOME}/gitmur-docs`, name: "gitmur-docs", openedAt: now() - 2 * 86400 },
  { path: `${DEMO_HOME}/keyring-rs`, name: "keyring-rs", openedAt: now() - 9 * 86400 },
];
const DEFAULT_SETTINGS: T.Settings = { confirmBeforeRun: false, journalRetentionDays: 30, fetchIntervalMinutes: 10, diffContextLines: 3, agentCommand: "claude --continue --fork-session {prompt}" };

function loadSettings(): T.Settings {
  try {
    const raw = localStorage.getItem("gitmur.demo.settings");
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<T.Settings>) };
  } catch {
    /* storage unavailable: defaults */
  }
  return { ...DEFAULT_SETTINGS };
}
let settings = loadSettings();

function normalize(path: string): string {
  const p = path.trim().replace(/\/+$/, "");
  return p.startsWith("~/") ? `/home/demo/${p.slice(2)}` : p;
}

function touchRecent(r: DemoRepo) {
  recents = [{ path: r.path, name: r.name, openedAt: now() }, ...recents.filter((x) => x.path !== r.path)].slice(0, 12);
}

function openDemo(path: string): DemoRepo {
  const p = normalize(path);
  const existing = repos.get(p);
  if (existing) return existing;
  const kind = KNOWN[p];
  if (!kind) throw new DemoError("notARepo", `${p} is not a git repository (demo: try ${DEMO_HOME}/tauri-git-client).`);
  const r = new DemoRepo(p, kind, emit);
  repos.set(p, r);
  return r;
}

function repoOf(args: Record<string, unknown>): DemoRepo {
  const path = String(args.repo ?? "");
  const r = repos.get(normalize(path));
  if (!r) throw new DemoError("notARepo", `${path} is not open.`);
  return r;
}

/** What forge demo code may use from the repository side. */
export interface MockHost {
  repo(path: string): { info(): T.RepoInfo; listRefs(): T.RefInfo[] } | null;
  emit(event: "repo-changed" | "op-progress", payload: unknown): void;
}
const host: MockHost = { repo: (p) => repos.get(normalize(p)) ?? null, emit };

const FORGE_COMMANDS = new Set([
  "accounts", "set_token", "remove_account", "import_gh_cli", "list_prs", "pr_detail", "pr_diff", "mark_pr_seen",
  "submit_review", "pr_comment", "list_issues", "issue_board", "move_issue", "issue_detail", "issue_comment", "set_issue_state",
]);

let customChange: T.GitmurChange | null = null;
const custom = (): T.Customization => ({ source: `${DEMO_HOME}/Gitmur`, change: customChange, versions: [{ id: "1", title: "Thinner graph lines", time: now() - 2 * 86400 }], running: "1" });

const terminals = new Map<number, (typed: string) => void>();

/** A stand-in that echoes what you type: the browser cannot run an agent. */
export function mockAgentTerminal(prompt: string, onOutput: (o: Uint8Array | { ended: number }) => void): number {
  const id = terminals.size + 1;
  const print = (text: string) => onOutput(new TextEncoder().encode(text));
  terminals.set(id, (typed) => print(typed.replace(/\r/g, "\r\n\x1b[35m>\x1b[0m ")));
  setTimeout(() => print(`\x1b[2mDemo data: the desktop app runs your real agent here.\x1b[0m\r\n\r\n\x1b[35m>\x1b[0m ${prompt.split("\n")[0]}\r\n\r\n\x1b[32m●\x1b[0m The fixed overscan of \x1b[33m200\x1b[0m rows drew far more than a short window\r\n  needs, so it now follows the height of the list.\r\n\r\n\x1b[35m>\x1b[0m `), 250);
  return id;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function dispatch(cmd: string, a: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case "open_repo": {
      const r = openDemo(String(a.path));
      touchRecent(r);
      return r.info();
    }
    case "init_repo": {
      const p = normalize(String(a.path));
      if (repos.has(p) || KNOWN[p]) throw new DemoError("invalid", `${p} is already a repository.`);
      const r = new DemoRepo(p, "empty", emit);
      repos.set(p, r);
      touchRecent(r);
      return r.info();
    }
    case "clone_repo": {
      const url = String(a.url);
      const name = url.replace(/\.git$/, "").split(/[/:]/).filter(Boolean).pop();
      if (!name || !/^(https?:\/\/|git@|ssh:\/\/)/.test(url)) throw new DemoError("invalid", "That does not look like a git URL (https://… or git@host:owner/repo.git).");
      const dest = normalize(String(a.dest || `${DEMO_HOME}/${name}`));
      for (const line of ["Cloning into '" + name + "'...", "Receiving objects: 100% (812/812)", "Resolving deltas: 100% (301/301)"]) {
        emit("op-progress", { line });
        await delay(300);
      }
      const r = new DemoRepo(dest, "small", emit);
      repos.set(dest, r);
      touchRecent(r);
      return r.info();
    }
    case "close_repo":
      return undefined;
    case "repo_info":
      return repoOf(a).info();
    case "list_refs":
      return repoOf(a).listRefs();
    case "graph_chunk":
      return repoOf(a).graphChunk(a.scope as T.GraphScope, Number(a.start), Number(a.count));
    case "graph_lines":
      return repoOf(a).graphLines(a.scope as T.GraphScope, Number(a.start), Number(a.count));
    case "search_commits":
      return repoOf(a).searchCommits(a.scope as T.GraphScope, String(a.query), Number(a.limit));
    case "row_of_commit":
      return repoOf(a).rowOf(a.scope as T.GraphScope, String(a.oid));
    case "commit_detail":
      return repoOf(a).commitDetail(String(a.oid));
    case "commit_file_diff":
      return repoOf(a).commitFileDiff(String(a.oid), String(a.path));
    case "working_status":
      return repoOf(a).workingStatus();
    case "working_diff":
      return repoOf(a).workingDiff(String(a.path), a.source as T.DiffSource);
    case "terminal_write":
      return terminals.get(Number(a.id))?.(String(a.data));
    case "terminal_resize":
      return undefined;
    case "terminal_close":
      return void terminals.delete(Number(a.id));
    case "app_ready":
      return undefined;
    case "customization":
      return custom();
    case "set_gitmur_source":
      return custom();
    case "start_gitmur_change":
      customChange = { title: String(a.request).split("\n")[0]!.slice(0, 72), path: `${DEMO_HOME}/tauri-git-client`, phase: "editing", step: "", log: "", version: null };
      return custom();
    case "fix_gitmur_change":
      if (customChange) customChange = { ...customChange, phase: "editing", log: "" };
      return custom();
    case "build_gitmur_change":
      if (customChange) {
        const building = { ...customChange, phase: "building" as const, step: "Checking the interface", log: "== Installing packages\nDone in 1.2s\n\n== Checking the interface\n Tests  90 passed (90)\n" };
        customChange = building;
        setTimeout(() => customChange === building && (customChange = { ...building, phase: "ready", log: "", version: "demo" }), 5000);
      }
      return custom();
    case "discard_gitmur_change":
      customChange = null;
      return custom();
    case "use_gitmur_version":
      throw { kind: "invalid", message: "the browser demo cannot restart" };
    case "open_file":
      return repoOf(a).openFile(String(a.path), a.source as T.DiffSource);
    case "save_file":
      return repoOf(a).saveFile(String(a.path), String(a.text), String(a.version), a.source as T.DiffSource);
    case "stage":
      return repoOf(a).stage(a.paths as string[]);
    case "unstage":
      return repoOf(a).unstage(a.paths as string[]);
    case "stage_lines":
      return repoOf(a).stageLines(a.selection as T.LineSelection);
    case "unstage_lines":
      return repoOf(a).unstageLines(a.selection as T.LineSelection);
    case "commit":
      return repoOf(a).commit(String(a.message), !!a.amend);
    case "last_commit_message":
      return repoOf(a).lastCommitMessage();
    case "list_stashes":
      return repoOf(a).listStashes();
    case "stash_file_diff":
      return repoOf(a).stashFileDiff(Number(a.index), String(a.path));
    case "conflict_file":
      return repoOf(a).conflictFile(String(a.path));
    case "pick_conflict":
      return repoOf(a).pickConflict(String(a.path), Number(a.hunk), a.pick as T.ConflictPick);
    case "resolve_conflict":
      return repoOf(a).resolveConflict(String(a.path), String(a.content));
    case "rebase_todo":
      return repoOf(a).rebaseTodo(String(a.onto));
    case "plan": {
      const op = a.operation as T.Operation;
      if (op.kind === "mergePullRequest") return forge.mockForgeInvoke("plan", a, host);
      return repoOf(a).plan(op);
    }
    case "execute": {
      const r = repoOf(a);
      try {
        return await r.execute(String(a.clearanceId));
      } catch (e) {
        if (e instanceof DemoError && e.ipc.kind === "staleClearance" && String(a.clearanceId).startsWith("forge-")) return forge.mockForgeInvoke("execute", a, host);
        throw e;
      }
    }
    case "journal":
      return repoOf(a).listJournal();
    case "launch_repo":
      return null;
    case "recent_repos":
      return recents;
    case "get_settings":
      return settings;
    case "save_settings": {
      settings = { ...(a.settings as T.Settings) };
      try {
        localStorage.setItem("gitmur.demo.settings", JSON.stringify(settings));
      } catch {
        /* not persisted */
      }
      return undefined;
    }
    case "pick_directory":
      return `${DEMO_HOME}/tauri-git-client`;
    case "open_external":
      window.open(String(a.url), "_blank", "noopener");
      return undefined;
  }
  if (FORGE_COMMANDS.has(cmd)) return forge.mockForgeInvoke(cmd, a, host);
  throw new DemoError("invalid", `Unknown command ${cmd}`);
}

export async function mockInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  await delay(cmd === "graph_chunk" ? 25 : 8);
  try {
    // Results are cloned so the UI can never mutate demo state by reference, as with real IPC.
    const out = await dispatch(cmd, args ?? {});
    return out === undefined ? undefined : structuredClone(out);
  } catch (e) {
    if (e instanceof DemoError) throw e.ipc;
    if (e && typeof e === "object" && "kind" in e && "message" in e) throw e;
    throw { kind: "io", message: e instanceof Error ? e.message : String(e) } satisfies T.IpcError;
  }
}
