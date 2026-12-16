//! Pure JSON -> model mapping for Bitbucket Cloud.

use std::collections::HashMap;

use serde::Deserialize;
use gitmur_model::model::*;

use crate::cache::Fingerprint;
use crate::derive;
use crate::timefmt::parse_or_zero;

#[derive(Debug, Deserialize)]
pub struct Page<T> {
    #[serde(default = "Vec::new")]
    pub values: Vec<T>,
    pub size: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BbUser {
    pub account_id: Option<String>,
    pub uuid: Option<String>,
    pub nickname: Option<String>,
    pub display_name: Option<String>,
}

impl BbUser {
    pub fn name(&self) -> String {
        self.nickname
            .clone()
            .or_else(|| self.display_name.clone())
            .unwrap_or_else(|| "unknown".into())
    }

    pub fn is(&self, me: &Me) -> bool {
        match (&self.account_id, &me.account_id) {
            (Some(a), Some(b)) => a == b,
            _ => self.uuid.is_some() && self.uuid == me.uuid,
        }
    }
}

/// The signed-in user, as Bitbucket identifies them.
#[derive(Debug, Clone, Default)]
pub struct Me {
    pub account_id: Option<String>,
    pub uuid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Link {
    pub href: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Links {
    pub html: Option<Link>,
}

impl Links {
    fn html(&self) -> String {
        self.html.as_ref().and_then(|l| l.href.clone()).unwrap_or_default()
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct Branch {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub merge_strategies: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Commit {
    pub hash: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Side {
    #[serde(default)]
    pub branch: Branch,
    pub commit: Option<Commit>,
}

#[derive(Debug, Deserialize)]
pub struct Participant {
    pub user: BbUser,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub approved: bool,
    pub state: Option<String>,
}

impl Participant {
    fn decision(&self) -> Option<ReviewState> {
        match self.state.as_deref() {
            Some("approved") => Some(ReviewState::Approved),
            Some("changes_requested") => Some(ReviewState::ChangesRequested),
            _ if self.approved => Some(ReviewState::Approved),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct BbPr {
    pub id: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    pub author: Option<BbUser>,
    #[serde(default)]
    pub source: Side,
    #[serde(default)]
    pub destination: Side,
    #[serde(default)]
    pub links: Links,
    pub created_on: Option<String>,
    pub updated_on: Option<String>,
    #[serde(default)]
    pub comment_count: u32,
    #[serde(default)]
    pub participants: Vec<Participant>,
    #[serde(default)]
    pub reviewers: Vec<BbUser>,
}

#[derive(Debug, Deserialize)]
pub struct BbStatus {
    pub key: Option<String>,
    pub name: Option<String>,
    #[serde(default)]
    pub state: String,
    pub url: Option<String>,
    pub description: Option<String>,
}

pub struct MappedPr {
    pub pr: PullRequest,
    pub fingerprint: Fingerprint,
}

fn pr_state(pr: &BbPr) -> PrState {
    match pr.state.as_str() {
        "MERGED" => PrState::Merged,
        "DECLINED" | "SUPERSEDED" => PrState::Closed,
        _ if pr.draft => PrState::Draft,
        _ => PrState::Open,
    }
}

pub fn check_state(s: &str) -> CheckState {
    match s {
        "SUCCESSFUL" => CheckState::Passed,
        "FAILED" | "STOPPED" => CheckState::Failed,
        _ => CheckState::Pending,
    }
}

pub fn map_check(s: &BbStatus) -> Check {
    Check {
        name: s.name.clone().or_else(|| s.key.clone()).unwrap_or_else(|| "pipeline".into()),
        state: check_state(&s.state),
        url: s.url.clone(),
        detail: s.description.clone().filter(|d| !d.is_empty()),
    }
}

pub fn map_pr(pr: &BbPr, statuses: &[BbStatus], me: &Me) -> MappedPr {
    let state = pr_state(pr);
    let states: Vec<CheckState> = statuses.iter().map(|s| check_state(&s.state)).collect();
    let approvals = pr.participants.iter().filter(|p| p.decision() == Some(ReviewState::Approved)).count() as u32;
    let changes_requested =
        pr.participants.iter().filter(|p| p.decision() == Some(ReviewState::ChangesRequested)).count() as u32;

    let listed_as_reviewer = pr.reviewers.iter().any(|r| r.is(me))
        || pr.participants.iter().any(|p| p.role == "REVIEWER" && p.user.is(me));
    let my_decision = pr.participants.iter().find(|p| p.user.is(me)).and_then(Participant::decision);
    let requested_from_me = state == PrState::Open && listed_as_reviewer && my_decision.is_none();

    let author = pr.author.clone().unwrap_or_default();
    let model = PullRequest {
        forge: ForgeKind::Bitbucket,
        number: pr.id,
        title: pr.title.clone(),
        state,
        column: derive::column(state, approvals, changes_requested),
        mine: author.is(me),
        author: author.name(),
        source_branch: pr.source.branch.name.clone(),
        target_branch: pr.destination.branch.name.clone(),
        url: pr.links.html(),
        created_at: parse_or_zero(pr.created_on.as_deref()),
        updated_at: parse_or_zero(pr.updated_on.as_deref()),
        checks: derive::checks_summary(&states),
        reviews: ReviewSummary { approvals, changes_requested, requested_from_me },
        changed_since_seen: false,
        change_note: None,
    };
    let head = pr.source.commit.as_ref().and_then(|c| c.hash.clone());
    let fingerprint = Fingerprint::of(&model, head, pr.comment_count);
    MappedPr { pr: model, fingerprint }
}

pub fn involves(pr: &BbPr, me: &Me) -> bool {
    pr.author.as_ref().is_some_and(|a| a.is(me))
        || pr.reviewers.iter().any(|r| r.is(me))
        || pr.participants.iter().any(|p| p.user.is(me))
}

pub fn merge_methods(pr: &BbPr) -> Vec<MergeMethod> {
    let strategies = &pr.destination.branch.merge_strategies;
    if strategies.is_empty() {
        return vec![MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase];
    }
    let mut out = Vec::new();
    for s in strategies {
        let m = match s.as_str() {
            "merge_commit" => MergeMethod::Merge,
            "squash" | "squash_fast_forward" => MergeMethod::Squash,
            "fast_forward" | "rebase_fast_forward" | "rebase_merge" => MergeMethod::Rebase,
            _ => continue,
        };
        if !out.contains(&m) {
            out.push(m);
        }
    }
    out
}

pub fn merge_strategy(method: MergeMethod) -> &'static str {
    match method {
        MergeMethod::Merge => "merge_commit",
        MergeMethod::Squash => "squash",
        MergeMethod::Rebase => "fast_forward",
    }
}

pub fn reviewers(pr: &BbPr) -> Vec<Reviewer> {
    let mut out: Vec<Reviewer> = pr
        .participants
        .iter()
        .filter(|p| p.role == "REVIEWER" || p.decision().is_some())
        .map(|p| Reviewer { login: p.user.name(), state: p.decision().unwrap_or(ReviewState::Pending) })
        .collect();
    for r in &pr.reviewers {
        let name = r.name();
        if !out.iter().any(|o| o.login == name) {
            out.push(Reviewer { login: name, state: ReviewState::Pending });
        }
    }
    out
}

// ---------------------------------------------------------------- diffstat and comments

#[derive(Debug, Deserialize)]
pub struct PathRef {
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DiffStatEntry {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub lines_added: u32,
    #[serde(default)]
    pub lines_removed: u32,
    pub old: Option<PathRef>,
    pub new: Option<PathRef>,
}

pub fn map_diffstat(e: &DiffStatEntry) -> Option<FileChange> {
    let old = e.old.as_ref().and_then(|p| p.path.clone());
    let new = e.new.as_ref().and_then(|p| p.path.clone());
    let path = new.clone().or_else(|| old.clone())?;
    let status = match e.status.as_str() {
        "added" => ChangeStatus::Added,
        "removed" => ChangeStatus::Deleted,
        "renamed" => ChangeStatus::Renamed,
        _ => ChangeStatus::Modified,
    };
    let old_path = if status == ChangeStatus::Renamed { old } else { None };
    Some(FileChange {
        path,
        old_path,
        status,
        additions: e.lines_added,
        deletions: e.lines_removed,
        binary: false,
    })
}

#[derive(Debug, Deserialize)]
pub struct Raw {
    #[serde(default)]
    pub raw: String,
}

#[derive(Debug, Deserialize)]
pub struct Inline {
    pub path: Option<String>,
    pub from: Option<u32>,
    pub to: Option<u32>,
    #[serde(default)]
    pub outdated: bool,
}

#[derive(Debug, Deserialize)]
pub struct ParentRef {
    pub id: u64,
}

#[derive(Debug, Deserialize)]
pub struct BbComment {
    pub id: u64,
    pub content: Raw,
    pub user: Option<BbUser>,
    pub created_on: Option<String>,
    pub inline: Option<Inline>,
    pub parent: Option<ParentRef>,
    #[serde(default)]
    pub deleted: bool,
    pub resolution: Option<serde_json::Value>,
}

pub fn map_comment(c: &BbComment) -> Comment {
    Comment {
        id: c.id.to_string(),
        author: c.user.as_ref().map(BbUser::name).unwrap_or_else(|| "unknown".into()),
        body: c.content.raw.clone(),
        created_at: parse_or_zero(c.created_on.as_deref()),
    }
}

/// Groups flat comments into threads: each root comment plus everything replying under it.
/// General (non-inline) comments become threads without a path so the conversation stays visible.
pub fn map_threads(comments: &[BbComment]) -> Vec<ReviewThread> {
    let live: Vec<&BbComment> = comments.iter().filter(|c| !c.deleted).collect();
    let parent_of: HashMap<u64, u64> =
        live.iter().filter_map(|c| Some((c.id, c.parent.as_ref()?.id))).collect();
    let root_of = |mut id: u64| {
        let mut hops = 0;
        while let Some(p) = parent_of.get(&id) {
            id = *p;
            hops += 1;
            if hops > 64 {
                break;
            }
        }
        id
    };

    let mut threads: Vec<(u64, ReviewThread)> = Vec::new();
    for c in live.iter().filter(|c| c.parent.is_none()) {
        let inline = c.inline.as_ref();
        threads.push((
            c.id,
            ReviewThread {
                id: c.id.to_string(),
                path: inline.and_then(|i| i.path.clone()),
                line: inline.and_then(|i| i.to.or(i.from)),
                resolved: c.resolution.as_ref().is_some_and(|r| !r.is_null()),
                outdated: inline.is_some_and(|i| i.outdated),
                comments: vec![map_comment(c)],
            },
        ));
    }
    for c in live.iter().filter(|c| c.parent.is_some()) {
        let root = root_of(c.id);
        if let Some((_, t)) = threads.iter_mut().find(|(id, _)| *id == root) {
            t.comments.push(map_comment(c));
        }
    }
    threads.into_iter().map(|(_, mut t)| {
        t.comments.sort_by_key(|c| c.created_at);
        t
    }).collect()
}

// ---------------------------------------------------------------- issues

#[derive(Debug, Deserialize)]
pub struct Named {
    pub name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BbIssue {
    pub id: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub state: String,
    pub kind: Option<String>,
    pub component: Option<Named>,
    pub milestone: Option<Named>,
    pub assignee: Option<BbUser>,
    pub reporter: Option<BbUser>,
    pub content: Option<Raw>,
    pub created_on: Option<String>,
    pub updated_on: Option<String>,
    #[serde(default)]
    pub links: Links,
}

pub fn is_open_issue_state(state: &str) -> bool {
    matches!(state, "new" | "open" | "on hold")
}

pub fn map_issue(i: &BbIssue, local_branches: &[String]) -> Issue {
    // Bitbucket has no free-form labels; kind and component fill that role.
    let labels = [i.kind.clone(), i.component.as_ref().and_then(|c| c.name.clone())]
        .into_iter()
        .flatten()
        .filter(|n| !n.is_empty())
        .map(|name| Label { name, color: None })
        .collect();
    Issue {
        forge: ForgeKind::Bitbucket,
        number: i.id,
        title: i.title.clone(),
        state: if is_open_issue_state(&i.state) { IssueState::Open } else { IssueState::Closed },
        labels,
        assignees: i.assignee.iter().map(BbUser::name).collect(),
        author: i.reporter.as_ref().map(BbUser::name).unwrap_or_else(|| "unknown".into()),
        milestone: i.milestone.as_ref().and_then(|m| m.name.clone()),
        comments: 0,
        url: i.links.html(),
        created_at: parse_or_zero(i.created_on.as_deref()),
        updated_at: parse_or_zero(i.updated_on.as_deref()),
        linked_branch: crate::branch::linked_branch(i.id, local_branches),
    }
}
