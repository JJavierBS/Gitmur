import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Button } from "../../components/Button";
import { ChipGroup } from "../../components/Chip";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { openContextMenu } from "../../components/Menu";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useAccounts } from "../../hooks/data";
import { useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { Account, ForgeKind, PrFilter, PullRequest, RepoInfo } from "../../ipc/types";
import { useApp } from "../../state/app";
import { errorKind } from "../../state/query";
import type { BayProps } from "../registry";
import { BOARD_COLUMNS, FORGE_LABEL, ago, byProvider, groupColumns, moveVertical, parsePrKey, prKey, rankPrs, reconcileSelection, type Provider } from "./model";
import { PrReview } from "./PrReview";
import { PrStrip } from "./PrStrip";
import { accountsChanged, refreshForge, usePrList } from "./queries";
import { toast } from "../../state/toast";
import { usePulls } from "./store";
import "./pulls.css";

const PROVIDERS: { value: Provider; label: string }[] = [
  { value: "all", label: "GitHub + Bitbucket" },
  { value: "github", label: "GitHub" },
  { value: "bitbucket", label: "Bitbucket" },
];
const FILTERS: { value: PrFilter; label: string; title: string }[] = [
  { value: "involvesMe", label: "Involves me", title: "Yours, waiting on your review, or ones you commented on" },
  { value: "open", label: "All open", title: "Every open and draft pull request" },
  { value: "merged", label: "Merged", title: "Recently merged" },
];

/** Key columns of the board as rendered; the h/l actions read them. */
export let boardColumns: string[][] = [];

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** FLIP across the whole board: a strip that changes column or rank glides from where it was. */
function useBoardFlip(container: React.RefObject<HTMLElement | null>, signature: string) {
  const last = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const now = new Map<string, DOMRect>();
    const nodes = el.querySelectorAll<HTMLElement>("[data-flip-key]");
    nodes.forEach((n) => now.set(n.dataset.flipKey!, n.getBoundingClientRect()));
    if (!reduced()) {
      nodes.forEach((n) => {
        const before = last.current.get(n.dataset.flipKey!);
        const after = now.get(n.dataset.flipKey!)!;
        if (!before) return;
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], { duration: 190, easing: "cubic-bezier(.2,.7,.3,1)" });
      });
    }
    last.current = now;
  }, [container, signature]);
}

export function forgesOf(info: RepoInfo): Set<ForgeKind> {
  return new Set(info.remotes.flatMap((r) => (r.forge ? [r.forge.kind] : [])));
}

let urlPrConsumed = false;

export function PullsBay(props: BayProps) {
  const open = usePulls((s) => s.open);
  return open ? <PrReview {...props} pr={open} key={`${open.forge}:${open.number}`} /> : <Board {...props} />;
}

function openSettings() {
  useApp.getState().setBay("settings");
}

async function importGh() {
  try {
    const a = await api.importGhCli();
    if (a) toast(`Imported GitHub account ${a.username} from the gh CLI`, "good");
    else toast("The gh CLI is not signed in. Run gh auth login, or add a token in Settings.", "danger");
    accountsChanged();
  } catch (e) {
    toast(`Could not import from gh: ${(e as { message?: string }).message ?? String(e)}`, "danger");
  }
}

function NotConnected({ forge, compact }: { forge: ForgeKind; compact?: boolean }) {
  const teach =
    forge === "github"
      ? "Pull requests from GitHub need a personal access token (repo scope), stored in your OS keychain."
      : "Pull requests from Bitbucket need your Atlassian email and an API token, stored in your OS keychain.";
  if (compact)
    return (
      <Strip className="pr-banner" holder="var(--pr-mute)" role="note">
        <Icon name="key" size={14} />
        <span className="pr-banner-text">
          <b>{FORGE_LABEL[forge]} is not connected.</b> {teach}
        </span>
        <Button variant="ink" size="sm" onClick={openSettings}>
          Add token in Settings
        </Button>
      </Strip>
    );
  return (
    <EmptyState
      title={`${FORGE_LABEL[forge]} is not connected`}
      actions={
        <>
          <Button variant="solid" icon="key" onClick={openSettings}>
            Add a {FORGE_LABEL[forge]} token
          </Button>
          {forge === "github" && (
            <Button icon="run" onClick={() => void importGh()}>
              Import from gh CLI
            </Button>
          )}
        </>
      }
    >
      <p>{teach}</p>
      <p>Nothing leaves your machine except the calls to {FORGE_LABEL[forge]}. Local git keeps working without an account.</p>
    </EmptyState>
  );
}

