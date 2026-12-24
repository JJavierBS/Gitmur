import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Chip } from "../../components/Chip";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useAccounts, useBranchColors, useRefs } from "../../hooks/data";
import { useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { Account, BoardCard, Cached, IssueBoard as BoardData } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { requestClearance } from "../../state/clearance";
import { errorKind, errorMessage, queryClient } from "../../state/query";
import { toast } from "../../state/toast";
import { moveHorizontal, moveVertical, reconcileSelection, who } from "../pulls/model";
import { checkoutBranch } from "../pulls/PrReview";
import { ForgeBadge } from "../pulls/PrStrip";
import { useBoardFlip } from "../pulls/PullsBay";
import { forgeKeys, refreshForge, useIssueBoard } from "../pulls/queries";
import type { BayProps } from "../registry";
import { applyMove, AUTO, buildColumns, matches, pickProject, planMove, type Move } from "./board";
import { defaultBranch, IssueDock, LabelChip } from "./IssueDock";
import { ConnectForge, IssueFilters, ListNotes, menuBelow, ViewSwitch } from "./IssueTools";
import { issueCommands, issueKey, useIssues } from "./store";

export function IssueBoard({ repo, info }: BayProps) {
  const filter = useIssues((s) => s.filter);
  const selected = useIssues((s) => s.selected);
  const dockOpen = useIssues((s) => s.dockOpen);
  const source = useIssues((s) => s.sources[repo]);
  const { select, openIssue, closeDock, setSource } = useIssues.getState();
  const accounts = useAccounts();
  const refs = useRefs(repo);
  const board = useIssueBoard(repo);
  const boardRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<{ key: string; over: string | null } | null>(null);

  const boards = useMemo(() => board.data?.items ?? [], [board.data]);
  const projects = useMemo(() => boards.flatMap((b) => b.projects), [boards]);
  const project = useMemo(() => pickProject(boards, source), [boards, source]);
  const columns = useMemo(() => buildColumns(boards, project, (c) => matches(c, filter, accounts.data)), [boards, project, filter, accounts.data]);
  const keyCols = useMemo(() => columns.map((c) => c.cards.map((x) => issueKey(x.issue))), [columns]);
  const labels = useMemo(() => [...new Set(boards.flatMap((b) => b.cards.flatMap((c) => c.issue.labels.map((l) => l.name))))].sort(), [boards]);
  const cardOf = (key: string | null) => columns.flatMap((c) => c.cards).find((c) => issueKey(c.issue) === key) ?? null;
  const current = cardOf(selected);
  const dragged = drag ? cardOf(drag.key) : null;

  const prevCols = useRef<string[][]>([]);
  useEffect(() => {
    if (!board.data) return;
    const now = useIssues.getState().selected;
    const next = reconcileSelection(prevCols.current, keyCols, now);
    if (next !== now) select(next);
    prevCols.current = keyCols;
  }, [board.data, keyCols, select]);

  useEffect(() => {
    if (selected) document.getElementById(`issue-${selected}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  // Which issues have a branch is worked out with the board, so a new local branch needs a fresh one.
  const branches = refs.data?.flatMap((r) => (r.kind === "local" ? [r.short] : [])).sort().join("\n");
  const seenBranches = useRef(branches);
  useEffect(() => {
    if (seenBranches.current !== undefined && branches !== undefined && seenBranches.current !== branches) void queryClient.invalidateQueries({ queryKey: forgeKeys.issueBoard(repo) });
    seenBranches.current = branches ?? seenBranches.current;
  }, [branches, repo]);

  useBoardFlip(boardRef, keyCols.map((c) => c.join(",")).join("|"));

  const startBranch = async (card: BoardCard) => {
    const { forge, number, linkedBranch } = card.issue;
    if (linkedBranch) return checkoutBranch(repo, linkedBranch);
    try {
      const { suggestedBranch } = await api.issueDetail(repo, forge, number);
      await requestClearance({ kind: "createBranch", name: suggestedBranch, from: defaultBranch(refs.data, info), checkout: true });
    } catch (e) {
      toast(errorMessage(e), "danger");
    }
  };

  const run = async (card: BoardCard, move: Move) => {
    if (move.kind === "branch") return startBranch(card);
    const { forge, number } = card.issue;
    const key = forgeKeys.issueBoard(repo);
    await queryClient.cancelQueries({ queryKey: key });
    const replace = (next: BoardCard) =>
      queryClient.setQueryData<Cached<BoardData[]>>(key, (old) => old && { ...old, items: old.items.map((b) => (b.forge === forge ? { ...b, cards: b.cards.map((c) => (c.issue.number === number ? next : c)) } : b)) });
    replace(applyMove(card, move));
    try {
      if (move.kind === "status") await api.moveIssue(repo, forge, move.to);
      else {
        await api.setIssueState(repo, forge, number, move.kind === "close" ? "closed" : "open");
        toast(`${move.kind === "close" ? "Closed" : "Reopened"} #${number}`, "good");
        void queryClient.invalidateQueries({ queryKey: forgeKeys.issue(repo, forge, number) });
      }
    } catch (e) {
      replace(card);
      toast(`#${number} did not move: ${errorMessage(e)}`, "danger");
    }
    void refreshForge(repo, "issues");
  };

  /** Moves the selected card to the nearest column on that side that can take it. */
  const shift = (delta: -1 | 1) => {
    if (!current) return;
    const from = columns.findIndex((c) => c.cards.includes(current));
    for (let i = from + delta; i >= 0 && i < columns.length; i += delta) {
      const move = planMove(current, columns[i]!.id, project);
      if (move) return void run(current, move);
    }
  };

  issueCommands.current = {
    work: () => current && void startBranch(current),
    comment: () => {
      if (!current) return;
      openIssue(issueKey(current.issue));
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".issue-dock .reply-trigger")?.click());
    },
    toggleState: () => current && void run(current, { kind: current.issue.state === "open" ? "close" : "reopen" }),
    browser: () => current && void api.openExternal(current.issue.url),
    search: () => searchRef.current?.focus(),
    column: (d) => select(moveHorizontal(keyCols, useIssues.getState().selected, d)),
    shift,
  };

  const nav = useNavList(
    "issues.board",
    "issues",
    {
      move: (d) => select(moveVertical(keyCols, useIssues.getState().selected, d)),
      edge: (w) => {
        const col = keyCols.find((c) => selected && c.includes(selected)) ?? keyCols.find((c) => c.length);
        if (col?.length) select(w === "top" ? col[0]! : col[col.length - 1]!);
      },
      open: () => selected && openIssue(selected),
    },
    true,
  );

  const onMenu = (e: React.MouseEvent, card: BoardCard) => {
    const key = issueKey(card.issue);
    select(key);
    const moves = columns.flatMap((c) => {
      const move = planMove(card, c.id, project);
      return move ? [{ label: move.kind === "branch" ? `Move to ${c.title} (new branch)` : `Move to ${c.title}`, run: () => void run(card, move) }] : [];
    });
    const { pull } = card;
    openContextMenu(
      e,
      [
        { label: "Open issue", combo: "enter", run: () => openIssue(key) },
        { label: "Open in browser", combo: "o", run: () => void api.openExternal(card.issue.url) },
        ...(pull ? [{ label: `Open pull request #${pull.number} in browser`, run: () => void api.openExternal(pull.url) }] : []),
        ...moves.map((m, i) => ({ ...m, separated: i === 0 })),
      ],
      `#${card.issue.number}`,
    );
  };

  const sourceMenu = (e: React.MouseEvent) =>
    menuBelow(e, [...projects.map((p) => ({ label: p.title, run: () => setSource(repo, p.id) })), { label: "Automatic status", run: () => setSource(repo, AUTO), separated: true }], "Board columns");

  const noAccount = (accounts.data && !accounts.data.length) || errorKind(board.error) === "noAccount";
  const showDock = dockOpen && !!current && !noAccount;

  let body: React.ReactNode;
  if (noAccount) body = <ConnectForge />;
  else if (board.isError && !board.data) body = <ErrorStrip error={board.error} title="Could not load issues" onRetry={() => void board.refetch()} />;
  else
    body = (
      <>
        {board.data && <ListNotes data={board.data} onRetry={() => void board.refetch()} />}
        <div ref={boardRef} className="issue-board" role="listbox" aria-label="Issues board" aria-activedescendant={current ? `issue-${selected}` : undefined} tabIndex={0} {...nav}>
          {columns.map((c) => {
            const move = dragged && planMove(dragged, c.id, project);
            return (
              <div
                key={c.id}
                className={`issue-col ${move ? "can-drop" : ""} ${move && drag?.over === c.id ? "drop-over" : ""}`}
                role="group"
                aria-labelledby={`issuecol-${c.id}`}
                onDragOver={(e) => {
                  if (!move) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (drag?.over !== c.id) setDrag((d) => d && { ...d, over: c.id });
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag((d) => (d?.over === c.id ? { ...d, over: null } : d));
                }}
                onDrop={(e) => {
                  if (!move || !dragged) return;
                  e.preventDefault();
                  setDrag(null);
                  void run(dragged, move);
                }}
              >
                <div className="pr-col-h" id={`issuecol-${c.id}`}>
                  <span className="ell">{c.title}</span>
                  <span className="mono">{board.data ? c.cards.length : ""}</span>
                </div>
                <div className="issue-col-cards">
                  {!board.data ? (
                    <Skeleton rows={2} height={74} label="Loading issues" />
                  ) : (
                    c.cards.map((card) => {
                      const key = issueKey(card.issue);
                      return (
                        <IssueCard
                          key={key}
                          card={card}
                          selected={key === selected}
                          dragging={drag?.key === key}
                          accounts={accounts.data}
                          showForge={!project && boards.length > 1}
                          onPick={() => openIssue(key)}
                          onMenu={(e) => onMenu(e, card)}
                          onDrag={(on) => {
                            if (on) select(key);
                            setDrag(on ? { key, over: null } : null);
                          }}
                        />
                      );
                    })
                  )}
                  {board.data && !c.cards.length && <div className="pr-col-empty">{move?.kind === "branch" ? "Drop to start a branch." : "Nothing here."}</div>}
                </div>
              </div>
            );
          })}
        </div>
        {board.data && <BoardFoot boards={boards} automatic={!project} readOnly={!!project && !project.canEdit} />}
      </>
    );

  return (
    <div className={`bay-grid issues-board-grid ${showDock ? "with-dock" : ""}`}>
      <section className="pane issues-pane" aria-label="Issues">
        <PaneHeader
          title="Issues"
          tools={
            <>
              <ViewSwitch />
              <span className="tool-gap" />
              {projects.length > 0 && (
                <Chip onClick={sourceMenu} aria-haspopup="menu" title="Where the columns come from">
                  {project ? project.title : "Automatic status"}
                </Chip>
              )}
              <IssueFilters labels={labels} searchRef={searchRef} onLeave={() => boardRef.current?.focus()} />
              <Button size="sm" variant="quiet" icon="fetch" combo="r" loading={board.isFetching && !!board.data} onClick={() => void board.refetch()} title="Refresh issues" aria-label="Refresh issues" />
            </>
          }
        />
        {body}
      </section>
      {showDock && <IssueDock repo={repo} info={info} issue={current.issue} accounts={accounts.data} onClose={closeDock} />}
    </div>
  );
}

