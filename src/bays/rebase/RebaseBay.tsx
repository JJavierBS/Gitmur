import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { runAction } from "../../actions/registry";
import { Button } from "../../components/Button";
import { Card, Dock } from "../../components/Dock";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Kbd } from "../../components/Kbd";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useNavList } from "../../hooks/useListSelection";
import { api } from "../../ipc/api";
import type { TodoAction, TodoItem } from "../../ipc/types";
import { LineGutter } from "../../components/LineGutter";
import { useBranchColors, useRefs } from "../../hooks/data";
import { useApp } from "../../state/app";
import { requestClearance } from "../../state/clearance";
import type { BayProps } from "../registry";
import { ACTIONS, folds, moveItem, setAction, setMessage, summarize, validate } from "./model";
import "./rebase.css";

interface RebaseUi {
  onto: string | null;
  items: TodoItem[] | null;
  original: TodoItem[];
  selected: number;
  set(p: Partial<Omit<RebaseUi, "set">>): void;
}
export const useRebase = create<RebaseUi>((set) => ({ onto: null, items: null, original: [], selected: 0, set: (p) => set(p) }));

export function startInteractive(onto: string) {
  useRebase.getState().set({ onto, items: null, original: [], selected: 0 });
  useApp.getState().setBay("rebase");
}

export interface RebaseHandle {
  move(delta: number): void;
  act(a: TodoAction): void;
  start(): void;
  editMessage(): void;
}
export let rebaseHandle: RebaseHandle | null = null;

let urlOntoConsumed = false;
const short = (oid: string) => oid.slice(0, 7);

