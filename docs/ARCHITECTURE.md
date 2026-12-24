# Gitmur architecture and build contract

**Gitmur**: desktop git client for macOS and Linux.
Visual direction and screens: `docs/wireframes/index.html`
(plan) and `docs/wireframes/screens.html` (the seven wireframes, rendered in `png/`).

## Layout

```
Cargo.toml                 workspace
crates/model   gitmur-model  data contract (model.rs), Error, git CLI runner (cli.rs), unified diff parser (patch.rs)
crates/git     gitmur-git    reads: repo handle, refs, graph layout, commit detail, diffs, status, stash list
crates/ops     gitmur-ops    writes: clearances (plan/execute), journal + undo, staging, conflicts, rebase
crates/forge   gitmur-forge  GitHub + Bitbucket clients, keychain accounts, SQLite store (cache, recents, settings)
src-tauri      gitmur    Tauri 2 shell: commands, watcher, events, packaging
src/           React + TypeScript UI (Vite). src/ipc/types.ts mirrors model.rs; src/ipc/api.ts is the IPC surface
```

## Ownership (one owner per path; never edit another owner's files)

| Path | Owner |
|---|---|
| `crates/model/**`, `src/ipc/types.ts`, `src/ipc/api.ts`, this file | integrator (ask in your report if a change is needed) |
| `crates/git/**` | core-reads agent |
| `crates/ops/**` | core-writes agent |
| `crates/forge/**` | forge agent |
| `src-tauri/**`, `.github/**` | app agent |
| `package.json`, `vite.config.ts`, `tsconfig*.json`, `index.html`, `src/**` except the files below | ui-shell agent |
| `src/bays/pulls/**`, `src/bays/issues/**`, `src/bays/conflict/**`, `src/bays/rebase/**`, `src/bays/settings/**`, `src/ipc/mockForge.ts` | ui-forge agent |

If you need a model change, do not edit `crates/model` or `src/ipc/types.ts`: describe the exact
change in your final report. Keep the contract as is unless it is truly blocking.

## Crate APIs the app layer will call

Names may vary slightly; whatever you export, list it in your final report.

### gitmur-git (reads; uses gix for speed, the git CLI only where gix lacks support)

```rust
pub struct Repo;                       // Clone + Send + Sync
impl Repo {
    pub fn open(path: &Path) -> Result<Repo>;           // discovers from any subdirectory; Error::NotARepo
    pub fn init(path: &Path) -> Result<Repo>;
    pub fn clone_url(url: &str, dest: &Path, progress: &mut dyn FnMut(&str)) -> Result<Repo>;
    pub fn workdir(&self) -> &Path;
    pub fn git_dir(&self) -> &Path;
    pub fn git(&self) -> gitmur_model::cli::Git;
    pub fn info(&self) -> Result<RepoInfo>;
    pub fn refs(&self) -> Result<Vec<RefInfo>>;
    pub fn state(&self) -> Result<RepoState>;
}
pub fn parse_forge_remote(url: &str) -> Option<ForgeRepo>;  // github.com / bitbucket.org, https + ssh forms
pub fn branch_color(name: &str) -> u16;                      // preferred slot: 0 = main/master/trunk, else 1..=11
pub struct BranchColors;                                     // new(local_names, head), of(name): distinct per local branch; ported in src/lib/lanes.ts

pub struct GraphEngine;                // Send + Sync; caches layouts per (repo, scope); rebuilds when refs change
impl GraphEngine {
    pub fn new() -> Self;
    pub fn chunk(&self, repo: &Repo, scope: GraphScope, start: u32, count: u32) -> Result<GraphChunk>;
    pub fn lines(&self, repo: &Repo, scope: GraphScope, start: u32, count: u32) -> Result<LineChunk>;  // one track per branch, with where each one forked
    pub fn search(&self, repo: &Repo, scope: GraphScope, query: &str, limit: u32) -> Result<Vec<(u32, Oid)>>;
    pub fn row_of(&self, repo: &Repo, scope: GraphScope, oid: &str) -> Result<Option<u32>>;
    pub fn invalidate(&self, repo: &Repo);
}
pub mod commit { detail(&Repo, oid) -> CommitDetail; file_diff(&Repo, oid, path, context) -> FileDiff; last_message(&Repo) -> String }
pub mod diff   { working_diff(&Repo, path, DiffSource, context) -> FileDiff; add_emphasis(&mut FileDiff) }
pub mod status { working_status(&Repo) -> WorkingStatus }
pub mod stash  { list(&Repo) -> Vec<StashEntry>; file_diff(&Repo, index, path, context) -> FileDiff }
```

