import { useMemo, useRef } from "react";
import { create } from "zustand";
import { Button } from "../../components/Button";
import { Card, Dock } from "../../components/Dock";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { LineGutter, type GutterPart } from "../../components/LineGutter";
import { openContextMenu, type MenuItem } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton, SkeletonLine } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useCommitDetail, useRefs } from "../../hooks/data";
import { useFlip } from "../../hooks/useFlip";
import { step, useNavList } from "../../hooks/useListSelection";
import type { RefInfo, RepoInfo } from "../../ipc/types";
import { age, stamp } from "../../lib/time";
import { promptText, useApp } from "../../state/app";
import { requestClearance } from "../../state/clearance";
import type { BayProps } from "../registry";
import { useHistory } from "../history/store";

export const useBranchSel = create<{ name: string | null; set(n: string | null): void }>((set) => ({ name: null, set: (name) => set({ name }) }));

const SECTIONS: { kind: RefInfo["kind"]; title: string }[] = [
  { kind: "local", title: "Local" },
  { kind: "remote", title: "Remote" },
  { kind: "tag", title: "Tags" },
];

function remoteParts(short: string): [string, string] {
  const i = short.indexOf("/");
  return [short.slice(0, i), short.slice(i + 1)];
}

export function branchMenu(r: RefInfo, info: RepoInfo): MenuItem[] {
  const cur = info.head.branch;
  if (r.kind === "tag")
    return [
      { label: "Check out tag (detached)", combo: "enter", run: () => void requestClearance({ kind: "checkout", target: r.short }) },
      { label: "Show in history", run: () => (useApp.getState().setBay("history"), useHistory.getState().jumpTo(r.target)) },
      { label: "Delete tag…", danger: true, combo: "d", run: () => void requestClearance({ kind: "deleteTag", name: r.short }), separated: true },
    ];
  if (r.kind === "remote") {
    const [remote, branch] = remoteParts(r.short);
    return [
      { label: `Check out as local ${branch}`, combo: "enter", run: () => void requestClearance({ kind: "checkout", target: r.short }) },
      { label: `Merge ${r.short} into ${cur ?? "HEAD"}`, combo: "m", run: () => void requestClearance({ kind: "merge", target: r.short, noFf: false }) },
      { label: `Rebase ${cur ?? "HEAD"} onto ${r.short}`, combo: "shift+r", run: () => void requestClearance({ kind: "rebase", onto: r.short }) },
      { label: "Show in history", run: () => (useApp.getState().setBay("history"), useHistory.getState().jumpTo(r.target)) },
      { label: `Delete ${branch} on ${remote}…`, danger: true, combo: "d", run: () => void requestClearance({ kind: "deleteRemoteBranch", remote, branch }), separated: true },
    ];
  }
  const remote = r.upstream?.split("/")[0] ?? info.remotes[0]?.name ?? "origin";
  return [
    { label: r.isHead ? "Checked out" : "Check out", combo: "enter", disabled: r.isHead, run: () => void requestClearance({ kind: "checkout", target: r.short }) },
    { label: "New branch from here…", combo: "n", run: () => void createFrom(r.short) },
    { label: `Merge into ${cur ?? "HEAD"}`, combo: "m", disabled: r.isHead, run: () => void requestClearance({ kind: "merge", target: r.short, noFf: false }) },
    { label: `Rebase ${cur ?? "HEAD"} onto this`, combo: "shift+r", disabled: r.isHead, run: () => void requestClearance({ kind: "rebase", onto: r.short }) },
    { label: `Push to ${remote}`, combo: "p", run: () => void requestClearance({ kind: "push", remote, branch: r.short, force: "none", setUpstream: !r.upstream }), separated: true },
    { label: r.upstream ? `Set upstream (now ${r.upstream})` : `Push and set upstream ${remote}/${r.short}`, combo: "shift+p", run: () => void requestClearance({ kind: "push", remote, branch: r.short, force: "none", setUpstream: true }) },
    { label: "Push with force-with-lease", run: () => void requestClearance({ kind: "push", remote, branch: r.short, force: "withLease", setUpstream: false }) },
    { label: "Rename…", combo: "r", run: () => void renameBranch(r.short), separated: true },
    { label: "Show in history", run: () => (useApp.getState().setBay("history"), useHistory.getState().jumpTo(r.target)) },
    { label: "Delete…", combo: "d", danger: true, disabled: r.isHead, run: () => void requestClearance({ kind: "deleteBranch", name: r.short, force: false }), separated: true },
  ];
}

