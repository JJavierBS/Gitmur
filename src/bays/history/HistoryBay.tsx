import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { registerAction } from "../../actions/registry";
import { setActiveNav } from "../../actions/nav";
import { ChipGroup, RefChip } from "../../components/Chip";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Button } from "../../components/Button";
import { Dock } from "../../components/Dock";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Strip } from "../../components/Strip";
import { useRefs, useStatus } from "../../hooks/data";
import { step, useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { GraphRow, GraphScope, RefKind } from "../../ipc/types";
import { DEFAULT_GEOMETRY, graphColumnWidth, laneX, traceBranch } from "../../lib/graphGeometry";
import { laneVar } from "../../lib/lanes";
import { COLUMN, neighborTrack } from "../../lib/trackGeometry";
import { age, grouped } from "../../lib/time";
import { unsavedPaths, useEditor } from "../../state/editor";
import { useApp } from "../../state/app";
import { errorMessage } from "../../state/query";
import type { BayProps } from "../registry";
import { ChangesPanel } from "../changes/ChangesPanel";
import { useChanges } from "../changes/store";
import { WorkingDiff } from "../changes/WorkingDiff";
import { CommitDiff } from "./CommitDiff";
import { CommitDock } from "./CommitDock";
import { commitMenu } from "./commitActions";
import { GraphCell } from "./GraphCell";
import { HorizontalGraph } from "./HorizontalGraph";
import { summarizeRefs } from "./refSummary";
import { useHistory, type HistoryLayout } from "./store";
import { setVisibleRange, useGraph } from "./useGraph";
import { useLines } from "./useLines";
import { useScaledList } from "./useScaledList";
import { headLink, summarizeStatus, WipRow } from "./WipRow";

const STRIDE = DEFAULT_GEOMETRY.rowHeight;
const SCOPES: { value: GraphScope; label: string; title: string }[] = [
  { value: "all", label: "All", title: "Every branch, remote and tag" },
  { value: "current", label: "Current", title: "Only what HEAD can reach" },
  { value: "mine", label: "Mine", title: "Commits you authored" },
];
const LAYOUTS: { value: HistoryLayout; label: string; title: string }[] = [
  { value: "vertical", label: "Vertical", title: "One commit per row (H)" },
  { value: "horizontal", label: "Horizontal", title: "One line per branch, from the commit it started at (H)" },
];
/** Empty columns after the newest commit, so the label of a branch that just started fits. */
const TRAILING_COLUMNS = 5;
const SCOPE_TITLE: Record<GraphScope, string> = { all: "all branches", current: "this branch", mine: "your commits" };

export let focusHistorySearch: (() => void) | null = null;

function firstName(n: string) {
  return n.split(/\s+/)[0] ?? n;
}

const HistoryRow = function HistoryRow({ row, index, selected, cocked, fresh, marked, graphW, kinds, onPick, onMenu }: {
  row: GraphRow | undefined;
  index: number;
  selected: boolean;
  cocked: boolean;
  fresh: boolean;
  marked: boolean;
  graphW: number;
  kinds: Map<string, RefKind>;
  onPick: (i: number) => void;
  onMenu: (e: React.MouseEvent, i: number) => void;
}) {
  if (!row)
    return (
      <div className="hrow" aria-hidden>
        <div className="strip hist grid-hist loading-strip">
          <i className="holder" />
          <span />
          <span className="skeleton-line" style={{ width: `${30 + ((index * 29) % 40)}%` }} />
        </div>
      </div>
    );
  const { chip, more } = summarizeRefs(row.refs, kinds);
  return (
    <div className="hrow">
      <Strip
        id={`hrow-${index}`}
        role="row"
        aria-rowindex={index + 1}
        aria-selected={selected}
        lane={row.color}
        selected={selected}
        cocked={cocked}
        changed={fresh}
        className={`hist grid-hist ${row.color === 0 ? "trunk" : ""}`}
        style={{ "--node-x": `${laneX(row.lane, DEFAULT_GEOMETRY)}px` } as React.CSSProperties}
        onClick={() => onPick(index)}
        onContextMenu={(e) => onMenu(e, index)}
      >
        <span role="gridcell" />
        <span role="gridcell" className="msg ell" title={`${row.summary}\n${row.shortOid}`}>
          {marked && <i className="mark" title="Marked (Space)" />}
          {chip && <RefChip name={chip.name} kind={chip.kind} remote={chip.remote ?? undefined} title={row.refs.join(", ")} />}
          {more > 0 && (
            <span className="ref-more mono" title={row.refs.join(", ")}>
              +{more}
            </span>
          )}
          {row.summary}
        </span>
        <span role="gridcell" className="ell c-author" title={`${row.authorName} <${row.authorEmail}>`}>
          {firstName(row.authorName)}
        </span>
        <span role="gridcell" className="age">
          {age(row.time)}
        </span>
      </Strip>
      <GraphCell row={row} width={graphW} />
      {cocked && <i className="head-ring" style={{ "--node-x": `${laneX(row.lane, DEFAULT_GEOMETRY)}px`, "--h": laneVar(row.color) } as React.CSSProperties} aria-hidden />}
    </div>
  );
};

const GROWTH_LIMIT = 12;

/**
 * Counts how many rows a commit, pull or merge just added on top, so the list can slide down by
 * that much. Zero on first load, scope changes and large rewrites.
 */
function useGrowth(view: string, total: number | null): { by: number; run: number } {
  const last = useRef({ view, total });
  const [grown, setGrown] = useState({ by: 0, run: 0 });
  useLayoutEffect(() => {
    const prev = last.current;
    if (total === null) return;
    last.current = { view, total };
    const by = prev.view === view && prev.total !== null ? total - prev.total : 0;
    if (by > 0 && by <= GROWTH_LIMIT) setGrown((g) => ({ by, run: g.run + 1 }));
  }, [view, total]);
  return grown;
}

/** Repositories whose uncommitted row was already offered as the starting selection. */
const greeted = new Set<string>();

export function HistoryBay({ repo, info }: BayProps) {
  const scope = useHistory((s) => s.scope);
  const setScope = useHistory((s) => s.setScope);
  const layout = useHistory((s) => s.layout);
  const setLayout = useHistory((s) => s.setLayout);
  const horizontal = layout === "horizontal";
  const sel = useHistory((s) => s.row);
  const selOid = useHistory((s) => s.oid);
  const select = useHistory((s) => s.select);
  const fresh = useHistory((s) => s.fresh);
  const marked = useHistory((s) => s.marked);
  const toggleMark = useHistory((s) => s.toggleMark);
  const jump = useHistory((s) => s.jump);
  const jumpTo = useHistory((s) => s.jumpTo);
  const dockOpen = useApp((s) => s.dockOpen);
  const wip = useHistory((s) => s.wip);
  const selectWip = useHistory((s) => s.selectWip);
  const diffOpen = useHistory((s) => s.diffOpen);
  const openDiff = useHistory((s) => s.openDiff);
  const closeDiff = useHistory((s) => s.closeDiff);
  const file = useHistory((s) => s.file);
  const wipPath = useChanges((s) => s.path);
  const status = useStatus(repo).data;
  const drafts = useEditor((s) => s.files);
  const unsaved = useMemo(() => unsavedPaths(drafts, repo).length, [drafts, repo]);
  const pending = useMemo(() => summarizeStatus(status), [status]);
  const hasWork = pending.files + unsaved > 0;
  const { cache, snap } = useGraph(repo, scope);
  const refs = useRefs(repo);
  const total = snap.total ?? 0;
  const parent = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState<{ open: boolean; q: string; rows: number[]; at: number; busy: boolean; error: string | null }>({ open: false, q: "", rows: [], at: -1, busy: false, error: null });

  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const listRef = useCallback((el: HTMLDivElement | null) => {
    parent.current = el;
    setListEl(el);
  }, []);
  const v = useScaledList({ count: horizontal && total ? total + TRAILING_COLUMNS : total, stride: horizontal ? COLUMN : STRIDE, overscan: horizontal ? 8 : 16, el: listEl, axis: horizontal ? "x" : "y" });
  const { items } = v;
  const clampRow = (i: number) => Math.max(0, Math.min(Math.max(0, total - 1), i));
  const first = horizontal ? clampRow(total - 1 - v.last) : v.first;
  const last = horizontal ? clampRow(total - 1 - v.first) : v.last;
  const scrollToIndex = v.scrollToIndex;
  const reveal = useCallback((row: number, align: "auto" | "center" = "auto") => scrollToIndex(horizontal ? total - 1 - row : row, align), [scrollToIndex, horizontal, total]);
  const tracks = useLines(repo, scope, snap.generation, first, horizontal);
  useEffect(() => {
    setVisibleRange(repo, scope, first, last);
    void cache.ensure(first, last);
  }, [cache, repo, scope, first, last]);

  const kinds = useMemo(() => new Map((refs.data ?? []).map((r) => [r.short, r.kind])), [refs.data]);
  const graphW = graphColumnWidth(snap.maxLanes);
  const headOid = info.head.oid;

  const committedFrom = useRef<string | null>(null);
  const go = useCallback(
    (i: number, align: "auto" | "center" = "auto") => {
      if (i < 0 || i >= total) return;
      committedFrom.current = null;
      select(i, cache.getRow(i)?.oid ?? null);
      reveal(i, align);
    },
    [cache, select, total, reveal],
  );

  // The horizontal graph opens at the selection and stays at the newest commit while you are there.
  const placedIn = useRef<HTMLElement | null>(null);
  const atNewest = useRef(false);
  const ready = v.viewport > 0 && total > 0;
  useLayoutEffect(() => {
    if (!listEl || !ready) return;
    if (placedIn.current !== listEl) {
      const opening = placedIn.current === null;
      placedIn.current = listEl;
      if (horizontal || !opening) reveal(wip ? 0 : sel, "center");
    } else if (horizontal && atNewest.current) scrollToIndex(total + TRAILING_COLUMNS - 1);
    // Only a new list, its size or its length place it again; scrolling and selecting do not.
  }, [listEl, ready, total, v.viewport]);
  useEffect(() => {
    atNewest.current = horizontal && v.atEnd;
  }, [horizontal, v.offset, v.atEnd]);

  // Keep the selected oid in sync once its chunk lands, and follow it across layout rebuilds.
  const lastGen = useRef(snap.generation);
  useEffect(() => {
    if (!headOid || !committedFrom.current || headOid === committedFrom.current) return;
    committedFrom.current = null;
    jumpTo(headOid);
  }, [headOid, jumpTo]);

  useEffect(() => {
    if (!status) return;
    const first = !greeted.has(repo);
    greeted.add(repo);
    if (hasWork) {
      if (first && !useHistory.getState().jump) selectWip();
    } else if (useHistory.getState().wip) {
      // Either a commit, whose new HEAD arrives a moment after the clean status, or a discard.
      committedFrom.current = headOid;
      select(0, null);
      if (headOid) jumpTo(headOid);
    }
  }, [repo, status, hasWork, headOid, select, selectWip, jumpTo]);

  useEffect(() => {
    const genChanged = lastGen.current !== null && snap.generation !== lastGen.current;
    lastGen.current = snap.generation;
    if (genChanged && selOid) {
      void api.rowOfCommit(repo, scope, selOid).then((r) => {
        if (r !== null) select(r, selOid);
        else go(0);
      });
      return;
    }
    const r = cache.getRow(sel);
    if (!wip && r && !selOid) select(sel, r.oid);
  }, [wip, snap.version, snap.generation, cache, sel, selOid, select, repo, scope, go]);

  useEffect(() => {
    if (!jump) return;
    void api.rowOfCommit(repo, scope, jump).then((r) => {
      jumpTo(null);
      if (r !== null) {
        void cache.ensure(r, r).then(() => {
          select(r, jump);
          reveal(r, "center");
        });
      }
    });
  }, [jump, repo, scope, cache, go, jumpTo, reveal]);

  const nav = useNavList(
    "history.graph",
    "history",
    {
      move: (d) => {
        if (horizontal && !wip) {
          const to = neighborTrack(tracks.nodeOf, sel, d > 0 ? 1 : -1, first, last);
          if (to !== null) go(to);
          else if (d < 0 && hasWork) selectWip();
          return;
        }
        if (wip) d > 0 && go(0);
        else if (d < 0 && sel === 0 && hasWork) selectWip();
        else go(step(sel, d, total));
      },
      edge: (w) => go(w === "top" ? 0 : total - 1),
      open: () => {
        useApp.getState().toggleDock(true);
        setActiveNav(wip ? "changes.files" : "history.files");
        document.querySelector<HTMLElement>(wip ? ".list-focus" : ".file-list")?.focus();
      },
      toggle: () => selOid && toggleMark(selOid),
    },
    true,
  );

  useEffect(() => {
    if (!diffOpen) setActiveNav("history.graph");
  }, [diffOpen]);

  const runSearch = useCallback(
    async (q: string, dir: 1 | -1 = 1) => {
      if (!q.trim()) return;
      if (search.q === q && search.rows.length) {
        const at = (search.at + dir + search.rows.length) % search.rows.length;
        setSearch((s) => ({ ...s, at }));
        void cache.ensure(search.rows[at]!, search.rows[at]!).then(() => go(search.rows[at]!, "center"));
        return;
      }
      setSearch((s) => ({ ...s, busy: true, error: null }));
      try {
        const res = await api.searchCommits(repo, scope, q, 1000);
        const rows = res.map((r) => r.row).sort((a, b) => a - b);
        const at = Math.max(0, rows.findIndex((r) => r >= sel));
        setSearch((s) => ({ ...s, q, rows, at: rows.length ? at : -1, busy: false }));
        if (rows.length) void cache.ensure(rows[at]!, rows[at]!).then(() => go(rows[at]!, "center"));
      } catch (e) {
        setSearch((s) => ({ ...s, busy: false, error: errorMessage(e) }));
      }
    },
    [repo, scope, sel, search, cache, go],
  );

  useEffect(() => {
    focusHistorySearch = () => {
      setSearch((s) => ({ ...s, open: true }));
      setTimeout(() => searchInput.current?.select(), 0);
    };
    const off = registerAction([
      { id: "history.nextMatch", title: "Next search match", group: "History", bay: "history", shortcut: "n", hidden: true, enabled: () => search.rows.length > 0, run: () => void runSearch(search.q, 1) },
      { id: "history.prevMatch", title: "Previous search match", group: "History", bay: "history", shortcut: "shift+n", hidden: true, enabled: () => search.rows.length > 0, run: () => void runSearch(search.q, -1) },
    ]);
    return () => {
      focusHistorySearch = null;
      off();
    };
  }, [search, runSearch]);

  const nodeOf = tracks.nodeOf;
  useEffect(() => {
    if (!horizontal) return;
    const along = (side: "older" | "newer") => {
      const to = nodeOf(sel)?.[side] ?? null;
      if (wip) go(0);
      else if (to !== null) go(to);
    };
    return registerAction([
      { id: "history.older", title: "Older commit on the line, then the one it branched from", group: "History", bay: "history", hidden: true, shortcut: "arrowleft", run: () => along("older") },
      { id: "history.newer", title: "Newer commit on the line, then the merge that took it", group: "History", bay: "history", hidden: true, shortcut: "arrowright", run: () => along("newer") },
    ]);
  }, [horizontal, nodeOf, sel, wip, go]);

  const onMenu = (e: React.MouseEvent, i: number) => {
    const r = cache.getRow(i);
    if (!r) return;
    go(i);
    const locals = r.refs.filter((x) => kinds.get(x) === "local");
    openContextMenu(e, commitMenu(r.oid, locals), `Commit ${r.shortOid}`);
  };

  const selRow = cache.getRow(sel);
  const trace = !horizontal && !wip && selRow && items.length && sel >= first && sel <= last ? traceBranch((i) => cache.getRow(i), sel, first, last) : null;
  const traceTop = items.find((it) => it.index === sel)?.top ?? 0;
  const grown = useGrowth(`${repo}:${scope}`, snap.total);
  const link = hasWork && !horizontal ? headLink((i) => cache.getRow(i), headOid, Math.min(total, 400)) : null;
  const shownPath = diffOpen ? (wip ? wipPath : file) : null;
  const back = (
    <Button size="sm" keyLabel="Esc" onClick={closeDiff}>
      Back to graph
    </Button>
  );
  return (
    <div className={`bay-grid history ${dockOpen ? "with-dock" : ""}`} style={{ "--graph-w": `${horizontal ? 44 : graphW}px` } as React.CSSProperties}>
      <section className="pane" aria-label="History">
        <PaneHeader
          title={`History of ${SCOPE_TITLE[scope]}`}
          tools={
            <>
              <ChipGroup label="Layout" value={layout} onChange={setLayout} options={LAYOUTS} />
              <ChipGroup label="Scope" value={scope} onChange={setScope} options={SCOPES} />
            </>
          }
        />
        {search.open && (
          <form
            className="hist-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(search.q || searchInput.current!.value, (e.nativeEvent as SubmitEvent & { shiftKey?: boolean }).shiftKey ? -1 : 1);
            }}
          >
            <Icon name="search" size={14} />
            <input
              ref={searchInput}
              aria-label="Search commits"
              placeholder="Message, author, SHA or ref"
              defaultValue={search.q}
              onChange={(e) => setSearch((s) => ({ ...s, q: e.target.value, rows: [], at: -1 }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runSearch(e.currentTarget.value, e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearch((s) => ({ ...s, open: false }));
                  parent.current?.focus();
                }
              }}
              spellCheck={false}
            />
            <span className="mono faint" aria-live="polite">
              {search.busy ? "searching…" : search.error ? search.error : search.rows.length ? `${search.at + 1} of ${grouped(search.rows.length)}` : search.q && search.at === -1 && !search.rows.length ? "Enter to search" : ""}
            </span>
            <span className="faint">
              <Kbd>Enter</Kbd> next · <Kbd combo="shift+enter" /> previous · <Kbd>Esc</Kbd>
            </span>
          </form>
        )}
        {hasWork && <WipRow summary={pending} unsaved={unsaved} lane={link?.lane ?? 0} tail={!horizontal} selected={wip} onPick={selectWip} />}
        {cache.errorOf(cache.chunkIndexOf(first)) ? (
          <ErrorStrip error={cache.errorOf(cache.chunkIndexOf(first))} title="Could not load history" onRetry={() => cache.reset()} />
        ) : snap.total === 0 ? (
          <div className="empty" role="status">
            <p className="empty-title">{scope === "mine" ? "No commits by you here" : "No commits yet"}</p>
            <div className="empty-body">{scope === "mine" ? "Switch to All to see everyone's history." : "Stage files in Changes (2) and commit with Ctrl+Enter; the first commit starts the graph."}</div>
          </div>
        ) : horizontal ? (
          <>
            {!!tracks.error && <ErrorStrip error={tracks.error} title="Could not lay out the branches" onRetry={tracks.retry} />}
            <div
              key="horizontal"
              ref={listRef}
              className="tracks-list"
              role="listbox"
              aria-label="Commits by branch"
              aria-orientation="horizontal"
              aria-activedescendant={!wip && selRow ? `hrow-${sel}` : undefined}
              tabIndex={0}
              {...nav}
            >
              {/* The scroll range exists before the branches load, so the list can open at the newest commit. */}
              <div className="tracks-range" style={{ width: v.totalSize }} />
              {tracks.lines && (
                <HorizontalGraph
                  el={listEl}
                  data={tracks.lines}
                  nodeOf={nodeOf}
                  rowOf={(i) => (tracks.lines?.generation === snap.generation ? cache.getRow(i) : undefined)}
                  items={items}
                  totalSize={v.totalSize}
                  offset={v.offset}
                  viewport={v.viewport}
                  selected={wip ? null : sel}
                  headOid={headOid}
                  kinds={kinds}
                  fresh={fresh}
                  marked={marked}
                  onPick={go}
                  onMenu={onMenu}
                />
              )}
            </div>
          </>
        ) : (
          <div
            key="vertical"
            ref={listRef}
            className="hist-list"
            role="grid"
            aria-label="Commits"
            aria-rowcount={total}
            aria-activedescendant={selRow ? `hrow-${sel}` : undefined}
            tabIndex={0}
            {...nav}
          >
            <div style={{ height: v.totalSize, position: "relative", overflow: "hidden", "--grow": `${-grown.by * STRIDE}px` } as React.CSSProperties} className={grown.run ? `grow-${grown.run % 2}` : undefined}>
              {trace && selRow && (
                <svg className="trace" style={{ transform: `translateY(${traceTop}px)`, "--h": laneVar(selRow.color) } as React.CSSProperties} aria-hidden>
                  {trace.up && <path className="trace-glow" d={trace.up} />}
                  {trace.down && <path className="trace-glow" d={trace.down} />}
                </svg>
              )}
              {link?.clear && first === 0 && link.row > 0 && items[0] && (
                <svg className="trace" style={{ transform: `translateY(${items[0].top}px)` }} aria-hidden>
                  <path className="wip-line" d={`M${laneX(link.lane, DEFAULT_GEOMETRY)} 0V${link.row * STRIDE + STRIDE / 2}`} />
                </svg>
              )}
              {items.map((it) => {
                const r = cache.getRow(it.index);
                return (
                  <div key={it.index} className="hrow-pos" style={{ transform: `translateY(${it.top}px)` }}>
                    <HistoryRow
                      row={r}
                      index={it.index}
                      selected={!wip && it.index === sel}
                      cocked={!!r && r.oid === headOid}
                      fresh={!!r && fresh.has(r.oid)}
                      marked={!!r && marked.has(r.oid)}
                      graphW={graphW}
                      kinds={kinds}
                      onPick={go}
                      onMenu={onMenu}
                    />
                  </div>
                );
              })}
              {trace && selRow && (
                <svg key={selRow.oid} className="trace trace-over" style={{ transform: `translateY(${traceTop}px)` }} aria-hidden>
                  {trace.down && <path className="trace-pulse" pathLength={1} d={trace.down} />}
                </svg>
              )}
            </div>
          </div>
        )}
        {shownPath && (
          <div className="diff-cover" role="region" aria-label={`Changes in ${shownPath}`}>
            {wip ? <WorkingDiff repo={repo} bay="history" tools={back} /> : selOid && <CommitDiff repo={repo} oid={selOid} path={shownPath} back={back} />}
          </div>
        )}
      </section>
      {dockOpen &&
        (wip ? (
          <Dock label="Uncommitted changes" className="wip-dock">
            <ChangesPanel repo={repo} info={info} bay="history" onOpen={() => openDiff(null)} />
          </Dock>
        ) : (
          <CommitDock repo={repo} lane={(horizontal ? nodeOf(sel)?.color : undefined) ?? selRow?.color ?? 0} />
        ))}
    </div>
  );
}
