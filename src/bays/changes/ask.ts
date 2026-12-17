import { askAgent } from "../../actions/askAgent";
import { keys } from "../../hooks/data";
import type { FileDiff } from "../../ipc/types";
import { useApp } from "../../state/app";
import { queryClient } from "../../state/query";
import { useChanges } from "./store";

/** Asks about the selected file, pointing at the active hunk when the keyboard is in the diff. */
export function askAboutWorkingFile(): void {
  const { path, source, focus, activeHunk } = useChanges.getState();
  const { repo } = useApp.getState();
  if (!path || !repo) return;
  const hunk = focus === "diff" ? queryClient.getQueryData<FileDiff>(keys.workingDiff(repo, path, source))?.hunks[activeHunk] : undefined;
  void askAgent({ path, source, lines: hunk && [hunk.newStart, hunk.newStart + Math.max(0, hunk.newLines - 1)] });
}
