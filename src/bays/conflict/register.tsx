import { registerAction } from "../../actions/registry";
import { registerBay } from "../registry";
import { ConflictBay, conflictHandle } from "./ConflictBay";

registerBay({ id: "conflict", title: "Conflicts", component: ConflictBay });

registerAction([
  { id: "conflict.ours", title: "Take ours for this conflict", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "1", run: () => conflictHandle?.pick("ours") },
  { id: "conflict.theirs", title: "Take theirs for this conflict", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "2", run: () => conflictHandle?.pick("theirs") },
  { id: "conflict.bothOurs", title: "Keep both, ours first", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "3", run: () => conflictHandle?.pick("bothOursFirst") },
  { id: "conflict.bothTheirs", title: "Keep both, theirs first", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "4", run: () => conflictHandle?.pick("bothTheirsFirst") },
  { id: "conflict.next", title: "Next conflict", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "n", run: () => conflictHandle?.hunk(1) },
  { id: "conflict.prev", title: "Previous conflict", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "p", run: () => conflictHandle?.hunk(-1) },
  { id: "conflict.resolve", title: "Mark file resolved", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "m", run: () => conflictHandle?.resolve() },
  { id: "conflict.edit", title: "Edit the result", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "e", run: () => conflictHandle?.focusEditor() },
  { id: "conflict.continue", title: "Continue (read back first)", group: "Conflicts", bay: "conflict", enabled: () => !!conflictHandle, shortcut: "mod+enter", run: () => conflictHandle?.cont() },
]);
