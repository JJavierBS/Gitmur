import { useAgentPanel } from "../state/agentPanel";
import { applyZoom, nextZoom, useZoom } from "../lib/zoom";
import { api } from "../ipc/api";
import type { RefInfo } from "../ipc/types";
import { RAIL_SLOTS } from "../bays/registry";
import { promptText, useApp } from "../state/app";
import { queryClient, refreshRepo } from "../state/query";
import { toast } from "../state/toast";
import { requestClearance } from "../state/clearance";
import { keys } from "../hooks/data";
import { age } from "../lib/time";
import { currentNav } from "./nav";
import { registerAction, runAction, type ActionContext, type PickItem } from "./registry";
import { registerPaletteSource } from "./sources";

const hasRepo = (c: ActionContext) => !!c.repo && !!c.info;
const onBranch = (c: ActionContext) => hasRepo(c) && !!c.info?.head.branch;
const sequencing = (c: ActionContext) => !!c.info && c.info.state.kind !== "clean";

async function refs(c: ActionContext): Promise<RefInfo[]> {
  return queryClient.fetchQuery({ queryKey: keys.refs(c.repo!), queryFn: () => api.listRefs(c.repo!), staleTime: 2000 });
}

export async function branchItems(c: ActionContext, opts: { remote?: boolean; excludeHead?: boolean } = {}): Promise<PickItem[]> {
  const list = await refs(c);
  return list
    .filter((r) => r.kind === "local" || (opts.remote !== false && r.kind === "remote"))
    .filter((r) => !(opts.excludeHead && r.isHead))
    .sort((a, b) => (a.kind === b.kind ? (b.lastCommitTime ?? 0) - (a.lastCommitTime ?? 0) : a.kind === "local" ? -1 : 1))
    .map((r) => ({ id: r.name, label: r.short, mono: true, value: r.short, detail: `${r.lastCommitTime ? age(r.lastCommitTime) : ""}` }));
}

async function latestUndoable(repo: string) {
  const j = await api.journal(repo);
  return j.find((e) => e.undoable && !e.undone) ?? null;
}

