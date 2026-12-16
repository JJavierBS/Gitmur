import type { FileChange } from "../../ipc/types";

export const STATUS_LETTER: Record<FileChange["status"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", typeChange: "T", untracked: "?", conflicted: "U" };

export function Counts({ f }: { f: Pick<FileChange, "additions" | "deletions" | "binary" | "status"> }) {
  if (f.binary) return <span className="m">binary</span>;
  if (f.status === "untracked") return <span className="m">new</span>;
  return (
    <span className="m counts">
      {f.additions ? `+${f.additions}` : ""}
      {f.additions && f.deletions ? " " : ""}
      {f.deletions ? `−${f.deletions}` : ""}
    </span>
  );
}
