import { useEffect, useState } from "react";
import { Button } from "../../components/Button";
import { Card, Dock } from "../../components/Dock";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { useRefs } from "../../hooks/data";
import { api } from "../../ipc/api";
import type { Account, Issue, IssueState, Label, RefInfo, RepoInfo } from "../../ipc/types";
import { requestClearance } from "../../state/clearance";
import { errorMessage, queryClient } from "../../state/query";
import { toast } from "../../state/toast";
import { Markdown } from "../pulls/Markdown";
import { ago, who } from "../pulls/model";
import { ForgeBadge } from "../pulls/PrStrip";
import { checkoutBranch } from "../pulls/PrReview";
import { forgeKeys, refreshForge, useIssueDetail } from "../pulls/queries";
import { ReplyBox } from "../pulls/Threads";
import { issueKey } from "./store";

export function defaultBranch(refs: RefInfo[] | undefined, info: RepoInfo): string {
  const locals = new Set((refs ?? []).filter((r) => r.kind === "local").map((r) => r.short));
  for (const b of ["main", "master", "trunk", "develop"]) if (locals.has(b)) return b;
  const remote = (refs ?? []).find((r) => r.kind === "remote" && /^[^/]+\/(main|master|trunk)$/.test(r.short));
  return remote?.short ?? info.head.branch ?? "HEAD";
}

export function LabelChip({ label }: { label: Label }) {
  const color = label.color && /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color}` : null;
  return (
    <span className="label-chip" title={label.name} style={color ? ({ "--label": color } as React.CSSProperties) : undefined}>
      {label.name}
    </span>
  );
}

export function IssueDock({ repo, info, issue, accounts, onClose }: { repo: string; info: RepoInfo; issue: Issue | null; accounts: Account[] | undefined; onClose?: () => void }) {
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
            {onClose && (
              <Button size="sm" onClick={onClose} title="Close this panel (Esc)">
                Hide
              </Button>
            )}
          </>
        }
      />
      <Card className="issue-card">
        <h3>
          <span className="mono">#{issue.number}</span> {issue.title}
        </h3>
        <div className="meta">
          <span>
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
