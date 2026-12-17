import { useEffect, useRef, useState } from "react";
import { runAction } from "../actions/registry";
import { closeRepository, openRepository } from "../actions/builtin";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import { openContextMenu, type MenuItem } from "../components/Menu";
import { useJournal, useRecents, useRefs, useStashes, useStatus } from "../hooks/data";
import { isTauri } from "../ipc/api";
import type { RepoInfo } from "../ipc/types";
import { branchColor, laneVar } from "../lib/lanes";
import { formatShortcut } from "../lib/platform";
import { useApp } from "../state/app";
import { useClearanceStore } from "../state/clearance";

type PullMode = "merge" | "rebase";
const PULL_MODE_KEY = "gitmur.pullMode";

function loadPullMode(): PullMode {
  try {
    return localStorage.getItem(PULL_MODE_KEY) === "rebase" ? "rebase" : "merge";
  } catch {
    return "merge";
  }
}

function savePullMode(mode: PullMode) {
  try {
    localStorage.setItem(PULL_MODE_KEY, mode);
  } catch {
    /* not remembered */
  }
}

/** A main action with a chevron that opens its variants, like GitKraken's split buttons. */
function Split({ main, menu, label, disabled }: { main: React.ReactNode; menu: () => MenuItem[]; label: string; disabled?: boolean }) {
  const chev = useRef<HTMLButtonElement>(null);
  const open = () => {
    if (disabled) return;
    const r = chev.current!.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, menu(), label);
  };
  return (
    <span className="split" onContextMenu={(e) => !disabled && openContextMenu(e, menu(), label)}>
      {main}
      <button ref={chev} type="button" className="btn btn-bay btn-split-chev" disabled={disabled} aria-haspopup="menu" aria-label={`${label} options`} onClick={open}>
        <Icon name="chev" size={12} />
      </button>
    </span>
  );
}

function headLabel(info: RepoInfo): { text: string; state: string | null } {
  const s = info.state;
  const state = s.kind === "rebasing" ? `rebasing ${s.step}/${s.total}` : s.kind === "merging" ? "merging" : s.kind === "cherryPicking" ? "cherry-picking" : s.kind === "reverting" ? "reverting" : s.kind === "bisecting" ? "bisecting" : null;
  if (info.head.unborn) return { text: `${info.head.branch ?? "main"} (no commits yet)`, state };
  if (info.head.detached) return { text: `detached at ${info.head.oid?.slice(0, 7) ?? "?"}`, state };
  return { text: info.head.branch ?? "", state };
}

/**
 * The bar is flooded in the color of the branch you are on. After a checkout the new color sweeps
 * out from the branch pill over the old one, which stays underneath until the sweep has landed.
 */
function useFlood(branch: string, color: string) {
  const [under, setUnder] = useState(color);
  const [sweep, setSweep] = useState(0);
  const last = useRef({ branch, color });
  const pill = useRef<HTMLSpanElement>(null);
  const [origin, setOrigin] = useState(0);
  useEffect(() => {
    const prev = last.current;
    last.current = { branch, color };
    if (prev.color === color) return;
    setUnder(prev.color);
    const el = pill.current;
    if (el) setOrigin(el.offsetLeft + el.offsetWidth / 2);
    if (prev.branch !== branch) setSweep((n) => n + 1);
    document.documentElement.style.setProperty("--live", color);
  }, [branch, color]);
  useEffect(() => {
    document.documentElement.style.setProperty("--live", last.current.color);
    return () => void document.documentElement.style.removeProperty("--live");
  }, []);
  return { under, sweep, color, pill, origin };
}

