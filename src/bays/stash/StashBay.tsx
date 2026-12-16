import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { setActiveNav } from "../../actions/nav";
import { Button } from "../../components/Button";
import { ChipGroup } from "../../components/Chip";
import { DiffViewer } from "../../components/DiffViewer";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Kbd } from "../../components/Kbd";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useStashDiff, useStashes, useStatus } from "../../hooks/data";
import { useFlip } from "../../hooks/useFlip";
import { step, useNavList } from "../../hooks/useListSelection";
import { age } from "../../lib/time";
import { requestClearance } from "../../state/clearance";
import type { BayProps } from "../registry";
import { Counts, STATUS_LETTER } from "../history/fileStatus";

export const useStashSel = create<{ index: number; file: string | null; set(p: { index?: number; file?: string | null }): void }>((set) => ({
  index: 0,
  file: null,
  set: (p) => set(p),
}));

export const stashOps = {
  apply: (index: number) => requestClearance({ kind: "stashApply", index, pop: false }),
  pop: (index: number) => requestClearance({ kind: "stashApply", index, pop: true }),
  drop: (index: number) => requestClearance({ kind: "stashDrop", index }),
};

export function StashBay({ repo }: BayProps) {
  const stashes = useStashes(repo);
  const status = useStatus(repo);
  const { index, file, set } = useStashSel();
  const [message, setMessage] = useState("");
  const [untracked, setUntracked] = useState(true);
  const [mode, setMode] = useState<"unified" | "split">("unified");
  const list = stashes.data ?? [];
  const cur = list[Math.min(index, list.length - 1)];
  const curFile = cur?.files.find((f) => f.path === file)?.path ?? cur?.files[0]?.path ?? null;
  const diff = useStashDiff(repo, cur ? cur.index : null, curFile);
  const listRef = useRef<HTMLDivElement>(null);
  useFlip(listRef, [list.map((s) => s.oid).join("|")]);
  const changes = status.data ? new Set([...status.data.staged, ...status.data.unstaged].map((f) => f.path)).size : 0;

  useEffect(() => {
    if (list.length && index >= list.length) set({ index: list.length - 1 });
  }, [list.length, index, set]);

  const nav = useNavList(
    "stash.list",
    "stash",
    {
      move: (d) => set({ index: Math.max(0, step(index, d, list.length)), file: null }),
      edge: (w) => set({ index: w === "top" ? 0 : Math.max(0, list.length - 1), file: null }),
      open: () => setActiveNav("stash.files"),
    },
    true,
  );
  const files = cur?.files ?? [];
  const fi = files.findIndex((f) => f.path === curFile);
  const filesNav = useNavList("stash.files", "stash", {
    move: (d) => {
      const i = step(fi, d, files.length);
      if (i >= 0) set({ file: files[i]!.path });
    },
    edge: (w) => files.length && set({ file: files[w === "top" ? 0 : files.length - 1]!.path }),
  });

  return (
    <div className="bay-grid stash">
      <section className="pane" aria-label="Stash entries">
        <PaneHeader title="Stash changes" tools={<span className="mono faint">{changes ? `${changes} changed ${changes === 1 ? "file" : "files"}` : "working tree clean"}</span>} />
        <form
          className="stash-form card"
          onSubmit={(e) => {
            e.preventDefault();
            void requestClearance({ kind: "stashPush", message: message.trim() || null, includeUntracked: untracked }).then(() => setMessage(""));
          }}
        >
          <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message (optional): what you were trying" aria-label="Stash message" />
          <div className="stash-form-row">
            <label className="check">
              <input type="checkbox" checked={untracked} onChange={(e) => setUntracked(e.target.checked)} /> Include untracked files
            </label>
            <Button variant="inkSolid" size="sm" type="submit" disabled={!changes}>
              Stash {changes || ""} {changes === 1 ? "file" : "files"}
            </Button>
          </div>
        </form>
        <PaneHeader className="gap" title={`Entries · ${list.length}`} tools={cur && <span className="faint">A apply · P pop · D drop</span>} />
        {stashes.isLoading && <Skeleton rows={3} height={44} />}
        {stashes.isError && <ErrorStrip error={stashes.error} title="Could not list stashes" onRetry={() => void stashes.refetch()} />}
        {stashes.data && !list.length && (
          <EmptyState title="No stashes">Stash puts your uncommitted changes aside so you can switch branches with a clean tree. Use the form above, or <Kbd combo="mod+shift+s" /> from anywhere.</EmptyState>
        )}
        <div role="listbox" aria-label="Stash entries" className="stash-list" ref={listRef} tabIndex={0} {...nav}>
          {list.map((s, i) => (
            <Strip
              key={s.oid}
              data-flip-key={s.oid}
              role="option"
              aria-selected={i === index}
              selected={i === index}
              className="stash-strip"
              onClick={() => set({ index: i, file: null })}
              onContextMenu={(e) =>
                openContextMenu(e, [
                  { label: "Apply", combo: "a", run: () => void stashOps.apply(s.index) },
                  { label: "Pop (apply and drop)", combo: "p", run: () => void stashOps.pop(s.index) },
                  { label: "Drop…", combo: "d", danger: true, run: () => void stashOps.drop(s.index) },
                ])
              }
            >
              <div className="stash-top mono">
                <b>{`stash@{${s.index}}`}</b>
                <span className="m">{s.branch ?? "detached"}</span>
                <span className="m">{age(s.time)}</span>
              </div>
              <div className="ell">{s.message}</div>
            </Strip>
          ))}
        </div>
        {cur && (
          <>
            <PaneHeader className="gap" title={`Files · ${files.length}`} />
            <div role="listbox" aria-label="Files in stash" className="file-list" tabIndex={0} {...filesNav}>
              {files.map((f) => (
                <Strip key={f.path} role="option" aria-selected={f.path === curFile} selected={f.path === curFile} className="grid-file" onClick={() => set({ file: f.path })}>
                  <span className="mono st">{STATUS_LETTER[f.status]}</span>
                  <span className="mono ell">{f.path}</span>
                  <Counts f={f} />
                </Strip>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="pane diff-pane" aria-label="Stash diff">
        {cur && curFile ? (
          <>
            <PaneHeader
              title={<span className="mono-title">{`stash@{${cur.index}}`} · {curFile}</span>}
              tools={
                <>
                  <Button size="sm" keyLabel="A" onClick={() => void stashOps.apply(cur.index)}>Apply</Button>
                  <Button size="sm" keyLabel="P" onClick={() => void stashOps.pop(cur.index)}>Pop</Button>
                  <Button size="sm" keyLabel="D" variant="danger" onClick={() => void stashOps.drop(cur.index)}>Drop…</Button>
                  <ChipGroup label="Diff layout" value={mode} onChange={setMode} options={[{ value: "unified", label: "Unified" }, { value: "split", label: "Split" }]} />
                </>
              }
            />
            <div className="diff-scroll">
              <DiffViewer diff={diff.data} loading={diff.isLoading} error={diff.error} onRetry={() => void diff.refetch()} mode={mode} />
            </div>
          </>
        ) : (
          <EmptyState title="Nothing to show">Select a stash entry to see what it holds.</EmptyState>
        )}
      </section>
    </div>
  );
}
