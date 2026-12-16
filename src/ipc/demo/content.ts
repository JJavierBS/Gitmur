import { int, pick, rngFor, type Rng } from "./rng";

export const PATHS = [
  "crates/git/src/graph/lanes.rs",
  "crates/git/src/graph/walk.rs",
  "crates/git/src/refs.rs",
  "crates/git/src/diff.rs",
  "crates/git/src/status.rs",
  "crates/ops/src/plan.rs",
  "crates/ops/src/journal.rs",
  "crates/ops/src/rebase.rs",
  "crates/ops/src/staging.rs",
  "crates/forge/src/github.rs",
  "crates/forge/src/bitbucket.rs",
  "crates/forge/src/keychain.rs",
  "crates/forge/src/store.rs",
  "src-tauri/src/commands.rs",
  "src-tauri/src/watcher.rs",
  "src-tauri/tauri.conf.json",
  "src/ui/GraphRows.tsx",
  "src/ui/useRowWindow.ts",
  "src/ui/graph.css",
  "src/ui/CommitDock.tsx",
  "src/ui/DiffViewer.tsx",
  "src/ui/Palette.tsx",
  "src/palette/rank.ts",
  "src/palette/recency.ts",
  "src/clearance/ClearanceBar.tsx",
  "src/clearance/useClearance.ts",
  "src/stores/repo.ts",
  "src/ipc/api.ts",
  "docs/keyboard.md",
  "README.md",
  "CHANGELOG.md",
  "Cargo.toml",
  "package.json",
] as const;

const IDENTS = ["rows", "lanes", "oid", "refs", "chunk", "window", "height", "overscan", "graph", "commit", "branch", "head", "index", "diff", "hunk", "entry", "token", "remote", "cache", "layout"];
const TYPES = ["GraphRow", "LaneSet", "RefInfo", "Chunk", "Clearance", "Journal", "FileDiff", "Repo", "Stash", "Token"];
const FNS = ["allocate", "collect", "resolve", "measure", "render", "refresh", "stage", "apply", "plan", "rank", "load", "parse", "flush", "split"];

function rustFile(r: Rng): string[] {
  const out = [`use crate::{${pick(r, TYPES)}, ${pick(r, TYPES)}};`, "use std::collections::HashMap;", ""];
  const blocks = int(r, 3, 7);
  for (let b = 0; b < blocks; b++) {
    const fn = `${pick(r, FNS)}_${pick(r, IDENTS)}`;
    out.push(`pub fn ${fn}(${pick(r, IDENTS)}: &${pick(r, TYPES)}) -> Result<Vec<${pick(r, TYPES)}>> {`);
    const body = int(r, 3, 9);
    for (let i = 0; i < body; i++) {
      const a = pick(r, IDENTS);
      const c = pick(r, IDENTS);
      out.push(
        pick(r, [
          `    let ${a} = ${c}.iter().filter(|x| x.is_visible()).count();`,
          `    if ${a}.len() > ${int(r, 2, 4096)} {`,
          `        return Err(Error::Invalid("${a} out of range".into()));`,
          `    }`,
          `    let mut ${a} = HashMap::with_capacity(${int(r, 8, 512)});`,
          `    ${a}.insert(${c}.id(), ${c}.clone());`,
          `    // ${a} stays sorted by commit time`,
          `    let ${a} = self.${pick(r, FNS)}(&${c})?;`,
        ]),
      );
    }
    out.push(`    Ok(${pick(r, IDENTS)})`, "}", "");
  }
  return out;
}

function tsFile(r: Rng, tsx: boolean): string[] {
  const out = [`import { ${pick(r, TYPES)} } from "./types";`, `import { use${pick(r, TYPES)} } from "./hooks";`, ""];
  const blocks = int(r, 3, 6);
  for (let b = 0; b < blocks; b++) {
    const fn = `${pick(r, FNS)}${pick(r, TYPES)}`;
    out.push(`export function ${fn}(${pick(r, IDENTS)}: ${pick(r, TYPES)}[]) {`);
    const body = int(r, 3, 8);
    for (let i = 0; i < body; i++) {
      const a = pick(r, IDENTS);
      const c = pick(r, IDENTS);
      out.push(
        pick(r, [
          `  const ${a} = ${c}.filter((x) => x.visible);`,
          `  if (${a}.length > ${int(r, 2, 400)}) return null;`,
          `  const ${a} = use${pick(r, TYPES)}((s) => s.${c});`,
          `  ${a}.sort((x, y) => y.time - x.time);`,
          tsx ? `  return <Row key={${a}.oid} row={${a}} />;` : `  return ${a}.map((x) => x.${c});`,
          `  // ${a} is recomputed when ${c} changes`,
        ]),
      );
    }
    out.push("}", "");
  }
  return out;
}

function cssFile(r: Rng): string[] {
  const out: string[] = [];
  for (let b = 0; b < int(r, 4, 8); b++) {
    out.push(`.${pick(r, IDENTS)}-${pick(r, IDENTS)} {`, `  height: ${int(r, 20, 40)}px;`, `  padding: 0 ${int(r, 6, 14)}px;`, `  color: var(--${pick(r, ["ink", "paper", "pencil", "clear"])});`, "}", "");
  }
  return out;
}