export function registerBuiltinActions(): () => void {
  const offs: (() => void)[] = [];
  offs.push(
    registerAction([
      { id: "app.palette", title: "Command palette", group: "View", shortcut: "mod+k", allowInInput: true, hidden: true, run: () => useApp.getState().openPalette() },
      ...RAIL_SLOTS.map((s) => ({
        id: `bay.${s.id}`,
        title: `Go to ${s.title}`,
        group: "Navigate",
        shortcut: s.key,
        enabled: hasRepo,
        run: () => useApp.getState().setBay(s.id),
      })),
      { id: "nav.down", title: "Next item", group: "Navigate", shortcut: ["j", "arrowdown"], hidden: true, run: (c) => currentNav(c.bay)?.move(1) },
      { id: "nav.up", title: "Previous item", group: "Navigate", shortcut: ["k", "arrowup"], hidden: true, run: (c) => currentNav(c.bay)?.move(-1) },
      { id: "nav.top", title: "First item", group: "Navigate", shortcut: "g", hidden: true, run: (c) => currentNav(c.bay)?.edge("top") },
      { id: "nav.bottom", title: "Last item", group: "Navigate", shortcut: "shift+g", hidden: true, run: (c) => currentNav(c.bay)?.edge("bottom") },
      { id: "nav.open", title: "Open", group: "Navigate", shortcut: "enter", hidden: true, run: (c) => currentNav(c.bay)?.open?.() },
      { id: "nav.toggle", title: "Select", group: "Navigate", shortcut: "space", hidden: true, run: (c) => currentNav(c.bay)?.toggle?.() },
      { id: "help.shortcuts", title: "Keyboard shortcuts", group: "View", shortcut: "?", run: () => useApp.getState().setShortcuts(true) },
      { id: "view.zoomIn", title: "Larger interface", group: "View", shortcut: ["mod+=", "mod++"], allowInInput: true, run: () => applyZoom(nextZoom(useZoom.getState().factor, 1)) },
      { id: "view.zoomOut", title: "Smaller interface", group: "View", shortcut: "mod+-", allowInInput: true, run: () => applyZoom(nextZoom(useZoom.getState().factor, -1)) },
      { id: "view.zoomReset", title: "Interface at normal size", group: "View", shortcut: "mod+0", allowInInput: true, run: () => applyZoom(1) },
      { id: "view.agent", title: "Show or hide the agent panel", group: "View", shortcut: "mod+shift+j", allowInInput: true, enabled: () => useAgentPanel.getState().tabs.length > 0, run: () => useAgentPanel.getState().toggle() },
      { id: "view.dock", title: "Toggle detail dock", group: "View", shortcut: "mod+.", run: () => useApp.getState().toggleDock() },

      {
        id: "git.undo",
        title: "Undo last operation",
        group: "Repository",
        shortcut: "mod+z",
        keywords: "journal revert reflog",
        enabled: hasRepo,
        run: async (c) => {
          const e = await latestUndoable(c.repo!);
          if (!e) toast("Nothing in the journal to undo.");
          else await requestClearance({ kind: "undo", journalId: e.id });
        },
      },
      { id: "git.fetch", title: "Fetch all remotes", group: "Remote", shortcut: "mod+shift+f", enabled: hasRepo, operation: () => ({ kind: "fetch", remote: null, prune: false }) },
      { id: "git.fetchPrune", title: "Fetch and prune deleted remote branches", group: "Remote", enabled: hasRepo, operation: () => ({ kind: "fetch", remote: null, prune: true }) },
      { id: "git.pull", title: "Pull (merge)", group: "Remote", shortcut: "mod+shift+l", enabled: onBranch, operation: () => ({ kind: "pull", rebase: false }) },
      { id: "git.pullRebase", title: "Pull with rebase", group: "Remote", enabled: onBranch, operation: () => ({ kind: "pull", rebase: true }) },
      {
        id: "git.push",
        title: "Push current branch",
        group: "Remote",
        shortcut: "mod+shift+p",
        enabled: onBranch,
        operation: (c) => {
          const b = c.info!.head.branch!;
          const remote = c.info!.upstream?.split("/")[0] ?? c.info!.remotes[0]?.name ?? "origin";
          return { kind: "push", remote, branch: b, force: "none", setUpstream: !c.info!.upstream };
        },
      },
      {
        id: "git.pushForce",
        title: "Push current branch with force-with-lease",
        group: "Remote",
        enabled: onBranch,
        operation: (c) => ({ kind: "push", remote: c.info!.upstream?.split("/")[0] ?? "origin", branch: c.info!.head.branch!, force: "withLease", setUpstream: false }),
      },
      {
        id: "branch.checkout",
        title: "Check out branch…",
        group: "Branch",
        shortcut: "mod+shift+o",
        enabled: hasRepo,
        arg: { kind: "pick", prompt: "Check out", items: (c) => branchItems(c, { excludeHead: true }) },
        operation: (_c, b) => (b ? { kind: "checkout", target: b } : null),
      },
      {
        id: "branch.create",
        title: "Create branch from HEAD…",
        group: "Branch",
        shortcut: "mod+shift+n",
        enabled: hasRepo,
        arg: { kind: "text", prompt: "New branch name", placeholder: "feature/short-description" },
        operation: (_c, name) => (name ? { kind: "createBranch", name, from: "HEAD", checkout: true } : null),
      },
      {
        id: "branch.rebase",
        title: "Rebase current branch onto…",
        group: "Branch",
        shortcut: "mod+shift+r",
        keywords: "replay",
        enabled: (c) => onBranch(c) && !sequencing(c),
        arg: { kind: "pick", prompt: "Rebase onto", items: (c) => branchItems(c, { excludeHead: true }), expand: true },
        operation: (_c, b) => (b ? { kind: "rebase", onto: b } : null),
      },
      {
        id: "branch.merge",
        title: "Merge into current branch…",
        group: "Branch",
        shortcut: "mod+shift+m",
        enabled: (c) => hasRepo(c) && !sequencing(c),
        arg: { kind: "pick", prompt: "Merge into current branch", items: (c) => branchItems(c, { excludeHead: true }), expand: true },
        operation: (_c, b) => (b ? { kind: "merge", target: b, noFf: false } : null),
      },
      {
        id: "branch.rename",
        title: "Rename current branch…",
        group: "Branch",
        enabled: onBranch,
        arg: { kind: "text", prompt: "New name", initial: (c) => c.info?.head.branch ?? "" },
        operation: (c, to) => (to ? { kind: "renameBranch", from: c.info!.head.branch!, to } : null),
      },
      {
        id: "branch.delete",
        title: "Delete branch…",
        group: "Branch",
        enabled: hasRepo,
        arg: { kind: "pick", prompt: "Delete branch", items: async (c) => (await branchItems(c, { remote: false, excludeHead: true })) },
        operation: (_c, b) => (b ? { kind: "deleteBranch", name: b, force: false } : null),
      },
      {
        id: "branch.forceDelete",
        title: "Force delete branch (drops unmerged commits)…",
        group: "Branch",
        enabled: hasRepo,
        arg: { kind: "pick", prompt: "Force-delete branch", items: async (c) => (await branchItems(c, { remote: false, excludeHead: true })) },
        operation: (_c, b) => (b ? { kind: "deleteBranch", name: b, force: true } : null),
      },
      {
        id: "stash.push",
        title: "Stash changes",
        group: "Stash",
        shortcut: "mod+shift+s",
        enabled: hasRepo,
        operation: () => ({ kind: "stashPush", message: null, includeUntracked: true }),
      },
      {
        id: "stash.pushWithMessage",
        title: "Stash changes with message…",
        group: "Stash",
        enabled: hasRepo,
        arg: { kind: "text", prompt: "Stash message (optional)", placeholder: "WIP: what you were trying" },
        operation: (_c, m) => ({ kind: "stashPush", message: m?.trim() || null, includeUntracked: true }),
      },
      { id: "stash.popLatest", title: "Pop latest stash", group: "Stash", enabled: hasRepo, operation: () => ({ kind: "stashApply", index: 0, pop: true }) },
      { id: "git.continue", title: "Continue rebase or merge", group: "Repository", enabled: sequencing, operation: () => ({ kind: "continue" }) },
      { id: "git.abort", title: "Abort rebase or merge", group: "Repository", enabled: sequencing, operation: () => ({ kind: "abort" }) },
      { id: "git.conflicts", title: "Open conflict resolver", group: "Repository", enabled: sequencing, run: () => useApp.getState().setBay("conflict") },
      {
        id: "repo.open",
        title: "Open repository…",
        group: "Repository",
        shortcut: "mod+o",
        run: async () => {
          const p = await api.pickDirectory();
          if (p) await openRepository(p);
        },
      },
      {
        id: "repo.clone",
        title: "Clone repository…",
        group: "Repository",
        run: async () => {
          const url = await promptText({ title: "Clone URL", placeholder: "https://github.com/owner/repo.git" });
          if (url) await cloneRepository(url);
        },
      },
      { id: "repo.close", title: "Close repository", group: "Repository", enabled: hasRepo, run: () => closeRepository() },
      {
        id: "repo.refresh",
        title: "Reload repository state",
        group: "Repository",
        shortcut: "mod+r",
        enabled: hasRepo,
        run: (c) => refreshRepo(c.repo!, "external"),
      },
      {
        id: "settings.confirmBeforeRun",
        title: "Toggle previewing safe operations before running",
        group: "Settings",
        keywords: "confirm clearance skip preview instant",
        run: async (c) => {
          if (!c.settings) return;
          const next = { ...c.settings, confirmBeforeRun: !c.settings.confirmBeforeRun };
          await api.saveSettings(next);
          useApp.getState().setSettings(next);
          await queryClient.invalidateQueries({ queryKey: ["settings"] });
          toast(next.confirmBeforeRun ? "Every operation shows a preview before it runs." : "Safe operations now run immediately, with one-click Undo. Destructive ones still ask.");
        },
      },
      { id: "settings.open", title: "Open settings", group: "Settings", shortcut: "mod+,", run: () => useApp.getState().setBay("settings") },
    ]),
  );

  offs.push(
    registerPaletteSource({
      id: "branches",
      title: "Branches",
      order: 10,
      search: async (_q, c) => {
        if (!hasRepo(c)) return [];
        const items = await branchItems(c, { excludeHead: true });
        return items.map((b) => ({ id: `branch:${b.id}`, label: b.label, detail: b.detail, mono: true, operation: { kind: "checkout", target: b.value } }));
      },
    }),
  );
  return () => offs.forEach((f) => f());
}

