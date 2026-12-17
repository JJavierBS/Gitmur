import { useEffect, useMemo, useRef, useState } from "react";
import { getAction, getActionContext, isEnabled, listActions, recencyBoost, recordUse, runAction, shortcutsOf, subscribeActions, type Action, type PickItem } from "../actions/registry";
import { listPaletteSources, type PaletteEntry } from "../actions/sources";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import type { Operation } from "../ipc/types";
import { rank } from "../lib/fuzzy";
import { formatShortcut } from "../lib/platform";
import { useApp } from "../state/app";
import { confirmPreview, previewClearance, requestClearance } from "../state/clearance";

interface Row {
  key: string;
  group: string;
  label: string;
  detail?: string;
  mono?: boolean;
  shortcut?: string;
  indices?: number[];
  operation?: Operation | null;
  /** Enter on an action that needs an argument moves to the argument step. */
  argAction?: Action;
  run?: () => unknown;
}

const ACTION_LIMIT = 7;
const GROUP_LIMIT = 4;
const stripEllipsis = (t: string) => t.replace(/…$/, "").trim();

function Highlight({ text, indices }: { text: string; indices?: number[] }) {
  if (!indices?.length) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {[...text].map((ch, i) => (set.has(i) ? <mark key={i}>{ch}</mark> : <span key={i}>{ch}</span>))}
    </>
  );
}

function useActionsList(): Action[] {
  const [v, setV] = useState(0);
  useEffect(() => subscribeActions(() => setV((x) => x + 1)), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => listActions(), [v]);
}

/** Loads the pick items of argument actions that expand into concrete rows ("Rebase onto main"). */
function useExpansions(actions: Action[], active: boolean): Map<string, PickItem[]> {
  const [map, setMap] = useState(new Map<string, PickItem[]>());
  useEffect(() => {
    if (!active) return;
    let live = true;
    const ctx = getActionContext();
    const exp = actions.filter((a) => a.arg?.kind === "pick" && a.arg.expand && isEnabled(a, ctx));
    void Promise.all(exp.map(async (a) => [a.id, await (a.arg as Extract<Action["arg"], { kind: "pick" }>).items(ctx)] as const)).then((pairs) => {
      if (live) setMap(new Map(pairs));
    });
    return () => {
      live = false;
    };
  }, [actions, active]);
  return map;
}