function textFile(r: Rng): string[] {
  const out = ["# Notes", ""];
  for (let b = 0; b < int(r, 6, 14); b++) out.push(`- ${pick(r, ["Graph", "Rebase", "Stash", "Palette", "Diff"])} ${pick(r, IDENTS)} ${pick(r, ["is faster", "is undoable", "keeps its lane", "works offline", "reads back first"])}.`);
  return out;
}

export function synthFile(path: string, seed: string): string[] {
  const r = rngFor(`file:${path}:${seed}`);
  if (path.endsWith(".rs")) return rustFile(r);
  if (path.endsWith(".tsx")) return tsFile(r, true);
  if (path.endsWith(".ts")) return tsFile(r, false);
  if (path.endsWith(".css")) return cssFile(r);
  return textFile(r);
}

/** A plausible edit of `lines`: a few regions modified, inserted or deleted. */
export function mutate(lines: readonly string[], seed: string, regions = 2): string[] {
  const r = rngFor(`mut:${seed}`);
  const out = [...lines];
  for (let k = 0; k < regions; k++) {
    if (!out.length) {
      out.push(`// ${pick(r, IDENTS)}`);
      continue;
    }
    const at = int(r, 0, out.length - 1);
    const op = r();
    if (op < 0.45) {
      const line = out[at]!;
      out[at] = /\d+/.test(line) ? line.replace(/\d+/, String(int(r, 2, 900))) : line.replace(/\b(\w{4,})\b/, pick(r, IDENTS));
      if (out[at] === line) out[at] = `${line} // ${pick(r, IDENTS)}`;
    } else if (op < 0.8) {
      const n = int(r, 1, 4);
      const indent = (out[at]!.match(/^\s*/) ?? [""])[0];
      out.splice(at + 1, 0, ...Array.from({ length: n }, () => `${indent}let ${pick(r, IDENTS)} = ${pick(r, IDENTS)}.${pick(r, FNS)}();`));
    } else {
      out.splice(at, Math.min(int(r, 1, 3), out.length - at));
    }
  }
  return out;
}

export const GRAPH_ROWS_BASE = `import { useGraphStore } from "./store";
import { ROW_H } from "./tokens";
import { Row } from "./Row";
import { useRowWindow } from "./useRowWindow";

export function GraphRows() {
  const rows = useGraphStore(s => s.rows);
  const win = useRowWindow(rows.length, ROW_H, 200);
  return (
    <Spacer top={win.start * ROW_H}>
      {rows.slice(win.start, win.end).map(renderRow)}
    </Spacer>
  );
}

function Spacer(props: { top: number; children: React.ReactNode }) {
  return <div style={{ paddingTop: props.top }}>{props.children}</div>;
}

function renderRow(row: GraphRow) {
  return <Row key={row.sha} row={row} />;
}
`.split("\n");

export const GRAPH_ROWS_WORK = `import { useGraphStore } from "./store";
import { ROW_H } from "./tokens";
import { Row } from "./Row";
import { useRowWindow } from "./useRowWindow";
import { clampOverscan } from "./rowWindow";
const MIN_OVERSCAN = 40;

export function GraphRows() {
  const rows = useGraphStore(s => s.rows);
  const height = useViewportHeight();
  const over = clampOverscan(height, MIN_OVERSCAN, 200);
  const win = useRowWindow(rows.length, ROW_H, over);
  return (
    <Spacer top={win.start * ROW_H}>
      {rows.slice(win.start, win.end).map(renderRow)}
    </Spacer>
  );
}

function Spacer(props: { top: number; children: React.ReactNode }) {
  return <div style={{ paddingTop: props.top }}>{props.children}</div>;
}

function renderRow(row: GraphRow) {
  return <Row key={row.oid} row={row} />;
}

export const __test = { MIN_OVERSCAN };
`.split("\n");

export const GRAPH_CSS_BASE = `.graph-rows {
  position: relative;
  height: 100%;
}

.graph-row {
  height: 28px;
  margin-bottom: 2px;
}

.graph-row.head {
  transform: translateX(14px);
}
`.split("\n");

export const GRAPH_CSS_INDEX = `.graph-rows {
  position: relative;
  height: 100%;
  contain: strict;
  overflow-anchor: none;
}

.graph-row {
  height: 28px;
  margin-bottom: 2px;
  contain: layout paint;
}

.graph-row.head {
  transform: translateX(14px);
}
`.split("\n");

export const ROW_WINDOW_TEST = `import { describe, expect, it } from "vitest";
import { clampOverscan } from "./rowWindow";

describe("clampOverscan", () => {
  it("never drops below the minimum", () => {
    expect(clampOverscan(120, 40, 200)).toBe(40);
  });
  it("caps tall windows", () => {
    expect(clampOverscan(4000, 40, 200)).toBe(200);
  });
});
`.split("\n");

export const KEYCHAIN_OURS = `pub fn store_token(kind: ForgeKind, user: &str, token: &str) -> Result<()> {
    let entry = Entry::new(SERVICE, &account_key(kind, user))?;
    entry.set_password(token)?;
    Ok(())
}
`.split("\n");
