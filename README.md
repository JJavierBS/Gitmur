<div align="center">

<img src="src-tauri/icons/source.svg" width="112" alt="">

# Gitmur

**A desktop git client where every branch is a line, and the one you are on colors everything.**

<a href="https://github.com/JJavierBS/Gitmur/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JJavierBS/Gitmur/ci.yml?branch=main&label=CI&labelColor=1D1824" alt="CI status"></a>
<a href="https://github.com/JJavierBS/Gitmur/releases/latest"><img src="https://img.shields.io/github/v/release/JJavierBS/Gitmur?label=version&color=FFCA23&labelColor=1D1824" alt="Latest version"></a>
<a href="#install"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-14D3F7?labelColor=1D1824" alt="macOS and Linux"></a>
<a href="#light-and-fast"><img src="https://img.shields.io/badge/package-6%20MB-72FED7?labelColor=1D1824" alt="6 MB package"></a>
<a href="#light-and-fast"><img src="https://img.shields.io/badge/memory-200%20MB-B6FB3A?labelColor=1D1824" alt="200 MB of memory"></a>
<a href="https://github.com/JJavierBS/Gitmur/commits/main"><img src="https://img.shields.io/github/last-commit/JJavierBS/Gitmur?color=C9ADFD&labelColor=1D1824" alt="Last commit"></a>
<br>
<a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Rust-1D1824?logo=rust&logoColor=white" alt="Rust"></a>
<a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Tauri%202-1D1824?logo=tauri&logoColor=FFC131" alt="Tauri 2"></a>
<a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/React%2019-1D1824?logo=react&logoColor=61DAFB" alt="React 19"></a>
<a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/TypeScript-1D1824?logo=typescript&logoColor=3178C6" alt="TypeScript"></a>

GitHub and Bitbucket · works offline · no account

