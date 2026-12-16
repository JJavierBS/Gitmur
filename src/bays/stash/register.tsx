import { registerAction } from "../../actions/registry";
import { registerBay } from "../registry";
import { useStashes } from "../../hooks/data";
import { StashBay, stashOps, useStashSel } from "./StashBay";

registerBay({ id: "stash", title: "Stash", component: StashBay, useCount: (repo) => useStashes(repo).data?.length ?? null });

const i = () => useStashSel.getState().index;
registerAction([
  { id: "stash.apply", title: "Apply selected stash", group: "Stash", bay: "stash", shortcut: "a", operation: () => ({ kind: "stashApply", index: i(), pop: false }) },
  { id: "stash.pop", title: "Pop selected stash", group: "Stash", bay: "stash", shortcut: "p", operation: () => ({ kind: "stashApply", index: i(), pop: true }) },
  { id: "stash.drop", title: "Drop selected stash…", group: "Stash", bay: "stash", shortcut: ["d", "delete"], run: () => stashOps.drop(i()) },
]);
