//! Shared data contract between the core, the Tauri commands and the UI.
//! Mirrored by hand in `src/ipc/types.ts`; keep both in sync.

use serde::{Deserialize, Serialize};

pub type Oid = String;
/// Unix time in seconds.
pub type Timestamp = i64;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    pub head: HeadInfo,
    pub state: RepoState,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub remotes: Vec<RemoteInfo>,
    pub commit_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HeadInfo {
    pub branch: Option<String>,
    pub detached: bool,
    pub oid: Option<Oid>,
    pub unborn: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RepoState {
    Clean,
    Merging { head: Option<String> },
    Rebasing { step: u32, total: u32, onto: Option<String>, branch: Option<String>, stopped_at: Option<Oid> },
    CherryPicking { oid: Option<Oid> },
    Reverting { oid: Option<Oid> },
    Bisecting,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub url: String,
    pub forge: Option<ForgeRepo>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum ForgeKind {
    Github,
    Bitbucket,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct ForgeRepo {
    pub kind: ForgeKind,
    pub owner: String,
    pub repo: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    Local,
    Remote,
    Tag,
    Stash,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RefInfo {
    /// Full name, e.g. `refs/heads/main`.
    pub name: String,
    /// Short name, e.g. `main`, `origin/main`, `v0.4.0`.
    pub short: String,
    pub kind: RefKind,
    pub target: Oid,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub is_head: bool,
    /// Lane color index this branch is drawn with in the graph (stable per branch name).
    pub color: u16,
    pub last_commit_time: Option<Timestamp>,
}

// ---------------------------------------------------------------- graph

/// One line segment inside half a row. Lanes are column indices.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Seg {
    pub from: u16,
    pub to: u16,
    pub color: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphRow {
    pub oid: Oid,
    pub short_oid: String,
    pub summary: String,
    pub author_name: String,
    pub author_email: String,
    pub time: Timestamp,
    pub parents: Vec<Oid>,
    /// Lane of this commit's node.
    pub lane: u16,
    pub color: u16,
    /// Segments from the row's top edge to its vertical middle (node level).
    pub upper: Vec<Seg>,
    /// Segments from the node level to the row's bottom edge.
    pub lower: Vec<Seg>,
    /// Short ref names pointing here; `HEAD` included when HEAD points here.
    pub refs: Vec<String>,
    pub is_merge: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphChunk {
    pub start: u32,
    pub rows: Vec<GraphRow>,
    /// Total rows in the layout (all reachable commits under the current filter).
    pub total: u32,
    pub max_lanes: u16,
    /// Increments whenever refs change and the layout is rebuilt; the UI drops cached chunks on change.
    pub generation: u64,
}

/// A commit in the horizontal graph.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineNode {
    /// `BranchLine::id` this commit belongs to.
    pub line: u32,
    pub track: u32,
    pub color: u16,
    /// Row of the first parent; for the oldest commit of a line, the one it branched from.
    pub older: Option<u32>,
    /// Row of the next commit on the line; at its tip, the merge that took it.
    pub newer: Option<u32>,
}

/// The commit a line branched from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineFork {
    pub row: u32,
    pub oid: Oid,
    pub short_oid: String,
    pub summary: String,
    pub track: u32,
    /// Name of the line that holds the commit.
    pub name: Option<String>,
}

/// One branch drawn on its own horizontal track. Rows count from the newest commit.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchLine {
    pub id: u32,
    /// Short ref name, or the name in the merge message once the branch is gone.
    pub name: Option<String>,
    pub color: u16,
    pub track: u32,
    pub tip: u32,
    pub root: u32,
    /// Newest row the track is drawn to: the tip, or the last merge that took it.
    pub end: u32,
    pub fork: Option<LineFork>,
}

/// A merge of a parent other than the first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineLink {
    pub from_row: u32,
    pub from_track: u32,
    pub to_row: u32,
    pub to_track: u32,
    pub color: u16,
    pub from_tip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineChunk {
    pub start: u32,
    pub nodes: Vec<LineNode>,
    pub lines: Vec<BranchLine>,
    pub links: Vec<LineLink>,
    pub total: u32,
    pub generation: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "camelCase")]
pub enum GraphScope {
    #[default]
    All,
    Current,
    Mine,
}

// ---------------------------------------------------------------- commits & diffs

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub name: String,
    pub email: String,
    pub time: Timestamp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChangeStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChange,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: ChangeStatus,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub oid: Oid,
    pub summary: String,
    pub body: String,
    pub author: Signature,
    pub committer: Signature,
    pub parents: Vec<Oid>,
    pub files: Vec<FileChange>,
    pub refs: Vec<String>,
    pub signed: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LineKind {
    Context,
    Add,
    Del,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: LineKind,
    pub old_no: Option<u32>,
    pub new_no: Option<u32>,
    pub text: String,
    /// Byte ranges inside `text` that changed relative to the paired line (word-level highlight).
    pub emphasis: Vec<(u32, u32)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub status: ChangeStatus,
    pub binary: bool,
    /// True when the diff exceeded the size budget and hunks were omitted.
    pub too_large: bool,
    pub hunks: Vec<Hunk>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DiffSource {
    /// Index vs working tree.
    Unstaged,
    /// HEAD vs index.
    Staged,
}

// ---------------------------------------------------------------- working tree

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkingStatus {
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub conflicted: Vec<FileChange>,
}

/// Selection inside a file diff, used for hunk and line staging.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineSelection {
    pub path: String,
    pub source: DiffSource,
    pub hunk: u32,
    /// Indices into `Hunk.lines`; empty means the whole hunk.
    pub lines: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub index: u32,
    pub oid: Oid,
    pub message: String,
    pub branch: Option<String>,
    pub time: Timestamp,
    pub files: Vec<FileChange>,
}

// ---------------------------------------------------------------- conflicts

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConflictHunk {
    pub index: u32,
    /// 0-based line in `merged` where the `<<<<<<<` marker starts.
    pub start_line: u32,
    pub ours: Vec<String>,
    pub base: Option<Vec<String>>,
    pub theirs: Vec<String>,
}

/// A working-tree text file opened for editing.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditableFile {
    pub path: String,
    /// Content with plain `\n` line endings, whatever the file uses.
    pub text: String,
    /// The text the file is compared with while editing; `None` when git does not have it.
    pub base: Option<String>,
    /// Identifies the content on disk; saving requires the one that was opened.
    pub version: String,
    pub crlf: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub path: String,
    pub ours_label: String,
    pub theirs_label: String,
    /// Working-tree content with conflict markers.
    pub merged: String,
    pub hunks: Vec<ConflictHunk>,
    pub binary: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictPick {
    Ours,
    Theirs,
    BothOursFirst,
    BothTheirsFirst,
}

// ---------------------------------------------------------------- operations and clearances

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ForcePush {
    None,
    WithLease,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TodoAction {
    Pick,
    Reword,
    Edit,
    Squash,
    Fixup,
    Drop,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub action: TodoAction,
    pub oid: Oid,
    pub summary: String,
    /// New message for `reword`, or the combined message for the first of a squash group.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// Every write that changes refs, the index or the working tree goes through
/// `plan` (produces a Clearance with a read-back) and then `execute`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Operation {
    Checkout { target: String },
    CreateBranch { name: String, from: String, checkout: bool },
    DeleteBranch { name: String, force: bool },
    RenameBranch { from: String, to: String },
    DeleteRemoteBranch { remote: String, branch: String },
    Merge { target: String, no_ff: bool },
    Rebase { onto: String },
    InteractiveRebase { onto: String, todo: Vec<TodoItem> },
    CherryPick { oids: Vec<Oid> },
    Revert { oid: Oid },
    Reset { target: String, mode: ResetMode },
    Fetch { remote: Option<String>, prune: bool },
    Pull { rebase: bool },
    Push { remote: String, branch: String, force: ForcePush, set_upstream: bool },
    StashPush { message: Option<String>, include_untracked: bool },
    StashApply { index: u32, pop: bool },
    StashDrop { index: u32 },
    Discard { paths: Vec<String> },
    DiscardLines { selection: LineSelection },
    CreateTag { name: String, target: String, message: Option<String> },
    DeleteTag { name: String },
    AddRemote { name: String, url: String },
    RemoveRemote { name: String },
    Continue,
    Abort,
    Skip,
    MergePullRequest { forge: ForgeKind, number: u64, method: MergeMethod, delete_branch: bool },
    Undo { journal_id: String },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Neutral,
    Good,
    Warn,
    Danger,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadbackItem {
    pub label: String,
    pub value: String,
    pub tone: Tone,
}

/// A planned operation awaiting the user's go-ahead.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Clearance {
    pub id: String,
    pub operation: Operation,
    /// Upper-case instruction line, e.g. `REBASE feature/x ONTO main`.
    pub title: String,
    pub readback: Vec<ReadbackItem>,
    /// Plain-language undo path, e.g. `undo restores feature/x to a41f2c9`.
    pub undo: String,
    /// Set when the operation cannot run as planned; the UI disables the run action and shows this.
    pub blocked: Option<String>,
    pub destructive: bool,
    pub needs_network: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpOutcome {
    pub journal_id: Option<String>,
    pub message: String,
    /// The repo stopped mid-operation (conflicts, `edit` step) and needs the user.
    pub stopped: bool,
    pub repo: RepoInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RefSnapshot {
    pub name: String,
    pub oid: Option<Oid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub id: String,
    pub time: Timestamp,
    pub title: String,
    pub kind: String,
    pub head_before: Option<String>,
    pub head_after: Option<String>,
    pub refs_before: Vec<RefSnapshot>,
    pub refs_after: Vec<RefSnapshot>,
    /// Commit holding a snapshot of index + working tree taken before a destructive op.
    pub worktree_backup: Option<Oid>,
    pub undoable: bool,
    pub undone: bool,
}

// ---------------------------------------------------------------- forges

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub kind: ForgeKind,
    pub username: String,
    /// Where the secret came from: `keychain`, `gh-cli`, `env`.
    pub source: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PrState {
    Open,
    Draft,
    Merged,
    Closed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PrColumn {
    Draft,
    AwaitingReview,
    ChangesRequested,
    Approved,
    Closed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Passed,
    Failed,
    Pending,
    Skipped,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChecksSummary {
    pub state: CheckState,
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub pending: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    pub approvals: u32,
    pub changes_requested: u32,
    pub requested_from_me: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub forge: ForgeKind,
    pub number: u64,
    pub title: String,
    pub state: PrState,
    pub column: PrColumn,
    pub author: String,
    pub source_branch: String,
    pub target_branch: String,
    pub url: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub checks: ChecksSummary,
    pub reviews: ReviewSummary,
    pub mine: bool,
    /// Something material changed since the user last opened this PR.
    pub changed_since_seen: bool,
    pub change_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub state: CheckState,
    pub url: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    Approved,
    ChangesRequested,
    Commented,
    Pending,
    Dismissed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    pub login: String,
    pub state: ReviewState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    pub id: String,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub resolved: bool,
    pub outdated: bool,
    pub comments: Vec<Comment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrDetail {
    pub pr: PullRequest,
    pub body: String,
    pub commits: u32,
    pub head_oid: Option<Oid>,
    pub files: Vec<FileChange>,
    pub checks: Vec<Check>,
    pub reviewers: Vec<Reviewer>,
    pub threads: Vec<ReviewThread>,
    pub mergeable: Option<bool>,
    pub merge_methods: Vec<MergeMethod>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReviewEvent {
    Approve,
    RequestChanges,
    Comment,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub name: String,
    /// Hex without `#`, when the forge provides one.
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum IssueState {
    Open,
    Closed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub forge: ForgeKind,
    pub number: u64,
    pub title: String,
    pub state: IssueState,
    pub labels: Vec<Label>,
    pub assignees: Vec<String>,
    pub author: String,
    pub milestone: Option<String>,
    pub comments: u32,
    pub url: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    /// A local branch whose name references this issue number.
    pub linked_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub issue: Issue,
    pub body: String,
    pub comments: Vec<Comment>,
    pub suggested_branch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueFilter {
    pub state: IssueState,
    pub assigned_to_me: bool,
    pub label: Option<String>,
    pub search: Option<String>,
}

/// One forge's issues with what a board needs to place them in columns.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueBoard {
    pub forge: ForgeKind,
    /// Open GitHub Projects with a Status field that hold issues of this repository.
    pub projects: Vec<BoardProject>,
    pub cards: Vec<BoardCard>,
    /// Open issues in the repository; more than the open cards when the list was cut.
    pub open_total: u32,
    /// False when the token may not read GitHub Projects.
    pub project_access: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardProject {
    pub id: String,
    pub title: String,
    pub url: String,
    pub can_edit: bool,
    pub status_field: String,
    pub statuses: Vec<BoardStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardStatus {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardCard {
    pub issue: Issue,
    /// GraphQL id, needed to add the issue to a project.
    pub node_id: Option<String>,
    /// The open pull request that closes this issue.
    pub pull: Option<BoardPull>,
    pub placements: Vec<BoardPlacement>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardPull {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub draft: bool,
    pub branch: String,
}

/// Where an issue sits in one project.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardPlacement {
    pub project: String,
    pub item: String,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardMove {
    pub project: String,
    pub status_field: String,
    pub node_id: String,
    /// Unknown when the issue is not in the project yet; it is added first.
    pub item: Option<String>,
    /// `None` clears the status.
    pub status: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PrFilter {
    InvolvesMe,
    Open,
    Merged,
}

/// A forge list result; `stale` is true when served from the offline cache.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cached<T> {
    pub items: T,
    pub fetched_at: Timestamp,
    pub stale: bool,
    pub error: Option<String>,
}

// ---------------------------------------------------------------- app

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    pub opened_at: Timestamp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// When false (default), safe and reversible operations run immediately; only destructive ones
    /// ask first. When true, every operation shows a preview before it runs. Settings saved by older
    /// versions (with `skipReadback`) deserialize to the default.
    #[serde(default)]
    pub confirm_before_run: bool,
    pub journal_retention_days: u32,
    pub fetch_interval_minutes: u32,
    pub diff_context_lines: u32,
    /// Command that opens a coding agent; `{prompt}` stands for the question.
    #[serde(default = "default_agent_command")]
    pub agent_command: String,
}

fn default_agent_command() -> String {
    "claude --continue --fork-session {prompt}".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self { confirm_before_run: false, journal_retention_days: 30, fetch_interval_minutes: 5, diff_context_lines: 3, agent_command: default_agent_command() }
    }
}

/// Emitted by the watcher as Tauri event `repo-changed`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanged {
    pub path: String,
    pub refs: bool,
    pub index: bool,
    pub worktree: bool,
}