[Watch it with sound](https://cdn.jsdelivr.net/gh/JJavierBS/Gitmur@main/docs/media/gitmur.mp4) · [Install](#install) · [Performance](#light-and-fast) · [Shortcuts](#keyboard) · [Develop](#develop)

<a href="https://cdn.jsdelivr.net/gh/JJavierBS/Gitmur@main/docs/media/gitmur.mp4"><img src="docs/media/gitmur.webp" width="100%" alt="Film: following a branch, turning the graph sideways, asking an agent about a change, fixing it, committing it, and having the agent change Gitmur"></a>

</div>

## Follow any branch

The history keeps its graph: each branch has a color, in the lines, the rows, the sidebar and the pull
requests. Your uncommitted work is the first row. Click a file and its diff takes the place of the graph.

![History with the commit graph, one color per branch](docs/media/history.webp)

## See where each one starts

Press `H` and the graph turns sideways: one line per branch, leaving the commit it started from and coming
back where it was merged. `←` and `→` follow a branch down to its origin or up to its merge. Branches that
were merged and deleted keep their name.

![Horizontal graph, with each branch leaving the commit it started from](docs/media/horizontal.webp)

## Safe ones run, risky ones ask

Fetch, pull, checkout, merge and the rest run at once, with one click or `Ctrl+Z` to undo. A hard reset, a
force-push or anything else that can lose work stops first and says exactly what it will move and discard.
Prefer to see it every time? Settings can preview every operation.

![A hard reset asking first, with the commits and files it would discard](docs/media/readback.webp)

## Fix it where you see it

Press `E` and the file becomes an editor. Added and removed lines stay green and red while you type, and
each block can be reverted on its own. Stage by hunk or by line and commit, all in the same window.

![Editing a file with its changes marked live](docs/media/editor.webp)

## Ask the agent that made the change

`Q` on a file opens your own coding agent in a terminal panel, with a question about that change. Works
with Claude Code, Codex, OpenCode, Antigravity or any other command.

![Asking about an uncommitted change in the integrated terminal](docs/media/agent.webp)

It can also [change Gitmur itself](#changing-gitmur-itself): describe what you want, and restart into the result once it
builds and passes every check.

## The rest of the flow

<table>
<tr>
<td width="50%"><img src="docs/media/conflict.webp" alt="Conflict resolver"></td>
<td width="50%"><img src="docs/media/pulls.webp" alt="Pull request board"></td>
</tr>
<tr>
<td><b>Conflicts in branch colors.</b> Take ours, theirs or both, or edit the result.</td>
<td><b>Pull requests and issues</b> from GitHub and Bitbucket, filled with color when they wait for you.</td>
</tr>
</table>

Also interactive rebase, cherry-pick, revert, stash, and fetch in the background. Local git works fully offline.

## Light and fast

The core is Rust and the window uses the system's own WebKit, so there is no browser inside the package.

| | Small repository | [git/git](https://github.com/git/git), 86,801 commits |
| --- | ---: | ---: |
| Memory, whole app | 200 MB | 335 MB |
| CPU while idle | under 0.5 % | under 0.5 % |

| | |
| --- | ---: |
| Linux package (`.deb`) | 6.3 MB |
| From launch to a loaded interface | 0.34 s |

What the core takes on those 86,801 commits:

| | |
| --- | ---: |
| Lay out the graph of the whole history | 166 ms, or 1.5 s without a commit-graph |
| Read the next 400 commits while scrolling | 3 ms |
| Horizontal graph of 1,000 commits | 4 ms |
| Search every message and author | 5 ms, once indexed |
| Status of the working tree | 15 ms |

A fresh clone has no commit-graph, which is git's own index of the history. `git commit-graph write --reachable`
creates it, and makes the first load of a big repository about nine times faster.

<details>
<summary>How this was measured</summary>

Version 0.1.0 on a laptop with an Intel Core i5-1334U, Ubuntu 24.04 and WebKitGTK 2.52, in a 1440×900 window.
Memory adds up the app and its WebKit processes (PSS, so shared pages count once), eight seconds after
opening the repository. The launch time is the median of ten runs with files already in the disk cache.
The core times are medians of 15 runs and leave out drawing. macOS has not been measured. To repeat it on Linux:

```sh
scripts/memory.sh target/release/gitmur /path/to/repo
cargo run --release -p gitmur-git --example bench -- /path/to/repo
```

</details>

<sub>Screens and film use the built-in demo repository. Music: "Digital Lemonade" by
[Kevin MacLeod](https://incompetech.com), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
shortened.</sub>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/JJavierBS/Gitmur/main/install.sh | sh
```

On macOS and Linux (x86_64). Run it again to update, or pick a package from the
[latest release](https://github.com/JJavierBS/Gitmur/releases/latest).

### Build it yourself

You need Rust (stable), Node 20+, pnpm and git 2.38 or newer (2.40+ to predict rebase conflicts). On Linux,
also `libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev`.

```sh
git clone https://github.com/JJavierBS/Gitmur.git && cd Gitmur
pnpm install
```

Then build the package for your system:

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

On launch, Gitmur looks for a newer signed version in GitHub Releases and offers to install it.

The macOS build is checked by the compiler and linter, but has not been tried on a Mac yet. Reports are welcome.

## Keyboard

On macOS, `Cmd` takes the place of `Ctrl`.

| Key | |
| --- | --- |
| `Ctrl+K` | Any command, branch, pull request or issue |
| `J` `K` | Next and previous |
| `H` | Vertical or horizontal graph |
| `←` `→` | Along the branch, in the horizontal graph |
| `E` | Edit the open file |
| `Q` | Ask your agent about it |
| `V` | Issues as a board or a list |
| `Shift+←` `Shift+→` | Move the selected issue to another column |
| `S` | Stage the hunk or line |
| `Ctrl+Enter` | Commit |
| `Ctrl+Z` | Undo the last operation |
| `Ctrl+Shift+J` | Show or hide the agent panel |
| `Ctrl++` `Ctrl+-` | Zoom |

## Accounts

No sign-in. Add a GitHub token or a Bitbucket API token (with your Atlassian email) in Settings,
or import the GitHub CLI login. Tokens are stored in the OS keychain (macOS Keychain, Linux
Secret Service). Local git works fully offline; PR and issue lists fall back to a local cache.

## Issue board

Issues open as a board. When the repository's issues are in a GitHub project, its Status options are the
columns, and moving a card changes the status on GitHub. This needs a token with access to Projects
(the `project` scope); with the GitHub CLI, run `gh auth refresh -s project` and import the login again.

Without a project the status is worked out: Backlog, To do (assigned or in a milestone), In progress (a
local branch or a draft pull request), In review (an open pull request that closes the issue) and Done.
There, moving a card to In progress starts its branch, and moving it to Done closes the issue.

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

## Changing Gitmur itself

Settings has a box to describe what you want different. Your agent opens in its own terminal on a separate
copy of the source, so neither the app you are running nor your checkout is touched. When it finishes you
can look at the changes as in any other repository and press Build: Gitmur commits them in that copy, runs
every check, compiles, and starts the result once without a window. Only then can you restart into it.

Earlier versions and the original stay available. A version that fails to open twice is dropped on its
own, and a build you compile later takes precedence over your versions. Your changes live on the
`gitmur/mine` branch of your clone. This needs the source, Rust, Node and pnpm on the machine, and about
5 GB for the build.

## Develop

```sh
pnpm install
pnpm tauri dev                 # desktop app against real repositories
pnpm dev                       # UI only, in a browser, against the in-memory demo repo
```

Open a repository directly: `gitmur /path/to/repo` (or pass the path after `--` with `pnpm tauri dev`).

Before sending a change:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
pnpm typecheck && pnpm test && pnpm build
```

See `docs/ARCHITECTURE.md`. Visual system in `DESIGN.md`,
original plan and wireframes in `docs/wireframes/`.
