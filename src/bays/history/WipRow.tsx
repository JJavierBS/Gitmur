import { Icon } from "../../components/Icon";
import type { GraphRow, WorkingStatus } from "../../ipc/types";
import { DEFAULT_GEOMETRY as G, laneX } from "../../lib/graphGeometry";

export interface WipSummary {
  files: number;
  added: number;
  edited: number;
  deleted: number;
  conflicted: number;
  staged: number;
}

/** Counts each file once even when it has both staged and unstaged changes. */
export function summarizeStatus(status: WorkingStatus | undefined): WipSummary {
  const byPath = new Map<string, string>();
  for (const f of [...(status?.staged ?? []), ...(status?.unstaged ?? []), ...(status?.conflicted ?? [])]) {
    const before = byPath.get(f.path);
    byPath.set(f.path, before === "added" && f.status === "modified" ? before : f.status);
  }
  const kinds = [...byPath.values()];
  const count = (...k: string[]) => kinds.filter((x) => k.includes(x)).length;
  const added = count("added", "untracked", "copied");
  const deleted = count("deleted");
  const conflicted = count("conflicted");
  return { files: kinds.length, added, deleted, conflicted, edited: kinds.length - added - deleted - conflicted, staged: status?.staged.length ?? 0 };
}

/** Row of HEAD among the loaded ones, and whether nothing else uses its lane above it. */
export function headLink(getRow: (i: number) => GraphRow | undefined, headOid: string | null, loaded: number): { row: number; lane: number; clear: boolean } | null {
  let used = new Set<number>();
  for (let i = 0; i < loaded; i++) {
    const r = getRow(i);
    if (!r) return null;
    if (r.oid === headOid) return { row: i, lane: r.lane, clear: !used.has(r.lane) };
    used.add(r.lane);
    for (const s of [...r.upper, ...r.lower]) used = used.add(s.from).add(s.to);
  }
  return null;
}

/** Uncommitted work as the newest point of the branch you are on: a hollow node on a dashed line. */
export function WipRow({ summary, unsaved, lane, tail = true, selected, onPick }: { summary: WipSummary; unsaved: number; lane: number; tail?: boolean; selected: boolean; onPick: () => void }) {
  const x = laneX(lane, G);
  const mid = G.rowHeight / 2;
  const parts = [
    summary.edited ? `${summary.edited} edited` : "",
    summary.added ? `${summary.added} new` : "",
    summary.deleted ? `${summary.deleted} deleted` : "",
    summary.conflicted ? `${summary.conflicted} in conflict` : "",
  ].filter(Boolean);
  return (
    <button type="button" className={`wip-row grid-hist ${selected ? "sel" : ""}`} aria-pressed={selected} onClick={onPick} title="Uncommitted changes (W)">
      <span className="wip-graph" aria-hidden>
        <svg width="100%" height={G.rowHeight}>
          <path className="wip-join" d={`M${x} ${mid}H2000`} />
          {tail && <path className="wip-line" d={`M${x} ${mid}V${G.rowHeight}`} />}
          <circle className="wip-node" cx={x} cy={mid} r={7} />
        </svg>
      </span>
      <span className="wip-text">
        <Icon name="edit" size={15} />
        <b>
          {summary.files > 0 ? `${summary.files} uncommitted ${summary.files === 1 ? "file" : "files"}` : "Unsaved edits"}
        </b>
        <span className="ell">
          {parts.join(", ")}
          {summary.staged > 0 && ` · ${summary.staged} staged`}
          {unsaved > 0 && `${parts.length ? " · " : ""}${unsaved} not saved`}
        </span>
      </span>
    </button>
  );
}
