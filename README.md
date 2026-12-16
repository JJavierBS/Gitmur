# Visor

Desktop git client for macOS and Linux: commit graph, the full git flow, and GitHub and
Bitbucket pull requests and issues in one window. Every write is previewed (read back in the
bottom bar before it runs) and undoable from the journal. "Visor" is a working name.

## Requirements

- Rust (stable), Node 20+ and pnpm
- git 2.38 or newer on the machine running the app (2.40+ for rebase conflict prediction)
- Linux: `libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev`

## Run

```sh
pnpm install
pnpm tauri dev                 # desktop app against real repositories
pnpm dev                       # UI only, in a browser, against the in-memory demo repo
```

Open a repository directly: `visor-app /path/to/repo` (or pass the path after `--` with `pnpm tauri dev`).

## Build

```sh
pnpm tauri build --bundles dmg            # macOS 13.3 or newer
pnpm tauri build --bundles deb            # Linux (rpm and appimage also work)
```

The release profile is tuned for size, with full optimization kept for the code that reads
history, diffs and status. An AppImage is about nine times larger than the deb because it carries its own
copy of WebKit; the others use the one in the system.

Bundles land in `target/release/bundle/`. A standalone binary built with plain cargo needs
`--features custom-protocol`.

## Check

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
pnpm typecheck && pnpm test && pnpm build
```

## Editing files

Press `E` on an open file to edit the version in your working tree, and `Ctrl+S` (`Cmd+S`) to save it.
A save never overwrites a change made in another program without asking, and it can be undone from the
journal. Unsaved text is kept when you switch files or quit. Binary files, files over 2 MB and text that
is not UTF-8 stay read-only.

## Accounts

No sign-in. Add a GitHub token or a Bitbucket API token (with your Atlassian email) in Settings,
or import the GitHub CLI login. Tokens are stored in the OS keychain (macOS Keychain, Linux
Secret Service). Local git works fully offline; PR and issue lists fall back to a local cache.

## Layout

See `docs/ARCHITECTURE.md`. Visual system in `DESIGN.md`,
original plan and wireframes in `docs/wireframes/`.