export function RebaseBay({ repo, info }: BayProps) {
  const ui = useRebase();
  useEffect(() => {
    if (urlOntoConsumed || useRebase.getState().onto) return;
    urlOntoConsumed = true;
    const want = new URLSearchParams(location.search).get("onto");
    if (want) useRebase.getState().set({ onto: want });
  }, []);
  const onto = ui.onto;
  const colors = useBranchColors();
  const refs = useRefs(repo);
  const todo = useQuery({ queryKey: ["repo", repo, "rebaseTodo", onto], queryFn: () => api.rebaseTodo(repo, onto!), enabled: !!onto, staleTime: Infinity, gcTime: 0 });
  useEffect(() => {
    if (todo.data && !useRebase.getState().items) useRebase.getState().set({ items: todo.data, original: todo.data, selected: 0 });
  }, [todo.data]);

  const items = ui.items ?? [];
  const sel = Math.min(ui.selected, Math.max(0, items.length - 1));
  const listRef = useRef<HTMLDivElement>(null);
  const msgRef = useRef<HTMLTextAreaElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const summary = summarize(items, ui.original);
  const blocked = ui.items ? validate(items) : null;
  const busy = info.state.kind !== "clean";

  const update = (next: TodoItem[], selected = sel) => ui.set({ items: next, selected });
  const move = (delta: number) => {
    if (!items.length) return;
    const to = Math.max(0, Math.min(items.length - 1, sel + delta));
    if (to !== sel) update(moveItem(items, sel, to), to);
  };
  const act = (a: TodoAction) => {
    if (!items.length) return;
    update(setAction(items, sel, a));
    if (a === "reword") setTimeout(() => msgRef.current?.focus(), 0);
  };
  const start = () => {
    if (!onto || blocked || !ui.items || busy) return;
    void requestClearance({ kind: "interactiveRebase", onto, todo: items });
  };

  rebaseHandle = { move, act, start, editMessage: () => msgRef.current?.focus() };
  useEffect(
    () => () => {
      rebaseHandle = null;
    },
    [],
  );

  useEffect(() => {
    document.getElementById(`todo-${sel}`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const nav = useNavList(
    "rebase.todo",
    "rebase",
    {
      move: (d) => ui.set({ selected: Math.max(0, Math.min(items.length - 1, sel + d)) }),
      edge: (w) => ui.set({ selected: w === "top" ? 0 : Math.max(0, items.length - 1) }),
      open: () => items[sel]?.action === "reword" && msgRef.current?.focus(),
    },
    true,
  );

  if (!onto)
    return (
      <section className="pane rebase-empty" aria-label="Interactive rebase">
        <EmptyState
          title="Pick a base to rebase onto"
          actions={
            <Button variant="solid" combo="mod+shift+i" onClick={() => void runAction("rebase.interactive")}>
              Choose a base…
            </Button>
          }
        >
          Every commit on {info.head.branch ?? "HEAD"} that is not on the base becomes a row you can reorder, reword, squash or drop. Nothing runs until the read-back.
        </EmptyState>
      </section>
    );

  const current = items[sel];
  const lane = colors.of(info.head.branch ?? "");
  const ontoLane = refs.data?.find((r) => r.short === onto)?.color ?? 0;
  const branch = info.head.branch ?? `detached ${info.head.oid?.slice(0, 7) ?? ""}`;
  return (
    <div className="bay-grid rebase-grid">
      <section className="pane rebase-pane" aria-label="Rebase plan">
        <PaneHeader
          title={`Interactive rebase · ${branch} onto ${onto}`}
          tools={
            <>
              <Button size="sm" variant="quiet" disabled={!summary.changed} onClick={() => ui.set({ items: ui.original, selected: 0 })}>
                Reset plan
              </Button>
              <Button size="sm" keyLabel="Esc" onClick={() => useApp.getState().setBay(useApp.getState().previousBay === "rebase" ? "history" : useApp.getState().previousBay)}>
                Cancel
              </Button>
            </>
          }
        />
        <p className="rebase-lead">Oldest first: the top row replays first. Squash and fixup fold a row into the one above it.</p>
        {todo.isError ? (
          <ErrorStrip error={todo.error} title={`Could not list commits onto ${onto}`} onRetry={() => void todo.refetch()} />
        ) : !ui.items ? (
          <Skeleton rows={5} height={34} label="Loading commits" />
        ) : !items.length ? (
          <EmptyState title={`${branch} is already on top of ${onto}`}>There are no commits to replay. Pick another base from the palette.</EmptyState>
        ) : (
          <div
            ref={listRef}
            className="todo-list"
            role="listbox"
            aria-label="Rebase todo"
            tabIndex={0}
            aria-activedescendant={`todo-${sel}`}
            {...nav}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-todo]") ?? [])];
              let to = rows.length - 1;
              for (let i = 0; i < rows.length; i++) {
                const r = rows[i]!.getBoundingClientRect();
                if (e.clientY < r.top + r.height / 2) {
                  to = i > drag.from ? i - 1 : i;
                  break;
                }
              }
              if (to !== drag.to) setDrag({ ...drag, to });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag) update(moveItem(items, drag.from, drag.to), drag.to);
              setDrag(null);
            }}
          >
            <div className="line-row landing" aria-hidden>
              <LineGutter height={44} lane={ontoLane} trunkLane={lane} trunk="start" fork={false} />
              <span className="ell">
                Lands on <b>{onto}</b>
              </span>
            </div>
            {items.map((t, i) => {
              const dropBefore = drag && drag.to === i && drag.from > i;
              const dropAfter = drag && drag.to === i && drag.from < i;
              return (
                <Strip
                  key={t.oid}
                  id={`todo-${i}`}
                  data-todo
                  role="option"
                  aria-selected={i === sel}
                  aria-label={`${t.action} ${short(t.oid)} ${t.summary}`}
                  selected={i === sel}
                  dim={t.action === "drop"}
                  className={`line-row todo-strip act-${t.action} ${folds(t.action) ? "folds" : ""} ${drag?.from === i ? "dragging" : ""} ${dropBefore ? "drop-before" : ""} ${dropAfter ? "drop-after" : ""}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", t.oid);
                    setDrag({ from: i, to: i });
                    ui.set({ selected: i });
                  }}
                  onDragEnd={() => setDrag(null)}
                  onClick={() => ui.set({ selected: i })}
                >
                  <LineGutter height={44} lane={lane} trunkLane={lane} trunk={i === items.length - 1 ? "end" : "through"} fork={false} hollow={t.action !== "pick"} />
                  <span className="grip" aria-hidden title="Drag to reorder" />
                  <span className="todo-actions" role="group" aria-label={`Action for ${short(t.oid)}`}>
                    {ACTIONS.map((a) => (
                      <button
                        key={a.action}
                        type="button"
                        className={`act ${t.action === a.action ? "on" : ""}`}
                        aria-pressed={t.action === a.action}
                        title={`${a.label} (${a.key}): ${a.hint}`}
                        tabIndex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          ui.set({ selected: i });
                          update(setAction(items, i, a.action), i);
                          if (a.action === "reword") setTimeout(() => msgRef.current?.focus(), 0);
                        }}
                      >
                        {a.key}
                      </button>
                    ))}
                  </span>
                  <span className="todo-word mono">{t.action}</span>
                  <span className="mono sha">{short(t.oid)}</span>
                  <span className="ell todo-msg">
                    {t.action === "reword" && t.message ? (
                      <>
                        <s className="m">{t.summary}</s> {t.message.split("\n")[0]}
                      </>
                    ) : (
                      t.summary
                    )}
                  </span>
                </Strip>
              );
            })}
          </div>
        )}
        <p className="diff-tip">
          <Kbd>j</Kbd> <Kbd>k</Kbd> select · <Kbd combo="alt+j" /> <Kbd combo="alt+k" /> move (or drag) · <Kbd>p</Kbd> <Kbd>r</Kbd> <Kbd>e</Kbd> <Kbd>s</Kbd> <Kbd>f</Kbd> <Kbd>d</Kbd> action · <Kbd combo="mod+enter" /> start
        </p>
      </section>

      <Dock label="Plan" className="rebase-dock">
        <Card lane={lane}>
          <h3>
            {summary.result} commit{summary.result === 1 ? "" : "s"} on top of {onto}
          </h3>
          <ul className="plan-counts mono">
            {ACTIONS.filter((a) => summary.counts[a.action]).map((a) => (
              <li key={a.action}>
                <b>{summary.counts[a.action]}</b> {a.label}
              </li>
            ))}
            {summary.reordered && <li>reordered</li>}
          </ul>
          <p className="plan-note">{summary.changed ? "Start reads back the plan, predicted conflicts and whether pushed commits get rewritten; nothing runs before you clear it." : "Unchanged plan: this is a plain rebase. Reorder or change actions first, or start as is."}</p>
          {blocked && <p className="plan-blocked">{blocked}</p>}
          {busy && <p className="plan-blocked">A {info.state.kind} is in progress. Finish or abort it first.</p>}
          <div className="plan-actions">
            <Button variant="inkSolid" combo="mod+enter" disabled={!!blocked || busy || !ui.items} onClick={start}>
              Start rebase…
            </Button>
          </div>
        </Card>
        {current?.action === "reword" && (
          <>
            <PaneHeader className="gap" title={`Message for ${short(current.oid)}`} />
            <Card className="reword-card">
              <textarea
                ref={msgRef}
                className="reword-area"
                aria-label={`New message for ${short(current.oid)}`}
                value={current.message ?? ""}
                rows={6}
                onChange={(e) => update(setMessage(items, sel, e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    start();
                  }
                }}
              />
              <p className="plan-note">First line is the summary. Esc returns to the list.</p>
            </Card>
          </>
        )}
        {current && current.action !== "reword" && (
          <>
            <PaneHeader className="gap" title={<span className="sr-only">Selected</span>} />
            <Card className="reword-card">
              <p className="mono m">{short(current.oid)}</p>
              <p className="sel-summary">{current.summary}</p>
              <p className="plan-note">{ACTIONS.find((a) => a.action === current.action)?.hint}.</p>
            </Card>
          </>
        )}
      </Dock>
    </div>
  );
}
