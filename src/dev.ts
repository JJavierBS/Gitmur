import { runAction } from "./actions/registry";
import type { Operation } from "./ipc/types";
import { useApp } from "./state/app";
import { requestClearance, runClearance } from "./state/clearance";

/**
 * Browser-only scenario hooks for screenshots and manual checks:
 * ?bay=changes  ?palette=rebase%20onto%20ma  ?op=rebase:main (&run to execute it)  ?action=git.fetch
 */
export function runDevScenario(params: URLSearchParams) {
  const app = useApp.getState();
  const bay = params.get("bay");
  if (bay) app.setBay(bay);
  const delay = Number(params.get("delay") ?? 700);
  setTimeout(() => {
    const q = params.get("palette");
    if (q !== null) useApp.getState().openPalette({ query: q });
    const op = params.get("op");
    if (op) {
      const [kind, a, b] = op.split(":");
      const ops: Record<string, Operation> = {
        checkout: { kind: "checkout", target: a ?? "main" },
        rebase: { kind: "rebase", onto: a ?? "main" },
        merge: { kind: "merge", target: a ?? "main", noFf: false },
        reset: { kind: "reset", target: a ?? "main", mode: (b as "hard") ?? "hard" },
        drop: { kind: "stashDrop", index: 0 },
        push: { kind: "push", remote: "origin", branch: a ?? "feature/graph-virtualization", force: "none", setUpstream: false },
      };
      if (ops[kind!]) void requestClearance(ops[kind!]!).then(() => (params.has("run") ? runClearance() : undefined));
    }
    const action = params.get("action");
    if (action) void runAction(action);
  }, delay);
}
