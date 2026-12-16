import { registerAction, type ActionContext } from "../../actions/registry";
import { registerPaletteSource } from "../../actions/sources";
import { api } from "../../ipc/api";
import type { PullRequest } from "../../ipc/types";
import { useApp } from "../../state/app";
import { useClearanceStore } from "../../state/clearance";
import { queryClient } from "../../state/query";
import { registerBay } from "../registry";
import { FORGE_LABEL, moveHorizontal, parsePrKey } from "./model";
import { boardColumns, PullsBay } from "./PullsBay";
import { checkoutBranch, reviewHandle } from "./PrReview";
import { forgeKeys, refreshForge, usePrList } from "./queries";
import { usePulls } from "./store";

function usePrCount(repo: string): number | null {
  const q = usePrList(repo, "involvesMe");
  return q.data ? q.data.items.filter((p) => p.column !== "closed").length : null;
}

registerBay({ id: "pulls", title: "Pull requests", component: PullsBay, useCount: usePrCount });

const onBoard = () => !usePulls.getState().open;
const inReview = () => !!usePulls.getState().open;
const selectedPr = (ctx: ActionContext): PullRequest | undefined => {
  const p = parsePrKey(usePulls.getState().selected ?? "");
  if (!p || !ctx.repo) return undefined;
  const lists = queryClient.getQueriesData<{ items: PullRequest[] }>({ queryKey: ["forge", ctx.repo, "prs"] });
  for (const [, data] of lists) {
    const hit = data?.items.find((x) => x.forge === p.forge && x.number === p.number);
    if (hit) return hit;
  }
  return undefined;
};

registerAction([
  { id: "pulls.refresh", title: "Refresh pull requests", group: "Pull requests", bay: "pulls", shortcut: "r", run: (c) => c.repo && void refreshForge(c.repo) },
  { id: "pulls.left", title: "Previous column", group: "Pull requests", bay: "pulls", shortcut: ["h", "arrowleft"], hidden: true, enabled: onBoard, run: () => usePulls.getState().select(moveHorizontal(boardColumns, usePulls.getState().selected, -1)) },
  { id: "pulls.right", title: "Next column", group: "Pull requests", bay: "pulls", shortcut: ["l", "arrowright"], hidden: true, enabled: onBoard, run: () => usePulls.getState().select(moveHorizontal(boardColumns, usePulls.getState().selected, 1)) },
  {
    id: "pulls.browser",
    title: "Open pull request in browser",
    group: "Pull requests",
    bay: "pulls",
    shortcut: "o",
    run: (c) => {
      if (inReview()) return reviewHandle?.browser();
      const pr = selectedPr(c);
      if (pr) void api.openExternal(pr.url);
    },
  },
  {
    id: "pulls.checkout",
    title: "Check out pull request branch",
    group: "Pull requests",
    bay: "pulls",
    shortcut: "shift+c",
    run: async (c) => {
      if (inReview()) return reviewHandle?.checkout();
      const pr = selectedPr(c);
      if (pr && c.repo) await checkoutBranch(c.repo, pr.sourceBranch);
    },
  },
  { id: "pulls.back", title: "Back to the board", group: "Pull requests", bay: "pulls", shortcut: ["escape", "backspace"], hidden: true, enabled: inReview, run: () => usePulls.getState().openPr(null) },
  { id: "pulls.nextFile", title: "Next file", group: "Review", bay: "pulls", shortcut: "]", enabled: inReview, run: () => reviewHandle?.file(1) },
  { id: "pulls.prevFile", title: "Previous file", group: "Review", bay: "pulls", shortcut: "[", enabled: inReview, run: () => reviewHandle?.file(-1) },
  { id: "pulls.nextHunk", title: "Next hunk", group: "Review", bay: "pulls", shortcut: "n", enabled: inReview, run: () => reviewHandle?.hunk(1) },
  { id: "pulls.prevHunk", title: "Previous hunk", group: "Review", bay: "pulls", shortcut: "p", enabled: inReview, run: () => reviewHandle?.hunk(-1) },
  { id: "pulls.comment", title: "Comment on the active hunk", group: "Review", bay: "pulls", shortcut: "c", enabled: inReview, run: () => reviewHandle?.comment() },
  { id: "pulls.reply", title: "Reply to the first thread", group: "Review", bay: "pulls", shortcut: "shift+r", enabled: inReview, run: () => reviewHandle?.reply() },
  { id: "pulls.approve", title: "Approve pull request", group: "Review", bay: "pulls", shortcut: "shift+a", enabled: inReview, run: () => reviewHandle?.approve() },
  { id: "pulls.merge", title: "Merge pull request…", group: "Review", bay: "pulls", shortcut: "shift+m", enabled: inReview, run: () => reviewHandle?.merge() },
]);

function openPrFromPalette(pr: PullRequest) {
  useApp.getState().setBay("pulls");
  usePulls.getState().openPr({ forge: pr.forge, number: pr.number });
}

registerPaletteSource({
  id: "pulls",
  title: "Pull requests",
  order: 20,
  minQuery: 1,
  search: async (_q, ctx) => {
    if (!ctx.repo) return [];
    const repo = ctx.repo;
    try {
      const res = await queryClient.fetchQuery({ queryKey: forgeKeys.prs(repo, "open"), queryFn: () => api.listPrs(repo, "open"), staleTime: 60_000 });
      return res.items.map((pr) => ({
        id: `pr:${pr.forge}:${pr.number}`,
        label: `#${pr.number} ${pr.title}`,
        detail: `${FORGE_LABEL[pr.forge]} · ${pr.sourceBranch} → ${pr.targetBranch} · ${pr.author}`,
        run: () => openPrFromPalette(pr),
      }));
    } catch {
      return [];
    }
  },
});

// A PR merge goes through the clearance bar; once it lands, the board and review are out of date.
useClearanceStore.subscribe((s, prev) => {
  if (s.phase === "done" && prev.phase !== "done" && s.clearance?.operation.kind === "mergePullRequest") {
    const repo = useApp.getState().repo;
    if (repo) void refreshForge(repo);
  }
});
