import { registerAction } from "../../actions/registry";
import { registerPaletteSource } from "../../actions/sources";
import { api } from "../../ipc/api";
import { age } from "../../lib/time";
import { useApp } from "../../state/app";
import { askAgent } from "../../actions/askAgent";
import { useEditor } from "../../state/editor";
import { registerBay } from "../registry";
import { branchHere, copySha, selectedOids, tagHere } from "./commitActions";
import { focusHistorySearch, HistoryBay } from "./HistoryBay";
import { useHistory } from "./store";

const sel = () => useHistory.getState().oid;
const has = () => !!sel();

registerBay({ id: "history", title: "History", component: HistoryBay });

registerAction([
  { id: "history.closeDiff", title: "Back to the graph", group: "History", bay: "history", shortcut: "escape", hidden: true, enabled: () => useHistory.getState().diffOpen, run: () => useHistory.getState().closeDiff() },
  {
    id: "history.edit",
    title: "Edit shown file",
    group: "History",
    bay: "history",
    shortcut: "e",
    enabled: () => !useHistory.getState().wip && useHistory.getState().diffOpen && !!useHistory.getState().file,
    run: (ctx) => useEditor.getState().open(ctx.repo!, useHistory.getState().file!),
  },
  {
    id: "history.ask",
    title: "Ask your agent about the shown file",
    group: "History",
    bay: "history",
    shortcut: "q",
    enabled: () => !useHistory.getState().wip && !!useHistory.getState().file && has(),
    run: () => askAgent({ path: useHistory.getState().file!, oid: sel()! }),
  },
  { id: "history.wip", title: "Show uncommitted changes", group: "History", shortcut: "w", bay: "history", run: () => useHistory.getState().selectWip() },
  {
    id: "history.layout",
    title: "Switch between vertical and horizontal graph",
    group: "History",
    bay: "history",
    shortcut: "h",
    keywords: "branches timeline orientation",
    run: () => useHistory.getState().setLayout(useHistory.getState().layout === "horizontal" ? "vertical" : "horizontal"),
  },
  { id: "history.search", title: "Search history", group: "History", bay: "history", shortcut: "/", run: () => focusHistorySearch?.() },
  {
    id: "history.cherryPick",
    title: "Cherry-pick selected commit",
    group: "History",
    bay: "history",
    shortcut: "c",
    enabled: has,
    operation: () => {
      const oids = selectedOids();
      return oids.length ? { kind: "cherryPick", oids } : null;
    },
  },
  { id: "history.revert", title: "Revert selected commit", group: "History", bay: "history", shortcut: "v", enabled: has, operation: () => ({ kind: "revert", oid: sel()! }) },
  { id: "history.checkout", title: "Check out selected commit", group: "History", bay: "history", shortcut: "o", enabled: has, operation: () => ({ kind: "checkout", target: sel()! }) },
  { id: "history.branchHere", title: "Branch from selected commit…", group: "History", bay: "history", shortcut: "b", enabled: has, run: () => void branchHere(sel()!) },
  { id: "history.tag", title: "Tag selected commit…", group: "History", bay: "history", shortcut: "t", enabled: has, run: () => void tagHere(sel()!) },
  { id: "history.reset", title: "Reset current branch to selected commit (mixed)", group: "History", bay: "history", shortcut: "r", enabled: has, operation: () => ({ kind: "reset", target: sel()!, mode: "mixed" }) },
  { id: "history.resetHard", title: "Reset current branch to selected commit (hard)", group: "History", bay: "history", enabled: has, operation: () => ({ kind: "reset", target: sel()!, mode: "hard" }) },
  { id: "history.copy", title: "Copy SHA of selected commit", group: "History", bay: "history", shortcut: "y", enabled: has, run: () => copySha(sel()!) },
  { id: "history.clearMarks", title: "Clear marked commits", group: "History", bay: "history", enabled: () => useHistory.getState().marked.size > 0, run: () => useHistory.getState().clearMarks() },
  { id: "history.scopeAll", title: "History: show all branches", group: "History", run: () => (useHistory.getState().setScope("all"), useApp.getState().setBay("history")) },
  { id: "history.scopeCurrent", title: "History: show current branch only", group: "History", run: () => (useHistory.getState().setScope("current"), useApp.getState().setBay("history")) },
  { id: "history.scopeMine", title: "History: show my commits", group: "History", run: () => (useHistory.getState().setScope("mine"), useApp.getState().setBay("history")) },
]);

registerPaletteSource({
  id: "commits",
  title: "Commits",
  order: 30,
  minQuery: 3,
  search: async (q, ctx) => {
    if (!ctx.repo) return [];
    const scope = useHistory.getState().scope;
    const hits = await api.searchCommits(ctx.repo, scope, q, 6);
    const details = await Promise.all(hits.map((h) => api.graphChunk(ctx.repo!, scope, h.row, 1).then((c) => c.rows[0])));
    return details.flatMap((r) =>
      r
        ? [{ id: r.oid, label: r.summary, detail: age(r.time), run: () => (useApp.getState().setBay("history"), useHistory.getState().jumpTo(r.oid)) }]
        : [],
    );
  },
});
