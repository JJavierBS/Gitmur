import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Kbd } from "../../components/Kbd";
import type { Account, ForgeKind, ReviewThread } from "../../ipc/types";
import { ago, who } from "./model";
import { Markdown } from "./Markdown";

/** Collapsed "Reply…" line that opens into a text box; Ctrl/Cmd+Enter sends, Esc closes. */
export function ReplyBox({
  placeholder = "Reply…",
  submitLabel = "Reply",
  onSubmit,
  startOpen = false,
  onCancel,
  keyHint,
  className = "",
}: {
  placeholder?: string;
  submitLabel?: string;
  onSubmit: (body: string) => Promise<boolean>;
  startOpen?: boolean;
  onCancel?: () => void;
  keyHint?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(startOpen);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) area.current?.focus();
  }, [open]);

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await onSubmit(text);
    setBusy(false);
    if (ok) {
      setText("");
      setOpen(startOpen);
      if (startOpen) onCancel?.();
    }
  };
  const cancel = () => {
    setOpen(false);
    setText("");
    onCancel?.();
  };

  if (!open)
    return (
      <button type="button" className={`reply-trigger ${className}`} onClick={() => setOpen(true)}>
        <span>{placeholder}</span>
        {keyHint && <Kbd>{keyHint}</Kbd>}
      </button>
    );
  return (
    <div className={`reply-box ${className}`}>
      <textarea
        ref={area}
        value={text}
        aria-label={placeholder}
        placeholder={placeholder}
        rows={3}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
        }}
      />
      <div className="reply-actions">
        <span className="faint-ink">Markdown · <Kbd combo="mod+enter" /> to send</span>
        <span className="sp" />
        <Button variant="ink" size="sm" onClick={cancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="inkSolid" size="sm" onClick={() => void send()} loading={busy} disabled={!text.trim()}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

export function ThreadView({
  thread,
  forge,
  accounts,
  onReply,
  inline,
}: {
  thread: ReviewThread;
  forge: ForgeKind;
  accounts: Account[] | undefined;
  onReply: (thread: ReviewThread, body: string) => Promise<boolean>;
  inline?: boolean;
}) {
  return (
    <div className={`thread ${inline ? "thread-inline" : ""} ${thread.resolved ? "resolved" : ""}`} role="group" aria-label={`Thread${thread.line ? ` on line ${thread.line}` : ""}`}>
      {(thread.outdated || thread.resolved || (!inline && thread.path)) && (
        <div className="thread-flags mono">
          {!inline && thread.path && (
            <span>
              {thread.path}
              {thread.line ? `:${thread.line}` : ""}
            </span>
          )}
          {thread.outdated && <span className="flag">outdated</span>}
          {thread.resolved && <span className="flag">resolved</span>}
        </div>
      )}
      {thread.comments.map((c) => (
        <div key={c.id} className="comment">
          <div className="comment-meta mono">
            {who(c.author, forge, accounts)}
            {thread.line && inline ? ` · line ${thread.line}` : ""} · {ago(c.createdAt)}
          </div>
          <Markdown source={c.body} empty="(empty comment)" />
        </div>
      ))}
      <ReplyBox keyHint={inline ? "R" : undefined} onSubmit={(b) => onReply(thread, b)} />
    </div>
  );
}
