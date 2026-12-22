<div align="center">

<img src="src-tauri/icons/source.svg" width="112" alt="">

# Gitmur

**A desktop git client where every branch is a line, and the one you are on colors everything.**

macOS and Linux · GitHub and Bitbucket · no account

[Watch it with sound](https://cdn.jsdelivr.net/gh/JJavierBS/Gitmur@main/docs/media/gitmur.mp4) · [Install](#install) · [Shortcuts](#keyboard) · [Develop](#develop)

<a href="https://cdn.jsdelivr.net/gh/JJavierBS/Gitmur@main/docs/media/gitmur.mp4"><img src="docs/media/gitmur.webp" width="100%" alt="Film: following a branch, asking an agent about a change, fixing it, committing it, and having the agent change Gitmur"></a>

</div>

## Follow any branch

The history keeps its graph: each branch has a color, in the lines, the rows, the sidebar and the pull
requests. Your uncommitted work is the first row. Click a file and its diff takes the place of the graph.
Press `H` to turn the graph sideways: each branch gets its own line, labelled with the branch and commit it
started from.

![History with the commit graph, one color per branch](docs/media/history.webp)

## Know before it runs, undo after

Checkout, merge, rebase, push and the rest are read back in the bottom bar first: what moves, which
conflicts are predicted, whether it needs a force-push. The journal then lets you undo.

![A rebase read back in the bottom bar before running](docs/media/readback.webp)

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

<sub>Screens and film use the built-in demo repository. Music: "Digital Lemonade" by
[Kevin MacLeod](https://incompetech.com), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
shortened.</sub>

## Install

There are no downloads yet: build it on your machine.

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

The macOS build is checked by the compiler and linter, but has not been tried on a Mac yet. Reports are welcome.

## Keyboard

On macOS, `Cmd` takes the place of `Ctrl`.

| Key | |
| --- | --- |
| `Ctrl+K` | Any command, branch, pull request or issue |
| `J` `K` | Next and previous |
| `E` | Edit the open file |
| `Q` | Ask your agent about it |
| `S` | Stage the hunk or line |
| `Ctrl+Enter` | Commit |
| `Ctrl+Z` | Undo the last operation |
| `Ctrl+Shift+J` | Show or hide the agent panel |
| `Ctrl++` `Ctrl+-` | Zoom |

## Accounts

No sign-in. Add a GitHub token or a Bitbucket API token (with your Atlassian email) in Settings,
or import the GitHub CLI login. Tokens are stored in the OS keychain (macOS Keychain, Linux
Secret Service). Local git works fully offline; PR and issue lists fall back to a local cache.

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
