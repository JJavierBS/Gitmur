---
name: Gitmur
description: Desktop git client where every branch is a colored line, and the branch you stand on floods the window.
colors:
  ground: "#1d1824"
  surface: "#282131"
  surface-2: "#332a3f"
  raised: "#352c41"
  well: "#1a1521"
  edge: "#40364d"
  edge-strong: "#594c69"
  text: "#f6f1f9"
  soft: "#d6cce0"
  mute: "#b3a6c1"
  faint: "#a093af"
  on-color: "#1b1522"
  lit: "#fcf9ff"
  lit-ink: "#1d1824"
  lit-mute: "#62566e"
  alert: "#ff8a80"
  alert-solid: "#ff6b5e"
  fail: "#472329"
  good: "#5fe3a1"
  add: "#1c3b32"
  add-em: "#2a6650"
  del: "#4a232d"
  del-em: "#84374a"
  lane-0: "#ffca23"
  lane-1: "#14d3f7"
  lane-2: "#da8a11"
  lane-3: "#fd54ad"
  lane-4: "#599ffd"
  lane-5: "#cb6cff"
  lane-6: "#06b995"
  lane-7: "#fda1a0"
  lane-8: "#b6fb3a"
  lane-9: "#a1bd10"
  lane-10: "#c9adfd"
  lane-11: "#72fed7"
typography:
  headline:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  title:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.4
  row:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "15.5px"
    fontWeight: 400
    lineHeight: 1.4
  body:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  control:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.4
  label:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "13.5px"
    fontWeight: 600
    lineHeight: 1.4
  pill:
    fontFamily: "system-ui, -apple-system, Ubuntu, Cantarell, Segoe UI, DejaVu Sans, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1.4
  code:
    fontFamily: "ui-monospace, SF Mono, Menlo, Ubuntu Mono, DejaVu Sans Mono, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "22px"
rounded:
  field: "10px"
  md: "12px"
  lg: "16px"
  pr-card: "18px"
  clearance: "22px"
  overlay: "24px"
  full: "999px"
spacing:
  row-gap: "4px"
  control-gap: "6px"
  column-gap: "10px"
  pane: "14px"
  section: "18px"
components:
  button:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.full}"
    height: "32px"
    padding: "0 14px"
  button-hover:
    backgroundColor: "{colors.edge-strong}"
  button-live:
    backgroundColor: "{colors.lane-0}"
    textColor: "{colors.on-color}"
    rounded: "{rounded.full}"
    height: "32px"
    padding: "0 14px"
  button-ink:
    backgroundColor: "{colors.on-color}"
    textColor: "{colors.lit}"
    rounded: "{rounded.full}"
    height: "32px"
    padding: "0 14px"
  chip:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.soft}"
    rounded: "{rounded.full}"
    height: "26px"
    padding: "0 11px"
  chip-on:
    backgroundColor: "{colors.lane-0}"
    textColor: "{colors.on-color}"
  ref-pill:
    backgroundColor: "{colors.lane-4}"
    textColor: "{colors.on-color}"
    typography: "{typography.pill}"
    rounded: "{rounded.full}"
    height: "20px"
    padding: "0 9px"
  row-selected:
    backgroundColor: "{colors.lane-0}"
    textColor: "{colors.on-color}"
    rounded: "{rounded.full}"
    height: "34px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "15px 17px"
  card-flooded:
    backgroundColor: "{colors.lane-0}"
    textColor: "{colors.on-color}"
    rounded: "{rounded.lg}"
    padding: "15px 17px"
  pr-card-waiting:
    backgroundColor: "{colors.lane-1}"
    textColor: "{colors.on-color}"
    rounded: "{rounded.pr-card}"
    padding: "14px 16px 13px"
  input:
    backgroundColor: "{colors.well}"
    textColor: "{colors.text}"
    rounded: "{rounded.field}"
    height: "36px"
    padding: "0 13px"
  clearance:
    backgroundColor: "{colors.lit}"
    textColor: "{colors.lit-ink}"
    rounded: "{rounded.clearance}"
    padding: "14px 16px"
---

# Design System: Gitmur

## Overview

**Creative North Star: "Live Line"**

A branch is a colored line, and its color follows it everywhere: the graph, its ref pill, the rail, its pull request card, the header of its commits. The branch you stand on is the live line, and it floods the window: the top bar, the active view in the rail, the primary button, the selected row and every focus field take its color. Check out another branch and the whole app changes color with you.

