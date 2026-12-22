import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { keys } from "../../hooks/data";
import { api } from "../../ipc/api";
import type { GraphScope, LineChunk, LineNode } from "../../ipc/types";

const PAGE = 400;
const MARGIN = 200;

/** Branch tracks around the visible rows. Pages overlap, so a window never straddles two of them. */
export function useLines(repo: string, scope: GraphScope, generation: number | null, first: number, enabled: boolean): { lines: LineChunk | undefined; error: unknown; retry: () => void; nodeOf: (row: number) => LineNode | undefined } {
  const start = Math.max(0, Math.floor(first / PAGE) * PAGE - MARGIN);
  const query = useQuery({
    queryKey: keys.lines(repo, scope, start, generation),
    queryFn: () => api.graphLines(repo, scope, start, PAGE + 3 * MARGIN),
    enabled: enabled && generation !== null,
    placeholderData: (previous, old) => (old?.queryKey[1] === repo && old.queryKey[3] === scope ? previous : undefined),
  });
  const lines = query.data;
  const nodeOf = useCallback((row: number) => lines?.nodes[row - lines.start], [lines]);
  return { lines, error: query.error, retry: () => void query.refetch(), nodeOf };
}