export async function createFrom(from: string) {
  const name = await promptText({ title: `New branch from ${from}`, placeholder: "feature/short-description" });
  if (name) await requestClearance({ kind: "createBranch", name, from, checkout: true });
}

export async function renameBranch(from: string) {
  const to = await promptText({ title: `Rename ${from} to`, initial: from });
  if (to && to !== from) await requestClearance({ kind: "renameBranch", from, to });
}

const MAX_DOTS = 5;

/** Unpushed commits as filled nodes and commits to pull as rings, with the exact counts beside them. */
function AheadBehind({ r }: { r: RefInfo }) {
  if (r.kind !== "local") return <span />;
  if (!r.upstream) return <span className="m">local only</span>;
  const ahead = r.ahead ?? 0;
  const behind = r.behind ?? 0;
  if (!ahead && !behind) return <span className="m">in sync</span>;
  return (
    <span className="ab-cell" title={`${ahead} ahead, ${behind} behind ${r.upstream}`}>
      {ahead > 0 && (
        <>
          <Dots n={ahead} />↑{ahead}
        </>
      )}
      {behind > 0 && (
        <>
          <Dots n={behind} hollow />↓{behind}
        </>
      )}
    </span>
  );
}

function Dots({ n, hollow }: { n: number; hollow?: boolean }) {
  return (
    <span className={`dots ${hollow ? "hollow" : ""}`} aria-hidden>
      {Array.from({ length: Math.min(n, MAX_DOTS) }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

/** How the trunk crosses row `at` of a group; its own branch is always listed first. */
function trunkPart(at: number, count: number): GutterPart {
  if (count === 1) return "none";
  return at === 0 ? "start" : at === count - 1 ? "tail" : "through";
}

function BranchDock({ repo, info, r }: { repo: string; info: RepoInfo; r: RefInfo | undefined }) {
  const d = useCommitDetail(repo, r?.target ?? null);
  if (!r) return <Dock label="Branch detail"><EmptyState title="No branch selected">Move with j and k.</EmptyState></Dock>;
  const items = branchMenu(r, info).filter((i) => !i.disabled);
  return (
    <Dock label="Branch detail">
      <Card lane={r.kind === "tag" ? undefined : r.color}>
        <h3 className="mono">{r.short}</h3>
        <div className="meta mono">
          {r.kind === "tag" ? "tag · " : r.kind === "remote" ? "remote branch · " : ""}
          {r.isHead && "checked out · "}
          {r.upstream ? `tracks ${r.upstream} · ${r.ahead ?? 0} ahead, ${r.behind ?? 0} behind` : r.kind === "local" ? "no upstream" : r.name}
        </div>
        {d.data ? (
          <p className="body">
            <span className="mono">{d.data.oid.slice(0, 7)}</span> {d.data.summary}
            <br />
            <span className="m">
              {d.data.author.name} · {stamp(d.data.author.time)}
            </span>
          </p>
        ) : (
          <SkeletonLine width="70%" />
        )}
      </Card>
      <PaneHeader className="gap" title="Actions" />
      <div className="action-list">
        {items.map((i) => (
          <Button key={i.label} variant={i.danger ? "danger" : "bay"} combo={i.combo} onClick={i.run} className="action-row">
            {i.label}
          </Button>
        ))}
      </div>
    </Dock>
  );
}

export function BranchesBay({ repo, info }: BayProps) {
  const refs = useRefs(repo);
  const name = useBranchSel((s) => s.name);
  const setName = useBranchSel((s) => s.set);
  const dockOpen = useApp((s) => s.dockOpen);
  const flat = useMemo(() => {
    const all = (refs.data ?? []).filter((r) => r.kind !== "stash");
    return SECTIONS.flatMap((s) =>
      all
        .filter((r) => r.kind === s.kind)
        .sort((a, b) => (s.kind === "tag" ? b.short.localeCompare(a.short, undefined, { numeric: true }) : Number(b.color === 0) - Number(a.color === 0) || Number(b.isHead) - Number(a.isHead) || (b.lastCommitTime ?? 0) - (a.lastCommitTime ?? 0))),
    );
  }, [refs.data]);
  const picked = flat.findIndex((r) => r.name === name);
  const idx = picked >= 0 ? picked : Math.max(0, flat.findIndex((r) => r.isHead));
  const cur = flat[idx];
  const listRef = useRef<HTMLDivElement>(null);
  useFlip(listRef, [flat.map((r) => r.name).join("|")]);

  const nav = useNavList(
    "branches.list",
    "branches",
    {
      move: (d) => {
        const i = step(idx, d, flat.length);
        if (i >= 0) {
          setName(flat[i]!.name);
          listRef.current?.querySelector(`[data-flip-key="${CSS.escape(flat[i]!.name)}"]`)?.scrollIntoView({ block: "nearest" });
        }
      },
      edge: (w) => flat.length && setName(flat[w === "top" ? 0 : flat.length - 1]!.name),
      open: () => cur && !cur.isHead && void requestClearance({ kind: "checkout", target: cur.short }),
    },
    true,
  );

  return (
    <div className={`bay-grid branches ${dockOpen ? "with-dock" : ""}`}>
      <section className="pane" aria-label="Branches and tags">
        <PaneHeader
          title={`Branches · ${flat.filter((r) => r.kind === "local").length} local`}
          tools={
            <Button size="sm" icon="plus" keyLabel="N" onClick={() => void createFrom(info.head.branch ?? "HEAD")}>
              New branch
            </Button>
          }
        />
        <div className="hdr grid-branch" aria-hidden>
          <span />
          <span>Name</span>
          <span>Upstream</span>
          <span>Ahead/behind</span>
          <span>Tip</span>
          <span className="r">Age</span>
        </div>
        {refs.isLoading && <Skeleton rows={8} />}
        {refs.isError && <ErrorStrip error={refs.error} title="Could not list branches" onRetry={() => void refs.refetch()} />}
        <div className="branch-list" role="listbox" aria-label="Branches and tags" ref={listRef} tabIndex={0} {...nav} aria-activedescendant={cur ? `br-${idx}` : undefined}>
          {SECTIONS.map((s) => {
            const rows = flat.map((r, i) => [r, i] as const).filter(([r]) => r.kind === s.kind);
            if (!rows.length) return null;
            return (
              <div key={s.kind} role="group" aria-label={s.title}>
                <div className="label section-label">
                  {s.title} · {rows.length}
                </div>
                {rows.map(([r, i], at) => (
                  <Strip
                    key={r.name}
                    id={`br-${i}`}
                    data-flip-key={r.name}
                    role="option"
                    aria-selected={i === idx}
                    lane={r.kind === "tag" ? null : r.color}
                    holder={r.kind === "tag" && i === idx ? "var(--live)" : undefined}
                    selected={i === idx}
                    cocked={r.isHead}
                    className="line-row grid-branch"
                    onClick={() => setName(r.name)}
                    onDoubleClick={() => !r.isHead && void requestClearance({ kind: "checkout", target: r.short })}
                    onContextMenu={(e) => (setName(r.name), openContextMenu(e, branchMenu(r, info), r.short))}
                  >
                    {r.kind === "tag" ? (
                      <span />
                    ) : (
                      <LineGutter height={42} lane={r.color} trunkLane={0} trunk={rows.some(([x]) => x.color === 0) ? trunkPart(at, rows.length) : "none"} fork={r.color !== 0} here={r.isHead} />
                    )}
                    <span className="ell branch-name">
                      {r.kind === "tag" && <Icon name="tag" size={12} />} {r.short}
                      {r.isHead && <span className="sr-only">, checked out</span>}
                    </span>
                    <span className="mono m ell">{r.upstream ?? ""}</span>
                    <AheadBehind r={r} />
                    <span className="mono m">{r.target.slice(0, 7)}</span>
                    <span className="mono r">{r.lastCommitTime ? age(r.lastCommitTime) : ""}</span>
                  </Strip>
                ))}
              </div>
            );
          })}
        </div>
      </section>
      {dockOpen && <BranchDock repo={repo} info={info} r={cur} />}
    </div>
  );
}