function Banners({ data, onRetry }: { data: { stale: boolean; fetchedAt: number; error: string | null }; onRetry: () => void }) {
  const notes = data.error ? data.error.split("; ").filter(Boolean) : [];
  return (
    <>
      {data.stale && (
        <Strip className="pr-banner" holder="var(--ink)" role="status">
          <Icon name="offline" size={14} />
          <span className="pr-banner-text">
            <b>Offline: showing pull requests fetched {ago(data.fetchedAt)}.</b> Reviews and merges need the network; local git keeps working.
          </span>
          <Button variant="ink" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </Strip>
      )}
      {!data.stale &&
        notes.map((n) => {
          const forge = /bitbucket/i.test(n) ? "Bitbucket" : /github/i.test(n) ? "GitHub" : null;
          return <ErrorStrip key={n} error={{ kind: "forge", message: n }} title={forge ? `${forge} could not refresh` : "A forge could not refresh"} onRetry={onRetry} />;
        })}
    </>
  );
}

function Board({ repo, info }: BayProps) {
  const provider = usePulls((s) => s.provider);
  const filter = usePulls((s) => s.filter);
  const selected = usePulls((s) => s.selected);
  const { setProvider, setFilter, select, openPr } = usePulls.getState();
  const accounts = useAccounts();
  const list = usePrList(repo, filter);
  const boardRef = useRef<HTMLDivElement>(null);
  const remoteForges = forgesOf(info);

  const connected = (k: ForgeKind) => !!accounts.data?.some((a) => a.kind === k);
  const noAccount = (accounts.data && !accounts.data.length) || errorKind(list.error) === "noAccount";
  const items = useMemo(() => list.data?.items ?? [], [list.data]);

  const columns = useMemo(() => {
    if (filter === "merged") return [{ id: "merged", title: "Merged", prs: rankPrs(byProvider(items, provider)).sort((a, b) => b.updatedAt - a.updatedAt) }];
    const g = groupColumns(items, provider);
    return BOARD_COLUMNS.map((c) => ({ id: c.id, title: c.title, prs: g[c.id] }));
  }, [items, provider, filter]);
  const keyCols = useMemo(() => columns.map((c) => c.prs.map(prKey)), [columns]);
  const signature = keyCols.map((c) => c.join(",")).join("|");

  const prevCols = useRef<string[][]>([]);
  useEffect(() => {
    boardColumns = keyCols;
    const next = reconcileSelection(prevCols.current, keyCols, usePulls.getState().selected);
    if (next !== usePulls.getState().selected) select(next);
    prevCols.current = keyCols;
  }, [keyCols, select]);

  useEffect(() => {
    if (urlPrConsumed || !items.length) return;
    urlPrConsumed = true;
    const want = new URLSearchParams(location.search).get("pr");
    if (!want) return;
    const parsed = parsePrKey(want) ?? { forge: null, number: Number(want) };
    const hit = items.find((p) => p.number === parsed.number && (!parsed.forge || p.forge === parsed.forge));
    if (hit) openPr({ forge: hit.forge, number: hit.number });
  }, [items, openPr]);

  useEffect(() => {
    if (selected) document.getElementById(`pr-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  useBoardFlip(boardRef, signature);

  const nav = useNavList(
    "pulls.board",
    "pulls",
    {
      move: (d) => select(moveVertical(boardColumns, usePulls.getState().selected, d)),
      edge: (w) => {
        const sel = usePulls.getState().selected;
        const col = boardColumns.find((c) => sel && c.includes(sel)) ?? boardColumns.find((c) => c.length);
        if (col?.length) select(w === "top" ? col[0]! : col[col.length - 1]!);
      },
      open: () => {
        const p = parsePrKey(usePulls.getState().selected ?? "");
        if (p) openPr(p);
      },
    },
    true,
  );

  const onMenu = (e: React.MouseEvent, pr: PullRequest) => {
    select(prKey(pr));
    openContextMenu(
      e,
      [
        { label: "Open review", combo: "enter", run: () => openPr({ forge: pr.forge, number: pr.number }) },
        { label: "Open in browser", combo: "o", run: () => void api.openExternal(pr.url) },
        { label: "Copy branch name", run: () => void navigator.clipboard?.writeText(pr.sourceBranch) },
        { label: "Refresh pull requests", combo: "r", run: () => void refreshForge(repo, "prs"), separated: true },
      ],
      `#${pr.number}`,
    );
  };

  const total = columns.reduce((n, c) => n + c.prs.length, 0);
  const providerMissing = provider !== "all" && accounts.data && !connected(provider);
  const showMissingNote = provider === "all" && accounts.data && accounts.data.length > 0 ? ([...remoteForges].filter((k) => !connected(k)) as ForgeKind[]) : [];

  let body: React.ReactNode;
  if (noAccount)
    body = (
      <EmptyState
        title="Connect a forge to see pull requests"
        actions={
          <>
            <Button variant="solid" icon="key" onClick={openSettings}>
              Add a token in Settings
            </Button>
            <Button icon="run" onClick={() => void importGh()}>
              Import from gh CLI
            </Button>
          </>
        }
      >
        <p>Gitmur reads pull requests from GitHub and Bitbucket with a token kept in your OS keychain. There is no Gitmur account and no sign-in wall.</p>
        <p>History, branches, staging and every local operation keep working without one.</p>
      </EmptyState>
    );
  else if (providerMissing) body = <NotConnected forge={provider as ForgeKind} />;
  else if (list.isError && !list.data) body = <ErrorStrip error={list.error} title="Could not load pull requests" onRetry={() => void list.refetch()} />;
  else
    body = (
      <>
        {list.data && <Banners data={list.data} onRetry={() => void list.refetch()} />}
        {showMissingNote.map((k) => (
          <NotConnected key={k} forge={k} compact />
        ))}
        <div
          ref={boardRef}
          className={`pr-board ${filter === "merged" ? "single" : ""}`}
          role="listbox"
          aria-label="Pull requests board"
          aria-activedescendant={selected ? `pr-${selected}` : undefined}
          tabIndex={0}
          {...nav}
        >
          {columns.map((c) => (
            <div key={c.id} className="pr-col" role="group" aria-labelledby={`prcol-${c.id}`}>
              <div className="pr-col-h" id={`prcol-${c.id}`}>
                <span>{c.title}</span>
                <span className="mono">{list.data ? c.prs.length : ""}</span>
              </div>
              {!list.data ? (
                <Skeleton rows={c.id === "awaitingReview" ? 3 : 1} height={74} label="Loading pull requests" />
              ) : c.prs.length ? (
                c.prs.map((pr) => (
                  <PrStrip
                    key={prKey(pr)}
                    pr={pr}
                    selected={selected === prKey(pr)}
                    accounts={accounts.data as Account[] | undefined}
                    onPick={() => select(prKey(pr))}
                    onOpen={() => openPr({ forge: pr.forge, number: pr.number })}
                    onMenu={(e) => onMenu(e, pr)}
                  />
                ))
              ) : (
                <div className="pr-col-empty">{c.id === "merged" ? "Nothing merged recently." : "Nothing here."}</div>
              )}
            </div>
          ))}
        </div>
        {list.data && !total && (
          <p className="pr-hint">
            {filter === "involvesMe" ? "Nothing involves you right now. All open shows everyone's pull requests." : "No pull requests match these filters."}
          </p>
        )}
      </>
    );

  const changed = items.find((p) => p.changedSinceSeen && p.changeNote);
  return (
    <section className="pane pulls-pane" aria-label="Pull requests">
      <PaneHeader
        title={`Pull requests · ${info.name}`}
        tools={
          <>
            <ChipGroup label="Forge" value={provider} onChange={setProvider} options={PROVIDERS} />
            <span className="tool-gap" />
            <ChipGroup label="Filter" value={filter} onChange={setFilter} options={FILTERS} />
            <Button size="sm" variant="quiet" icon="fetch" combo="r" loading={list.isFetching && !!list.data} onClick={() => void list.refetch()} title="Refresh pull requests" aria-label="Refresh pull requests" />
          </>
        }
      />
      {body}
      {!noAccount && list.data && (
        <footer className="pr-foot">
          <span>
            Cards filled with color are waiting on you.{" "}
            {changed ? (
              <>
                <b className="pencil">Red dot:</b> changed since you last looked ({changed.changeNote} on #{changed.number}).
              </>
            ) : (
              <>
                <b className="pencil">A red dot</b> marks what changed since you last looked.
              </>
            )}
          </span>
          <span className="sp" />
          <span className="mono">
            <Kbd>h</Kbd>
            <Kbd>l</Kbd> columns · fetched {ago(list.data.fetchedAt)}
            {list.data.stale ? " · offline cache" : " · cached for offline"}
          </span>
        </footer>
      )}
    </section>
  );
}
