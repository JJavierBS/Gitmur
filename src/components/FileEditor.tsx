import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { registerAction } from "../actions/registry";
import { api } from "../ipc/api";
import type { EditableFile } from "../ipc/types";
import { changedSpan, indentEdit, indentUnit, newlineEdit, type TextEdit } from "../lib/textEditing";
import { draftKey, useEditor } from "../state/editor";
import { errorKind, errorMessage, queryClient, refreshRepo } from "../state/query";
import { Button } from "./Button";
import { ErrorStrip } from "./ErrorStrip";
import { PaneHeader } from "./Pane";
import { Skeleton } from "./Skeleton";

const LINE = 22;
const TAB = 4;

const width = (line: string) => line.length + (line.split("\t").length - 1) * (TAB - 1);

/** Replaces text as if typed, so the field's own undo history keeps working. */
function type(el: HTMLTextAreaElement, e: TextEdit) {
  el.setSelectionRange(e.from, e.to);
  if (!document.execCommand("insertText", false, e.insert)) {
    el.setRangeText(e.insert, e.from, e.to, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  el.setSelectionRange(...e.select);
}

/**
 * Plain-text editor for a file of the working tree. Saving never overwrites a change made
 * elsewhere without asking, and each save can be undone from the journal.
 */
export function FileEditor({ repo, path, line }: { repo: string; path: string; line?: number }) {
  const key = ["repo", repo, "file", path];
  const file = useQuery({ queryKey: key, queryFn: () => api.openFile(repo, path), retry: false });
  const draft = useEditor((s) => s.files[draftKey(repo, path)]);
  const { edit, close } = useEditor.getState();
  const disk = file.data;
  const text = draft?.text ?? disk?.text ?? "";
  const dirty = draft?.text != null;
  const [ask, setAsk] = useState<"leave" | "conflict" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => text.split("\n"), [text]);
  const numbers = useMemo(() => Array.from({ length: lines.length }, (_, i) => i + 1).join("\n"), [lines.length]);
  const longest = useMemo(() => lines.reduce((m, l) => Math.max(m, width(l)), 0), [lines]);
  const [from, to] = useMemo(() => (dirty && disk ? changedSpan(disk.text.split("\n"), lines) : [0, 0]), [dirty, disk, lines]);

  const ready = !!disk;
  useEffect(() => {
    if (!ready || !area.current || !scroller.current) return;
    const at = Math.max(0, (line ?? 1) - 1);
    const start = area.current.value.split("\n", at).reduce((n, l) => n + l.length + 1, 0);
    area.current.focus({ preventScroll: true });
    area.current.setSelectionRange(start, start);
    scroller.current.scrollTop = Math.max(0, at * LINE - scroller.current.clientHeight / 3);
    // Only when the file opens: later changes must not move the caret.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const change = (value: string) => {
    if (!disk) return;
    setError(null);
    const version = draft?.version ?? disk.version;
    edit(repo, path, value === disk.text && version === disk.version ? { text: null, version: null } : { text: value, version });
  };

  const save = async (version = draft?.version ?? disk?.version) => {
    const value = useEditor.getState().files[draftKey(repo, path)]?.text;
    if (value == null || !version || busy) return value == null;
    setBusy(true);
    setError(null);
    try {
      const next = await api.saveFile(repo, path, value, version);
      queryClient.setQueryData<EditableFile>(key, next);
      const now = useEditor.getState().files[draftKey(repo, path)]?.text;
      // Keep anything typed while the save was running.
      edit(repo, path, now == null || now === value ? { text: null, version: null } : { text: now, version: next.version });
      setAsk(null);
      setSavedOnce(true);
      refreshRepo(repo);
      return true;
    } catch (e) {
      if (errorKind(e) === "blocked") setAsk("conflict");
      else setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const overwrite = async () => {
    try {
      const current = await api.openFile(repo, path);
      await save(current.version);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const discard = () => {
    setAsk(null);
    void queryClient.invalidateQueries({ queryKey: key });
    edit(repo, path, { text: null, version: null });
  };
  const leave = () => (dirty ? setAsk("leave") : close(repo, path));

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => registerAction({ id: "editor.save", title: "Save file", group: "Changes", shortcut: "mod+s", allowInInput: true, run: () => saveRef.current() }), []);

  // Leaving another way (a different file or view) closes the editor unless it holds unsaved text.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (!mounted.current && useEditor.getState().files[draftKey(repo, path)]?.text == null) close(repo, path);
      });
    };
  }, [repo, path, close]);

  return (
    <>
      <PaneHeader
        title={
          <span className="mono-title" title={path}>
            {path}
            <span className="editor-state" aria-live="polite">
              {dirty ? " · unsaved" : savedOnce ? " · saved" : " · editing"}
            </span>
          </span>
        }
        tools={
          <>
            <Button size="sm" keyLabel="Esc" onClick={leave}>
              Close editor
            </Button>
            <Button size="sm" variant="solid" combo="mod+s" disabled={!dirty} loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </>
        }
      />
      {ask === "leave" && dirty && (
        <div className="editor-ask" role="alertdialog" aria-label="Unsaved changes">
          <p>
            Save your changes to <b>{path}</b>?
          </p>
          <Button size="sm" variant="solid" autoFocus onClick={() => void save().then((ok) => ok && close(repo, path))}>
            Save and close
          </Button>
          <Button size="sm" onClick={() => (setAsk(null), area.current?.focus())}>
            Keep editing
          </Button>
          <Button size="sm" variant="danger" onClick={() => (discard(), close(repo, path))}>
            Discard them
          </Button>
        </div>
      )}
      {ask === "conflict" && dirty && (
        <div className="editor-ask" role="alertdialog" aria-label="The file changed on disk">
          <p>
            <b>{path}</b> changed on disk while you were editing, so nothing was saved.
          </p>
          <Button size="sm" onClick={() => setAsk(null)}>
            Keep editing
          </Button>
          <Button size="sm" onClick={discard}>
            Load the disk version
          </Button>
          <Button size="sm" variant="danger" onClick={() => void overwrite()}>
            Overwrite it with mine
          </Button>
        </div>
      )}
      {error && <ErrorStrip error={{ kind: "io", message: error }} title="Could not save the file" />}
      {file.isError && !disk ? (
        <ErrorStrip error={file.error} title="This file cannot be edited here" />
      ) : !disk ? (
        <Skeleton rows={12} height={LINE} label="Opening file" />
      ) : (
        <div className="file-editor" ref={scroller}>
          <pre className="fe-numbers" aria-hidden>
            {numbers}
          </pre>
          <div className="fe-code" style={{ minWidth: `calc(${longest + 1}ch + 28px)` }}>
            {to > from && <div className="fe-changed" style={{ top: from * LINE, height: (to - from) * LINE }} aria-hidden />}
            <textarea
              ref={area}
              value={text}
              rows={lines.length}
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={`Contents of ${path}`}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                const el = e.currentTarget;
                const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
                if (e.key === "Escape") {
                  e.preventDefault();
                  leave();
                } else if (e.key === "Tab" && plain) {
                  e.preventDefault();
                  type(el, indentEdit(text, el.selectionStart, el.selectionEnd, indentUnit(text), e.shiftKey));
                } else if (e.key === "Enter" && plain && !e.shiftKey) {
                  e.preventDefault();
                  type(el, newlineEdit(text, el.selectionStart, el.selectionEnd));
                }
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
