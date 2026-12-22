import type { RefKind } from "../../ipc/types";

export type ChipSpec = { name: string; kind: "head" | "local" | "remote" | "tag"; remote: string | null };

/** One chip per commit: HEAD's branch, else local, tag, remote; `origin/x` folds into a local `x` at the same commit. */
export function summarizeRefs(refs: string[], kinds: Map<string, RefKind>): { chip: ChipSpec | null; more: number } {
  const kindOf = (r: string) => kinds.get(r);
  const locals = refs.filter((r) => r !== "HEAD" && kindOf(r) === "local");
  const remoteOf = (local: string) => refs.find((r) => kindOf(r) === "remote" && r.slice(r.indexOf("/") + 1) === local) ?? null;
  const folded = new Set(refs.filter((r) => kindOf(r) === "remote" && locals.includes(r.slice(r.indexOf("/") + 1))));
  const visible = refs.filter((r) => r !== "HEAD" && !folded.has(r));
  const hasHead = refs.includes("HEAD");
  const pick = locals[0] ?? visible.find((r) => kindOf(r) === "tag") ?? visible[0];
  if (!pick) return { chip: hasHead ? { name: "HEAD", kind: "head", remote: null } : null, more: 0 };
  const kind = hasHead && kindOf(pick) === "local" ? "head" : kindOf(pick) === "tag" ? "tag" : kindOf(pick) === "remote" ? "remote" : "local";
  return { chip: { name: pick, kind, remote: remoteOf(pick) }, more: visible.length - 1 };
}
