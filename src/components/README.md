# Shared components

Import from `src/components/<Name>`. All of them read tokens from `src/styles/tokens.css`; none take
color props except lane indices, so a branch's lane color stays one token everywhere.

| Component | Use |
|---|---|
| `Strip` | The shared row. `lane` (line color index) or `holder` (CSS color) sets its branch color; `surface` = `plain` (default), `pr`, `fail`; `selected`, `cocked` (waiting on you: filled with the line color), `changed` (red dot until seen), `dim`. Add the `line-row` class when the row hangs from a `LineGutter`. Lay out children yourself, ideally with the shared column grid (`.grid-hist`, `.grid-file`). |
| `LineGutter` | A row's piece of the drawn line: trunk, elbow and node. |
| `PaneHeader`, `Pane` | Small spaced-caps section title with tools on the right; a scrolling column. |
| `Dock`, `Card` | Right detail column; a card with a `lane` is flooded in that color. `Dock lane` recolors every accent inside it. |
| `Chip`, `ChipGroup`, `RefChip` | Filter/mode toggles (`aria-pressed`), segmented groups, ref pills in their branch color (`head`, `local`, `remote`, `tag`). |
| `Button` | Variants: `bay` (quiet fill), `solid` (current line color), `ink` / `inkSolid` (inside cards), `danger` (isolated destructive), `quiet`. Props `icon`, `combo` (shows a key cap), `loading`, `size="sm"`. |
| `Kbd` | Key cap. `combo="mod+k"` renders ⌘K on macOS and Ctrl+K elsewhere; or pass literal text. |
| `Icon` | Authored stroke icon set (`name`: chev, undo, fetch, up, down, search, check, x, branch, run, folder, clone, plus, more, tag, commit, stash, merge, warn, lock, offline, split, unified, copy, external, key). No emoji, no glyph icons. |
| `DiffViewer` | Unified/split diff with word emphasis (byte ranges handled). Optional `selection` (line picking), `hunkActions(hunk, i)`, `activeHunk`, and `lineSlot(hunk, hi, line, li)` for inline review threads. |
| `EmptyState` | Title, a teaching sentence, and next actions. |
| `Skeleton`, `SkeletonLine` | Loading rows. |
| `ErrorStrip` | Red-tinted row with the message, a recovery hint per error kind and a retry. |
| `Toasts` / `toast(msg, tone, action?)` (`src/state/toast.ts`) | Transient notes. Git write results belong in the clearance bar, not toasts. |
| `ContextMenu` / `openContextMenu(event, items)` | Keyboard-navigable context menu; items carry `combo` to show their shortcut. |

Flows other bays need:

- Git writes: `requestClearance(operation)` from `src/state/clearance.ts` (read-back in the bottom
  bar, Enter runs, Esc cancels; a `stopped` outcome opens the `conflict` bay). Direct writes that
  are not operations (stage, commit): `runDirect(label, () => api.x(...))`.
- One-line text input: `promptText({ title, placeholder, initial })` from `src/state/app.ts`.
- Data invalidation after a write: `refreshRepo(path)` from `src/state/query.ts`; query keys
  start with `["repo", path, ...]` so they are refreshed with the rest.
