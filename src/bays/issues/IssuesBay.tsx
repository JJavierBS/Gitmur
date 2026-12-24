import { useEffect, useMemo, useRef, useState } from "react";
import { ChipGroup } from "../../components/Chip";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useAccounts, useBranchColors } from "../../hooks/data";
import { step, useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { Account, Issue, IssueState } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { age } from "../../lib/time";
import { errorKind } from "../../state/query";
import { FORGE_LABEL, who } from "../pulls/model";
import { useIssueList } from "../pulls/queries";
import type { BayProps } from "../registry";
import { IssueBoard } from "./IssueBoard";
import { IssueDock, LabelChip } from "./IssueDock";
import { ConnectForge, IssueFilters, ListNotes, ViewSwitch } from "./IssueTools";
import { issueCommands, issueKey, useIssues } from "./store";
import "./issues.css";
import "../pulls/pulls.css";

export function IssuesBay(props: BayProps) {
  return useIssues((s) => s.view) === "board" ? <IssueBoard {...props} /> : <IssueList {...props} />;
}

function IssueList({ repo, info }: BayProps) {
  const filter = useIssues((s) => s.filter);
  const selected = useIssues((s) => s.selected);
  const { setState, select } = useIssues.getState();
  const accounts = useAccounts();
  const list = useIssueList(repo, filter);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [labels, setLabels] = useState<string[]>([]);

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  useEffect(() => {
    if (!list.data) return;
    setLabels((prev) => [...new Set([...prev, ...items.flatMap((i) => i.labels.map((l) => l.name))])].sort());
    const keys = items.map(issueKey);
    const cur = useIssues.getState().selected;
    if (!cur || !keys.includes(cur)) select(keys[0] ?? null);
  }, [list.data, items, select]);

  useEffect(() => {
    if (selected) document.getElementById(`issue-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const index = items.findIndex((i) => issueKey(i) === selected);
  const nav = useNavList(
    "issues.list",
    "issues",
    {
      move: (d) => {
        const i = step(index, d, items.length);
        if (i >= 0) select(issueKey(items[i]!));
      },
      edge: (w) => items.length && select(issueKey(items[w === "top" ? 0 : items.length - 1]!)),
      open: () => document.querySelector<HTMLInputElement>(".work-branch input")?.focus(),
    },
    true,
  );

  const noAccount = (accounts.data && !accounts.data.length) || errorKind(list.error) === "noAccount";
  const forges = [...new Set(items.map((i) => i.forge))];
  const title = forges.length ? forges.map((f) => FORGE_LABEL[f]).join(" + ") : (accounts.data ?? []).map((a) => FORGE_LABEL[a.kind]).join(" + ") || "no forge";
  const current = index >= 0 ? items[index]! : null;

  issueCommands.current = {
    work: () => document.querySelector<HTMLButtonElement>("[data-work-it]")?.click(),
    comment: () => document.querySelector<HTMLButtonElement>(".issue-dock .reply-trigger")?.click(),
    toggleState: () => document.querySelector<HTMLButtonElement>("[data-issue-state]")?.click(),
    browser: () => current && void api.openExternal(current.url),
    search: () => searchRef.current?.focus(),
  };

  let body: React.ReactNode;
  if (noAccount) body = <ConnectForge />;
  else if (list.isError && !list.data) body = <ErrorStrip error={list.error} title="Could not load issues" onRetry={() => void list.refetch()} />;
  else
    body = (
      <>
        {list.data && <ListNotes data={list.data} onRetry={() => void list.refetch()} />}
        <div ref={listRef} className="issue-list" role="listbox" aria-label="Issues" tabIndex={0} aria-activedescendant={current ? `issue-${issueKey(current)}` : undefined} {...nav}>
          {!list.data ? (
            <Skeleton rows={9} height={30} label="Loading issues" />
          ) : !items.length ? (
            <EmptyState title={filter.state === "open" ? "No open issues match" : "No closed issues match"}>
              {filter.assignedToMe || filter.label || filter.search ? "Clear a filter above to see more." : "Nothing to triage here."}
            </EmptyState>
          ) : (
            items.map((i) => <IssueRow key={issueKey(i)} issue={i} selected={issueKey(i) === selected} accounts={accounts.data} onPick={() => select(issueKey(i))} />)
          )}
        </div>
      </>
    );

  return (
    <div className="bay-grid issues-grid">
      <section className="pane issues-pane" aria-label="Issues">
        <PaneHeader
          title={`Issues · ${title}`}
          tools={
            <>
              <ViewSwitch />
              <span className="tool-gap" />
              <ChipGroup<IssueState>
                label="State"
                value={filter.state}
                onChange={setState}
                options={[
                  { value: "open", label: "Open" },
                  { value: "closed", label: "Closed" },
                ]}
              />
              <span className="tool-gap" />
              <IssueFilters labels={labels} searchRef={searchRef} onLeave={() => listRef.current?.focus()} />
            </>
          }
        />
        {body}
      </section>
      {!noAccount && <IssueDock repo={repo} info={info} issue={current} accounts={accounts.data} />}
    </div>
  );
}

function IssueRow({ issue, selected, accounts, onPick }: { issue: Issue; selected: boolean; accounts: Account[] | undefined; onPick: () => void }) {
  const key = issueKey(issue);
  const colors = useBranchColors();
  return (
    <Strip
      id={`issue-${key}`}
      role="option"
      aria-selected={selected}
      holder={issue.linkedBranch ? laneVar(colors.of(issue.linkedBranch)) : selected ? "var(--live)" : "var(--edge-strong)"}
      selected={selected}
      dim={issue.state === "closed"}
      className="grid-issue issue-row"
      onClick={onPick}
    >
      <span className="mono num">{issue.number}</span>
      <span className="ell" title={issue.title}>
        {issue.title}
      </span>
      <span className="labels ell">
        {issue.labels.map((l) => (
          <LabelChip key={l.name} label={l} />
        ))}
      </span>
      <span className="ell">{issue.assignees.length ? issue.assignees.map((a) => who(a, issue.forge, accounts)).join(", ") : ""}</span>
      <span className="mono ell m">{issue.linkedBranch ?? ""}</span>
      <span className="r">{age(issue.createdAt)}</span>
    </Strip>
  );
}
