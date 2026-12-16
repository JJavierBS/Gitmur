import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Chip, ChipGroup } from "../../components/Chip";
import { DiffViewer, type LineSelectionApi } from "../../components/DiffViewer";
import { Card, Dock } from "../../components/Dock";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { useAccounts, useBranchColors, keys } from "../../hooks/data";
import { useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { Check, DiffLine, FileDiff, MergeMethod, PrDetail, ReviewEvent, ReviewThread } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { requestClearance } from "../../state/clearance";
import { errorMessage, queryClient } from "../../state/query";
import { toast } from "../../state/toast";
import type { BayProps } from "../registry";
import { Markdown } from "./Markdown";
import { FORGE_LABEL, ago, checksText, who } from "./model";
import { ForgeBadge } from "./PrStrip";
import { forgeKeys, refreshForge, usePrDetail, usePrDiff } from "./queries";
import { usePulls, type OpenPr } from "./store";
import { ReplyBox, ThreadView } from "./Threads";

const METHOD_LABEL: Record<MergeMethod, string> = { merge: "Merge commit", squash: "Squash", rebase: "Rebase" };

export interface ReviewHandle {
  file(delta: number): void;
  hunk(delta: number): void;
  comment(): void;
  reply(): void;
  approve(): void;
  merge(): void;
  checkout(): void;
  browser(): void;
}
/** The open review's commands, for the bay-scoped shortcuts in register.tsx. */
export let reviewHandle: ReviewHandle | null = null;

/** Line number a review comment anchors to: the new side, which is what forges comment on. */
const anchorLine = (l: DiffLine) => (l.kind === "del" ? null : l.newNo);

function placedThreads(files: FileDiff[], threads: ReviewThread[]) {
  const anchors = new Set<string>();
  for (const f of files) for (const h of f.hunks) for (const l of h.lines) if (anchorLine(l) !== null) anchors.add(`${f.path}\u0000${anchorLine(l)}`);
  const inline = new Map<string, ReviewThread[]>();
  const rest: ReviewThread[] = [];
  for (const t of threads) {
    const k = `${t.path}\u0000${t.line}`;
    if (t.path && t.line !== null && !t.outdated && anchors.has(k)) inline.set(k, [...(inline.get(k) ?? []), t]);
    else rest.push(t);
  }
  return { inline, rest };
}

export async function checkoutBranch(repo: string, branch: string) {
  const refs = await queryClient.fetchQuery({ queryKey: keys.refs(repo), queryFn: () => api.listRefs(repo), staleTime: 2000 });
  if (refs.some((r) => r.kind === "local" && r.short === branch)) return requestClearance({ kind: "checkout", target: branch });
  const remote = refs.find((r) => r.kind === "remote" && r.short === `origin/${branch}`) ?? refs.find((r) => r.kind === "remote" && r.short.endsWith(`/${branch}`));
  if (remote) return requestClearance({ kind: "checkout", target: remote.short });
  toast(`${branch} is not in your remote-tracking branches yet. Fetch, then check it out.`, "danger", {
    label: "Fetch",
    run: () => void requestClearance({ kind: "fetch", remote: null, prune: false }),
  });
}

function CheckRow({ c }: { c: Check }) {
  const icon = c.state === "passed" ? <Icon name="check" size={13} /> : c.state === "failed" ? <Icon name="x" size={13} /> : c.state === "pending" ? <span className="spinner" aria-hidden /> : <span className="dash" aria-hidden />;
  const label = { passed: "passed", failed: "failed", pending: "running", skipped: "skipped", none: "no status" }[c.state];
  return (
    <li className={`mini-strip check-${c.state}`}>
      <div className="mini-main">
        {icon}
        <span className="mono ell">{c.name}</span>
        <span className="sp" />
        {c.url ? (
          <button type="button" className="mini-link mono" onClick={() => void api.openExternal(c.url!)} title={`Open ${c.name} in the browser`}>
            {label}
          </button>
        ) : (
          <span className="mono m">{label}</span>
        )}
      </div>
      {c.detail && c.state === "failed" && <div className="mini-detail mono">{c.detail}</div>}
    </li>
  );
}

export function PrReview({ repo, pr: open }: BayProps & { pr: OpenPr }) {
  const detail = usePrDetail(repo, open.forge, open.number);
  const diff = usePrDiff(repo, open.forge, open.number);
  const colors = useBranchColors();
  const accounts = useAccounts();
  const file = usePulls((s) => s.file);
  const diffMode = usePulls((s) => s.diffMode);
  const method = usePulls((s) => s.method);
  const deleteBranch = usePulls((s) => s.deleteBranch);
  const { setFile, setDiffMode, setMethod, setDeleteBranch, openPr } = usePulls.getState();
  const [activeHunk, setActiveHunk] = useState(0);
  const [draft, setDraft] = useState<{ path: string; line: number } | null>(null);
  const [reviewBody, setReviewBody] = useState("");
  const [busy, setBusy] = useState<ReviewEvent | null>(null);
  const diffRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api
      .markPrSeen(repo, open.forge, open.number)
      .then(() => refreshForge(repo, "prs"))
      .catch(() => {});
  }, [repo, open.forge, open.number]);

  const files = useMemo(() => diff.data ?? [], [diff.data]);
  const current = files.find((f) => f.path === file) ?? files[0];
  const d = detail.data;
  const threads = useMemo(() => d?.threads ?? [], [d]);
  const { inline, rest } = useMemo(() => placedThreads(files, threads), [files, threads]);
  const methods = d?.mergeMethods.length ? d.mergeMethods : (["merge", "squash", "rebase"] as MergeMethod[]);
  const chosen = method && methods.includes(method) ? method : methods.includes("squash") ? "squash" : methods[0]!;
  const fileIndex = current ? files.indexOf(current) : -1;

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: forgeKeys.pr(repo, open.forge, open.number) });
    void refreshForge(repo, "prs");
  }, [repo, open.forge, open.number]);

  const comment = useCallback(
    async (body: string, path: string | null, line: number | null, threadId: string | null) => {
      try {
        await api.prComment(repo, open.forge, open.number, body, path, line, threadId);
        invalidate();
        return true;
      } catch (e) {
        toast(`Comment not sent: ${errorMessage(e)}`, "danger");
        return false;
      }
    },
    [repo, open.forge, open.number, invalidate],
  );

  const submit = async (event: ReviewEvent) => {
    setBusy(event);
    try {
      await api.submitReview(repo, open.forge, open.number, event, reviewBody);
      setReviewBody("");
      toast(event === "approve" ? `Approved #${open.number}` : event === "requestChanges" ? `Requested changes on #${open.number}` : `Commented on #${open.number}`, "good");
      invalidate();
    } catch (e) {
      toast(errorMessage(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  const merge = () => {
    if (!d) return;
    void requestClearance({ kind: "mergePullRequest", forge: open.forge, number: open.number, method: chosen, deleteBranch });
  };

  const goFile = (delta: number) => {
    if (!files.length) return;
    const i = Math.max(0, Math.min(files.length - 1, (fileIndex < 0 ? 0 : fileIndex) + delta));
    setFile(files[i]!.path);
    setActiveHunk(0);
    setDraft(null);
    diffRef.current?.scrollTo({ top: 0 });
  };
  const goHunk = (delta: number) => {
    const n = current?.hunks.length ?? 0;
    if (!n) return;
    const next = Math.max(0, Math.min(n - 1, activeHunk + delta));
    setActiveHunk(next);
    diffRef.current?.querySelectorAll(".hunk")[next]?.scrollIntoView({ block: "nearest" });
  };
  const commentOnHunk = () => {
    const h = current?.hunks[activeHunk];
    if (!h || !current) return;
    const lines = h.lines.filter((l) => anchorLine(l) !== null);
    const target = [...lines].reverse().find((l) => l.kind === "add") ?? lines[lines.length - 1];
    if (target) setDraft({ path: current.path, line: anchorLine(target)! });
  };
  const replyFirst = () => {
    const el = diffRef.current?.querySelector<HTMLButtonElement>(".thread .reply-trigger") ?? document.querySelector<HTMLButtonElement>(".pr-dock .thread .reply-trigger");
    el?.scrollIntoView({ block: "nearest" });
    el?.click();
  };

  useEffect(() => {
    reviewHandle = {
      file: goFile,
      hunk: goHunk,
      comment: commentOnHunk,
      reply: replyFirst,
      approve: () => void submit("approve"),
      merge,
      checkout: () => d && void checkoutBranch(repo, d.pr.sourceBranch),
      browser: () => d && void api.openExternal(d.pr.url),
    };
    return () => {
      reviewHandle = null;
    };
  });

  const nav = useNavList("pulls.review", "pulls", { move: (dlt) => goFile(dlt), edge: (w) => goFile(w === "top" ? -1e6 : 1e6) }, true);

  const selection: LineSelectionApi | undefined = current
    ? {
        isSelected: (hi, li) => {
          const l = current.hunks[hi]?.lines[li];
          return !!l && !!draft && draft.path === current.path && anchorLine(l) === draft.line;
        },
        onLineClick: (hi, li) => {
          const l = current.hunks[hi]?.lines[li];
          setActiveHunk(hi);
          if (l && anchorLine(l) !== null) setDraft({ path: current.path, line: anchorLine(l)! });
          else toast("Comment on an added or unchanged line; forges anchor review comments to the new side.");
        },
      }
    : undefined;

  const lineSlot = (_h: unknown, _hi: number, l: DiffLine) => {
    if (!current) return null;
    const n = anchorLine(l);
    if (n === null) return null;
    const here = inline.get(`${current.path}\u0000${n}`);
    const drafting = draft && draft.path === current.path && draft.line === n;
    if (!here && !drafting) return null;
    return (
      <div className="line-slot">
        {here?.map((t) => (
          <ThreadView key={t.id} thread={t} forge={open.forge} accounts={accounts.data} inline onReply={(th, b) => comment(b, null, null, th.id)} />
        ))}
        {drafting && (
          <div className="thread thread-inline thread-new">
            <div className="comment-meta mono">
              new comment · {current.path}:{n}
            </div>
            <ReplyBox startOpen placeholder={`Comment on line ${n}…`} submitLabel="Comment" onCancel={() => setDraft(null)} onSubmit={(b) => comment(b, current.path, n, null).then((ok) => (ok && setDraft(null), ok))} />
          </div>
        )}
      </div>
    );
  };

  if (detail.isError && !d)
    return (
      <section className="pane pulls-pane">
        <PaneHeader title={`#${open.number}`} tools={<Button size="sm" onClick={() => openPr(null)}>Back to board</Button>} />
        <ErrorStrip error={detail.error} title={`Could not load #${open.number}`} onRetry={() => void detail.refetch()} />
      </section>
    );

  const pr = d?.pr;
  const myLogin = accounts.data?.find((a) => a.kind === open.forge)?.username;
  const isMine = !!pr && (pr.mine || pr.author === myLogin);
  const openState = pr?.state === "open";
  const checks = pr ? checksText(pr.checks) : null;

  return (
    <div className="bay-grid pr-review" style={pr ? ({ "--live": laneVar(colors.of(pr.sourceBranch)) } as React.CSSProperties) : undefined}>
      <section className="pane" aria-label={`Pull request #${open.number} files`}>
        <PaneHeader
          title={
            <>
              #{open.number} · Files{files.length ? ` · ${files.length}` : ""}
            </>
          }
          tools={
            <>
              <Button size="sm" variant="quiet" keyLabel="Esc" onClick={() => openPr(null)}>
                Board
              </Button>
              <ChipGroup
                label="Diff layout"
                value={diffMode}
                onChange={setDiffMode}
                options={[
                  { value: "unified", label: "Unified" },
                  { value: "split", label: "Split" },
                ]}
              />
            </>
          }
        />
        {diff.isError ? (
          <ErrorStrip error={diff.error} title="Could not load the changes" onRetry={() => void diff.refetch()} />
        ) : !diff.data ? (
          <Skeleton rows={3} height={40} label="Loading files" />
        ) : !files.length ? (
          <EmptyState title="No file changes">This pull request has no changes against {pr?.targetBranch ?? "its target"}.</EmptyState>
        ) : (
          <div className="file-tabs" role="tablist" aria-label="Changed files" tabIndex={0} {...nav}>
            {files.map((f) => {
              let add = 0;
              let del = 0;
              for (const h of f.hunks) for (const l of h.lines) l.kind === "add" ? add++ : l.kind === "del" ? del++ : 0;
              const count = threads.filter((t) => t.path === f.path && !t.outdated).length;
              const on = f === current;
              return (
                <button
                  key={f.path}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`file-tab ${on ? "on" : ""}`}
                  onClick={() => {
                    setFile(f.path);
                    setActiveHunk(0);
                    setDraft(null);
                  }}
                  title={f.path}
                >
                  <span className="mono ell">{f.path}</span>
                  <span className="mono m">
                    {f.status === "added" ? "new · " : f.status === "deleted" ? "deleted · " : ""}+{add} −{del}
                    {count ? ` · ${count} thread${count === 1 ? "" : "s"}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="diff-scroll" ref={diffRef} role="tabpanel" aria-label={current?.path ?? "Diff"}>
          {current && (
            <DiffViewer
              diff={current}
              mode={diffMode}
              activeHunk={activeHunk}
              selection={diffMode === "unified" ? selection : undefined}
              lineSlot={diffMode === "unified" ? lineSlot : undefined}
              label={`Changes in ${current.path}`}
            />
          )}
          {current && (
            <p className="diff-tip">
              <Kbd>[</Kbd> <Kbd>]</Kbd> files · <Kbd>n</Kbd> <Kbd>p</Kbd> hunks · click a changed line or <Kbd>c</Kbd> to comment · <Kbd>R</Kbd> reply
              {diffMode === "split" ? " · comments show in Unified" : ""}
            </p>
          )}
        </div>
      </section>

      <Dock label="Pull request" className="pr-dock">
        <PaneHeader
          title={<span className="sr-only">{`Pull request, ${FORGE_LABEL[open.forge]}`}</span>}
          tools={
            <Button size="sm" icon="external" disabled={!pr} onClick={() => pr && void api.openExternal(pr.url)}>
              Open in browser
            </Button>
          }
        />
        {!d || !pr ? (
          <Skeleton rows={4} height={36} label="Loading pull request" />
        ) : (
          <>
            <Card surface="pr" lane={colors.of(pr.sourceBranch)} className="pr-head">
              <h3>
                #{pr.number} {pr.title}
              </h3>
              <div className="meta mono">
                {pr.sourceBranch} → {pr.targetBranch} · {who(pr.author, pr.forge, accounts.data)} · {d.commits} commit{d.commits === 1 ? "" : "s"} · updated {ago(pr.updatedAt)}
              </div>
              <div className="pr-head-tags">
                <ForgeBadge forge={pr.forge} />
                {pr.state !== "open" && <span className="state-tag mono">{pr.state}</span>}
                {d.mergeable === false && <span className="state-tag bad mono">conflicts with {pr.targetBranch}</span>}
              </div>
              <div className="pr-body">
                <Markdown source={d.body} />
              </div>
            </Card>

            <PaneHeader className="gap" title={`Checks${checks && pr.checks.total ? ` · ${checks.text}` : ""}`} />
            {d.checks.length ? (
              <ul className="mini-list">
                {d.checks.map((c) => (
                  <CheckRow key={c.name} c={c} />
                ))}
              </ul>
            ) : (
              <p className="dock-note">No checks reported for this pull request.</p>
            )}

            <PaneHeader className="gap" title="Reviews" />
            {d.reviewers.length ? (
              <ul className="mini-list">
                {d.reviewers.map((r) => (
                  <li key={r.login} className={`mini-strip review-${r.state}`}>
                    <div className="mini-main">
                      {r.state === "approved" ? <Icon name="check" size={13} /> : r.state === "changesRequested" ? <Icon name="x" size={13} /> : <span className="dash" aria-hidden />}
                      <span className="ell">{who(r.login, pr.forge, accounts.data)}</span>
                      <span className="sp" />
                      <span className="mono m">{{ approved: "approved", changesRequested: "changes requested", commented: "commented", pending: "requested", dismissed: "dismissed" }[r.state]}</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="dock-note">No reviewers yet.</p>
            )}

            <PaneHeader className="gap" title={`Conversation${rest.length ? ` · ${rest.length}` : ""}`} />
            {rest.map((t) => (
              <ThreadView key={t.id} thread={t} forge={open.forge} accounts={accounts.data} onReply={(th, b) => comment(b, null, null, th.id)} />
            ))}
            <ReplyBox className="dock-reply" placeholder={`Comment on #${pr.number}…`} submitLabel="Comment" onSubmit={(b) => comment(b, null, null, null)} />

            <PaneHeader className="gap" title="Merge method" />
            <MergeBlock d={d} methods={methods} chosen={chosen} setMethod={setMethod} deleteBranch={deleteBranch} setDeleteBranch={setDeleteBranch} onMerge={merge} />

            <PaneHeader className="gap" title="Your review" />
            <div className="review-form">
              <textarea
                className="review-body"
                aria-label="Review summary"
                placeholder={openState ? "Summary for the author (optional for Approve)" : "This pull request is closed to reviews."}
                value={reviewBody}
                disabled={!openState && pr.state !== "draft"}
                rows={3}
                onChange={(e) => setReviewBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submit("comment");
                  }
                }}
              />
              <div className="review-actions">
                <Button onClick={() => void submit("comment")} loading={busy === "comment"} disabled={!reviewBody.trim() || !!busy || pr.state === "merged" || pr.state === "closed"}>
                  Comment
                </Button>
                <Button
                  onClick={() => void submit("requestChanges")}
                  loading={busy === "requestChanges"}
                  disabled={isMine || !reviewBody.trim() || !!busy || !openState}
                  title={isMine ? "You cannot request changes on your own pull request" : !reviewBody.trim() ? "Say what needs to change first" : undefined}
                >
                  Request changes
                </Button>
                <Button
                  variant="solid"
                  combo="shift+a"
                  onClick={() => void submit("approve")}
                  loading={busy === "approve"}
                  disabled={isMine || !!busy || !openState}
                  title={isMine ? "You cannot approve your own pull request" : undefined}
                >
                  Approve
                </Button>
              </div>
            </div>

            <PaneHeader className="gap" title="Branch" />
            <div className="action-list">
              <Button className="action-row" icon="branch" onClick={() => void checkoutBranch(repo, pr.sourceBranch)}>
                Check out {pr.sourceBranch}
              </Button>
            </div>
          </>
        )}
      </Dock>
    </div>
  );
}

function MergeBlock({
  d,
  methods,
  chosen,
  setMethod,
  deleteBranch,
  setDeleteBranch,
  onMerge,
}: {
  d: PrDetail;
  methods: MergeMethod[];
  chosen: MergeMethod;
  setMethod: (m: MergeMethod) => void;
  deleteBranch: boolean;
  setDeleteBranch: (v: boolean) => void;
  onMerge: () => void;
}) {
  const pr = d.pr;
  const reason =
    pr.state === "merged" ? `#${pr.number} is already merged.` : pr.state === "closed" ? `#${pr.number} is closed.` : pr.state === "draft" ? "Drafts cannot be merged; mark it ready on the forge first." : null;
  return (
    <div className="merge-block">
      <div className="chip-group" role="group" aria-label="Merge method">
        {methods.map((m) => (
          <Chip key={m} on={m === chosen} onClick={() => setMethod(m)} disabled={!!reason}>
            {METHOD_LABEL[m]}
          </Chip>
        ))}
      </div>
      <label className={`toggle-row ${deleteBranch ? "on" : ""}`}>
        <input type="checkbox" checked={deleteBranch} disabled={!!reason} onChange={(e) => setDeleteBranch(e.target.checked)} />
        <span>
          Delete <span className="mono">{pr.sourceBranch}</span> on {FORGE_LABEL[pr.forge]} after merging
        </span>
      </label>
      <div className="merge-row">
        <Button variant="solid" icon="merge" onClick={onMerge} disabled={!!reason} title="Merge (Shift+M)">
          Merge into {pr.targetBranch}…
        </Button>
        <span className="merge-hint">{reason ?? "Reads back checks, reviews and mergeability before it runs."}</span>
      </div>
    </div>
  );
}
