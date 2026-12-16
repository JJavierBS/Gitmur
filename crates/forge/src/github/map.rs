//! Pure JSON -> model mapping for GitHub.

use serde::Deserialize;
use gitmur_model::model::*;

use super::gql::{self, Context, PrNode};
use crate::cache::Fingerprint;
use crate::derive;
use crate::timefmt::parse_or_zero;

pub struct MappedPr {
    pub pr: PullRequest,
    pub fingerprint: Fingerprint,
}

fn pr_state(node: &PrNode) -> PrState {
    match node.state.as_str() {
        "MERGED" => PrState::Merged,
        "CLOSED" => PrState::Closed,
        _ if node.is_draft => PrState::Draft,
        _ => PrState::Open,
    }
}

fn rollup(node: &PrNode) -> Option<&gql::Rollup> {
    node.commits.iter().next_back().and_then(|c| c.commit.status_check_rollup.as_ref())
}

fn contexts(node: &PrNode) -> Vec<&Context> {
    rollup(node).map(|r| r.contexts.iter().collect()).unwrap_or_default()
}

pub fn context_state(c: &Context) -> CheckState {
    if c.typename == "StatusContext" || (c.status.is_none() && c.state.is_some()) {
        return match c.state.as_deref() {
            Some("SUCCESS") => CheckState::Passed,
            Some("FAILURE" | "ERROR") => CheckState::Failed,
            _ => CheckState::Pending,
        };
    }
    if c.status.as_deref() != Some("COMPLETED") {
        return CheckState::Pending;
    }
    match c.conclusion.as_deref() {
        Some("SUCCESS" | "NEUTRAL") => CheckState::Passed,
        Some("SKIPPED") => CheckState::Skipped,
        Some(_) => CheckState::Failed,
        None => CheckState::Pending,
    }
}

pub fn map_check(c: &Context) -> Check {
    let status_context = c.typename == "StatusContext" || c.name.is_none();
    Check {
        name: c.name.clone().or_else(|| c.context.clone()).unwrap_or_else(|| "check".into()),
        state: context_state(c),
        url: if status_context { c.target_url.clone() } else { c.details_url.clone() },
        detail: if status_context { c.description.clone() } else { c.title.clone() }.filter(|d| !d.is_empty()),
    }
}

fn review_state(s: &str) -> ReviewState {
    match s {
        "APPROVED" => ReviewState::Approved,
        "CHANGES_REQUESTED" => ReviewState::ChangesRequested,
        "DISMISSED" => ReviewState::Dismissed,
        "PENDING" => ReviewState::Pending,
        _ => ReviewState::Commented,
    }
}

pub fn map_pr(node: &PrNode, viewer: &str) -> MappedPr {
    let state = pr_state(node);
    let states: Vec<CheckState> = contexts(node).into_iter().map(context_state).collect();
    let mut checks = derive::checks_summary(&states);
    // The rollup can hold more than the 50 contexts we fetch.
    if let Some(r) = rollup(node) {
        checks.total = checks.total.max(r.contexts.total_count);
    }

    let author = node.author.as_ref().map(|a| a.login.clone()).unwrap_or_else(|| "ghost".into());
    let mut approvals = 0;
    let mut changes_requested = 0;
    for r in node.latest_reviews.iter() {
        match r.state.as_str() {
            "APPROVED" => approvals += 1,
            "CHANGES_REQUESTED" => changes_requested += 1,
            _ => {}
        }
    }
    let requested_from_me = node
        .review_requests
        .iter()
        .filter_map(|r| r.requested_reviewer.as_ref()?.login.as_deref())
        .any(|l| l.eq_ignore_ascii_case(viewer));

    let pr = PullRequest {
        forge: ForgeKind::Github,
        number: node.number,
        title: node.title.clone(),
        state,
        column: derive::column(state, approvals, changes_requested),
        mine: author.eq_ignore_ascii_case(viewer),
        author,
        source_branch: node.head_ref_name.clone(),
        target_branch: node.base_ref_name.clone(),
        url: node.url.clone(),
        created_at: parse_or_zero(node.created_at.as_deref()),
        updated_at: parse_or_zero(node.updated_at.as_deref()),
        checks,
        reviews: ReviewSummary { approvals, changes_requested, requested_from_me },
        changed_since_seen: false,
        change_note: None,
    };
    let fingerprint = Fingerprint::of(&pr, node.head_ref_oid.clone(), node.comments.total_count);
    MappedPr { pr, fingerprint }
}

/// Author, review-requested, assignee or participant (commenters and reviewers).
pub fn involves(node: &PrNode, viewer: &str) -> bool {
    let is_me = |l: &str| l.eq_ignore_ascii_case(viewer);
    node.author.as_ref().is_some_and(|a| is_me(&a.login))
        || node.assignees.iter().any(|a| is_me(&a.login))
        || node.participants.iter().any(|a| is_me(&a.login))
        || node
            .review_requests
            .iter()
            .filter_map(|r| r.requested_reviewer.as_ref()?.login.as_deref())
            .any(is_me)
}

