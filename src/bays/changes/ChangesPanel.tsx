import { useEffect, useMemo, useRef } from "react";
import { setActiveNav } from "../../actions/nav";
import { runAction } from "../../actions/registry";
import { Chip } from "../../components/Chip";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Kbd } from "../../components/Kbd";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useStatus } from "../../hooks/data";
import { useFlip } from "../../hooks/useFlip";
import { step, useNavList } from "../../hooks/useListSelection";
import type { DiffSource, FileChange, RepoInfo } from "../../ipc/types";
import { useApp } from "../../state/app";
import { requestClearance } from "../../state/clearance";
import { draftKey, unsavedPaths, useEditor } from "../../state/editor";
import { Counts, STATUS_LETTER } from "../history/fileStatus";
import { Composer } from "./Composer";
import { stageAll, unstageAll } from "./ops";
import { useChanges } from "./store";

function FileList({ files, source, label, onOpen }: { files: FileChange[]; source: DiffSource; label: string; onOpen?: () => void }) {
  const path = useChanges((s) => s.path);
  const cur = useChanges((s) => s.source);
  const selectFile = useChanges((s) => s.selectFile);
  const set = useChanges((s) => s.set);
  const ref = useRef<HTMLDivElement>(null);
  useFlip(ref, [files.map((f) => f.path).join("|")]);
  return (
    <div role="listbox" aria-label={label} ref={ref} className="file-list">
      {files.map((f) => {
        const on = f.path === path && source === cur;
        return (
          <Strip
            key={f.path}
            data-flip-key={f.path}
            role="option"
            aria-selected={on}
            selected={on}
            surface={source === "staged" ? "pr" : "plain"}
            className="grid-file"
            onClick={() => {
              selectFile(f.path, source);
              set({ focus: "files" });
              setActiveNav("changes.files");
              onOpen?.();
            }}
            onDoubleClick={() => void runAction(source === "unstaged" ? "changes.stage" : "changes.unstage")}
            onContextMenu={(e) => {
              selectFile(f.path, source);
              openContextMenu(
                e,
                source === "unstaged"
                  ? [
                      { label: "Stage file", combo: "s", run: () => void runAction("changes.stage") },
                      { label: f.status === "untracked" ? "Delete untracked file…" : "Discard changes…", combo: "x", danger: true, run: () => void requestClearance({ kind: "discard", paths: [f.path] }) },
                    ]
                  : [{ label: "Unstage file", combo: "u", run: () => void runAction("changes.unstage") }],
                f.path,
              );
            }}
          >
            <span className="mono st">{STATUS_LETTER[f.status]}</span>
            <span className="mono ell" title={f.path}>{f.path}</span>
            <Counts f={f} />
          </Strip>
        );
      })}
    </div>
  );
}

/**
 * Unstaged and staged files plus the commit composer. The Changes view shows it beside the diff;
 * History shows it in the dock when the uncommitted row is selected.
 */