export function TopBar({ repo, info }: { repo: string; info: RepoInfo }) {
  const recents = useRecents();
  const refs = useRefs(repo);
  const switcher = useRef<HTMLButtonElement>(null);
  const openPalette = useApp((s) => s.openPalette);
  const busy = useClearanceStore((s) => s.phase === "running");
  const journal = useJournal(repo);
  const status = useStatus(repo);
  const stashes = useStashes(repo);
  const [pullMode, setPullMode] = useState<PullMode>(loadPullMode);
  const canUndo = !!journal.data?.some((e) => e.undoable && !e.undone);
  const dirty = !!status.data && status.data.staged.length + status.data.unstaged.length > 0;
  const stashCount = stashes.data?.length ?? 0;
  const pull = (mode: PullMode) => void runAction(mode === "rebase" ? "git.pullRebase" : "git.pull");
  const head = headLabel(info);
  const lane = info.head.branch ? (refs.data?.find((r) => r.isHead)?.color ?? branchColor(info.head.branch)) : 0;
  const flood = useFlood(info.head.branch ?? info.head.oid ?? "", laneVar(lane));

  const showSwitcher = () => {
    const r = switcher.current!.getBoundingClientRect();
    const items = (recents.data ?? [])
      .filter((x) => x.path !== repo)
      .slice(0, 8)
      .map((x) => ({ label: `${x.name}  ${x.path}`, run: () => void openRepository(x.path) }));
    openContextMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      [
        ...items,
        { label: "Open repository…", combo: "mod+o", run: () => void runAction("repo.open"), separated: items.length > 0 },
        { label: "Clone repository…", run: () => void runAction("repo.clone") },
        { label: "Close repository", run: closeRepository },
      ],
      "Switch repository",
    );
  };

  return (
    <header className={`top ${busy ? "busy" : ""}`} style={{ background: flood.under }}>
      <i key={flood.sweep} className={`top-flood ${flood.sweep ? "sweep" : ""}`} style={{ background: flood.color, "--from": `${flood.origin}px` } as React.CSSProperties} aria-hidden />
      <button ref={switcher} className="repo-switch" onClick={showSwitcher} aria-haspopup="menu" title={info.path}>
        <span>{info.name}</span>
        <Icon name="chev" size={14} />
      </button>
      {!isTauri && <span className="demo-chip" title="Running in a browser against synthetic demo data, not a real repository">demo data</span>}
      <span ref={flood.pill} className="head-strip" title={info.head.oid ?? undefined}>
        <Icon name="branch" size={14} />
        <span className="head-name">{head.text}</span>
        {head.state && <span className="head-state">{head.state}</span>}
      </span>
      {!info.upstream && info.head.branch && !info.head.unborn && <span className="ab">not pushed</span>}
      <span className="sp" />
      <button className="find" onClick={() => openPalette()} aria-keyshortcuts="Control+K Meta+K">
        <Icon name="search" size={14} />
        <span>Commands, branches, PRs, issues</span>
        <Kbd combo="mod+k" />
      </button>
      <Button icon="undo" onClick={() => void runAction("git.undo")} disabled={busy || !canUndo} title={`Undo the last operation (${formatShortcut("mod+z")})`} aria-label="Undo">
        <span className="tb-undo">Undo</span>
      </Button>
      <Split
        label="Fetch"
        disabled={busy}
        menu={() => [
          { label: "Fetch all remotes", combo: "mod+shift+f", run: () => void runAction("git.fetch") },
          { label: "Fetch and prune", run: () => void runAction("git.fetchPrune") },
        ]}
        main={
          <Button icon="fetch" className="split-main" onClick={() => void runAction("git.fetch")} disabled={busy} title={`Fetch all remotes (${formatShortcut("mod+shift+f")})`}>
            Fetch
          </Button>
        }
      />
      <Split
        label="Pull"
        disabled={busy || !info.head.branch}
        menu={() => [
          { label: `Pull (fast-forward / merge)${pullMode === "merge" ? " - default" : ""}`, combo: "mod+shift+l", run: () => (setPullMode("merge"), savePullMode("merge"), pull("merge")) },
          { label: `Pull (rebase)${pullMode === "rebase" ? " - default" : ""}`, run: () => (setPullMode("rebase"), savePullMode("rebase"), pull("rebase")) },
        ]}
        main={
          <Button
            icon="down"
            className="split-main"
            onClick={() => pull(pullMode)}
            disabled={busy || !info.head.branch}
            title={`${info.upstream ? `Pull ${info.upstream}` : "Pull"} into this branch (${pullMode === "rebase" ? "rebase" : "fast-forward / merge"})`}
          >
            Pull{info.behind ? ` ${info.behind}` : ""}
          </Button>
        }
      />
      <Split
        label="Push"
        disabled={busy || !info.head.branch}
        menu={() => [
          { label: "Push", combo: "mod+shift+p", run: () => void runAction("git.push") },
          { label: "Force push (with lease)…", danger: true, run: () => void runAction("git.pushForce") },
        ]}
        main={
          <Button variant="inkSolid" icon="up" className="split-main" onClick={() => void runAction("git.push")} disabled={busy || !info.head.branch} title={`Push the current branch (${formatShortcut("mod+shift+p")})`}>
            Push{info.ahead ? ` ${info.ahead}` : ""}
          </Button>
        }
      />
      <Button icon="branch" onClick={() => void runAction("branch.create")} disabled={busy} title={`Create a branch here and check it out (${formatShortcut("mod+shift+n")})`}>
        <span className="tb-opt">Branch</span>
      </Button>
      <Button icon="stash" onClick={() => void runAction("stash.push")} disabled={busy || !dirty} title={dirty ? `Stash all changes, untracked included (${formatShortcut("mod+shift+s")})` : "No changes to stash"}>
        <span className="tb-opt">Stash</span>
      </Button>
      <Button icon="down" onClick={() => void runAction("stash.popLatest")} disabled={busy || !stashCount} title={stashCount ? "Apply the latest stash and drop it" : "No stashes to pop"} aria-label="Pop latest stash">
        <span className="tb-opt">Pop</span>
        {stashCount ? <span className="tb-count">{stashCount}</span> : null}
      </Button>
    </header>
  );
}