fn change_status(s: &str) -> ChangeStatus {
    match s {
        "ADDED" => ChangeStatus::Added,
        "DELETED" => ChangeStatus::Deleted,
        "RENAMED" => ChangeStatus::Renamed,
        "COPIED" => ChangeStatus::Copied,
        _ => ChangeStatus::Modified,
    }
}

pub fn map_detail(node: &PrNode, repo: &gql::DetailRepo, viewer: &str) -> (PrDetail, Fingerprint) {
    let MappedPr { pr, fingerprint } = map_pr(node, viewer);

    let mut reviewers: Vec<Reviewer> = node
        .latest_reviews
        .iter()
        .filter_map(|r| Some(Reviewer { login: r.author.as_ref()?.login.clone(), state: review_state(&r.state) }))
        .collect();
    for login in node.review_requests.iter().filter_map(|r| r.requested_reviewer.as_ref()?.login.clone()) {
        if !reviewers.iter().any(|r| r.login == login) {
            reviewers.push(Reviewer { login, state: ReviewState::Pending });
        }
    }

    let threads = node
        .review_threads
        .iter()
        .map(|t| ReviewThread {
            id: t.id.clone(),
            path: t.path.clone(),
            line: t.line.or(t.original_line),
            resolved: t.is_resolved,
            outdated: t.is_outdated,
            comments: t
                .comments
                .iter()
                .map(|c| Comment {
                    id: c.id.clone(),
                    author: c.author.as_ref().map(|a| a.login.clone()).unwrap_or_else(|| "ghost".into()),
                    body: c.body.clone(),
                    created_at: parse_or_zero(c.created_at.as_deref()),
                })
                .collect(),
        })
        .collect();

    let mut merge_methods = Vec::new();
    if repo.merge_commit_allowed {
        merge_methods.push(MergeMethod::Merge);
    }
    if repo.squash_merge_allowed {
        merge_methods.push(MergeMethod::Squash);
    }
    if repo.rebase_merge_allowed {
        merge_methods.push(MergeMethod::Rebase);
    }

    let detail = PrDetail {
        body: node.body.clone(),
        commits: node.commits.total_count,
        head_oid: node.head_ref_oid.clone(),
        files: node
            .files
            .iter()
            .map(|f| FileChange {
                path: f.path.clone(),
                old_path: None,
                status: change_status(&f.change_type),
                additions: f.additions,
                deletions: f.deletions,
                binary: false,
            })
            .collect(),
        checks: contexts(node).into_iter().map(map_check).collect(),
        reviewers,
        threads,
        mergeable: match node.mergeable.as_deref() {
            Some("MERGEABLE") => Some(true),
            Some("CONFLICTING") => Some(false),
            _ => None,
        },
        merge_methods,
        pr,
    };
    (detail, fingerprint)
}

// ---------------------------------------------------------------- issues (REST)

#[derive(Debug, Deserialize)]
pub struct RestUser {
    pub login: String,
}

#[derive(Debug, Deserialize)]
pub struct RestLabel {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RestMilestone {
    pub title: String,
}

#[derive(Debug, Deserialize)]
pub struct RestIssue {
    pub number: u64,
    #[serde(default)]
    pub title: String,
    pub state: String,
    #[serde(default)]
    pub labels: Vec<RestLabel>,
    #[serde(default)]
    pub assignees: Vec<RestUser>,
    pub user: Option<RestUser>,
    pub milestone: Option<RestMilestone>,
    #[serde(default)]
    pub comments: u32,
    #[serde(default)]
    pub html_url: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub body: Option<String>,
    /// Present when the "issue" is really a pull request.
    pub pull_request: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct RestComment {
    pub id: u64,
    pub user: Option<RestUser>,
    #[serde(default)]
    pub body: String,
    pub created_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchResult {
    pub items: Vec<RestIssue>,
}

pub fn map_issue(i: &RestIssue, local_branches: &[String]) -> Issue {
    Issue {
        forge: ForgeKind::Github,
        number: i.number,
        title: i.title.clone(),
        state: if i.state == "closed" { IssueState::Closed } else { IssueState::Open },
        labels: i.labels.iter().map(|l| Label { name: l.name.clone(), color: l.color.clone() }).collect(),
        assignees: i.assignees.iter().map(|a| a.login.clone()).collect(),
        author: i.user.as_ref().map(|u| u.login.clone()).unwrap_or_else(|| "ghost".into()),
        milestone: i.milestone.as_ref().map(|m| m.title.clone()),
        comments: i.comments,
        url: i.html_url.clone(),
        created_at: parse_or_zero(i.created_at.as_deref()),
        updated_at: parse_or_zero(i.updated_at.as_deref()),
        linked_branch: crate::branch::linked_branch(i.number, local_branches),
    }
}

pub fn map_rest_comment(c: &RestComment) -> Comment {
    Comment {
        id: c.id.to_string(),
        author: c.user.as_ref().map(|u| u.login.clone()).unwrap_or_else(|| "ghost".into()),
        body: c.body.clone(),
        created_at: parse_or_zero(c.created_at.as_deref()),
    }
}
