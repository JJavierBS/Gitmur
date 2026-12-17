import { useEffect, useRef } from "react";
import { useApp } from "../state/app";
import { runAction } from "../actions/registry";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import type { Clearance } from "../ipc/types";
import { plainTitle } from "../lib/text";
import { RECOVERY_LABEL, cancelClearance, confirmLabel, needsConfirmation, recoveryKinds, runClearance, runRecovery, useClearanceStore } from "../state/clearance";

function Details({ c }: { c: Clearance }) {
  if (!c.readback.length) return null;
  return (
    <dl className="cf-list">
      {c.readback.map((r, i) => (
        <div key={i} className="cf-row">
          <dt>{r.label}</dt>
          <dd className={`tone-${r.tone}`}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Recovery({ c, reason }: { c: Pick<Clearance, "operation">; reason: string | null }) {
  return (
    <>
      {recoveryKinds({ operation: c.operation, blocked: reason }).map((k, i) => {
        const danger = k === "forcePush" || k === "forceDelete";
        return (
          <Button key={k} variant={danger ? "danger" : i === 0 ? "solid" : "bay"} data-primary={i === 0 && !danger ? "" : undefined} onClick={() => void runRecovery(k, c.operation)}>
            {RECOVERY_LABEL[k]}
          </Button>
        );
      })}
    </>
  );
}

/** Centered dialog for operations that need a decision: destructive, blocked, or previewed by choice. */
function ConfirmDialog({ c }: { c: Clearance }) {
  const ref = useRef<HTMLDivElement>(null);
  const hasRecovery = recoveryKinds(c).length > 0;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const root = ref.current;
    (root?.querySelector<HTMLElement>("[data-primary]") ?? root?.querySelector<HTMLElement>("button"))?.focus();
    return () => prev?.focus?.();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelClearance();
    } else if (e.key === "Tab") {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
      if (!items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const danger = needsConfirmation(c);
  return (
    <div className="veil cf-veil" onPointerDown={(e) => e.target === e.currentTarget && cancelClearance()}>
      <div ref={ref} className="cf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cf-title" onKeyDown={onKeyDown}>
        <h2 id="cf-title" className="cf-title">
          {plainTitle(c.title)}
        </h2>
        {c.blocked && (
          <p className="cf-blocked">
            <Icon name="warn" size={15} /> <span>{c.blocked.charAt(0).toUpperCase() + c.blocked.slice(1)}</span>
          </p>
        )}
        <Details c={c} />
        {!c.blocked && c.undo && <p className="cf-note">{c.undo}</p>}
        {!c.blocked && !c.undo && danger && <p className="cf-note">This cannot be undone.</p>}
        {!c.blocked && c.needsNetwork && <p className="cf-note">Needs network access.</p>}
        <div className="cf-actions">
          <Button keyLabel="Esc" onClick={() => cancelClearance()}>
            {c.blocked && !hasRecovery ? "Close" : "Cancel"}
          </Button>
          {c.blocked ? (
            <Recovery c={c} reason={c.blocked} />
          ) : (
            <Button variant={danger ? "danger" : "solid"} className={danger ? "cf-run-danger" : undefined} data-primary="" onClick={() => void runClearance()}>
              {confirmLabel(c.operation)}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function ClearanceBar() {
  const s = useClearanceStore();
  const confirmBefore = useApp((x) => !!x.settings?.confirmBeforeRun);
  const bay = useApp((x) => x.bay);

  const live = (
    <div className="sr-only" aria-live="polite" role="status">
      {s.phase === "done" ? s.outcome?.message : s.phase === "error" ? s.error : s.phase === "review" && s.clearance ? `${plainTitle(s.clearance.title)}. Enter confirms, Escape cancels.` : ""}
    </div>
  );

  const c = s.clearance;
  if (s.phase === "review" && c) {
    return (
      <>
        {live}
        <ConfirmDialog c={c} />
      </>
    );
  }
  if (s.phase === "running" && c) {
    const line = s.progress[s.progress.length - 1];
    return (
      <div className="cf-pill running" aria-busy>
        {live}
        <span className="spinner" aria-hidden />
        <span className="cf-msg">{plainTitle(c.title)}</span>
        {line && <span className="cf-sub">{line}</span>}
      </div>
    );
  }
  if (s.phase === "done" && s.outcome) {
    const o = s.outcome;
    return (
      <div className={`cf-pill tone-${o.tone}`}>
        {live}
        <span className={`cf-status ${o.tone === "danger" ? "bad" : "good"}`}>
          <Icon name={o.tone === "danger" ? "warn" : "check"} size={13} />
        </span>
        <span className="cf-msg">
          {o.message}
          {o.stopped && bay !== "conflict" && " The conflict resolver is open."}
        </span>
        {o.journalId && (
          <Button size="sm" combo="mod+z" onClick={() => void runAction("git.undo")}>
            Undo
          </Button>
        )}
        <Button size="sm" variant="quiet" aria-label="Dismiss" onClick={() => cancelClearance()}>
          <Icon name="x" size={13} />
        </Button>
      </div>
    );
  }
  if (s.phase === "error") {
    return (
      <div className="cf-pill tone-danger" role="alert">
        {live}
        <span className="cf-status bad">
          <Icon name="warn" size={13} />
        </span>
        <span className="cf-msg wrap">{s.error}</span>
        {c && <Recovery c={c} reason={s.error} />}
        <Button size="sm" keyLabel="Esc" onClick={() => cancelClearance()}>
          Dismiss
        </Button>
      </div>
    );
  }
  if (s.phase === "preview" && (c || s.error)) {
    const holds = !!c && (confirmBefore || needsConfirmation(c) || !!c.blocked);
    return (
      <div className="cf-pill preview" aria-label="Preview">
        {live}
        {c ? (
          <>
            <span className="cf-msg wrap">
              <b>{plainTitle(c.title)}</b>
              {c.blocked ? <span className="cf-blocked-inline"> {c.blocked}</span> : c.readback.map((r, i) => <span key={i} className={`cf-chip tone-${r.tone}`}>{`${r.label} ${r.value}`}</span>)}
            </span>
            {!c.blocked && (
              <span className="cf-sub">
                <Kbd>Enter</Kbd> {holds ? "to review" : "to run"}
              </span>
            )}
          </>
        ) : (
          <span className="cf-msg wrap">{s.error}</span>
        )}
      </div>
    );
  }
  return live;
}
