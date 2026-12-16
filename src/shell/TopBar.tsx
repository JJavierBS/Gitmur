import { useEffect, useRef, useState } from "react";
import { runAction } from "../actions/registry";
import { closeRepository, openRepository } from "../actions/builtin";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import { openContextMenu } from "../components/Menu";
import { useRecents, useRefs } from "../hooks/data";
import { isTauri } from "../ipc/api";
import type { RepoInfo } from "../ipc/types";
import { branchColor, laneVar } from "../lib/lanes";
import { useApp } from "../state/app";
import { useClearanceStore } from "../state/clearance";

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
  const head = headLabel(info);
  const lane = info.head.branch ? (refs.data?.find((r) => r.isHead)?.color ?? branchColor(info.head.branch)) : 0;
  const flood = useFlood(info.head.branch ?? info.head.oid ?? "", laneVar(lane));
  const remote = info.upstream?.split("/")[0] ?? null;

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
      {info.upstream ? (
        <span className="ab" title={`${info.ahead} ahead, ${info.behind} behind ${info.upstream}`}>
          <Icon name="up" size={12} />
          {info.ahead}
          <Icon name="down" size={12} />
          {info.behind}
          <span>{remote}</span>
        </span>
      ) : info.head.branch && !info.head.unborn ? (
        <span className="ab">not pushed</span>
      ) : null}
      <span className="sp" />
      <button className="find" onClick={() => openPalette()} aria-keyshortcuts="Control+K Meta+K">
        <Icon name="search" size={14} />
        <span>Commands, branches, PRs, issues</span>
        <Kbd combo="mod+k" />
      </button>
      <Button icon="fetch" onClick={() => void runAction("git.fetch")} disabled={busy} title="Fetch all remotes (read-back first)">
        Fetch
      </Button>
      <Button icon="down" onClick={() => void runAction("git.pull")} disabled={busy || !info.head.branch} title="Pull into the current branch">
        Pull
      </Button>
      <Button variant="inkSolid" icon="up" onClick={() => void runAction("git.push")} disabled={busy || !info.head.branch} title="Push the current branch">
        Push{info.ahead ? ` ${info.ahead}` : ""}
      </Button>
    </header>
  );
}