export function Palette() {
  const req = useApp((s) => s.palette);
  const prompt = useApp((s) => s.prompt);
  const close = useApp((s) => s.closePalette);
  const settings = useApp((s) => s.settings);
  const actions = useActionsList();
  const [query, setQuery] = useState(req?.query ?? prompt?.initial ?? "");
  const [argFor, setArgFor] = useState<Action | null>(req?.actionId ? (getAction(req.actionId) ?? null) : null);
  const [argItems, setArgItems] = useState<PickItem[] | null>(null);
  const [sourceRows, setSourceRows] = useState<Row[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const expansions = useExpansions(actions, !argFor && !prompt);

  useEffect(() => {
    restore.current = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => restore.current?.focus?.();
  }, []);

  useEffect(() => {
    setArgItems(null);
    if (argFor?.arg?.kind === "pick") {
      let live = true;
      void Promise.resolve(argFor.arg.items(getActionContext())).then((items) => live && setArgItems(items));
      return () => {
        live = false;
      };
    }
    if (argFor?.arg?.kind === "text") setQuery(argFor.arg.initial?.(getActionContext()) ?? "");
    return undefined;
  }, [argFor]);

  useEffect(() => {
    if (argFor || prompt) return setSourceRows([]);
    let live = true;
    const ctx = getActionContext();
    const t = setTimeout(async () => {
      const groups = await Promise.all(
        listPaletteSources()
          .filter((s) => query.trim().length >= (s.minQuery ?? 0))
          .map(async (s) => {
            try {
              const entries: PaletteEntry[] = await s.search(query, ctx);
              const text = (e: PaletteEntry) => `${e.label} ${e.detail ?? ""}`;
              let ranked = rank(entries, query, text);
              // "rebase onto ma" should still surface branch "main": fall back to the last word.
              const lastWord = query.trim().split(/\s+/).pop() ?? "";
              if (!ranked.length && lastWord.length >= 2 && lastWord !== query.trim()) ranked = rank(entries, lastWord, text);
              return ranked
                .slice(0, GROUP_LIMIT)
                .map(({ item: e, match }): Row => ({ key: `${s.id}:${e.id}`, group: s.title, label: e.label, detail: e.detail, mono: e.mono, indices: match.indices.filter((i) => i < e.label.length), operation: e.operation, run: e.run }));
            } catch {
              return [];
            }
          }),
      );
      if (live) setSourceRows(groups.flat());
    }, 60);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, argFor, prompt]);

  const rows: Row[] = useMemo(() => {
    const ctx = getActionContext();
    if (prompt) return [];
    if (argFor) {
      if (argFor.arg?.kind !== "pick") return [];
      return rank(argItems ?? [], query, (i) => `${i.label} ${i.detail ?? ""}`).map(({ item, match }) => ({
        key: item.id,
        group: argFor.arg!.prompt,
        label: item.label,
        detail: item.detail,
        mono: item.mono,
        indices: match.indices.filter((i) => i < item.label.length),
        operation: argFor.operation?.(ctx, item.value) ?? null,
        run: () => runAction(argFor.id, item.value),
      }));
    }
    const pool: (Row & { id: string })[] = [];
    for (const a of actions) {
      if (a.hidden || !isEnabled(a, ctx)) continue;
      const sc = shortcutsOf(a)[0];
      pool.push({ id: a.id, key: a.id, group: "Actions", label: a.title, shortcut: sc, argAction: a.arg ? a : undefined, operation: a.arg ? null : (a.operation?.(ctx) ?? null), run: () => runAction(a.id) });
      const items = query.trim() ? expansions.get(a.id) : undefined;
      for (const it of items ?? []) {
        const label = `${stripEllipsis(a.title)} ${it.label}`;
        pool.push({ id: a.id, key: `${a.id}:${it.id}`, group: "Actions", label, operation: a.operation?.(ctx, it.value) ?? null, run: () => runAction(a.id, it.value) });
      }
    }
    const keywords = new Map(actions.map((a) => [a.id, a.keywords ?? ""]));
    const ranked = rank(pool, query, (r) => `${r.label}${keywords.get(r.id) ? ` ${keywords.get(r.id)}` : ""}`, (r) => recencyBoost(r.id) - (r.key.includes(":") ? 1 : 0));
    const out = ranked.slice(0, query.trim() ? ACTION_LIMIT : 12).map(({ item, match }) => ({ ...item, indices: match.indices.filter((i) => i < item.label.length) }));
    return [...out, ...sourceRows];
  }, [actions, argFor, argItems, query, sourceRows, expansions, prompt]);

  useEffect(() => setActive(0), [query, argFor]);
  const cur = rows[Math.min(active, rows.length - 1)];

  useEffect(() => {
    const t = setTimeout(() => void previewClearance(cur?.operation ?? null), 110);
    return () => clearTimeout(t);
  }, [cur?.key, cur?.operation]);

  useEffect(() => {
    list.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const finish = () => {
    if (prompt) prompt.resolve(null);
    close();
  };

  const choose = async (row: Row | undefined, wantDirect: boolean) => {
    const confirmFirst = !!useApp.getState().settings?.confirmBeforeRun;
    if (prompt) {
      prompt.resolve(query.trim() || null);
      return;
    }
    if (argFor?.arg?.kind === "text") {
      const value = query.trim();
      if (!value && argFor.id !== "stash.pushWithMessage") return;
      close();
      await runAction(argFor.id, value, { direct: wantDirect });
      return;
    }
    if (!row) return;
    if (row.argAction) {
      setArgFor(row.argAction);
      setQuery("");
      return;
    }
    close();
    if (row.operation) {
      recordUse(row.key.split(":")[0]!);
      // Safe operations run on Enter. With "preview safe operations" on, Enter opens the preview
      // and Ctrl/Cmd+Enter runs it anyway; destructive and blocked operations always open it.
      if (confirmFirst && !wantDirect && confirmPreview()) return;
      await requestClearance(row.operation, { direct: wantDirect });
      return;
    }
    await previewClearance(null);
    await row.run?.();
  };

  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      void choose(cur, mod);
    } else if (e.key === "Tab" && cur?.argAction) {
      e.preventDefault();
      setArgFor(cur.argAction);
      setQuery("");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (argFor && !req?.actionId) {
        setArgFor(null);
        setQuery("");
      } else {
        void previewClearance(null);
        finish();
      }
    } else if (e.key === "Backspace" && !query && argFor && !req?.actionId) {
      setArgFor(null);
    }
  };

  const textMode = !!prompt || argFor?.arg?.kind === "text";
  const title = prompt?.title ?? argFor?.arg?.prompt;
  let lastGroup = "";
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && (void previewClearance(null), finish())}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={title ?? "Command palette"} onKeyDown={onKey}>
        <div className="q">
          <Icon name="search" size={18} />
          {title && <span className="q-step">{title}</span>}
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={textMode ? ((argFor?.arg?.kind === "text" ? argFor.arg.placeholder : prompt?.placeholder) ?? "") : argFor ? "Type to filter" : "Type a command, branch or commit"}
            role="combobox"
            aria-expanded={!textMode}
            aria-controls="palette-list"
            aria-activedescendant={cur ? `pal-${active}` : undefined}
            aria-autocomplete="list"
            spellCheck={false}
          />
          {cur?.argAction && <Kbd>Tab args</Kbd>}
        </div>
        {!textMode && (
          <div className="pal-list" id="palette-list" role="listbox" ref={list}>
            {rows.map((r, i) => {
              const head = r.group !== lastGroup;
              lastGroup = r.group;
              return (
                <div key={r.key}>
                  {head && <div className="label pal-group">{r.group}</div>}
                  <div
                    id={`pal-${i}`}
                    data-idx={i}
                    role="option"
                    aria-selected={i === active}
                    className={`pal-row ${i === active ? "sel" : ""}`}
                    onPointerMove={() => setActive(i)}
                    onClick={() => void choose(r, false)}
                  >
                    <span className={r.mono ? "mono" : ""}>
                      <Highlight text={r.label} indices={r.indices} />
                      {r.argAction && !r.label.endsWith("…") && "…"}
                    </span>
                    <span className="mono pal-meta">{r.shortcut ? formatShortcut(r.shortcut) : (r.detail ?? "")}</span>
                  </div>
                </div>
              );
            })}
            {!rows.length && <p className="pal-empty">{argFor && !argItems ? "Loading…" : "No match. Try fewer letters, or a branch or commit message."}</p>}
          </div>
        )}
        <div className="pal-foot">
          <span>
            <Kbd>↑↓</Kbd> choose
          </span>
          <span>
            <Kbd>Enter</Kbd> {textMode ? "confirm" : settings?.confirmBeforeRun ? "preview" : "run"}
          </span>
          {!textMode && settings?.confirmBeforeRun && (
            <span>
              <Kbd combo="mod+enter" /> run now
            </span>
          )}
          {!textMode && <span className="pal-note">Destructive operations always ask first</span>}
          <span>
            <Kbd>Esc</Kbd> {argFor && !req?.actionId ? "back" : "close"}
          </span>
        </div>
      </div>
    </div>
  );
}
