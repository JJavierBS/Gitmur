# Gitmur

Desktop git client for macOS and Linux: commit graph, the full git flow, and GitHub and
Bitbucket pull requests and issues in one window. Every write is previewed (read back in the
bottom bar before it runs) and undoable from the journal.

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

Open a repository directly: `gitmur /path/to/repo` (or pass the path after `--` with `pnpm tauri dev`).

## Build

```sh
pnpm tauri build --bundles dmg            # macOS 13.3 or newer; run it on the Mac
pnpm tauri build --bundles deb            # Linux (rpm and appimage also work)
```

On a Mac that has none of the tools yet:

```sh
xcode-select --install                                            # compiler and git
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh    # Rust
brew install node pnpm
pnpm install
pnpm tauri build --bundles dmg
```

An app you build yourself opens without warnings. Once copied to another Mac, Gatekeeper blocks it until
it is signed with an Apple Developer certificate or allowed in System Settings.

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

Lines added and removed stay marked in green and red while you type, and each block can be reverted on
its own.

## Asking your coding agent

`Q` on a file opens your own agent in a terminal panel with a question about that change. Choose between
Claude Code, Codex, OpenCode and Antigravity in Settings, or write another command. All but Antigravity
answer in a copy of their latest conversation in the repository, so the one you are working in is left
alone. Gitmur only starts the command: it does not handle sign-in or
read conversations. Not affiliated with any of them.

## Accounts

No sign-in. Add a GitHub token or a Bitbucket API token (with your Atlassian email) in Settings,
or import the GitHub CLI login. Tokens are stored in the OS keychain (macOS Keychain, Linux
Secret Service). Local git works fully offline; PR and issue lists fall back to a local cache.

## Layout

See `docs/ARCHITECTURE.md`. Visual system in `DESIGN.md`,
original plan and wireframes in `docs/wireframes/`.