### gitmur-ops (writes; git CLI only, never gix)

```rust
pub struct Ops;                        // Send + Sync; holds pending clearances in memory
impl Ops {
    pub fn new() -> Self;
    pub fn plan(&self, git: &Git, op: Operation) -> Result<Clearance>;
    pub fn execute(&self, git: &Git, clearance_id: &str, progress: &mut dyn FnMut(&str)) -> Result<ExecResult>;
}
pub struct ExecResult { pub journal_id: Option<String>, pub message: String, pub stopped: bool }
pub mod journal  { list(&Git) -> Vec<JournalEntry> }      // stored under <git-dir>/gitmur/
pub mod staging  { stage, unstage, stage_lines, unstage_lines, commit(&Git, msg, amend) -> ExecResult }
pub mod conflict { file(&Git, path) -> ConflictFile; pick(&Git, path, hunk, ConflictPick) -> ConflictFile; resolve(&Git, path, content) }
pub mod rebase   { todo(&Git, onto) -> Vec<TodoItem> }
```

`Operation::MergePullRequest` is planned and executed by the app layer through gitmur-forge;
gitmur-ops returns `Error::Invalid` for it.

### gitmur-forge (async, tokio)

```rust
pub struct Store;   // SQLite in the platform data dir; Store::open(path) for tests
impl Store { recent_repos(), add_recent(path, name), settings(), save_settings(&Settings) }
pub struct Forges;  // Send + Sync; one reqwest client; uses Store for cache + seen-state
impl Forges {
    pub fn new(store: Arc<Store>) -> Self;
    accounts(), set_token(kind, username, token) -> Account, remove_account(kind), import_gh_cli() -> Option<Account>
    list_prs(&ForgeRepo, PrFilter) -> Cached<Vec<PullRequest>>      // falls back to cache when offline (stale = true)
    pr_detail, pr_diff -> Vec<FileDiff>, mark_pr_seen, submit_review, pr_comment, merge_pr(&ForgeRepo, number, MergeMethod, delete_branch)
    list_issues(&ForgeRepo, &IssueFilter, local_branches: &[String]) -> Cached<Vec<Issue>>
    issue_board(&ForgeRepo, local_branches) -> Cached<Vec<IssueBoard>>   // GitHub Projects status, or none without the project scope
    move_issue(&ForgeRepo, &BoardMove)                                   // writes the project's Status field
    issue_detail, issue_comment, set_issue_state
}
pub fn suggest_branch_name(issue: &Issue) -> String;   // fix/244-graph-jumps-on-resize
```

## Shared rules

- Errors: `gitmur_model::Error` / `Result`. Map library errors to the closest variant with a message
  a user can act on ("checks on #228 are still running", not "HTTP 405").
- Every write that changes refs, the index or the working tree is either journaled (undoable) or
  goes through plan/execute. Commits and staging are journaled too.
- Times are unix seconds. Oids are full 40-hex strings; `short_oid` is 7 chars.
- No network in tests. Git tests create temporary repos with the git CLI (`tempfile`), setting
  `user.name`/`user.email` locally and `commit.gpgsign=false`.
- Comments: only for a non-obvious why. No emojis, no decorative separators, no narration.
- Do not run `cargo fmt` or prettier on files you do not own. Format only your own files.
- Do not create git commits, do not run `git init` in the project root, do not touch `material/`.
- Minimum system git: 2.38 (merge-tree --write-tree).

## Verification commands

- Rust: `cargo test -p <crate>` and `cargo clippy -p <crate> -- -D warnings`
- UI: `pnpm install`, `pnpm typecheck`, `pnpm test`, `pnpm build`
- UI in a browser without Tauri: `pnpm dev` serves the app against the in-memory demo backend
  (`src/ipc/mock.ts`), which is also what screenshots are taken from.
