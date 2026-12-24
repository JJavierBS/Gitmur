// Mirror of crates/core/src/model.rs. Keep both in sync.

export type Oid = string;
/** Unix time in seconds. */
export type Timestamp = number;

export interface RepoInfo {
  path: string;
  name: string;
  head: HeadInfo;
  state: RepoState;
  upstream: string | null;
  ahead: number;
  behind: number;
  remotes: RemoteInfo[];
  commitCount: number;
}

export interface HeadInfo {
  branch: string | null;
  detached: boolean;
  oid: Oid | null;
  unborn: boolean;
}

export type RepoState =
  | { kind: "clean" }
  | { kind: "merging"; head: string | null }
  | { kind: "rebasing"; step: number; total: number; onto: string | null; branch: string | null; stoppedAt: Oid | null }
  | { kind: "cherryPicking"; oid: Oid | null }
  | { kind: "reverting"; oid: Oid | null }
  | { kind: "bisecting" };

export interface RemoteInfo {
  name: string;
  url: string;
  forge: ForgeRepo | null;
}

export type ForgeKind = "github" | "bitbucket";

export interface ForgeRepo {
  kind: ForgeKind;
  owner: string;
  repo: string;
}

export type RefKind = "local" | "remote" | "tag" | "stash";

export interface RefInfo {
  name: string;
  short: string;
  kind: RefKind;
  target: Oid;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  isHead: boolean;
  color: number;
  lastCommitTime: Timestamp | null;
}

// graph

export interface Seg {
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  oid: Oid;
  shortOid: string;
  summary: string;
  authorName: string;
  authorEmail: string;
  time: Timestamp;
  parents: Oid[];
  lane: number;
  color: number;
  upper: Seg[];
  lower: Seg[];
  refs: string[];
  isMerge: boolean;
}

export interface GraphChunk {
  start: number;
  rows: GraphRow[];
  total: number;
  maxLanes: number;
  generation: number;
}

/** A commit in the horizontal graph. Rows count from the newest commit. */
export interface LineNode {
  line: number;
  track: number;
  color: number;
  /** First parent; for the oldest commit of a line, the one it branched from. */
  older: number | null;
  /** Next commit on the line; at its tip, the merge that took it. */
  newer: number | null;
}

/** The commit a line branched from. */
export interface LineFork {
  row: number;
  oid: Oid;
  shortOid: string;
  summary: string;
  track: number;
  name: string | null;
}

/** One branch drawn on its own horizontal track. */
export interface BranchLine {
  id: number;
  /** Short ref name, or the name in the merge message once the branch is gone. */
  name: string | null;
  color: number;
  track: number;
  tip: number;
  root: number;
  /** Newest row the track is drawn to: the tip, or the last merge that took it. */
  end: number;
  fork: LineFork | null;
}

/** A merge of a parent other than the first. */
export interface LineLink {
  fromRow: number;
  fromTrack: number;
  toRow: number;
  toTrack: number;
  color: number;
  fromTip: boolean;
}

export interface LineChunk {
  start: number;
  nodes: LineNode[];
  lines: BranchLine[];
  links: LineLink[];
  total: number;
  generation: number;
}

export type GraphScope = "all" | "current" | "mine";

// commits & diffs

export interface Signature {
  name: string;
  email: string;
  time: Timestamp;
}

export type ChangeStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "typeChange"
  | "untracked"
  | "conflicted";

export interface FileChange {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface CommitDetail {
  oid: Oid;
  summary: string;
  body: string;
  author: Signature;
  committer: Signature;
  parents: Oid[];
  files: FileChange[];
  refs: string[];
  signed: boolean | null;
}

export type LineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: LineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
  /** Byte ranges in `text` that changed (word-level highlight). */
  emphasis: [number, number][];
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  binary: boolean;
  tooLarge: boolean;
  hunks: Hunk[];
}

export type DiffSource = "unstaged" | "staged";

// working tree

export interface WorkingStatus {
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
}

export interface LineSelection {
  path: string;
  source: DiffSource;
  hunk: number;
  /** Indices into Hunk.lines; empty = whole hunk. */
  lines: number[];
}

export interface StashEntry {
  index: number;
  oid: Oid;
  message: string;
  branch: string | null;
  time: Timestamp;
  files: FileChange[];
}

// conflicts

