import { Button } from "../../components/Button";
import { PaneHeader } from "../../components/Pane";
import { commit, toggleAmend } from "./ops";
import { useChanges } from "./store";

const LIMIT = 72;

export function Composer({ branch, stagedCount }: { branch: string; stagedCount: number }) {
  const summary = useChanges((s) => s.summary);
  const body = useChanges((s) => s.body);
  const amend = useChanges((s) => s.amend);
  const set = useChanges((s) => s.set);
  const over = summary.length > LIMIT;
  const canCommit = !!summary.trim() && (stagedCount > 0 || amend);
  return (
    <form
      className="composer"
      aria-label="Commit message"
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
    >
      <PaneHeader
        title={`${amend ? "Amend last commit on" : "Commit to"} ${branch}`}
        tools={
          <span className={`mono ${over ? "over" : "faint"}`} aria-live="polite" title="Summary length; keep it under 72">
            {summary.length}/{LIMIT}
          </span>
        }
      />
      <div className="card composer-card">
        <input
          id="commit-summary"
          className="summary"
          value={summary}
          onChange={(e) => set({ summary: e.target.value })}
          placeholder="Summary: what this commit does"
          aria-invalid={over || undefined}
          aria-describedby="summary-hint"
          spellCheck
          onKeyDown={(e) => {
            if (e.key === "Enter" && !(e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              document.getElementById("commit-body")?.focus();
            }
          }}
        />
        <textarea id="commit-body" className="body" value={body} onChange={(e) => set({ body: e.target.value })} placeholder="Body (optional): explain why, not what." rows={4} />
      </div>
      <p id="summary-hint" className="sr-only">
        Summaries over 72 characters are cut off by many tools.
      </p>
      <div className="composer-actions">
        <Button className={`toggle ${amend ? "on" : ""}`} aria-pressed={amend} onClick={() => void toggleAmend()} title="Load the last commit's message and replace that commit">
          <span className="box" aria-hidden />
          Amend last commit
        </Button>
        <span className="sp" />
        <Button variant="solid" type="submit" combo="mod+enter" disabled={!canCommit} title={!summary.trim() ? "Write a summary first" : stagedCount === 0 && !amend ? "Stage files first (S or A)" : undefined}>
          {amend ? "Amend commit" : `Commit ${stagedCount} ${stagedCount === 1 ? "file" : "files"}`}
        </Button>
      </div>
    </form>
  );
}
