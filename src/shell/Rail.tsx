import { RAIL_SLOTS, useBays, type BayDef } from "../bays/registry";
import { useCustomization } from "../hooks/customization";
import { Icon } from "../components/Icon";
import { useAccounts, useJournal, useRefs, useStashes, useStatus } from "../hooks/data";
import type { JournalEntry, RefInfo } from "../ipc/types";
import { useHistory } from "../bays/history/store";
import { laneVar } from "../lib/lanes";
import { plainTitle } from "../lib/text";
import { age } from "../lib/time";
import { useApp } from "../state/app";
import { requestClearance } from "../state/clearance";

function useCounts(repo: string, bays: ReadonlyMap<string, BayDef>): Record<string, string | number | null> {
  const status = useStatus(repo);
  const stashes = useStashes(repo);
  const pulls = bays.get("pulls")?.useCount;
  const issues = bays.get("issues")?.useCount;
  // Registered bays are fixed after startup, so the hook order is stable.
  const pullCount = pulls ? pulls(repo) : null;
  const issueCount = issues ? issues(repo) : null;
  const s = status.data;
  return {
    changes: s ? new Set([...s.staged, ...s.unstaged, ...s.conflicted].map((f) => f.path)).size : null,
    pulls: pullCount,
    issues: issueCount,
    stash: stashes.data?.length ?? null,
  };
}

function JournalRow({ e }: { e: JournalEntry }) {
  const can = e.undoable && !e.undone;
  return (
    <li>
      <button
        className={`jr ${e.undone ? "undone" : ""}`}
        disabled={!can}
        onClick={() => void requestClearance({ kind: "undo", journalId: e.id })}
        title={can ? `Undo: ${plainTitle(e.title)}, ${age(e.time)} ago` : e.undone ? "Already undone" : "Cannot be undone"}
      >
        <Icon name="undo" size={13} />
        <span className="ell">{plainTitle(e.title)}</span>
      </button>
    </li>
  );
}

const RAIL_BRANCHES = 8;

/** Local branches in their line colors: click shows the tip in History, double-click reads back a checkout. */
function RailBranches({ refs }: { refs: RefInfo[] }) {
  const setBay = useApp((s) => s.setBay);
  const locals = refs.filter((r) => r.kind === "local").sort((a, b) => Number(b.isHead) - Number(a.isHead) || (b.lastCommitTime ?? 0) - (a.lastCommitTime ?? 0));
  const show = (r: RefInfo) => {
    setBay("history");
    useHistory.getState().jumpTo(r.target);
  };
  return (
    <ul className="rail-branches">
      {locals.slice(0, RAIL_BRANCHES).map((r) => (
        <li key={r.name}>
          <button
            className={`rb-row ${r.isHead ? "here" : ""}`}
            style={{ "--h": laneVar(r.color) } as React.CSSProperties}
            onClick={() => show(r)}
            onDoubleClick={() => !r.isHead && void requestClearance({ kind: "checkout", target: r.short })}
            title={r.isHead ? `${r.short}: you are here` : `${r.short}: click to find it, double-click to check it out`}
            aria-current={r.isHead || undefined}
          >
            <i className="rb-line" aria-hidden />
            <span className="ell">{r.short}</span>
            <span className="c">{[r.ahead ? `↑${r.ahead}` : "", r.behind ? `↓${r.behind}` : ""].filter(Boolean).join(" ")}</span>
          </button>
        </li>
      ))}
      {locals.length > RAIL_BRANCHES && (
        <li>
          <button className="rail-more" onClick={() => setBay("branches")}>
            {locals.length - RAIL_BRANCHES} more
          </button>
        </li>
      )}
    </ul>
  );
}

const NOTICE = { editing: "Gitmur is being changed", building: "Building your Gitmur", failed: "Your Gitmur did not build", ready: "Your Gitmur is ready" };

/** A change to the app itself that is under way, from any view. */
function ChangeNotice() {
  const change = useCustomization().data?.change;
  const setBay = useApp((s) => s.setBay);
  if (!change) return null;
  return (
    <button className={`change-notice ${change.phase}`} onClick={() => setBay("settings")} title={change.title}>
      {change.phase === "building" ? <span className="spinner" aria-hidden /> : <i aria-hidden />}
      {NOTICE[change.phase]}
    </button>
  );
}

export function Rail({ repo }: { repo: string }) {
  const bay = useApp((s) => s.bay);
  const setBay = useApp((s) => s.setBay);
  const bays = useBays();
  const counts = useCounts(repo, bays);
  const journal = useJournal(repo);
  const accounts = useAccounts();
  const refs = useRefs(repo);
  const at = RAIL_SLOTS.findIndex((x) => x.id === bay);
  return (
    <nav className="rail" aria-label="Views">
      <ul className="bays" style={{ "--at": Math.max(at, 0) } as React.CSSProperties}>
        <li className={`bay-cursor ${at < 0 ? "off" : ""}`} aria-hidden />
        {RAIL_SLOTS.map((s) => (
          <li key={s.id}>
            <button className={`bay ${bay === s.id ? "on" : ""}`} aria-current={bay === s.id ? "page" : undefined} onClick={() => setBay(s.id)} aria-keyshortcuts={s.key} title={`${s.title} (${s.key})`}>
              <Icon name={s.icon} size={16} />
              <span>{s.title}</span>
              <span className="c">{counts[s.id] || ""}</span>
            </button>
          </li>
        ))}
      </ul>
      {!!refs.data?.length && (
        <>
          <h2 className="label label-gap">Your branches</h2>
          <RailBranches refs={refs.data} />
        </>
      )}
      <h2 className="label label-gap">Undo</h2>
      <ul className="journal">
        {journal.data?.slice(0, 4).map((e) => <JournalRow key={e.id} e={e} />)}
        {journal.data && !journal.data.length && <li className="rail-note">Operations you run appear here, each one undoable.</li>}
      </ul>
      <ChangeNotice />
      <div className="acct">
        {accounts.data?.map((a) => (
          <div key={a.kind}>
            <b className="ok" aria-hidden />
            {a.kind === "github" ? "GitHub" : "Bitbucket"} · {a.username}
          </div>
        ))}
        {accounts.isError && (
          <div>
            <b className="off" aria-hidden />
            Forge accounts unavailable
          </div>
        )}
      </div>
    </nav>
  );
}
