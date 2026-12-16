import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Chip, ChipGroup } from "../../components/Chip";
import { Card, Dock } from "../../components/Dock";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useAccounts, useBranchColors, useRefs } from "../../hooks/data";
import { step, useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { Account, Issue, IssueState, Label, RefInfo, RepoInfo } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { age } from "../../lib/time";
import { useApp } from "../../state/app";
import { requestClearance } from "../../state/clearance";
import { errorKind, errorMessage, queryClient } from "../../state/query";
import { toast } from "../../state/toast";
import { Markdown } from "../pulls/Markdown";
import { FORGE_LABEL, ago, who } from "../pulls/model";
import { ForgeBadge } from "../pulls/PrStrip";
import { forgeKeys, refreshForge, useIssueDetail, useIssueList } from "../pulls/queries";
import { checkoutBranch } from "../pulls/PrReview";
import { ReplyBox } from "../pulls/Threads";
import type { BayProps } from "../registry";
import { issueKey, useIssues } from "./store";
import "./issues.css";
import "../pulls/pulls.css";

/** The selected issue's commands, for the bay-scoped shortcuts in register.tsx. */
export let issueHandle: { work(): void; comment(): void; toggleState(): void; browser(): void; search(): void } | null = null;

export function defaultBranch(refs: RefInfo[] | undefined, info: RepoInfo): string {
  const locals = new Set((refs ?? []).filter((r) => r.kind === "local").map((r) => r.short));
  for (const b of ["main", "master", "trunk", "develop"]) if (locals.has(b)) return b;
  const remote = (refs ?? []).find((r) => r.kind === "remote" && /^[^/]+\/(main|master|trunk)$/.test(r.short));
  return remote?.short ?? info.head.branch ?? "HEAD";
}

function LabelChip({ label }: { label: Label }) {
  const color = label.color && /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color}` : null;
  return (
    <span className="label-chip" title={label.name} style={color ? ({ "--label": color } as React.CSSProperties) : undefined}>
      {label.name}
    </span>
  );
}

function openSettings() {
  useApp.getState().setBay("settings");
}

export function IssuesBay({ repo, info }: BayProps) {
  const filter = useIssues((s) => s.filter);
  const selected = useIssues((s) => s.selected);
  const { setState, toggleMine, setLabel, setSearch, select } = useIssues.getState();
  const accounts = useAccounts();
  const list = useIssueList(repo, filter);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(filter.search ?? "");
  const [labels, setLabels] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250);
    return () => clearTimeout(t);
  }, [q, setSearch]);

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

  issueHandle = {
    work: () => document.querySelector<HTMLButtonElement>("[data-work-it]")?.click(),
    comment: () => document.querySelector<HTMLButtonElement>(".issue-dock .reply-trigger")?.click(),
    toggleState: () => document.querySelector<HTMLButtonElement>("[data-issue-state]")?.click(),
    browser: () => current && void api.openExternal(current.url),
    search: () => searchRef.current?.focus(),
  };

  const labelMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      [
        { label: "Any label", run: () => setLabel(null), disabled: !filter.label },
        ...labels.map((l, i) => ({ label: l, run: () => setLabel(l), separated: i === 0 })),
      ],
      "Filter by label",
    );
  };

  let body: React.ReactNode;
  if (noAccount)
    body = (
      <EmptyState
        title="Connect a forge to see issues"
        actions={
          <Button variant="solid" icon="key" onClick={openSettings}>
            Add a token in Settings
          </Button>
        }
      >
        <p>Issues come from GitHub and Bitbucket with a token kept in your OS keychain. Picking one up creates a branch named after it, read back before it runs.</p>
      </EmptyState>
    );
  else if (list.isError && !list.data) body = <ErrorStrip error={list.error} title="Could not load issues" onRetry={() => void list.refetch()} />;
  else
    body = (
      <>
        {list.data?.stale && (
          <Strip className="pr-banner" holder="var(--ink)" role="status">
            <Icon name="offline" size={14} />
            <span className="pr-banner-text">
              <b>Offline: showing issues fetched {ago(list.data.fetchedAt)}.</b> Comments and state changes need the network.
            </span>
            <Button variant="ink" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </Strip>
        )}
        {list.data?.error && !list.data.stale && <ErrorStrip error={{ kind: "forge", message: list.data.error }} title="A forge could not refresh" onRetry={() => void list.refetch()} />}
        <div className="hdr grid-issue" aria-hidden>
          <span>#</span>
          <span>Title</span>
          <span>Labels</span>
          <span>Assignee</span>
          <span>Branch</span>
          <span className="r">Age</span>
        </div>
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
              <Chip on={filter.assignedToMe} onClick={toggleMine}>
                Assigned to me
              </Chip>
              <Chip on={!!filter.label} onClick={labelMenu} aria-haspopup="menu" title="Filter by label">
                {filter.label ? `Label: ${filter.label}` : "Label…"}
              </Chip>
              <label className="issue-search">
                <Icon name="search" size={13} />
                <input
                  ref={searchRef}
                  value={q}
                  placeholder="Search"
                  aria-label="Search issues"
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (q) setQ("");
                      else listRef.current?.focus();
                    } else if (e.key === "Enter" || e.key === "ArrowDown") {
                      e.preventDefault();
                      setSearch(q);
                      listRef.current?.focus();
                    }
                  }}
                />
                <Kbd>/</Kbd>
              </label>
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
      <span className="ell">{issue.assignees.length ? issue.assignees.map((a) => who(a, issue.forge, accounts)).join(", ") : "—"}</span>
      <span className="mono ell m">{issue.linkedBranch ?? "—"}</span>
      <span className="mono r">{age(issue.createdAt)}</span>
    </Strip>
  );
}

function IssueDock({ repo, info, issue, accounts }: { repo: string; info: RepoInfo; issue: Issue | null; accounts: Account[] | undefined }) {
  const detail = useIssueDetail(repo, issue?.forge ?? null, issue?.number ?? null);
  const refs = useRefs(repo);
  const from = defaultBranch(refs.data, info);
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const d = detail.data;
  useEffect(() => {
    if (d) setBranch(d.suggestedBranch);
  }, [d]);

  if (!issue)
    return (
      <Dock label="Issue" className="issue-dock">
        <p className="dock-note">Pick an issue to read it, comment, or start a branch for it.</p>
      </Dock>
    );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: forgeKeys.issue(repo, issue.forge, issue.number) });
    void refreshForge(repo, "issues");
  };
  const setState = async (state: IssueState) => {
    setBusy(true);
    try {
      await api.setIssueState(repo, issue.forge, issue.number, state);
      toast(`${state === "closed" ? "Closed" : "Reopened"} #${issue.number}`, "good");
      invalidate();
    } catch (e) {
      toast(errorMessage(e), "danger");
    } finally {
      setBusy(false);
    }
  };
  const addComment = async (body: string) => {
    try {
      await api.issueComment(repo, issue.forge, issue.number, body);
      invalidate();
      return true;
    } catch (e) {
      toast(`Comment not sent: ${errorMessage(e)}`, "danger");
      return false;
    }
  };
  const name = branch.trim();
  const validName = /^[\w.\-/]+$/.test(name) && !name.endsWith("/") && !name.includes("..") && !name.startsWith("-");
  const exists = (refs.data ?? []).some((r) => r.kind === "local" && r.short === name);
  const work = () => {
    if (issue.linkedBranch) return void checkoutBranch(repo, issue.linkedBranch);
    if (!validName || exists) return;
    void requestClearance({ kind: "createBranch", name, from, checkout: true });
  };

  return (
    <Dock label={`Issue #${issue.number}`} className="issue-dock">
      <PaneHeader
        title={<span className="sr-only">{`Issue #${issue.number}`}</span>}
        tools={
          <>
            <Button size="sm" data-issue-state onClick={() => void setState(issue.state === "open" ? "closed" : "open")} loading={busy} title={issue.state === "open" ? "Close issue (x)" : "Reopen issue (x)"}>
              {issue.state === "open" ? "Close" : "Reopen"}
            </Button>
            <Button size="sm" icon="external" onClick={() => void api.openExternal(issue.url)} title="Open in browser (o)">
              Browser
            </Button>
          </>
        }
      />
      <Card className="issue-card">
        <h3>
          <span className="mono">#{issue.number}</span> {issue.title}
        </h3>
        <div className="meta">
          <span className="mono">
            opened by {who(issue.author, issue.forge, accounts)} · {ago(issue.createdAt)}
            {issue.milestone ? ` · milestone ${issue.milestone}` : ""}
            {issue.state === "closed" ? " · closed" : ""}
          </span>
        </div>
        <div className="issue-tags">
          <ForgeBadge forge={issue.forge} />
          {issue.labels.map((l) => (
            <LabelChip key={l.name} label={l} />
          ))}
        </div>
        <div className="issue-body">{detail.isError ? <p className="md-empty">{errorMessage(detail.error)}</p> : d ? <Markdown source={d.body} /> : <Skeleton rows={3} height={14} label="Loading issue" />}</div>
      </Card>

      <PaneHeader className="gap" title={`Comments${d ? ` · ${d.comments.length}` : ""}`} />
      {d?.comments.map((c) => (
        <Card key={c.id} className="issue-comment">
          <div className="comment-meta mono">
            {who(c.author, issue.forge, accounts)} · {ago(c.createdAt)}
          </div>
          <Markdown source={c.body} />
        </Card>
      ))}
      <ReplyBox key={issueKey(issue)} className="dock-reply" placeholder={`Comment on #${issue.number}…`} submitLabel="Comment" keyHint="c" onSubmit={addComment} />

      <PaneHeader className="gap" title="Work on it" />
      <Card className="work-card">
        {issue.linkedBranch ? (
          <>
            <p>
              Linked branch <b className="mono">{issue.linkedBranch}</b> already exists locally.
            </p>
            <div className="work-actions">
              <Button variant="inkSolid" icon="branch" combo="w" data-work-it onClick={work}>
                Check out {issue.linkedBranch}
              </Button>
            </div>
          </>
        ) : (
          <>
            <label className="work-branch">
              <span>
                New branch from <b className="mono">{from}</b>
              </span>
              <input value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} aria-invalid={!validName || exists} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), work())} />
            </label>
            <p className="work-note">
              {!validName ? "Branch names use letters, digits, - _ . and /." : exists ? `${name} already exists; pick another name.` : `Checks it out right away. Mention #${issue.number} in the pull request to close the issue on merge.`}
            </p>
            <div className="work-actions">
              <Button variant="inkSolid" icon="branch" combo="w" data-work-it disabled={!d || !validName || exists} onClick={work}>
                Create and check out
              </Button>
            </div>
          </>
        )}
      </Card>
    </Dock>
  );
}