/** Routes native menu ids (src-tauri `menu` event) into the action registry. */
export function handleMenu(id: string) {
  if (id.startsWith("file.recent:")) return void openRepository(id.slice("file.recent:".length));
  const bay = /^view\.bay\.(\d)$/.exec(id);
  if (bay) {
    const slot = RAIL_SLOTS[Number(bay[1]) - 1];
    if (slot && useApp.getState().repo) useApp.getState().setBay(slot.id);
    return;
  }
  const map: Record<string, string> = { "file.open": "repo.open", "file.clone": "repo.clone", "app.settings": "settings.open", "help.shortcuts": "help.shortcuts" };
  if (map[id]) void runAction(map[id]!);
}

const LAST_REPO = "gitmur.lastRepo";

export async function openRepository(path: string): Promise<boolean> {
  const prev = useApp.getState().repo;
  try {
    const info = await api.openRepo(path);
    if (prev && prev !== info.path) void api.closeRepo(prev).catch(() => undefined);
    useApp.getState().setRepo(info.path);
    useApp.getState().setInfo(info);
    if (["merging", "rebasing", "cherryPicking", "reverting"].includes(info.state.kind)) useApp.getState().setBay("conflict");
    queryClient.setQueryData(keys.info(info.path), info);
    void queryClient.invalidateQueries({ queryKey: ["recents"] });
    try {
      localStorage.setItem(LAST_REPO, info.path);
    } catch {
      /* not remembered */
    }
    return true;
  } catch (e) {
    toast(`Could not open ${path}: ${(e as { message?: string }).message ?? String(e)}`, "danger");
    return false;
  }
}

export async function cloneRepository(url: string, dest = ""): Promise<boolean> {
  toast(`Cloning ${url}…`);
  try {
    const info = await api.cloneRepo(url, dest);
    return openRepository(info.path);
  } catch (e) {
    toast(`Clone failed: ${(e as { message?: string }).message ?? String(e)}`, "danger");
    return false;
  }
}

export function closeRepository() {
  const prev = useApp.getState().repo;
  if (prev) void api.closeRepo(prev).catch(() => undefined);
  useApp.getState().setRepo(null);
  try {
    localStorage.removeItem(LAST_REPO);
  } catch {
    /* ignore */
  }
}

export function lastRepo(): string | null {
  try {
    return localStorage.getItem(LAST_REPO);
  } catch {
    return null;
  }
}
