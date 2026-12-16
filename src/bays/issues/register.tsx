import { registerAction } from "../../actions/registry";
import { registerPaletteSource } from "../../actions/sources";
import { api } from "../../ipc/api";
import type { IssueFilter } from "../../ipc/types";
import { useApp } from "../../state/app";
import { queryClient } from "../../state/query";
import { FORGE_LABEL } from "../pulls/model";
import { forgeKeys, refreshForge, useIssueList } from "../pulls/queries";
import { registerBay } from "../registry";
import { issueHandle, IssuesBay } from "./IssuesBay";
import { issueKey, useIssues } from "./store";

const OPEN: IssueFilter = { state: "open", assignedToMe: false, label: null, search: null };

function useIssueCount(repo: string): number | null {
  const q = useIssueList(repo, OPEN);
  return q.data ? q.data.items.length : null;
}

registerBay({ id: "issues", title: "Issues", component: IssuesBay, useCount: useIssueCount });

registerAction([
  { id: "issues.refresh", title: "Refresh issues", group: "Issues", bay: "issues", shortcut: "r", run: (c) => c.repo && void refreshForge(c.repo, "issues") },
  { id: "issues.work", title: "Work on the selected issue (new branch)", group: "Issues", bay: "issues", shortcut: "w", run: () => issueHandle?.work() },
  { id: "issues.comment", title: "Comment on the selected issue", group: "Issues", bay: "issues", shortcut: "c", run: () => issueHandle?.comment() },
  { id: "issues.toggleState", title: "Close or reopen the selected issue", group: "Issues", bay: "issues", shortcut: "x", run: () => issueHandle?.toggleState() },
  { id: "issues.browser", title: "Open issue in browser", group: "Issues", bay: "issues", shortcut: "o", run: () => issueHandle?.browser() },
  { id: "issues.search", title: "Search issues", group: "Issues", bay: "issues", shortcut: "/", run: () => issueHandle?.search() },
  { id: "issues.mine", title: "Toggle: issues assigned to me", group: "Issues", bay: "issues", shortcut: "m", run: () => useIssues.getState().toggleMine() },
]);

registerPaletteSource({
  id: "issues",
  title: "Issues",
  order: 22,
  minQuery: 1,
  search: async (_q, ctx) => {
    if (!ctx.repo) return [];
    const repo = ctx.repo;
    try {
      const res = await queryClient.fetchQuery({ queryKey: forgeKeys.issues(repo, OPEN), queryFn: () => api.listIssues(repo, OPEN), staleTime: 60_000 });
      return res.items.map((i) => ({
        id: `issue:${i.forge}:${i.number}`,
        label: `#${i.number} ${i.title}`,
        detail: `${FORGE_LABEL[i.forge]} issue${i.labels.length ? ` · ${i.labels.map((l) => l.name).join(", ")}` : ""}`,
        run: () => {
          useApp.getState().setBay("issues");
          const s = useIssues.getState();
          if (s.filter.state !== "open" || s.filter.assignedToMe || s.filter.label || s.filter.search) {
            s.setState("open");
            s.setLabel(null);
            s.setSearch(null);
            if (s.filter.assignedToMe) s.toggleMine();
          }
          s.select(issueKey(i));
        },
      }));
    } catch {
      return [];
    }
  },
});