export interface ConflictHunk {
  index: number;
  startLine: number;
  ours: string[];
  base: string[] | null;
  theirs: string[];
}

/** A working-tree text file opened for editing. */
export interface EditableFile {
  path: string;
  /** Content with plain "\n" line endings, whatever the file uses. */
  text: string;
  /** The text it is compared with while editing; null when git does not have the file. */
  base: string | null;
  /** Identifies the content on disk; saving requires the one that was opened. */
  version: string;
  crlf: boolean;
}

export interface ConflictFile {
  path: string;
  oursLabel: string;
  theirsLabel: string;
  merged: string;
  hunks: ConflictHunk[];
  binary: boolean;
}

export type ConflictPick = "ours" | "theirs" | "bothOursFirst" | "bothTheirsFirst";

// operations and clearances

export type ResetMode = "soft" | "mixed" | "hard";
export type ForcePush = "none" | "withLease";
export type TodoAction = "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";

export interface TodoItem {
  action: TodoAction;
  oid: Oid;
  summary: string;
  message: string | null;
}

export type MergeMethod = "merge" | "squash" | "rebase";

export type Operation =
  | { kind: "checkout"; target: string }
  | { kind: "createBranch"; name: string; from: string; checkout: boolean }
  | { kind: "deleteBranch"; name: string; force: boolean }
  | { kind: "renameBranch"; from: string; to: string }
  | { kind: "deleteRemoteBranch"; remote: string; branch: string }
  | { kind: "merge"; target: string; noFf: boolean }
  | { kind: "rebase"; onto: string }
  | { kind: "interactiveRebase"; onto: string; todo: TodoItem[] }
  | { kind: "cherryPick"; oids: Oid[] }
  | { kind: "revert"; oid: Oid }
  | { kind: "reset"; target: string; mode: ResetMode }
  | { kind: "fetch"; remote: string | null; prune: boolean }
  | { kind: "pull"; rebase: boolean }
  | { kind: "push"; remote: string; branch: string; force: ForcePush; setUpstream: boolean }
  | { kind: "stashPush"; message: string | null; includeUntracked: boolean }
  | { kind: "stashApply"; index: number; pop: boolean }
  | { kind: "stashDrop"; index: number }
  | { kind: "discard"; paths: string[] }
  | { kind: "discardLines"; selection: LineSelection }
  | { kind: "createTag"; name: string; target: string; message: string | null }
  | { kind: "deleteTag"; name: string }
  | { kind: "addRemote"; name: string; url: string }
  | { kind: "removeRemote"; name: string }
  | { kind: "continue" }
  | { kind: "abort" }
  | { kind: "skip" }
  | { kind: "mergePullRequest"; forge: ForgeKind; number: number; method: MergeMethod; deleteBranch: boolean }
  | { kind: "undo"; journalId: string };

export type Tone = "neutral" | "good" | "warn" | "danger";

export interface ReadbackItem {
  label: string;
  value: string;
  tone: Tone;
}

export interface Clearance {
  id: string;
  operation: Operation;
  title: string;
  readback: ReadbackItem[];
  undo: string;
  blocked: string | null;
  destructive: boolean;
  needsNetwork: boolean;
}

export interface OpOutcome {
  journalId: string | null;
  message: string;
  stopped: boolean;
  repo: RepoInfo;
}

export interface RefSnapshot {
  name: string;
  oid: Oid | null;
}

export interface JournalEntry {
  id: string;
  time: Timestamp;
  title: string;
  kind: string;
  headBefore: string | null;
  headAfter: string | null;
  refsBefore: RefSnapshot[];
  refsAfter: RefSnapshot[];
  worktreeBackup: Oid | null;
  undoable: boolean;
  undone: boolean;
}

// forges

export interface Account {
  kind: ForgeKind;
  username: string;
  source: string;
}

export type PrState = "open" | "draft" | "merged" | "closed";
export type PrColumn = "draft" | "awaitingReview" | "changesRequested" | "approved" | "closed";
export type CheckState = "passed" | "failed" | "pending" | "skipped" | "none";

export interface ChecksSummary {
  state: CheckState;
  total: number;
  passed: number;
  failed: number;
  pending: number;
}

export interface ReviewSummary {
  approvals: number;
  changesRequested: number;
  requestedFromMe: boolean;
}

