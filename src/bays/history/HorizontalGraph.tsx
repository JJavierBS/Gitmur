import { useLayoutEffect, type CSSProperties, type MouseEvent } from "react";
import { RefChip } from "../../components/Chip";
import type { BranchLine, GraphRow, LineChunk, LineNode, RefKind } from "../../ipc/types";
import { laneVar } from "../../lib/lanes";
import { COLUMN, forkPath, labelRoom, labelX, linkPath, rowX, runPath, TRACK, trackY, type TrackWindow } from "../../lib/trackGeometry";
import { summarizeRefs } from "./refSummary";
import type { ScaledItem } from "./useScaledList";

interface Props {
  el: HTMLElement | null;
  data: LineChunk;
  nodeOf: (row: number) => LineNode | undefined;
  /** Commit details, once loaded. */
  rowOf: (row: number) => GraphRow | undefined;
  items: ScaledItem[];
  totalSize: number;
  /** Scroll position over the real content, in px. */
  offset: number;
  viewport: number;
  /** Null while the uncommitted row is selected. */
  selected: number | null;
  headOid: string | null;
  kinds: Map<string, RefKind>;
  fresh: Set<string>;
  marked: Set<string>;
  onPick: (row: number, align?: "auto" | "center") => void;
  onMenu: (e: MouseEvent, row: number) => void;
}

const day = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short" });
const dayAndYear = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", year: "numeric" });
const DATE_GAP = 110;

function dates(rows: { x: number; row: GraphRow }[]): { x: number; text: string }[] {
  const out: { x: number; text: string }[] = [];
  const thisYear = new Date().getFullYear();
  let last = "";
  for (const { x, row } of rows) {
    const at = new Date(row.time * 1000);
    const text = (at.getFullYear() === thisYear ? day : dayAndYear).format(at);
    if (text === last || (out.length && x - out[out.length - 1]!.x < DATE_GAP)) continue;
    last = text;
    out.push({ x, text });
  }
  return out;
}

/** The branch's name. Where it started is drawn, so it is only written while that commit is out of view. */
function LineLabel({ line, x, room, originHidden, current, kinds, onPick }: { line: BranchLine; x: number; room: number; originHidden: boolean; current: boolean; kinds: Map<string, RefKind>; onPick: Props["onPick"] }) {
  const { fork, name } = line;
  const kind = name ? kinds.get(name) : undefined;
  const base = fork?.name ?? "an unnamed line";
  const origin = fork ? `Branched from ${base} at ${fork.shortOid}\n${fork.summary}` : "";
  const title = [name, origin].filter(Boolean).join("\n");
  if (!name && !originHidden) return null;
  return (
    <div className="track-label" style={{ transform: `translate(${x}px, ${trackY(line.track) - 37}px)`, maxWidth: room, "--h": laneVar(line.color) } as CSSProperties}>
      {name && (kind === "local" || kind === "remote" ? <RefChip name={name} kind={current ? "head" : kind} title={title} /> : <b className="track-gone ell" title={title}>{name}</b>)}
      {fork && originHidden && (
        <button type="button" className="track-origin ell" title={origin} onClick={() => onPick(fork.row, "center")}>
          from <b>{base}</b>
        </button>
      )}
    </div>
  );
}

