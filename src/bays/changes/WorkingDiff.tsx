import { useEffect, type ReactNode } from "react";
import { setActiveNav } from "../../actions/nav";
import { Button } from "../../components/Button";
import { Chip, ChipGroup } from "../../components/Chip";
import { DiffViewer, type LineSelectionApi } from "../../components/DiffViewer";
import { FileEditor } from "../../components/FileEditor";
import { FilePath } from "../../components/FilePath";
import { PaneHeader } from "../../components/Pane";
import { useWorkingDiff } from "../../hooks/data";
import { useNavList } from "../../hooks/useListSelection";
import { askAboutWorkingFile } from "./ask";
import { draftKey, useEditor } from "../../state/editor";
import { discardHunk, stageHunk } from "./ops";
import { useChanges } from "./store";

/** Diff of the selected working-tree file, with hunk and line staging. */
export function WorkingDiff({ repo, bay, tools }: { repo: string; bay: string; tools?: ReactNode }) {
  const s = useChanges();
  const diff = useWorkingDiff(repo, s.path, s.source);
  const hunks = diff.data?.hunks ?? [];
  useEffect(() => {
    s.set({ hunkCount: hunks.length, activeHunk: Math.min(s.activeHunk, Math.max(0, hunks.length - 1)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hunks.length]);

  const diffNav = useNavList("changes.diff", bay, {
    move: (d) => s.set({ activeHunk: Math.max(0, Math.min(hunks.length - 1, s.activeHunk + d)), pick: null, focus: "diff" }),
    edge: (w) => s.set({ activeHunk: w === "top" ? 0 : Math.max(0, hunks.length - 1), focus: "diff" }),
    open: () => void stageHunk(s.activeHunk),
  });

  const selection: LineSelectionApi | undefined =
    s.granularity === "lines" && s.diffMode === "unified"
      ? {
          isSelected: (h, l) => s.pick?.hunk === h && s.pick.lines.includes(l),
          onLineClick: (h, l, e) => {
            const p = s.pick;
            setActiveNav("changes.diff");
            if (e.shiftKey && p && p.hunk === h) {
              const [a, b] = [Math.min(p.anchor, l), Math.max(p.anchor, l)];
              const kinds = hunks[h]!.lines;
              const range = Array.from({ length: b - a + 1 }, (_, k) => a + k).filter((i) => kinds[i]!.kind !== "context");
              s.set({ pick: { hunk: h, lines: [...new Set([...p.lines, ...range])].sort((x, y) => x - y), anchor: p.anchor }, activeHunk: h, focus: "diff" });
            } else if (p && p.hunk === h) {
              const lines = p.lines.includes(l) ? p.lines.filter((x) => x !== l) : [...p.lines, l].sort((x, y) => x - y);
              s.set({ pick: { hunk: h, lines, anchor: l }, activeHunk: h, focus: "diff" });
            } else s.set({ pick: { hunk: h, lines: [l], anchor: l }, activeHunk: h, focus: "diff" });
          },
        }
      : undefined;

  const editing = useEditor((e) => !!s.path && !!e.files[draftKey(repo, s.path)]);
  if (editing && s.path) return <FileEditor key={s.path} repo={repo} path={s.path} source={s.source} line={hunks[s.activeHunk]?.lines.find((l) => l.kind !== "context" && l.newNo)?.newNo ?? hunks[s.activeHunk]?.newStart} />;

  const picked = s.pick?.lines.length ?? 0;

  return (
    <>
      <PaneHeader
        title={
          <span className="title-row">
            <FilePath path={s.path ?? ""} />
            {s.source === "staged" && <span className="editor-state">staged</span>}
          </span>
        }
        tools={
          <>
            {tools}
            <Button size="sm" icon="ask" combo="q" title="Ask your coding agent about this change" onClick={() => askAboutWorkingFile()}>
              Ask
            </Button>
            <Button size="sm" icon="edit" combo="e" disabled={diff.data?.status === "deleted" || diff.data?.binary} onClick={() => s.path && useEditor.getState().open(repo, s.path)}>
              Edit
            </Button>
            <ChipGroup
              label="Selection"
              value={s.granularity}
              onChange={(g) => s.set({ granularity: g, pick: null, diffMode: g === "lines" ? "unified" : s.diffMode })}
              options={[
                { value: "hunks", label: "Hunks", title: "Stage whole hunks" },
                { value: "lines", label: "Lines", title: "Click lines, Shift-click a range, then S" },
              ]}
            />
            <Chip on={s.diffMode === "split"} onClick={() => s.set({ diffMode: s.diffMode === "split" ? "unified" : "split", granularity: "hunks", pick: null })}>
              Split
            </Chip>
          </>
        }
      />
      <div className="diff-scroll" {...diffNav} tabIndex={0} onFocus={() => (setActiveNav("changes.diff"), s.set({ focus: "diff" }))}>
        <DiffViewer
          diff={diff.data}
          loading={diff.isLoading}
          error={diff.error}
          onRetry={() => void diff.refetch()}
          mode={s.diffMode}
          activeHunk={s.focus === "diff" ? s.activeHunk : undefined}
          selection={selection}
          hunkActions={(_h, i) => {
            const on = s.focus === "diff" && s.activeHunk === i;
            const n = s.pick?.hunk === i ? s.pick.lines.length : 0;
            return s.source === "unstaged" ? (
              <>
                <Button variant={on ? "inkSolid" : "ink"} size="sm" keyLabel="S" onClick={() => void stageHunk(i)}>
                  {n ? `Stage ${n} ${n === 1 ? "line" : "lines"}` : "Stage hunk"}
                </Button>
                <Button variant="ink" size="sm" keyLabel="X" onClick={() => void discardHunk(i)}>
                  {n ? "Discard lines…" : "Discard…"}
                </Button>
              </>
            ) : (
              <Button variant={on ? "inkSolid" : "ink"} size="sm" keyLabel="U" onClick={() => void stageHunk(i)}>
                {n ? `Unstage ${n} ${n === 1 ? "line" : "lines"}` : "Unstage hunk"}
              </Button>
            );
          }}
        />
        {s.granularity === "lines" && !picked && <p className="diff-tip">Click changed lines to pick them; Shift-click picks a range. Then S stages only those lines.</p>}
      </div>
    </>
  );
}
