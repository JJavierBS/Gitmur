import { useEffect, useRef } from "react";
import { Chip, RefChip } from "../../components/Chip";
import { Card, Dock } from "../../components/Dock";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton, SkeletonLine } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useCommitDetail, useRefs } from "../../hooks/data";
import { step, useNavList } from "../../hooks/useListSelection";
import { setActiveNav } from "../../actions/nav";
import { runAction } from "../../actions/registry";
import { stamp } from "../../lib/time";
import { requestClearance } from "../../state/clearance";
import { branchHere, commitMenu } from "./commitActions";
import { Counts, STATUS_LETTER } from "./fileStatus";
import { useHistory } from "./store";

export function CommitDock({ repo, lane }: { repo: string; lane: number }) {
  const oid = useHistory((s) => s.oid);
  const file = useHistory((s) => s.file);
  const setFile = useHistory((s) => s.setFile);
  const diffOpen = useHistory((s) => s.diffOpen);
  const openDiff = useHistory((s) => s.openDiff);
  const closeDiff = useHistory((s) => s.closeDiff);
  const detail = useCommitDetail(repo, oid);
  const refs = useRefs(repo);
  const files = detail.data?.files ?? [];
  const cur = file && files.some((f) => f.path === file) ? file : null;
  const listRef = useRef<HTMLDivElement>(null);
  const idx = files.findIndex((f) => f.path === cur);

  const nav = useNavList("history.files", "history", {
    move: (d) => {
      const i = step(idx, d, files.length);
      if (i >= 0) setFile(files[i]!.path);
    },
    edge: (w) => files.length && setFile(files[w === "top" ? 0 : files.length - 1]!.path),
    open: () => {
      const path = cur ?? files[0]?.path;
      if (path) openDiff(path);
    },
  });

  useEffect(() => {
    const el = listRef.current?.querySelector(".sel");
    el?.scrollIntoView({ block: "nearest" });
  }, [cur]);

  if (!oid) return <Dock label="Commit detail"><EmptyState title="No commit selected">Move with j and k; the selected commit shows here.</EmptyState></Dock>;
  const d = detail.data;
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const localHere = (d?.refs ?? []).filter((r) => refs.data?.some((x) => x.short === r && x.kind === "local"));

  return (
    <Dock label="Commit detail" lane={lane}>
      <PaneHeader
        title={<span className="sr-only">Commit</span>}
        tools={
          <>
            <Chip onClick={() => void runAction("history.cherryPick")} title="Cherry-pick onto the current branch (C)">Cherry-pick</Chip>
            <Chip onClick={() => void requestClearance({ kind: "revert", oid })} title="Revert (V)">Revert</Chip>
            <Chip onClick={() => void branchHere(oid)} title="Branch here (B)">Branch here</Chip>
            <Chip aria-label="More commit actions" aria-haspopup="menu" onClick={(e) => openContextMenu({ clientX: e.currentTarget.getBoundingClientRect().left - 160, clientY: e.currentTarget.getBoundingClientRect().bottom + 4 }, commitMenu(oid, localHere), "Commit actions")}>
              <Icon name="more" size={14} />
            </Chip>
          </>
        }
      />
      {detail.isError ? (
        <ErrorStrip error={detail.error} title="Could not load the commit" onRetry={() => void detail.refetch()} />
      ) : (
        <Card key={oid} lane={lane} className="commit-card">
          {d ? (
            <>
              <h3>{d.summary}</h3>
              <div className="meta mono">
                {d.oid.slice(0, 7)} · {d.author.name} · {stamp(d.author.time)}
                {d.signed ? " · signed" : ""}
                <br />
                {d.parents.length ? `${d.parents.length > 1 ? "parents" : "parent"} ${d.parents.map((p) => p.slice(0, 7)).join(" ")}` : "root commit"}
                {d.refs.length > 0 && (
                  <>
                    {" · on "}
                    {d.refs.filter((r) => r !== "HEAD").slice(0, 3).join(", ")}
                  </>
                )}
              </div>
              {d.refs.length > 0 && (
                <div className="card-refs">
                  {d.refs.map((r) => (
                    <RefChip key={r} name={r} kind={r === "HEAD" ? "head" : refs.data?.find((x) => x.short === r)?.kind === "tag" ? "tag" : refs.data?.find((x) => x.short === r)?.kind === "remote" ? "remote" : "local"} />
                  ))}
                </div>
              )}
              {d.body && <p className="body">{d.body}</p>}
            </>
          ) : (
            <>
              <SkeletonLine width="80%" />
              <SkeletonLine width="50%" />
            </>
          )}
        </Card>
      )}
      <PaneHeader className="gap" title={`Files · ${files.length}`} tools={<span className="mono">{`+${add} −${del}`}</span>} />
      <div className="file-list" role="listbox" aria-label="Changed files" ref={listRef} tabIndex={0} {...nav}>
        {!d && detail.isLoading && <Skeleton rows={3} height={26} />}
        {files.map((f) => (
          <Strip
            key={f.path}
            role="option"
            aria-selected={f.path === cur}
            selected={f.path === cur}
            className="grid-file"
            onClick={() => {
              setActiveNav("history.files");
              if (diffOpen && f.path === cur) closeDiff();
              else openDiff(f.path);
            }}
          >
            <span className="mono st">{STATUS_LETTER[f.status]}</span>
            <span className="mono ell" title={f.path}>{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</span>
            <Counts f={f} />
          </Strip>
        ))}
      </div>
    </Dock>
  );
}
