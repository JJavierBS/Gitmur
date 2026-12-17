import { registerAction } from "../../actions/registry";
import { useApp } from "../../state/app";
import { useHistory } from "../history/store";
import { askAboutWorkingFile } from "./ask";
import { useEditor } from "../../state/editor";
import { registerBay } from "../registry";
import { ChangesBay } from "./ChangesBay";
import { commit, discardSelection, stageAll, stageSelection, toggleAmend, unstageAll, unstageSelection } from "./ops";
import { useChanges } from "./store";

registerBay({ id: "changes", title: "Changes", component: ChangesBay });

const c = () => useChanges.getState();
registerAction([
  { id: "changes.stage", title: "Stage selection", group: "Changes", bay: "changes", shortcut: "s", enabled: () => !!c().path && c().source === "unstaged", run: () => stageSelection() },
  { id: "changes.unstage", title: "Unstage selection", group: "Changes", bay: "changes", shortcut: "u", enabled: () => !!c().path && c().source === "staged", run: () => unstageSelection() },
  { id: "changes.stageAll", title: "Stage all changes", group: "Changes", bay: "changes", shortcut: "a", run: () => stageAll() },
  { id: "changes.unstageAll", title: "Unstage everything", group: "Changes", bay: "changes", shortcut: "shift+u", run: () => unstageAll() },
  { id: "changes.discard", title: "Discard selection…", group: "Changes", bay: "changes", shortcut: "x", enabled: () => !!c().path && c().source === "unstaged", run: () => discardSelection() },
  { id: "changes.lines", title: "Toggle line selection", group: "Changes", bay: "changes", shortcut: "l", run: () => c().set({ granularity: c().granularity === "lines" ? "hunks" : "lines", pick: null, diffMode: "unified" }) },
  { id: "changes.nextHunk", title: "Next hunk", group: "Changes", bay: "changes", shortcut: "]", hidden: true, run: () => c().set({ focus: "diff", activeHunk: Math.min(c().hunkCount - 1, c().activeHunk + 1), pick: null }) },
  { id: "changes.prevHunk", title: "Previous hunk", group: "Changes", bay: "changes", shortcut: "[", hidden: true, run: () => c().set({ focus: "diff", activeHunk: Math.max(0, c().activeHunk - 1), pick: null }) },
  { id: "changes.compose", title: "Write commit message", group: "Changes", shortcut: "mod+m", allowInInput: true, run: () => (useApp.getState().bay === "history" ? useHistory.getState().selectWip() : useApp.getState().setBay("changes"), setTimeout(() => document.getElementById("commit-summary")?.focus(), 30)) },
  {
    id: "changes.edit",
    title: "Edit selected file",
    group: "Changes",
    bay: "changes",
    shortcut: "e",
    enabled: (ctx) => !!c().path && (ctx.bay === "changes" || useHistory.getState().diffOpen),
    run: (ctx) => useEditor.getState().open(ctx.repo!, c().path!),
  },
  {
    id: "changes.ask",
    title: "Ask your agent about the selected file",
    group: "Changes",
    bay: "changes",
    shortcut: "q",
    enabled: () => !!c().path,
    run: () => askAboutWorkingFile(),
  },
  { id: "changes.commit", title: "Commit staged changes", group: "Changes", bay: "changes", shortcut: "mod+enter", allowInInput: true, run: () => commit() },
  { id: "changes.amend", title: "Toggle amend last commit", group: "Changes", bay: "changes", run: () => toggleAmend() },
]);