export function ChangesPanel({ repo, info, bay, onOpen }: { repo: string; info: RepoInfo; bay: string; onOpen?: () => void }) {
  const status = useStatus(repo);
  const s = useChanges();
  const setBay = useApp((x) => x.setBay);
  const unstaged = status.data?.unstaged ?? [];
  const staged = status.data?.staged ?? [];
  const conflicted = status.data?.conflicted ?? [];
  const all = useMemo(() => [...unstaged.map((f) => ({ f, source: "unstaged" as const })), ...staged.map((f) => ({ f, source: "staged" as const }))], [unstaged, staged]);
  const index = all.findIndex((x) => x.f.path === s.path && x.source === s.source);
  const lastIndex = useRef(0);
  if (index >= 0) lastIndex.current = index;

  const files = useEditor((e) => e.files);
  const unsaved = useMemo(() => unsavedPaths(files, repo), [files, repo]);
  const editing = !!s.path && !!files[draftKey(repo, s.path)];

  // When the selected file leaves its list (staged, committed, discarded), stay at the same spot.
  useEffect(() => {
    if (!status.data) return;
    if (index < 0 && !editing) {
      const next = all[Math.min(lastIndex.current, all.length - 1)];
      s.selectFile(next?.f.path ?? null, next?.source ?? "unstaged");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.data, index, editing]);

  const filesNav = useNavList(
    "changes.files",
    bay,
    {
      move: (d) => {
        const i = step(index, d, all.length);
        if (i >= 0) s.selectFile(all[i]!.f.path, all[i]!.source);
        s.set({ focus: "files" });
      },
      edge: (w) => {
        const x = all[w === "top" ? 0 : all.length - 1];
        if (x) s.selectFile(x.f.path, x.source);
      },
      open: () => {
        onOpen?.();
        s.set({ focus: "diff" });
        setActiveNav("changes.diff");
      },
    },
    bay === "changes",
  );

  const total = new Set([...unstaged, ...staged, ...conflicted].map((f) => f.path)).size;
  const branch = info.head.branch ?? `detached ${info.head.oid?.slice(0, 7) ?? ""}`;

  return (
    <>
      <div className="lists">
        {status.isError && <ErrorStrip error={status.error} title="Could not read the working tree" onRetry={() => void status.refetch()} />}
        {status.isLoading && <Skeleton rows={4} height={26} />}
        {unsaved.length > 0 && (
          <>
            <PaneHeader title={`Unsaved edits · ${unsaved.length}`} />
            {unsaved.map((p) => (
              <Strip
                key={p}
                className="grid-file unsaved"
                selected={p === s.path && editing && index < 0}
                onClick={() => {
                  s.selectFile(p, "unstaged");
                  onOpen?.();
                }}
              >
                <i className="unsaved-dot" aria-hidden />
                <span className="mono ell" title={p}>{p}</span>
                <span className="m">not saved</span>
              </Strip>
            ))}
          </>
        )}
        {conflicted.length > 0 && (
          <>
            <PaneHeader title={`Conflicted · ${conflicted.length}`} tools={<Chip onClick={() => setBay("conflict")}>Resolve…</Chip>} />
            {conflicted.map((f) => (
              <Strip key={f.path} surface="fail" holder="var(--alert)" className="grid-file" onClick={() => setBay("conflict")}>
                <span className="mono st bad">U</span>
                <span className="mono ell">{f.path}</span>
                <span className="m">conflict</span>
              </Strip>
            ))}
          </>
        )}
        {status.data && (
          <>
            <PaneHeader
              className={conflicted.length || unsaved.length ? "gap" : ""}
              title={`Unstaged · ${unstaged.length}`}
              tools={
                <>
                  <Chip disabled={!unstaged.length} onClick={() => void stageAll()}>
                    Stage all <Kbd>A</Kbd>
                  </Chip>
                  <Chip disabled={!total} onClick={() => void runAction("stash.push")}>
                    Stash…
                  </Chip>
                </>
              }
            />
            <div {...filesNav} tabIndex={0} className="list-focus" aria-label="Unstaged and staged files">
              {unstaged.length ? <FileList files={unstaged} source="unstaged" label="Unstaged files" onOpen={onOpen} /> : <p className="rail-note">Nothing unstaged.</p>}
              <PaneHeader
                className="gap"
                title={`Staged · ${staged.length}`}
                tools={
                  <Chip disabled={!staged.length} onClick={() => void unstageAll()}>
                    Unstage all <Kbd combo="shift+u" />
                  </Chip>
                }
              />
              {staged.length ? <FileList files={staged} source="staged" label="Staged files" onOpen={onOpen} /> : <p className="rail-note">Nothing staged yet. Select a file and press S.</p>}
            </div>
          </>
        )}
      </div>
      <Composer branch={branch} stagedCount={staged.length} />
    </>
  );
}
