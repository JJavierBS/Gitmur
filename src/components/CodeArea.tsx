import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit as indentUnitFacet, syntaxHighlighting } from "@codemirror/language";
import { goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { languageOf, loadLanguage } from "../lib/languages";
import { indentUnit } from "../lib/textEditing";

// Syntax stays clear of the green and red that mean added and removed.
const COLORS = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.escape], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], color: "var(--syn-value)" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.self], color: "var(--syn-type)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName, t.labelName], color: "var(--syn-call)" },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName)], color: "var(--syn-name)" },
  { tag: [t.comment, t.meta, t.processingInstruction], color: "var(--syn-comment)" },
  { tag: t.heading, color: "var(--syn-call)", fontWeight: "700" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: [t.link, t.url], color: "var(--syn-call)", textDecoration: "underline" },
  { tag: t.invalid, color: "var(--alert)" },
]);

/** Lines added and removed against `base`, kept up to date while typing, with a button to take one back. */
function changeMarks(base: string | null): Extension {
  return unifiedMergeView({
    original: base ?? "",
    diffConfig: { scanLimit: 2000, timeout: 150 },
    mergeControls: (type, action) => {
      const b = document.createElement("button");
      if (type === "accept") {
        b.hidden = true;
        return b;
      }
      b.type = "button";
      b.className = "revert-chunk";
      b.textContent = "Revert";
      b.title = "Put this block back as it was";
      b.onmousedown = action;
      return b;
    },
  });
}

interface Props {
  path: string;
  value: string;
  base: string | null;
  /** Line to show first, counted from 1. */
  line?: number;
  onChange(value: string): void;
  onLeave(): void;
}

const CodeArea = forwardRef<{ focus(): void }, Props>(function CodeArea(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const marks = useRef(new Compartment());
  const latest = useRef(props);
  latest.current = props;
  useImperativeHandle(ref, () => ({ focus: () => view.current?.focus() }), []);

  useEffect(() => {
    const { value, base, line, path } = latest.current;
    const language = new Compartment();
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          indentUnitFacet.of(indentUnit(value)),
          EditorState.tabSize.of(4),
          syntaxHighlighting(COLORS),
          language.of([]),
          marks.current.of(changeMarks(base)),
          EditorView.contentAttributes.of({ "aria-label": `Contents of ${path}`, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) latest.current.onChange(u.state.doc.toString());
          }),
          keymap.of([
            ...searchKeymap,
            { key: "Escape", run: () => (latest.current.onLeave(), true) },
            { key: "Alt-ArrowDown", run: goToNextChunk },
            { key: "Alt-ArrowUp", run: goToPreviousChunk },
            indentWithTab,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
        ],
      }),
    });
    view.current = v;
    const at = v.state.doc.line(Math.max(1, Math.min(line ?? 1, v.state.doc.lines))).from;
    v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    v.focus();
    const id = languageOf(path);
    let gone = false;
    if (id) void loadLanguage(id).then((l) => !gone && v.dispatch({ effects: language.reconfigure(l) }), () => undefined);
    return () => {
      gone = true;
      view.current = null;
      v.destroy();
    };
  }, []);

  // The file was reloaded from disk, or the edits were discarded.
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== props.value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: props.value } });
  }, [props.value]);

  const shownBase = useRef(props.base);
  useEffect(() => {
    if (shownBase.current === props.base) return;
    shownBase.current = props.base;
    view.current?.dispatch({ effects: marks.current.reconfigure(changeMarks(props.base)) });
  }, [props.base]);

  return <div className="file-editor" ref={host} />;
});

export default CodeArea;
