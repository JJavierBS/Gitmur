import { Fragment, useMemo, type ReactNode } from "react";
import type { DiffLine, FileDiff, Hunk } from "../ipc/types";
import { byteRangesToIndices, hunkTitle } from "../lib/text";
import { EmptyState } from "./EmptyState";
import { ErrorStrip } from "./ErrorStrip";
import { Skeleton } from "./Skeleton";

export type DiffMode = "unified" | "split";

export interface LineSelectionApi {
  isSelected(hunk: number, line: number): boolean;
  /** Called on click; shift-click extends from the last anchor within the hunk. */
  onLineClick(hunk: number, line: number, e: React.MouseEvent): void;
}

export interface DiffViewerProps {
  diff: FileDiff | undefined;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  mode?: DiffMode;
  /** Enables line selection (unified mode only). */
  selection?: LineSelectionApi;
  /** Buttons shown in each hunk header (stage hunk, discard…). */
  hunkActions?: (hunk: Hunk, index: number) => ReactNode;
  /** Highlights a hunk (keyboard focus within the diff). */
  activeHunk?: number;
  /** Inline slot after a line: review threads, comment boxes. Return null for none. */
  lineSlot?: (hunk: Hunk, hunkIndex: number, line: DiffLine, lineIndex: number) => ReactNode;
  /** Lines rendered before the "show the rest" guard; large diffs stay responsive. */
  maxLines?: number;
  label?: string;
}

function Text({ line }: { line: DiffLine }) {
  const parts = useMemo(() => {
    if (!line.emphasis.length) return null;
    const idx = byteRangesToIndices(line.text, line.emphasis);
    const out: ReactNode[] = [];
    let at = 0;
    idx.forEach(([a, b], i) => {
      if (a > at) out.push(line.text.slice(at, a));
      out.push(<em key={i}>{line.text.slice(a, b)}</em>);
      at = b;
    });
    out.push(line.text.slice(at));
    return out;
  }, [line]);
  return <span className="dl-text">{parts ?? (line.text || " ")}</span>;
}

const SIGN = { context: " ", add: "+", del: "-" } as const;

export function DiffViewer({ diff, loading, error, onRetry, mode = "unified", selection, hunkActions, activeHunk, lineSlot, maxLines = 4000, label }: DiffViewerProps) {
  if (error) return <ErrorStrip error={error} title="Could not load the diff" onRetry={onRetry} />;
  if (loading || !diff) return <Skeleton rows={6} height={20} label="Loading diff" />;
  if (diff.binary) return <EmptyState title="Binary file">No text diff to show for {diff.path}.</EmptyState>;
  if (diff.tooLarge) return <EmptyState title="Diff too large to show">Open {diff.path} in your editor, or view it in the terminal with git diff.</EmptyState>;
  if (!diff.hunks.length) return <EmptyState title="No line changes">Only the mode or name of {diff.path} changed.</EmptyState>;

  let budget = maxLines;
  return (
    <div className={`diff diff-${mode}`} role="table" aria-label={label ?? `Diff of ${diff.path}`}>
      {diff.hunks.map((h, hi) => {
        if (budget <= 0) return null;
        const lines = h.lines.slice(0, budget);
        budget -= lines.length;
        return (
          <div key={hi} className={`hunk ${activeHunk === hi ? "active" : ""}`} role="rowgroup">
            <div className="hunk-h" role="row">
              <span className="mono" role="cell" title={h.header}>
                {hunkTitle(h.header, h.newStart)}
              </span>
              {hunkActions && <span className="hunk-actions">{hunkActions(h, hi)}</span>}
            </div>
            {mode === "split" ? <SplitRows hunk={h} lines={lines} /> : lines.map((l, li) => (
              <Fragment key={li}>
                <div
                  role="row"
                  className={`dl dl-${l.kind} ${selection?.isSelected(hi, li) ? "picked" : ""} ${selection && l.kind !== "context" ? "pickable" : ""}`}
                  onClick={selection && l.kind !== "context" ? (e) => selection.onLineClick(hi, li, e) : undefined}
                  aria-selected={selection && l.kind !== "context" ? selection.isSelected(hi, li) : undefined}
                >
                  <span className="dl-no" role="cell">{l.oldNo ?? ""}</span>
                  <span className="dl-no" role="cell">{l.newNo ?? ""}</span>
                  <span className="dl-sign" role="cell">{SIGN[l.kind]}</span>
                  <Text line={l} />
                </div>
                {lineSlot?.(h, hi, l, li)}
              </Fragment>
            ))}
          </div>
        );
      })}
      {budget <= 0 && <p className="diff-more">Diff truncated after {maxLines.toLocaleString("en-US")} lines. Open the file in your editor for the rest.</p>}
    </div>
  );
}

function SplitRows({ lines }: { hunk: Hunk; lines: DiffLine[] }) {
  const rows: [DiffLine | null, DiffLine | null][] = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    if (l.kind === "context") {
      rows.push([l, l]);
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "add") adds.push(lines[i++]!);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push([dels[k] ?? null, adds[k] ?? null]);
  }
  return (
    <>
      {rows.map(([a, b], i) => (
        <div key={i} className="sl" role="row">
          <Side line={a} no={a?.oldNo} />
          <Side line={b} no={b?.newNo} />
        </div>
      ))}
    </>
  );
}

function Side({ line, no }: { line: DiffLine | null; no: number | null | undefined }) {
  if (!line) return <div className="sl-side sl-empty" role="cell" />;
  return (
    <div className={`sl-side dl-${line.kind}`} role="cell">
      <span className="dl-no">{no ?? ""}</span>
      <Text line={line} />
    </div>
  );
}
