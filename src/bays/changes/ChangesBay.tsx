import { EmptyState } from "../../components/EmptyState";
import { Kbd } from "../../components/Kbd";
import { useStatus } from "../../hooks/data";
import { draftKey, useEditor } from "../../state/editor";
import type { BayProps } from "../registry";
import { ChangesPanel } from "./ChangesPanel";
import { useChanges } from "./store";
import { WorkingDiff } from "./WorkingDiff";

export function ChangesBay({ repo, info }: BayProps) {
  const status = useStatus(repo).data;
  const path = useChanges((s) => s.path);
  const editing = useEditor((e) => !!path && !!e.files[draftKey(repo, path)]);
  const clean = !!status && status.unstaged.length + status.staged.length + status.conflicted.length === 0;
  return (
    <div className="bay-grid changes">
      <section className="pane changes-left" aria-label="Changed files">
        <ChangesPanel repo={repo} info={info} bay="changes" />
      </section>
      <section className="pane diff-pane" aria-label="Diff">
        {clean && !editing ? (
          <EmptyState title="Working tree clean">
            <p>Edit files in your editor; they show up here as soon as they change.</p>
            <p>
              <Kbd>S</Kbd> stages a file or hunk, <Kbd>A</Kbd> stages everything, <Kbd combo="mod+enter" /> commits.
            </p>
          </EmptyState>
        ) : !path ? (
          <EmptyState title="Select a file">Pick a file on the left to see its changes.</EmptyState>
        ) : (
          <WorkingDiff repo={repo} bay="changes" />
        )}
      </section>
    </div>
  );
}