The rest is quiet so the lines can be loud. The ground is a warm plum dark, panels sit one tone above it, and text is a pale lilac white. Lines are drawn 4px thick, turn through rounded elbows and end in solid round nodes. Anything you can press or select is a full capsule. The result is dense enough for hours of keyboard work, but it reads as a drawing of branches, not a table with a decorative gutter.

Motion explains the same idea. The color sweeps out from the branch pill on checkout, a pulse runs down a line when you pick a commit, and new commits push the graph down. A state change moves once, then stops; only work still in progress loops.

**Key Characteristics:**
- Color is identity: one branch, one line color, in every view.
- The current branch floods the chrome; nothing else has a fixed accent.
- Drawn lines with elbows and nodes carry the structure of lists.
- Capsules for pills, controls and selection; generously rounded panels.
- One light surface, reserved for a write that needs your decision.
- Onest throughout, with JetBrains Mono for code only. File names use the interface face.

## Colors

Twelve saturated line colors with dark text on a warm plum dark, plus a small set of state colors that never act as a branch.

### Primary
- **The Live Color** (the `--live` custom property; Sunflower before any branch is known): the color of the branch you are standing on. It is a role, not a swatch: it always points at one of the twelve line colors. It fills the top bar, the rail indicator, solid buttons, active chips, checked boxes, the active menu and palette rows, text selection, the caret and the focus ring of fields. Frontmatter entries for live components show Sunflower only as a stand-in.

### Secondary
The line colors. Index 0 is the trunk; 1 to 11 belong to every other branch.
- **Sunflower** (lane-0): `main`, `master` or `trunk`. No other branch takes it; it is also the live color while HEAD is detached.
- **Signal Cyan** (lane-1), **Ochre** (lane-2), **Hot Pink** (lane-3), **Cornflower** (lane-4), **Orchid** (lane-5), **Jade** (lane-6), **Blush** (lane-7), **Lime** (lane-8), **Moss** (lane-9), **Lavender** (lane-10), **Mint** (lane-11).

### Tertiary
State colors.
- **Alert Coral** (alert): failing checks, conflicts, removed counts and error text on dark.
- **Solid Alert** (alert-solid): filled danger, such as the changed-since-you-looked dot, danger toasts, the active danger menu item and the destructive marker.
- **Fail Plum** (fail): background of rows that hold an error or a conflict.
- **Good Green** (good): passed checks, approvals, connected accounts, a finished write.
- **Added and Removed** (add, del) with stronger **word emphasis** (add-em, del-em): diff lines only.

### Neutral
- **Plum Ground** (ground): the window itself, and the gap ring that separates a node from its line.
- **Panel Plum** (surface): rows, cards, palette and sheets.
- **Track Plum** (surface-2): segmented controls, chips, hunk headers.
- **Raised Plum** (raised): default buttons, menus, toasts, review threads.
- **Well** (well): code, inputs, and anything you type or read line by line.
- **Edge** and **Strong Edge** (edge, edge-strong): field outlines, hover fills, scrollbars.
- **Lilac White** (text), **Soft Lilac** (soft), **Muted Lilac** (mute), **Faint Lilac** (faint): primary text, secondary text, metadata, and line numbers or column headings.
- **Line Ink** (on-color): the one text color on top of any line color; also the dark pills and buttons set on a flood.
- **Lit White** (lit), **Lit Ink** (lit-ink), **Lit Mute** (lit-mute): the clearance panel. Lit White also marks the core of the current node and the selection pulse.

### Named Rules
**The Live Line Rule.** The accent is always the color of the branch you are on. Never hard-code an accent. Where a region shows another line, re-set the live color on that region so every control inside follows it: the commit dock takes the selected commit's line, and a pull request review takes its source branch's line. The top bar and the rail keep the branch you stand on.

**The Identity Rule.** A branch has the same color in every view, and the color comes from the shared assignment, never from a choice made in a screen. The trunk gets lane 0. Each local branch starts from a stable hash of its name into lanes 1 to 11 and moves to the next free lane if that one is taken, so local branches stay distinct while free lanes remain. Remote-only and unnamed lines pick from the lanes no local branch holds. When more than eleven branches force repeats, no other branch repeats the checked-out branch's color.

