import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "../ipc/api";
import { useApp } from "../state/app";
import { runAction } from "../actions/registry";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import type { Clearance } from "../ipc/types";
import { armClearance, cancelClearance, requestClearance, runClearance, useClearanceStore } from "../state/clearance";

function ReadBack({ c }: { c: Clearance }) {
  return (
    <p className="rb">
      {c.readback.map((r, i) => (
        <span key={i} className={`rb-item tone-${r.tone}`}>
          {r.label} <b>{r.value}</b>
          {i < c.readback.length - 1 ? " · " : ""}
        </span>
      ))}
      {c.undo && <span className="rb-undo"> · undo: {c.undo.replace(/^Undo /, "").replace(/\.$/, "")}</span>}
      {c.needsNetwork && <span className="rb-net"> · needs network</span>}
    </p>
  );
}

export function ClearanceBar({ hints }: { hints?: React.ReactNode }) {
  const s = useClearanceStore();
  const repo = useApp((x) => x.repo);
  const journal = useQuery({ queryKey: ["repo", repo ?? "", "journal"], queryFn: () => api.journal(repo!), enabled: !!repo });
  const lastEntry = journal.data?.find((e) => !e.undone);
  const runRef = useRef<HTMLButtonElement>(null);
  const bay = useApp((x) => x.bay);
  const sequence = useApp((x) => x.info?.state.kind);
  useEffect(() => {
    if (s.armed) runRef.current?.focus();
  }, [s.armed]);

  const live = (
    <div className="sr-only" aria-live="polite" role="status">
      {s.phase === "done" ? s.outcome?.message : s.phase === "error" ? s.error : s.phase === "review" ? `Read-back: ${s.clearance?.title}. Enter runs, Escape cancels.` : ""}
    </div>
  );

  if (s.phase === "idle" || (s.phase === "preview" && !s.clearance && !s.error)) {
    return (
      <footer className="idle">
        {live}
        <span>Nothing waiting to run</span>
        {(s.last || lastEntry) && (
          <span className="ell">
            Last: {s.last?.message ?? lastEntry!.title}
            {(s.last ? s.last.journalId : lastEntry!.undoable) && (
              <>
                {" · "}
                <Kbd combo="mod+z" /> undo
              </>
            )}
          </span>
        )}
        <span className="sp" />
        {repo && (hints ?? (
          <span>
            <Kbd>1–6</Kbd> views <Kbd>J</Kbd><Kbd>K</Kbd> move <Kbd>Enter</Kbd> open <Kbd combo="mod+k" /> commands
          </span>
        ))}
      </footer>
    );
  }

  const c = s.clearance;
  if (s.phase === "planning") {
    return (
      <footer className="clear rise">
        {live}
        <span className="op op-wait">Reading back…</span>
        <span className="rb">Planning the operation against the current repository state.</span>
        <span />
      </footer>
    );
  }
  if (s.phase === "running" && c) {
    return (
      <footer className="clear" aria-busy>
        {live}
        <span className="op-title">{c.title}</span>
        <div className="progress">
          {(s.progress.length ? s.progress.slice(-2) : ["Running…"]).map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
        <span className="keys">
          <span className="spinner light" aria-hidden /> Running
        </span>
      </footer>
    );
  }
  if (s.phase === "done" && s.outcome) {
    const o = s.outcome;
    return (
      <footer className={`clear done tone-${o.tone}`}>
        {live}
        <span className={`op ${o.tone === "danger" ? "op-danger" : "op-good"}`}>
          <Icon name={o.tone === "danger" ? "warn" : "check"} size={14} /> {o.stopped ? "Stopped" : o.tone === "danger" ? "Failed" : "Done"}
        </span>
        <span className="rb">
          {o.message}
          {o.stopped && bay !== "conflict" && " The conflict resolver is open."}
        </span>
        <span className="keys">
          {o.journalId && (
            <Button variant="bay" combo="mod+z" onClick={() => void runAction("git.undo")}>
              Undo
            </Button>
          )}
          <Button variant="bay" keyLabel="Esc" onClick={() => cancelClearance()}>
            Dismiss
          </Button>
        </span>
      </footer>
    );
  }
  if (s.phase === "error") {
    return (
      <footer className="clear done tone-danger" role="alert">
        {live}
        <span className="op op-danger">
          <Icon name="warn" size={14} /> {c ? "Not run" : "Failed"}
        </span>
        <span className="rb">{s.error}</span>
        <span className="keys">
          <Button variant="bay" keyLabel="Esc" onClick={() => cancelClearance()}>
            Dismiss
          </Button>
        </span>
      </footer>
    );
  }
  if (!c) return null;
  const preview = s.phase === "preview";
  return (
    <footer className={`clear rise ${preview ? "preview" : ""}`} aria-label="Clearance">
      {live}
      <span className={`op-title ${c.destructive ? "destructive" : ""}`}>{c.title}</span>
      <div>
        <ReadBack c={c} />
        {c.blocked && (
          <p className="rb-blocked">
            <Icon name="warn" size={13} /> {c.blocked}
          </p>
        )}
      </div>
      <span className="keys">
        {preview ? (
          <span className="preview-hint">
            <Kbd>Enter</Kbd> in the palette reads this back
          </span>
        ) : (
          <>
            {c.operation.kind === "continue" && (
              <>
                {sequence === "rebasing" && (
                  <Button variant="bay" onClick={() => void requestClearance({ kind: "skip" })} title="Drop the stopped commit and go on">
                    Skip commit
                  </Button>
                )}
                <Button variant="danger" onClick={() => void requestClearance({ kind: "abort" })}>
                  Abort…
                </Button>
              </>
            )}
            {c.operation.kind !== "continue" && (
              <Button variant="bay" keyLabel="Esc" onClick={() => cancelClearance()}>
                Cancel
              </Button>
            )}
            {c.destructive ? (
              <Button
                ref={runRef}
                variant="danger"
                className="iso run-danger"
                data-run="danger"
                disabled={!!c.blocked}
                onClick={() => void runClearance()}
                onBlur={() => armClearance(false)}
                title="Destructive: focus this button, then press Enter"
              >
                {s.armed ? <Kbd>Enter</Kbd> : null}
                Run {c.title.split(" ")[0]?.toLowerCase()}
              </Button>
            ) : (
              <Button variant="solid" keyLabel="Enter" disabled={!!c.blocked} onClick={() => void runClearance()}>
                Cleared, run
              </Button>
            )}
          </>
        )}
      </span>
      {c.destructive && !preview && !s.armed && !c.blocked && <span className="arm-hint">Destructive: Enter moves focus to Run, Enter again runs it</span>}
    </footer>
  );
}