/** The history with time running to the right: every branch on its own track, leaving the commit it started from. */
export function HorizontalGraph({ el, data, nodeOf, rowOf, items, totalSize, offset, viewport, selected, headOid, kinds, fresh, marked, onPick, onMenu }: Props) {
  const first = items[0]?.index ?? 0;
  const w: TrackWindow = { total: data.total, first, width: items.length * COLUMN };
  const newest = data.total - 1 - first;
  const visible = items.flatMap(({ index }) => {
    const row = data.total - 1 - index;
    const node = nodeOf(row);
    return node ? [{ row, node, commit: rowOf(row), x: rowX(row, w) }] : [];
  });
  const oldestShown = newest;
  const newestShown = Math.max(0, newest - items.length + 1);
  const lines = data.lines.filter((l) => l.end <= oldestShown && (l.fork?.row ?? l.root) >= newestShown);
  const links = data.links.filter((l) => l.toRow <= oldestShown && l.fromRow >= newestShown);
  const height = trackY(Math.max(0, ...data.lines.map((l) => l.track))) + TRACK;
  const viewLeft = offset - first * COLUMN;

  const chosen = selected === null ? undefined : nodeOf(selected);
  const chosenLine = chosen && lines.find((l) => l.id === chosen.line);
  const track = chosen?.track;
  useLayoutEffect(() => {
    if (!el || track === undefined) return;
    const y = trackY(track);
    if (y - TRACK < el.scrollTop) el.scrollTop = track === 0 ? 0 : y - TRACK;
    else if (y + TRACK / 2 > el.scrollTop + el.clientHeight) el.scrollTop = y + TRACK / 2 - el.clientHeight;
  }, [el, selected, track]);

  // Long bends first, so where several branches leave one commit each keeps its own last stretch.
  const bends = [
    ...lines.map((l) => ({ key: `f${l.id}`, d: forkPath(l, w), color: l.color, reach: Math.abs(l.track - (l.fork?.track ?? l.track)), beside: false })),
    ...links.map((l) => ({ key: `m${l.fromRow}-${l.toRow}`, d: linkPath(l, w), color: l.color, reach: Math.abs(l.toTrack - l.fromTrack), beside: !l.fromTip })),
  ].sort((a, b) => b.reach - a.reach);

  const labels = lines.filter((l) => rowX(l.end, w) > viewLeft).map((line) => ({ line, x: labelX(line, w, viewLeft) }));
  const pills = visible.flatMap(({ row, node, commit, x }) => {
    if (!commit) return [];
    const line = lines.find((l) => l.id === node.line);
    const own = line?.tip === row ? line.name : null;
    const refs = commit.refs.filter((r) => r !== own && !(own && kinds.get(own) === "local" && kinds.get(r) === "remote" && r.slice(r.indexOf("/") + 1) === own));
    const { chip, more } = summarizeRefs(own ? refs.filter((r) => r !== "HEAD") : refs, kinds);
    return chip ? [{ row, x, track: node.track, chip, more, title: refs.join(", ") }] : [];
  });
  const pillRoom = (p: (typeof pills)[number]) => Math.min(190, ...pills.filter((o) => o.track === p.track && o.x > p.x).map((o) => o.x - p.x - 4));

  return (
    <div className="tracks" style={{ width: Math.max(totalSize, viewport), height }}>
      <div className="tracks-window" style={{ transform: `translateX(${items[0]?.top ?? 0}px)`, width: w.width, height }}>
        <svg width={w.width} height={height} role="presentation">
          <g className="track-lines">
            {chosenLine && <path className="track-glow" d={`${forkPath(chosenLine, w)}${runPath(chosenLine, w)}`} stroke={laneVar(chosenLine.color)} />}
            {bends.map((b) => b.d && <path key={b.key} className={b.beside ? "beside" : undefined} d={b.d} stroke={laneVar(b.color)} />)}
            {lines.map((l) => (
              <path key={l.id} d={runPath(l, w)} stroke={laneVar(l.color)} />
            ))}
          </g>
          {visible.map(({ row, node, commit, x }) => {
            const y = trackY(node.track);
            const isHead = !!commit && commit.oid === headOid;
            const radius = isHead ? 8 : 6;
            const isOrigin = chosenLine?.fork?.row === row;
            return (
              <g
                key={row}
                id={`hrow-${row}`}
                role="option"
                aria-selected={row === selected}
                aria-label={commit ? `${commit.summary}, ${commit.authorName}` : undefined}
                className={`track-node ${row === selected ? "sel" : ""}`}
                style={{ "--h": laneVar(node.color) } as CSSProperties}
                onClick={() => onPick(row)}
                onContextMenu={(e) => onMenu(e, row)}
              >
                {commit && <title>{`${commit.summary}\n${commit.authorName} · ${commit.shortOid}`}</title>}
                <rect x={x - COLUMN / 2} y={y - 22} width={COLUMN} height={44} />
                <circle className="gap" cx={x} cy={y} r={radius + 2.5} />
                <circle className="dot" cx={x} cy={y} r={radius} />
                {isHead ? <circle className="core" cx={x} cy={y} r={3.5} /> : commit?.isMerge && <circle className="gap" cx={x} cy={y} r={2.8} />}
                {isOrigin && <circle className="origin" cx={x} cy={y} r={radius + 5} stroke={laneVar(chosenLine.color)} />}
                <circle className="halo" cx={x} cy={y} r={radius + 5} />
                {commit && marked.has(commit.oid) && <circle className="marked" cx={x + 9} cy={y + 9} r={4.5} />}
                {commit && fresh.has(commit.oid) && <circle className="news-dot" cx={x + 9} cy={y - 9} r={4.5} />}
              </g>
            );
          })}
        </svg>
        {dates(visible.flatMap(({ x, commit }) => (commit ? [{ x, row: commit }] : []))).map((d) => (
          <span key={d.x + first * COLUMN} className="track-date" style={{ left: d.x - 6 }}>
            {d.text}
          </span>
        ))}
        {labels.map(({ line: l, x }) => (
          <LineLabel key={l.id} line={l} x={x} room={labelRoom(x, labels.flatMap((o) => (o.line.track === l.track ? [o.x] : [])), viewLeft + viewport)} originHidden={!!l.fork && rowX(l.fork.row, w) < viewLeft} current={!!l.name && kinds.get(l.name) === "local" && !!rowOf(l.tip)?.refs.includes("HEAD")} kinds={kinds} onPick={onPick} />
        ))}
        {pills.map((p) => (
          <span key={p.row} className="track-pill" style={{ transform: `translate(${p.x - 10}px, ${trackY(p.track) + 11}px)`, maxWidth: pillRoom(p) }}>
            <RefChip name={p.chip.name} kind={p.chip.kind} remote={p.chip.remote ?? undefined} label={p.chip.kind === "remote" ? p.chip.name.slice(0, p.chip.name.indexOf("/")) : undefined} title={p.title} />
            {p.more > 0 && <span className="ref-more">+{p.more}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}
