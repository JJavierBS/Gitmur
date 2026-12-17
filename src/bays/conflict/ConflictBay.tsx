import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { shortRef } from "../../lib/text";
import { create } from "zustand";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { FilePath } from "../../components/FilePath";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useRefs, useStatus } from "../../hooks/data";
import type { RefInfo } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { step, useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { ConflictFile, ConflictPick, RepoInfo } from "../../ipc/types";
import { useApp } from "../../state/app";
import { cancelClearance, requestClearance, runClearance, runDirect, useClearanceStore } from "../../state/clearance";
import { queryClient } from "../../state/query";
import type { BayProps } from "../registry";
import { applyPick, hasMarkers, lineTints, markerBlocks, stepStates } from "./model";
import "./conflict.css";

interface ConflictUi {
  path: string | null;
  /** Unsaved result text per path, so switching files keeps edits. */
  drafts: Record<string, string>;
  /** Paths resolved from this bay during the current operation (shown ticked). */
  resolved: string[];
  active: number;
  set(p: Partial<Omit<ConflictUi, "set">>): void;
}
const useConflict = create<ConflictUi>((set) => ({ path: null, drafts: {}, resolved: [], active: 0, set: (p) => set(p) }));

export interface ConflictHandle {
  pick(p: ConflictPick): void;
  hunk(delta: number): void;
  resolve(): void;
  cont(): void;
  focusEditor(): void;
}
export let conflictHandle: ConflictHandle | null = null;

const PICKS: { pick: ConflictPick; key: string; label: string }[] = [
  { pick: "ours", key: "1", label: "Take ours" },
  { pick: "theirs", key: "2", label: "Take theirs" },
  { pick: "bothOursFirst", key: "3", label: "Both, ours first" },
  { pick: "bothTheirsFirst", key: "4", label: "Both, theirs first" },
];
const LINE_H = 22;
const short = (oid: string | null | undefined) => (oid ? oid.slice(0, 7) : "");

function useSequenceCommits(repo: string, info: RepoInfo) {
  const s = info.state;
  const branch = s.kind === "rebasing" ? s.branch : null;
  const total = s.kind === "rebasing" ? s.total : 0;
  return useQuery({
    queryKey: ["repo", repo, "sequenceCommits", branch, total],
    enabled: !!branch && total > 0,
    staleTime: Infinity,
    queryFn: async () => {
      const refs = await api.listRefs(repo);
      let oid = refs.find((r) => r.kind === "local" && r.short === branch)?.target ?? null;
      const out: { oid: string; summary: string }[] = [];
      for (let i = 0; i < total && oid; i++) {
        const d = await api.commitDetail(repo, oid);
        out.push({ oid: d.oid, summary: d.summary });
        oid = d.parents[0] ?? null;
      }
      return out.reverse();
    },
  });
}

/** Counter first and nowrap: only the branch name gives way when the column is narrow. */
function opTitle(info: RepoInfo): { title: ReactNode; verb: string; kind: "rebase" | "merge" | "other" } {
  const s = info.state;
  if (s.kind === "rebasing")
    return {
      title: (
        <span className="op-head">
          <span>
            {s.step} of {s.total} · rebase onto{" "}
          </span>
          <span className="ell" title={s.onto ?? undefined}>{shortRef(s.onto ?? "upstream")}</span>
        </span>
      ),
      verb: "rebase",
      kind: "rebase",
    };
  if (s.kind === "merging")
    return {
      title: (
        <span className="op-head">
          <span>Merge{" "}</span>
          <span className="ell" title={s.head ?? undefined}>{shortRef(s.head ?? "branch")}</span>
          <span>{" "}into {info.head.branch ?? "HEAD"}</span>
        </span>
      ),
      verb: "merge",
      kind: "merge",
    };
  if (s.kind === "cherryPicking") return { title: `Cherry-pick ${short(s.oid)}`, verb: "cherry-pick", kind: "other" };
  if (s.kind === "reverting") return { title: `Revert ${short(s.oid)}`, verb: "revert", kind: "other" };
  return { title: "Conflicts", verb: "operation", kind: "other" };
}

/** Result editor: a textarea over a tinted copy of the text, with a line-number gutter. */
function ResultEditor({ value, onChange, active, onActive, areaRef }: { value: string; onChange: (v: string) => void; active: number; onActive: (i: number) => void; areaRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const tints = useMemo(() => lineTints(value), [value]);
  const blocks = useMemo(() => markerBlocks(value), [value]);
  const lines = value.split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  const scroller = useRef<HTMLDivElement>(null);
  const activeBlock = blocks[active];

  useEffect(() => {
    if (!activeBlock || !scroller.current) return;
    const el = scroller.current;
    const top = activeBlock.start * LINE_H;
    const bottom = (activeBlock.end + 1) * LINE_H;
    if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight) el.scrollTo({ top: Math.max(0, top - LINE_H * 2) });
  }, [activeBlock]);

  return (
    <div className="cf-editor" ref={scroller}>
      <div className="cf-gutter" aria-hidden>
        {lines.map((_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <div className="cf-code" style={{ minWidth: `calc(${longest}ch + 28px)` }}>
        <div className="cf-tints" aria-hidden>
          {tints.map((t, i) => (
            <div key={i} className={`cf-l ${t ? `t-${t}` : ""} ${activeBlock && i >= activeBlock.start && i <= activeBlock.end ? "act" : ""}`} />
          ))}
        </div>
        <textarea
          ref={areaRef}
          className="cf-area"
          value={value}
          rows={lines.length}
          wrap="off"
          spellCheck={false}
          aria-label="Merged result, editable"
          onChange={(e) => onChange(e.target.value)}
          onSelect={(e) => {
            const pos = e.currentTarget.selectionStart;
            const line = value.slice(0, pos).split("\n").length - 1;
            const i = blocks.findIndex((b) => line >= b.start && line <= b.end);
            if (i >= 0 && i !== active) onActive(i);
          }}
        />
      </div>
    </div>
  );
}

export function ConflictBay({ repo, info }: BayProps) {
  const refs = useRefs(repo);
  const status = useStatus(repo);
  const ui = useConflict();
  const conflicted = useMemo(() => status.data?.conflicted.map((f) => f.path) ?? [], [status.data]);
  const resolved = ui.resolved.filter((p) => !conflicted.includes(p));
  const path = ui.path && conflicted.includes(ui.path) ? ui.path : (conflicted[0] ?? null);
  const op = opTitle(info);
  const seq = useSequenceCommits(repo, info);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const inProgress = info.state.kind !== "clean";

  const file = useQuery({ queryKey: ["repo", repo, "conflictFile", path], queryFn: () => api.conflictFile(repo, path!), enabled: !!path, staleTime: Infinity });
  const server = file.data;
  const text = path ? (ui.drafts[path] ?? server?.merged ?? "") : "";
  const dirty = !!server && text !== server.merged;
  const blocks = useMemo(() => markerBlocks(text), [text]);
  const active = Math.min(ui.active, Math.max(0, blocks.length - 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A sequence that just finished (continue ran to the end) returns to History.
  const wasInProgress = useRef(inProgress);
  useEffect(() => {
    if (wasInProgress.current && !inProgress && !conflicted.length) {
      useConflict.getState().set({ drafts: {}, resolved: [], path: null, active: 0 });
      useApp.getState().setBay("history");
    }
    wasInProgress.current = inProgress;
  }, [inProgress, conflicted.length]);

  const setText = (v: string) => path && ui.set({ drafts: { ...useConflict.getState().drafts, [path]: v } });
  const openFile = (p: string) => ui.set({ path: p, active: 0 });

  const pick = async (p: ConflictPick) => {
    if (!path || !server) return;
    setError(null);
    if (server.binary) {
      setBusy(true);
      const ok = await runDirect(`Took ${p === "ours" ? "ours" : "theirs"} for ${path}`, () => api.pickConflict(repo, path, 0, p).then(() => undefined));
      setBusy(false);
      if (ok) ui.set({ resolved: [...new Set([...useConflict.getState().resolved, path])] });
      return;
    }
    const h = server.hunks[active];
    if (!h && !blocks[active]) return;
    setBusy(true);
    try {
      if (h && !dirty) {
        const next: ConflictFile = await api.pickConflict(repo, path, h.index, p);
        queryClient.setQueryData(["repo", repo, "conflictFile", path], next);
        const drafts = { ...useConflict.getState().drafts };
        delete drafts[path];
        ui.set({ drafts, active: Math.min(active, Math.max(0, next.hunks.length - 1)) });
      } else {
        // The buffer has hand edits git does not know about; apply the pick to the buffer itself.
        setText(applyPick(text, active, p));
      }
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  const resolve = async () => {
    if (!path || !server || server.binary) return;
    if (hasMarkers(text)) {
      setError(`${blocks.length} conflict${blocks.length === 1 ? "" : "s"} left in ${path}. Pick a side (1-4) or edit the markers out first.`);
      return;
    }
    setError(null);
    setBusy(true);
    const ok = await runDirect(`Marked ${path} resolved`, () => api.resolveConflict(repo, path, text));
    setBusy(false);
    if (!ok) return;
    const st = useConflict.getState();
    const drafts = { ...st.drafts };
    delete drafts[path];
    const next = conflicted.find((p) => p !== path) ?? null;
    st.set({ drafts, resolved: [...new Set([...st.resolved, path])], path: next, active: 0 });
    void queryClient.removeQueries({ queryKey: ["repo", repo, "conflictFile", path] });
  };

  const cont = () => {
    if (conflicted.length) return;
    const { phase, clearance } = useClearanceStore.getState();
    if (phase === "review" && clearance?.operation.kind === "continue") void runClearance();
    else void requestClearance({ kind: "continue" });
  };

  // The one bottom bar shows Continue's read-back (blocked while files remain) for as long as this bay is open.
  const phase = useClearanceStore((st) => st.phase);
  const stepKey = info.state.kind === "rebasing" ? info.state.step : 0;
  useEffect(() => {
    if (!inProgress) return;
    const { clearance } = useClearanceStore.getState();
    if (phase === "idle" || (phase === "review" && clearance?.operation.kind === "continue" && !clearance.blocked !== !conflicted.length))
      void requestClearance({ kind: "continue" });
  }, [phase, inProgress, conflicted.length, stepKey]);
  useEffect(
    () => () => {
      const { phase: p, clearance } = useClearanceStore.getState();
      if (p === "review" && clearance?.operation.kind === "continue") cancelClearance();
    },
    [],
  );

  conflictHandle = {
    pick: (p) => void pick(p),
    hunk: (d) => blocks.length && ui.set({ active: Math.max(0, Math.min(blocks.length - 1, active + d)) }),
    resolve: () => void resolve(),
    cont,
    focusEditor: () => areaRef.current?.focus(),
  };
  useEffect(
    () => () => {
      conflictHandle = null;
    },
    [],
  );

  const idx = path ? conflicted.indexOf(path) : -1;
  const nav = useNavList(
    "conflict.files",
    "conflict",
    {
      move: (d) => {
        const i = step(idx, d, conflicted.length);
        if (i >= 0) openFile(conflicted[i]!);
      },
      edge: (w) => conflicted.length && openFile(conflicted[w === "top" ? 0 : conflicted.length - 1]!),
      open: () => areaRef.current?.focus(),
    },
    true,
  );

  if (!inProgress && !conflicted.length) {
    conflictHandle = null;
    return (
      <section className="pane conflict-empty" aria-label="Conflicts">
        <EmptyState
          title="No merge or rebase in progress"
          actions={
            <Button variant="solid" onClick={() => useApp.getState().setBay("history")} keyLabel="1">
              Back to History
            </Button>
          }
        >
          When a merge, rebase or cherry-pick stops on a conflict, it opens here: each file side by side with a result you can edit, and Continue reads back what is left before it runs.
        </EmptyState>
      </section>
    );
  }

  const s = info.state;
  const commits = seq.data ?? [];
  const states = s.kind === "rebasing" ? stepStates(commits.map((c) => c.oid), s.stoppedAt, s.step) : [];
  const hunkCount = server?.binary ? 1 : blocks.length;
  const oursColor = sideColor(server?.oursLabel, info, refs.data);
  const theirsColor = sideColor(server?.theirsLabel, info, refs.data);
  const totalFiles = conflicted.length + resolved.length;

  return (
    <div
      className="bay-grid conflict-grid"
      style={{ ...(oursColor && { "--ours-line": oursColor }), ...(theirsColor && theirsColor !== oursColor && { "--theirs-line": theirsColor }) } as React.CSSProperties}
    >
      <section className="pane conflict-left" aria-label="Operation progress">
        <PaneHeader title={op.title} />
        <div className="seq-list">
          {s.kind === "rebasing" && seq.isLoading && <Skeleton rows={Math.min(4, s.total)} height={46} label="Loading commits" />}
          {s.kind === "rebasing" &&
            commits.map((c, i) => (
              <Strip key={c.oid} className={`seq-strip seq-${states[i]}`} surface={states[i] === "stopped" ? "fail" : "plain"} holder={states[i] === "stopped" ? "var(--alert)" : states[i] === "replayed" ? "var(--good)" : "var(--edge-strong)"} dim={states[i] === "pending"}>
                <div className="seq-top mono">
                  <span>{short(c.oid)}</span>
                  <span className="seq-state">{states[i]}</span>
                </div>
                <div className="ell">{c.summary}</div>
              </Strip>
            ))}
          {s.kind === "rebasing" && !seq.isLoading && !commits.length && (
            <p className="dock-note">
              Stopped at {short(s.stoppedAt)}, step {s.step} of {s.total}.
            </p>
          )}
          {s.kind === "merging" && (
            <Strip className="seq-strip seq-stopped" surface="fail" holder="var(--alert)">
              <div className="seq-top mono">
                <span>{shortRef(s.head ?? "incoming")}</span>
                <span className="seq-state">stopped</span>
              </div>
              <div className="ell">Merge commit waits for the resolved files</div>
            </Strip>
          )}
        </div>
        <PaneHeader className="gap" title={`Conflicted files · ${conflicted.length} of ${totalFiles} left`} />
        <div className="cf-files" role="listbox" aria-label="Conflicted files" tabIndex={0} aria-activedescendant={path ? `cf-${path}` : undefined} {...nav}>
          {resolved.map((p) => (
            <Strip key={p} className="grid-file cf-file" role="option" aria-selected={false} aria-label={`${p}, resolved`}>
              <span className="st good">
                <Icon name="check" size={13} />
              </span>
              <FilePath path={p} />
              <span />
            </Strip>
          ))}
          {conflicted.map((p, i) => (
            <Strip key={p} id={`cf-${p}`} role="option" aria-selected={p === path} surface="fail" holder="var(--alert)" selected={p === path} className="grid-file cf-file" onClick={() => openFile(p)}>
              <span className="st bad">{i + 1}</span>
              <FilePath path={p} />
              <span />
            </Strip>
          ))}
          {!conflicted.length && <p className="dock-note">All files resolved. Continue to finish the {op.verb}.</p>}
        </div>
      </section>

      <section className="pane conflict-main" aria-label="Resolve">
        {!path ? (
          <EmptyState title="Every conflict is resolved">Continue below reads back what happens next, then runs it.</EmptyState>
        ) : file.isError ? (
          <ErrorStrip error={file.error} title={`Could not read ${path}`} onRetry={() => void file.refetch()} />
        ) : !server ? (
          <Skeleton rows={8} height={20} label="Loading conflict" />
        ) : (
          <>
            <PaneHeader
              title={
                <span className="mono-title op-head" title={path}>
                  <span>
                    {server.binary ? "binary" : hunkCount ? `${active + 1} of ${hunkCount}` : "no markers left"}
                    {dirty ? " · edited" : ""} ·{" "}
                  </span>
                  <span className="ell path-start">
                    <bdi>{path}</bdi>
                  </span>
                </span>
              }
              tools={
                !server.binary && (
                  <Button size="sm" combo="m" onClick={() => void resolve()} loading={busy} disabled={hasMarkers(text)} title={hasMarkers(text) ? "Pick a side for every conflict first" : "Stage the result as resolved"}>
                    Mark resolved
                  </Button>
                )
              }
            />
            {error && <ErrorStrip error={{ kind: "invalid", message: error }} title="Not resolved yet" />}
            {server.binary ? (
              <div className="cf-binary">
                <Strip className="cf-binary-strip" surface="fail" holder="var(--alert)">
                  <div>
                    <p className="placeholder-title">{path} is binary</p>
                    <p className="m">Binary files cannot be merged line by line. Keep one side whole; the file is staged as resolved.</p>
                  </div>
                </Strip>
                <div className="cf-binary-actions">
                  <Button variant="solid" keyLabel="1" onClick={() => void pick("ours")} loading={busy}>
                    Keep ours ({server.oursLabel})
                  </Button>
                  <Button variant="solid" keyLabel="2" onClick={() => void pick("theirs")} loading={busy}>
                    Keep theirs ({server.theirsLabel})
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="cf-sides">
                  <Side name="Ours" ref_={server.oursLabel} tone="ours" lines={blocks[active]?.ours} pick={PICKS[0]!} onPick={pick} disabled={busy || !blocks.length} />
                  <Side name="Theirs" ref_={server.theirsLabel} tone="theirs" lines={blocks[active]?.theirs} pick={PICKS[1]!} onPick={pick} disabled={busy || !blocks.length} />
                </div>
                <PaneHeader
                  className="gap"
                  title={`Result · editable${dirty ? " · picks apply to your edited text" : ""}`}
                  tools={PICKS.slice(2).map((p) => (
                    <Button key={p.pick} size="sm" keyLabel={p.key} onClick={() => void pick(p.pick)} disabled={busy || !blocks.length}>
                      {p.label}
                    </Button>
                  ))}
                />
                <ResultEditor value={text} onChange={setText} active={active} onActive={(i) => ui.set({ active: i })} areaRef={areaRef} />
                <p className="diff-tip">
                  <Kbd>n</Kbd> <Kbd>p</Kbd> next / previous conflict · <Kbd>1</Kbd>–<Kbd>4</Kbd> pick · <Kbd>Enter</Kbd> edit · <Kbd>Esc</Kbd> leave the editor · <Kbd>m</Kbd> mark resolved
                </p>
              </>
            )}
          </>
        )}
      </section>

    </div>
  );
}

/** Line color of a conflict side, matched by ref name or by the commit its label starts with. */
function sideColor(label: string | undefined, info: RepoInfo, refs: RefInfo[] | undefined): string | undefined {
  if (!label) return undefined;
  if (label === "HEAD" && info.head.branch) return sideColor(info.head.branch, info, refs);
  const sha = /^[0-9a-f]{7,40}\b/.exec(label)?.[0];
  const ref = refs?.find((r) => r.short === label && r.kind !== "tag") ?? (sha ? refs?.find((r) => r.kind !== "tag" && r.kind !== "stash" && r.target.startsWith(sha)) : undefined);
  return ref && laneVar(ref.color);
}

function Side({ name, ref_, tone, lines, pick, onPick, disabled }: { name: string; ref_: string; tone: "ours" | "theirs"; lines: string[] | undefined; pick: (typeof PICKS)[number]; onPick: (p: ConflictPick) => void; disabled: boolean }) {
  const label = `${name} · ${ref_}`;
  const sha = /^([0-9a-f]{7,40})(\s.*)?$/.exec(ref_);
  return (
    <div className="cf-side">
      <PaneHeader
        title={
          <span className="mono-title op-head" title={label}>
            <i className={`side-dot t-${tone}`} aria-hidden />
            <span>{name} · </span>
            {sha ? (
              <>
                <span>{sha[1]!.slice(0, 7)}</span>
                {sha[2] && <span className="ell">{sha[2]}</span>}
              </>
            ) : (
              <span className="ell">{ref_}</span>
            )}
          </span>
        }
        tools={
          <Button size="sm" keyLabel={pick.key} onClick={() => onPick(pick.pick)} disabled={disabled} aria-label={pick.label} title={pick.label}>
            <span className="pick-label">{pick.label}</span>
          </Button>
        }
      />
      <pre className={`cf-pane t-${tone}`} aria-label={label}>
        {lines ? (lines.length ? lines.join("\n") : "(nothing on this side)") : "No conflict selected."}
      </pre>
    </div>
  );
}
