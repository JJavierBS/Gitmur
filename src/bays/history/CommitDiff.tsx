import { ChipGroup } from "../../components/Chip";
import { askAgent } from "../../actions/askAgent";
import { Button } from "../../components/Button";
import { DiffViewer } from "../../components/DiffViewer";
import { FileEditor } from "../../components/FileEditor";
import { PaneHeader } from "../../components/Pane";
import { useCommitFileDiff } from "../../hooks/data";
import { draftKey, useEditor } from "../../state/editor";
import { useHistory } from "./store";

/** Diff of one file of the selected commit, shown over the graph. */
export function CommitDiff({ repo, oid, path, back }: { repo: string; oid: string; path: string; back: React.ReactNode }) {
  const mode = useHistory((s) => s.diffMode);
  const setMode = useHistory((s) => s.setDiffMode);
  const diff = useCommitFileDiff(repo, oid, path);
  const editing = useEditor((s) => !!s.files[draftKey(repo, path)]);
  if (editing) return <FileEditor key={path} repo={repo} path={path} source="staged" line={diff.data?.hunks[0]?.newStart} />;
  return (
    <>
      <PaneHeader
        title={
          <span className="mono-title" title={path}>
            {path}
          </span>
        }
        tools={
          <>
            {back}
            <Button size="sm" icon="ask" combo="q" title="Ask your coding agent about this change" onClick={() => void askAgent({ path, oid })}>
              Ask
            </Button>
            <Button size="sm" icon="edit" combo="e" disabled={diff.data?.status === "deleted" || diff.data?.binary} title="Edit the version in your working tree" onClick={() => useEditor.getState().open(repo, path)}>
              Edit
            </Button>
            <ChipGroup
              label="Diff layout"
              value={mode}
              onChange={setMode}
              options={[
                { value: "unified", label: "Unified" },
                { value: "split", label: "Split" },
              ]}
            />
          </>
        }
      />
      <div className="diff-scroll" tabIndex={0} key={path}>
        <DiffViewer diff={diff.data} loading={diff.isLoading} error={diff.error} onRetry={() => void diff.refetch()} mode={mode} />
      </div>
    </>
  );
}