**The Dark Text Rule.** Every line color takes Line Ink text, at 5.9:1 or better. A new line color must do the same, stay at least 0.14 away from every other line in OKLab, and keep clear of Solid Alert, so a branch is never read as an error.

**The Two Sides Rule.** In a conflict, ours and theirs are tinted with their branches' line colors, with Cornflower and Orchid as the fallback. Diff green and red never mean a side.

## Typography

**Body Font:** the system UI face (with Ubuntu, Cantarell, Segoe UI and DejaVu Sans)
**Label/Mono Font:** the system monospace (with SF Mono, Menlo, Ubuntu Mono and DejaVu Sans Mono)

**Character:** The app speaks in the desktop's own voice, at compact sizes with clear weight steps. Color and line carry the personality. Numerals are tabular everywhere, so counts and ages line up.

### Hierarchy
- **Headline** (700, 21.5px): the heading of a flooded card and of an empty state. A plain card heading is 19.5px.
- **Title** (700, 18px): the name of a view or pane; 19px for the name of an open file.
- **Row** (400, 16.5px): commit messages, issues and file names. File names are 550 with the folder after them at 14px.
- **Body** (400, 16px, 1.55): commit bodies, comments, descriptions.
- **Control** (500, 15px): buttons and secondary row text.
- **Label** (600, 14.5px): rail group labels and field captions, in sentence case.
- **Pill** (700, 14px): ref pills, badges and state tags.
- **Code** (400, 15px on a 24px line): diffs and the editor, without ligatures.

The interface face is Onest and the code face is JetBrains Mono, both self-hosted, Latin only.

### Named Rules
**The Once Rule.** A fact appears in one place. Hashes live in tooltips, menus and copy actions, not in rows. Counts sit on the control that acts on them (3 on Push, not beside it). Zero, "in sync" and empty values show nothing. Lists have no column headings when their contents explain themselves.

**The Mono Means Machine Rule.** Monospace is for text a compiler or a shell would read: code, hunk headers, commands, and fields that take such values. File names use the interface face. People, dates, statuses, counts and prose use the UI face.

## Layout

The window is three rows: a 54px top bar, the working area, and the clearance panel, which takes space only while something waits. An agent terminal can open under the view. The working area is a 256px rail plus one view. History, issues and pull request review add a dock on the right (30vw, held between 340px and 500px); branches and rebase use a 380px dock; changes and stash put a 440px or 400px list to the left of the diff.

History is the home view. Uncommitted work is pinned above the graph as the next point of the current branch, a hollow node on a dashed line; selecting it turns the dock into the staging and commit panel. Selecting a file in the dock, committed or not, opens its diff in place of the graph, and Esc brings the graph back.

Columns are separated by ground and space. There are no divider lines between panes. Panes start 14px from the top, rows sit 4px apart, controls 6px apart, and a new section begins 16px to 18px below the last one. Rows are dense and fixed in height: 38px in history, 46px in branches, 48px in a rebase plan, 44px in issues, 42px for files.

The history graph is a wide column, not a gutter: lanes are 22px apart, and the column runs from 132px to 396px, capped at 36% of the pane.

The same history can run sideways, oldest on the left. Commits are 44px apart and every branch keeps one track, 66px apart, with the trunk on top. A branch leaves its commit vertically and turns into its track; its name sits above the line and stays in view while the line runs on. The drawing says where it started, so "from" and the base branch are written only while that commit is out of view; the commit itself is in the tooltip. Selecting a commit lights its whole line and rings the commit it started from. Git does not record a commit's branch, so a commit shared by several belongs to the trunk first, then to an integration branch, then to the oldest tip.

Below 1200px the rail narrows to 190px, the left lists and branch dock shrink, and settings becomes one column. Below 1080px search collapses to its icon and the clearance title moves to its own line. Lists also respond to the width of their own pane: history gives up the author, branches gives up the upstream. The message and the branch name are never dropped.

## Elevation & Depth

Depth is tonal. The well is below the ground, panels are one step above it, controls one step above that. Panes, rows and cards have no shadow. Only things that float over the app cast one, and it is always soft, wide and black. The command palette and the shortcut sheet also dim the app behind them.

