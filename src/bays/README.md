# Bays

A bay is everything right of the rail: the center list and its dock. Each bay lives in its own
folder and registers itself; the shell finds it automatically.

## Adding a bay

Create `src/bays/<folder>/register.ts` (or `.tsx`). `src/bays/index.ts` loads every
`*/register.{ts,tsx}` with `import.meta.glob`, so no shared file needs editing.

```tsx
// src/bays/pulls/register.tsx
import { registerBay } from "../registry";
import { registerAction } from "../../actions/registry";
import { registerPaletteSource } from "../../actions/sources";
import { PullsBay } from "./PullsBay";

registerBay({
  id: "pulls",                 // rail slot ids: history, changes, pulls, issues, stash, branches
  title: "Pull requests",
  component: PullsBay,         // (props: { repo: string; info: RepoInfo }) => JSX
  useCount: (repo) => usePrCount(repo), // optional hook; the rail shows the number
});
```

- Rail slots are fixed (`RAIL_SLOTS` in `registry.ts`, keys 1-6). `pulls` and `issues` show a
  "coming in this build" strip until registered.
- Bays outside the rail (`conflict`, `rebase`, `settings`) are registered the same way and opened
  with `useApp.getState().setBay(id)`. A clearance whose outcome is `stopped` opens `conflict`;
  `Mod+,` and the native menu's `app.settings` open `settings`.
- `component` fills the area right of the rail. Use the class `bay-grid` with your own
  `grid-template-columns` (center + `Dock`), `Pane`/`PaneHeader`, and `Strip` rows.

## Keyboard

- Bay-scoped actions: `registerAction({ id, title, group, shortcut, bay: "pulls", run | operation })`.
  A binding with `bay` only fires while that bay is shown and wins over global bindings with the
  same key. Actions with `operation` go through a clearance and preview live in the palette.
- List navigation (j/k/arrows, g/G, Enter, Space): call
  `useNavList(id, bayId, { move, edge, open?, toggle? }, primary)` from
  `src/hooks/useListSelection.ts` and spread the returned props on the list container. The
  primary list is used until the user focuses another one.
- Palette groups: `registerPaletteSource({ id, title, order, minQuery, search(query, ctx) })`
  returning `{ id, label, detail?, mono?, operation? | run? }` entries (PRs, issues).

Register from module scope of `register.ts(x)`; calls return an unregister function if needed.
