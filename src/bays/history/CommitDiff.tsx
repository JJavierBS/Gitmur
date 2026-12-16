import { ChipGroup } from "../../components/Chip";
import { DiffViewer } from "../../components/DiffViewer";
import { PaneHeader } from "../../components/Pane";
import { useCommitFileDiff } from "../../hooks/data";
import { useHistory } from "./store";

/** Diff of one file of the selected commit, shown over the graph. */
export function CommitDiff({ repo, oid, path, back }: { repo: string; oid: string; path: string; back: React.ReactNode }) {
  const mode = useHistory((s) => s.diffMode);
  const setMode = useHistory((s) => s.setDiffMode);
  const diff = useCommitFileDiff(repo, oid, path);
  return (
    <>
      <PaneHeader
        title={
          <span className="mono-title" title={path}>
            {path} · {oid.slice(0, 7)}
          </span>
        }
        tools={
          <>
            {back}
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
