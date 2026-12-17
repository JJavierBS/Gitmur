import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { registerAction } from "../actions/registry";
import { api } from "../ipc/api";
import type { DiffSource, EditableFile } from "../ipc/types";
import { draftKey, useEditor } from "../state/editor";
import { errorKind, errorMessage, queryClient, refreshRepo } from "../state/query";
import { Button } from "./Button";
import { ErrorStrip } from "./ErrorStrip";
import { FilePath } from "./FilePath";
import { PaneHeader } from "./Pane";
import { Skeleton } from "./Skeleton";

// The editor brings its own sizeable library, loaded the first time a file is edited.
const CodeArea = lazy(() => import("./CodeArea"));

/**
 * Editor for a file of the working tree, with the changes against `source` marked as you type. Saving never overwrites a change made
 * elsewhere without asking, and each save can be undone from the journal.
 */
export function FileEditor({ repo, path, source, line }: { repo: string; path: string; source: DiffSource; line?: number }) {
  const key = ["repo", repo, "file", path, source];
  const file = useQuery({ queryKey: key, queryFn: () => api.openFile(repo, path, source), retry: false });
  const draft = useEditor((s) => s.files[draftKey(repo, path)]);
  const { edit, close } = useEditor.getState();
  const disk = file.data;
  const text = draft?.text ?? disk?.text ?? "";
  const dirty = draft?.text != null;
  const [ask, setAsk] = useState<"leave" | "conflict" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const area = useRef<{ focus(): void } | null>(null);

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
      const next = await api.saveFile(repo, path, value, version, source);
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
      const current = await api.openFile(repo, path, source);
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
          <span className="title-row">
            <FilePath path={path} />
            <span className="editor-state" aria-live="polite">
              {dirty ? "unsaved" : savedOnce ? "saved" : "editing"}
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
        <Skeleton rows={12} height={22} label="Opening file" />
      ) : (
        <Suspense fallback={<Skeleton rows={12} height={22} label="Opening file" />}>
          <CodeArea ref={area} path={path} value={text} base={disk.base} line={line} onChange={change} onLeave={leave} />
        </Suspense>
      )}
    </>
  );
}
