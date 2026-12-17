import type { CSSProperties } from "react";

/** One stroke weight, 16-unit grid, drawn with currentColor. */
const PATHS = {
  chev: "M4 6l4 4 4-4",
  chevRight: "M6 4l4 4-4 4",
  undo: "M6 3.5L3 6.5l3 3M3 6.5h7a3 3 0 010 6H8",
  fetch: "M8 2.5v8M5 7.5l3 3 3-3M3 13.5h10",
  up: "M8 13V3.5M4.5 7L8 3.5 11.5 7",
  down: "M8 3v9.5M4.5 9L8 12.5 11.5 9",
  search: "M7 2.8a4.2 4.2 0 110 8.4 4.2 4.2 0 010-8.4zM10.2 10.2l3.3 3.3",
  check: "M3 8.5l3 3 7-7",
  x: "M4 4l8 8M12 4l-8 8",
  branch: "M5 1.9a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM5 10.9a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM11 3.4a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM5 5.1v5.8M11 6.6c0 3.2-6 2.2-6 4.3",
  run: "M8 3a5 5 0 110 10A5 5 0 018 3zM8 5v3l2 1.5",
  folder: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z",
  clone: "M8 2.5v6M5.5 6L8 8.5 10.5 6M3 9.5v3.5h10V9.5",
  plus: "M8 3v10M3 8h10",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  tag: "M2.5 2.5h5l6 6-5 5-6-6zM5.5 5.5h.01",
  issue: "M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 8h.01",
  edit: "M3 13l.7-3L10.5 3.2l2.3 2.3L6 12.3zM9 4.7l2.3 2.3",
  ask: "M2.8 3.2h10.4v7.4H8.6L5.4 13.2v-2.6H2.8zM6.6 5.9a1.4 1.4 0 112 1.3c-.4.2-.6.4-.6.8M8 9.2h.01",
  commit: "M8 5.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM2 8h3.5M10.5 8H14",
  stash: "M2.5 5.5h11v7.5h-11zM4 3h8M5.5 8.5h5",
  merge: "M5 1.9a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM5 10.9a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM11 7.4a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM5 5.1v5.8M5 5.5c0 2.5 2.5 3.5 4.4 3.5",
  warn: "M8 2.5l6 10.5H2zM8 6.5v3M8 11.5h.01",
  lock: "M4 7.5h8v6H4zM5.5 7.5V5a2.5 2.5 0 015 0v2.5",
  offline: "M2.5 2.5l11 11M5 6.2A4 4 0 004 13h7.5M7.2 4.1A4 4 0 0112 7a3 3 0 011.4 5",
  split: "M2.5 3h11v10h-11zM8 3v10",
  unified: "M2.5 3h11v10h-11zM2.5 8h11",
  copy: "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7",
  external: "M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5",
  key: "M5.5 7a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM7.5 8.5l5-5M10.5 5.5l1.5 1.5",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 15, style, title }: { name: IconName; size?: number; style?: CSSProperties; title?: string }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width={size} height={size} style={style} aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
      {title && <title>{title}</title>}
      <path d={PATHS[name]} />
    </svg>
  );
}
