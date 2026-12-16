import { runAction } from "../../actions/registry";
import type { MenuItem } from "../../components/Menu";
import type { Oid } from "../../ipc/types";
import { toast } from "../../state/toast";
import { requestClearance } from "../../state/clearance";
import { promptText } from "../../state/app";
import { useHistory } from "./store";

export const selectedOids = (): Oid[] => {
  const s = useHistory.getState();
  return s.marked.size ? [...s.marked] : s.oid ? [s.oid] : [];
};

export async function branchHere(oid: Oid) {
  const name = await promptText({ title: `New branch at ${oid.slice(0, 7)}`, placeholder: "feature/short-description" });
  if (name) await requestClearance({ kind: "createBranch", name, from: oid, checkout: true });
}

export async function tagHere(oid: Oid) {
  const name = await promptText({ title: `Tag ${oid.slice(0, 7)} as`, placeholder: "v1.2.0" });
  if (name) await requestClearance({ kind: "createTag", name, target: oid, message: null });
}

export function copySha(oid: Oid) {
  void navigator.clipboard?.writeText(oid).then(
    () => toast(`Copied ${oid.slice(0, 7)}`),
    () => toast("Clipboard not available", "danger"),
  );
}

export function commitMenu(oid: Oid, branchesHere: string[]): MenuItem[] {
  const many = useHistory.getState().marked.size > 1;
  return [
    ...branchesHere.map((b, i) => ({ label: `Check out ${b}`, combo: i === 0 ? "o" : undefined, run: () => void requestClearance({ kind: "checkout", target: b }) })),
    { label: branchesHere.length ? "Check out this commit (detached)" : "Check out this commit", combo: branchesHere.length ? undefined : "o", run: () => void requestClearance({ kind: "checkout", target: oid }) },
    { label: "Branch here…", combo: "b", run: () => void branchHere(oid) },
    { label: "Tag…", combo: "t", run: () => void tagHere(oid) },
    { label: many ? `Cherry-pick ${useHistory.getState().marked.size} marked commits` : "Cherry-pick", combo: "c", run: () => void runAction("history.cherryPick"), separated: true },
    { label: "Revert", combo: "v", run: () => void requestClearance({ kind: "revert", oid }) },
    { label: "Merge into current branch", run: () => void requestClearance({ kind: "merge", target: branchesHere[0] ?? oid, noFf: false }) },
    { label: "Reset current branch here (soft)", run: () => void requestClearance({ kind: "reset", target: oid, mode: "soft" }), separated: true },
    { label: "Reset current branch here (mixed)", combo: "r", run: () => void requestClearance({ kind: "reset", target: oid, mode: "mixed" }) },
    { label: "Reset current branch here (hard)…", danger: true, run: () => void requestClearance({ kind: "reset", target: oid, mode: "hard" }) },
    { label: "Copy SHA", combo: "y", run: () => copySha(oid), separated: true },
  ];
}
