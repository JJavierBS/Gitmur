import { getActionContext, registerAction } from "../../actions/registry";
import type { RefInfo } from "../../ipc/types";
import { queryClient } from "../../state/query";
import { keys } from "../../hooks/data";
import { registerBay } from "../registry";
import { BranchesBay, createFrom, renameBranch, useBranchSel } from "./BranchesBay";

registerBay({ id: "branches", title: "Branches", component: BranchesBay });

function selected(): RefInfo | undefined {
  const ctx = getActionContext();
  const refs = ctx.repo ? queryClient.getQueryData<RefInfo[]>(keys.refs(ctx.repo)) : undefined;
  const name = useBranchSel.getState().name;
  return refs?.find((r) => r.name === name) ?? refs?.find((r) => r.isHead);
}
const local = () => selected()?.kind === "local";
const remoteOf = (r: RefInfo) => r.upstream?.split("/")[0] ?? getActionContext().info?.remotes[0]?.name ?? "origin";

registerAction([
  { id: "branches.new", title: "New branch from selected…", group: "Branches", bay: "branches", shortcut: "n", run: () => createFrom(selected()?.short ?? "HEAD") },
  { id: "branches.rename", title: "Rename selected branch…", group: "Branches", bay: "branches", shortcut: "r", enabled: local, run: () => renameBranch(selected()!.short) },
  {
    id: "branches.delete",
    title: "Delete selected branch or tag…",
    group: "Branches",
    bay: "branches",
    shortcut: ["d", "delete"],
    enabled: () => !!selected() && !selected()!.isHead,
    operation: () => {
      const r = selected()!;
      if (r.kind === "tag") return { kind: "deleteTag", name: r.short };
      if (r.kind === "remote") {
        const i = r.short.indexOf("/");
        return { kind: "deleteRemoteBranch", remote: r.short.slice(0, i), branch: r.short.slice(i + 1) };
      }
      return { kind: "deleteBranch", name: r.short, force: false };
    },
  },
  { id: "branches.merge", title: "Merge selected into current branch", group: "Branches", bay: "branches", shortcut: "m", enabled: () => !!selected() && !selected()!.isHead, operation: () => ({ kind: "merge", target: selected()!.short, noFf: false }) },
  { id: "branches.rebaseOnto", title: "Rebase current branch onto selected", group: "Branches", bay: "branches", shortcut: "shift+r", enabled: () => !!selected() && !selected()!.isHead, operation: () => ({ kind: "rebase", onto: selected()!.short }) },
  { id: "branches.push", title: "Push selected branch", group: "Branches", bay: "branches", shortcut: "p", enabled: local, operation: () => ({ kind: "push", remote: remoteOf(selected()!), branch: selected()!.short, force: "none", setUpstream: !selected()!.upstream }) },
  { id: "branches.setUpstream", title: "Push selected branch and set upstream", group: "Branches", bay: "branches", shortcut: "shift+p", enabled: local, operation: () => ({ kind: "push", remote: remoteOf(selected()!), branch: selected()!.short, force: "none", setUpstream: true }) },
]);