### Shadow Vocabulary
- **Clearance** (`box-shadow: 0 14px 40px rgba(0, 0, 0, 0.45)`): the panel at the bottom of the window.
- **Palette** (`box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55)`): the command palette.
- **Menu** (`box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5)`): context menus.
- **Toast** (`box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4)`): transient notes.

### Named Rules
**The One Light Surface Rule.** The clearance panel is the only light surface in the app. It rises when a write is being planned, reviewed, run or reported, and goes away when there is nothing to decide. Never make another panel, card or dialog light.

**The Ring Is Not A Shadow Rule.** Zero-blur rings mark state: a 2px live ring for focus in a field, an inset ring for an outline, a ground-colored gap around a dot. They never suggest height.

## Shapes

Two shapes do the work: the drawn line and the capsule.

Lines are 4px thick. A branch leaves its neighbor through one rounded elbow, never a diagonal or a hard corner, and where lines cross, the straight one stays unbroken. A commit is a solid 12px node with a thin gap of ground around it. A merge, or a rebase step that is not a plain pick, is hollow. The current commit or branch is larger (16px) with a Lit White core.

Buttons, chips, pills, rail items, search and selected graph rows are full capsules. Boxed content is rounded by size: fields 10px, rows and code blocks 12px, cards, menus and toasts 16px, pull request cards 18px, the clearance panel 22px, palette and sheets 24px. A review thread has one tight 4px corner at the top left, pointing at the line it comments on. Nodes, dots and single-letter action buttons are circles.

Icons are one authored set: 1.8 stroke on a 16-unit grid with round caps, drawn in the current text color.

## Components

### Buttons
Capsules that press in slightly.
- **Shape:** full capsule (999px), 32px high, 26px when small, 36px in the clearance panel, 40px on the welcome screen.
- **Default:** raised plum with light text; hover lightens to the strong edge tone.
- **Live:** filled with the live color, dark bold text. One per task area, for the action that moves the work forward.
- **Ink:** on a flood, the strongest action is a Line Ink capsule with light text (Push in the top bar, Start rebase in its card). Other buttons on the top bar are a 12% ink tint.
- **Danger:** a 20% coral tint with coral text; it fills with Solid Alert when focused.
- **States:** press scales to 0.96, disabled is 45% opacity, loading swaps the icon for a spinner. A shortcut appears as a key cap before the label.
- **Focus:** a 2px outline in the text color, offset 2px; on floods and in the clearance panel it switches to Line Ink.

### Chips
- **Filters and toggles:** 26px capsules on track plum; the active one fills with the live color and takes dark text.
- **Segmented group:** chips inside one track with 2px of inner room.
- **Ref pills:** a local branch is solid in its line color, with a small dot when its remote is in sync and a check when it is checked out. A remote ref is a 24% tint of the same color. A tag has no line, so it is an outline. On a selected row or a flooded card, a pill inverts: Line Ink behind, line color as text.

### Cards / Containers
- **Plain:** panel plum, 16px corners, 15px by 17px of padding, no border and no shadow.
- **Flooded:** a card that describes a commit, branch or pull request is filled with that line's color. Text, rules and nested fills all switch to ink on that color.
- **Nested content:** rows and tinted blocks, not cards inside cards.

### Rows
The shared list row. At rest it is panel plum with 12px corners and, when it belongs to a line, a 10px dot in that color. Hover tints it 16% with its line and grows the dot. Selection fills it completely with its line color, or the live color when it has none, and turns its text dark. A coral dot with a ground ring in the top-right corner means it changed since you last looked.

### Line Rows
The signature list. In history, branches and rebase, rows hang from a drawn line instead of sitting in boxes. A 56px gutter draws the trunk, the elbow, the node and a short join; the row's capsule starts where that join reaches it. Lines overlap the gap between rows so they never break.
- **Rest:** a faint wash of the line color from the left, fading out. In history the trunk has no wash, so side branches stand out.
- **Selected:** in history and branches the capsule opens from the node, filled with the line color. In history the whole line also lights up with a wide glow along its path.
- **Rebase plan:** rows hang from the branch being moved, under a first node in the color of the line it lands on. Selection is a 34% tint, so the action letters stay readable.

### Pull Request Cards
Cards on a four-column board, colored by source branch.
- **Not waiting on you:** a 24% tint of the branch color over panel plum.
- **Waiting on you:** filled with the branch color, dark text. This is the only meaning of a filled card.
- **Selected:** a ring in the branch color. On a filled card, an ink ring inside it. Selection never fills a card.
- **Hover:** a stronger tint and a 2px lift.

