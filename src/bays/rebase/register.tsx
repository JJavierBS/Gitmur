import { branchItems } from "../../actions/builtin";
import { registerAction, type ActionContext, type PickItem } from "../../actions/registry";
import { api } from "../../ipc/api";
import { age } from "../../lib/time";
import { useApp } from "../../state/app";
import { useClearanceStore } from "../../state/clearance";
import { registerBay } from "../registry";
import { ACTIONS } from "./model";
import { RebaseBay, rebaseHandle, startInteractive, useRebase } from "./RebaseBay";

registerBay({ id: "rebase", title: "Interactive rebase", component: RebaseBay });

async function bases(c: ActionContext): Promise<PickItem[]> {
  const branches = await branchItems(c, { excludeHead: true });
  let commits: PickItem[] = [];
  try {
    const chunk = await api.graphChunk(c.repo!, "current", 1, 40);
    commits = chunk.rows.map((r) => ({ id: `commit:${r.oid}`, label: `${r.shortOid} ${r.summary}`, value: r.oid, detail: `commit · ${r.authorName.split(" ")[0]} · ${age(r.time)}` }));
  } catch {
    /* branches alone are enough to pick from */
  }
  return [...branches, ...commits];
}

const active = () => !!rebaseHandle;

registerAction([
  {
    id: "rebase.interactive",
    title: "Interactive rebase…",
    group: "Branch",
    shortcut: "mod+shift+i",
    keywords: "reorder squash fixup reword drop todo",
    enabled: (c) => !!c.repo && !!c.info?.head.branch && c.info.state.kind === "clean",
    arg: { kind: "pick", prompt: "Interactive rebase onto", items: bases, expand: true },
    run: (_c, onto) => onto && startInteractive(onto),
  },
  { id: "rebase.moveDown", title: "Move commit down", group: "Interactive rebase", bay: "rebase", shortcut: ["alt+j", "alt+arrowdown", "alt+∆"], enabled: active, run: () => rebaseHandle?.move(1) },
  { id: "rebase.moveUp", title: "Move commit up", group: "Interactive rebase", bay: "rebase", shortcut: ["alt+k", "alt+arrowup", "alt+˚"], enabled: active, run: () => rebaseHandle?.move(-1) },
  ...ACTIONS.map((a) => ({ id: `rebase.${a.action}`, title: `Set ${a.label}: ${a.hint.toLowerCase()}`, group: "Interactive rebase", bay: "rebase", shortcut: a.key, enabled: active, run: () => rebaseHandle?.act(a.action) })),
  { id: "rebase.start", title: "Start interactive rebase (read back first)", group: "Interactive rebase", bay: "rebase", shortcut: "mod+enter", enabled: active, run: () => rebaseHandle?.start() },
  {
    id: "rebase.cancel",
    title: "Leave interactive rebase",
    group: "Interactive rebase",
    bay: "rebase",
    shortcut: "escape",
    hidden: true,
    run: () => {
      const prev = useApp.getState().previousBay;
      useApp.getState().setBay(prev === "rebase" ? "history" : prev);
    },
  },
]);

// Once the planned rebase has run to the end, the edited plan is spent.
useClearanceStore.subscribe((s, prev) => {
  if (s.phase === "done" && prev.phase !== "done" && s.clearance?.operation.kind === "interactiveRebase" && s.outcome?.tone === "good") {
    useRebase.getState().set({ onto: null, items: null, original: [], selected: 0 });
    if (useApp.getState().bay === "rebase") useApp.getState().setBay("history");
  }
});