function BoardFoot({ boards, automatic, readOnly }: { boards: BoardData[]; automatic: boolean; readOnly: boolean }) {
  const cut = boards.find((b) => b.cards.filter((c) => c.issue.state === "open").length < b.openTotal);
  const blocked = boards.some((b) => !b.projectAccess);
  return (
    <footer className="pr-foot">
      <span>
        {readOnly
          ? "Your account can read this project but not change it."
          : !automatic
            ? "Moving a card changes its status in the GitHub project."
            : blocked
              ? "Status follows branches, pull requests and assignees. To use a GitHub project's columns, give the token access to Projects."
              : "Status follows branches, pull requests and assignees. Link a GitHub project to use its columns."}
      </span>
      <span className="sp" />
      {cut && <span>Latest {cut.cards.filter((c) => c.issue.state === "open").length} of {cut.openTotal} open</span>}
    </footer>
  );
}

function IssueCard({ card, selected, dragging, accounts, showForge, onPick, onMenu, onDrag }: { card: BoardCard; selected: boolean; dragging: boolean; accounts: Account[] | undefined; showForge: boolean; onPick: () => void; onMenu: (e: React.MouseEvent) => void; onDrag: (on: boolean) => void }) {
  const { issue, pull } = card;
  const colors = useBranchColors();
  const key = issueKey(issue);
  const branch = issue.linkedBranch ?? pull?.branch ?? null;
  return (
    <Strip
      id={`issue-${key}`}
      data-flip-key={key}
      role="option"
      aria-selected={selected}
      surface="pr"
      holder={branch ? laneVar(colors.of(branch)) : "var(--edge-strong)"}
      selected={selected}
      dim={dragging}
      className={`pr-strip issue-strip ${branch ? "" : "no-branch"}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `#${issue.number}`);
        onDrag(true);
      }}
      onDragEnd={() => onDrag(false)}
      onClick={onPick}
      onContextMenu={onMenu}
    >
      <div className="pr-top">
        <span className="pr-title">
          <b className="pr-num">#{issue.number}</b> {issue.title}
        </span>
        {showForge && <ForgeBadge forge={issue.forge} />}
      </div>
      {issue.labels.length > 0 && (
        <div className="issue-card-labels">
          {issue.labels.map((l) => (
            <LabelChip key={l.name} label={l} />
          ))}
        </div>
      )}
      {branch && (
        <div className="pr-branch m">
          <span className="ell">{branch}</span>
        </div>
      )}
      {(issue.assignees.length > 0 || pull) && (
        <div className="pr-status">
          <span className="ell">{issue.assignees.map((a) => who(a, issue.forge, accounts)).join(", ")}</span>
          {pull && (
            <span className="issue-pull" title={pull.title}>
              <Icon name="merge" size={13} /> #{pull.number}
              {pull.draft ? " draft" : ""}
            </span>
          )}
        </div>
      )}
    </Strip>
  );
}