### Issue Cards
The pull request card, smaller, on a board with one column per status. A card takes the color of its branch, or of the pull request that closes it; without either it stays panel plum. Issue cards are never filled. Columns scroll on their own, and while a card is dragged the columns that can take it lift one tone and the one under it gets a live ring. The issue opens in the dock beside the board.

### Inputs / Fields
- **Style:** a well with 10px corners and a 1.5px inset outline; multi-line review fields have 14px corners. Search fields are capsules.
- **Focus:** the outline becomes 2px in the live color, and the caret matches.
- **Error:** the outline becomes 2px in Solid Alert.
- **Checkbox:** a 17px rounded box that fills with the live color; the check scales in.

### Navigation
- **Top bar:** flooded in the live color. From the left: repository, a Line Ink pill holding the current branch, ahead and behind counts; then search, Fetch, Pull and Push.
- **Rail views:** 36px capsule rows with icon, name and count. One live capsule slides behind the active view.
- **Rail branches:** up to eight local branches, current first, each with a dot in its line color. The current one has the lit core and bold text.
- **Palette:** a 760px panel with a ringed search capsule. Matches are live-colored text; the active row is a live capsule.

### Clearance Panel
The read-back before a git operation; staging and committing skip it. It slides up from the bottom, states the operation, what will change and how to undo it, and offers Cancel and Run.
- **Marker:** a live dot before the title; Solid Alert when the operation is destructive.
- **Run:** Lit Ink. When destructive, Run is dark red, stands apart from Cancel, and needs a second Enter, announced in a small note above the panel.
- **Read-back tones:** dark green, brown and red for safe, careful and dangerous facts, always bold and always in words.
- **Result:** the same panel reports Done, Stopped or Failed, with undo when it exists.

### Motion
State changes take 180ms. Nearly everything uses one strong ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`).
- **Checkout sweep:** the new color grows as a circle from the branch pill across the top bar (850ms, `cubic-bezier(0.45, 0, 0.2, 1)`), with the old color underneath until it lands, while every accent in the app crosses over (700ms).
- **Selection pulse:** one bright dash runs from the selected node toward its base (900ms), once per selection, as the capsule opens (300ms) and the dock card floods in (420ms).
- **Growth slide:** when a commit, pull or merge adds up to twelve commits, the graph slides down by exactly that many rows (520ms). Larger rewrites and scope changes just appear.
- **Current node:** a ring expands from it three times when it appears (1100ms each), then rests.
- **Rail cursor:** the live capsule slides to the new view (340ms) while the view eases in from the right (260ms).
- **Busy stripe:** an ink dash runs along the bottom of the top bar while an operation is running. Along with spinners and loading placeholders, it is the only looping motion.
- **Overlays:** the clearance rises (380ms), the palette drops (260ms), menus unfold (200ms), toasts slide in (320ms).
- **Reordering:** rows and cards move from their old place to the new one (180ms to 190ms).

**The Still Path Rule.** With reduced motion, every animation is off and nothing travels. Color and opacity still change, over 150ms, so the checkout color change survives without the sweep. No state may depend on having seen the motion.

## Do's and Don'ts

### Do:
- **Do** take a branch's color from the shared assignment and pass it as a line index, so it is the same in every view.
- **Do** use the live color for active, selected, focused and primary states, and re-set it on any region that shows another line.
- **Do** put Line Ink text on every line color.
- **Do** hang rows from a drawn line when the list has branch structure.
- **Do** reserve a filled pull request card for one that is waiting on you.
- **Do** back color with a second sign: a name, a shape, a symbol or a word.
- **Do** send git operations through the clearance panel, with their undo stated. Staging and committing run directly.
- **Do** give every new animation a still version that reads the same.

### Don't:
- **Don't** add a fixed brand accent. The accent is the branch.
- **Don't** pick a line color for decoration on something that is not a branch while branches are on screen.
- **Don't** use alert colors for a branch, or a line color for an error.
- **Don't** add another light surface.
- **Don't** square off controls or draw lines with hard corners; the rounded form is a user decision.
- **Don't** separate panes with divider lines; use ground and space.
- **Don't** set names, dates or statuses in monospace.
- **Don't** loop an animation unless something is still running.