export interface PullRequest {
  forge: ForgeKind;
  number: number;
  title: string;
  state: PrState;
  column: PrColumn;
  author: string;
  sourceBranch: string;
  targetBranch: string;
  url: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  checks: ChecksSummary;
  reviews: ReviewSummary;
  mine: boolean;
  changedSinceSeen: boolean;
  changeNote: string | null;
}

export interface Check {
  name: string;
  state: CheckState;
  url: string | null;
  detail: string | null;
}

export type ReviewState = "approved" | "changesRequested" | "commented" | "pending" | "dismissed";

export interface Reviewer {
  login: string;
  state: ReviewState;
}

export interface Comment {
  id: string;
  author: string;
  body: string;
  createdAt: Timestamp;
}

export interface ReviewThread {
  id: string;
  path: string | null;
  line: number | null;
  resolved: boolean;
  outdated: boolean;
  comments: Comment[];
}

export interface PrDetail {
  pr: PullRequest;
  body: string;
  commits: number;
  headOid: Oid | null;
  files: FileChange[];
  checks: Check[];
  reviewers: Reviewer[];
  threads: ReviewThread[];
  mergeable: boolean | null;
  mergeMethods: MergeMethod[];
}

export type ReviewEvent = "approve" | "requestChanges" | "comment";

export interface Label {
  name: string;
  color: string | null;
}

export type IssueState = "open" | "closed";

export interface Issue {
  forge: ForgeKind;
  number: number;
  title: string;
  state: IssueState;
  labels: Label[];
  assignees: string[];
  author: string;
  milestone: string | null;
  comments: number;
  url: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  linkedBranch: string | null;
}

export interface IssueDetail {
  issue: Issue;
  body: string;
  comments: Comment[];
  suggestedBranch: string;
}

export interface IssueFilter {
  state: IssueState;
  assignedToMe: boolean;
  label: string | null;
  search: string | null;
}

export interface BoardStatus {
  id: string;
  name: string;
}

export interface BoardProject {
  id: string;
  title: string;
  url: string;
  canEdit: boolean;
  statusField: string;
  statuses: BoardStatus[];
}

export interface BoardPull {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  branch: string;
}

export interface BoardPlacement {
  project: string;
  item: string;
  status: string | null;
}

export interface BoardCard {
  issue: Issue;
  nodeId: string | null;
  pull: BoardPull | null;
  placements: BoardPlacement[];
}

export interface IssueBoard {
  forge: ForgeKind;
  projects: BoardProject[];
  cards: BoardCard[];
  openTotal: number;
  /** False when the token may not read GitHub Projects. */
  projectAccess: boolean;
}

export interface BoardMove {
  project: string;
  statusField: string;
  nodeId: string;
  item: string | null;
  status: string | null;
}

export type PrFilter = "involvesMe" | "open" | "merged";

export interface Cached<T> {
  items: T;
  fetchedAt: Timestamp;
  stale: boolean;
  error: string | null;
}

// app

export interface RecentRepo {
  path: string;
  name: string;
  openedAt: Timestamp;
}

export interface Settings {
  confirmBeforeRun: boolean;
  journalRetentionDays: number;
  fetchIntervalMinutes: number;
  diffContextLines: number;
  /** Command that opens a coding agent; "{prompt}" stands for the question. */
  agentCommand: string;
}

/** A change to Gitmur itself that the user's agent is making. */
export interface GitmurChange {
  title: string;
  /** Folder the agent works in; a repository like any other. */
  path: string;
  phase: "editing" | "building" | "failed" | "ready";
  step: string;
  log: string;
  /** Version the build produced, once ready. */
  version: string | null;
}

export interface GitmurVersion {
  id: string;
  title: string;
  time: number;
}

export interface Customization {
  /** Source checkout the changes start from; null when this machine does not have one. */
  source: string | null;
  change: GitmurChange | null;
  /** Newest first. */
  versions: GitmurVersion[];
  /** Version running now; null for the original build. */
  running: string | null;
}

export interface RepoChanged {
  path: string;
  refs: boolean;
  index: boolean;
  worktree: boolean;
}

export interface IpcError {
  kind:
    | "notARepo"
    | "git"
    | "invalid"
    | "notFound"
    | "staleClearance"
    | "blocked"
    | "noAccount"
    | "network"
    | "forge"
    | "io"
    | "storage";
  message: string;
}
