//! Planning and executing `Operation::MergePullRequest`, which gitmur-ops leaves to the app layer
//! because it goes through the forge API rather than the git CLI.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use gitmur_forge::Forges;
use gitmur_model::model::*;
use gitmur_model::{Error, Result};

use crate::forge_ctx;

pub const ID_PREFIX: &str = "pr-";
const TTL: Duration = Duration::from_secs(10 * 60);

struct Pending {
    clearance: Clearance,
    repo_path: String,
    target: ForgeRepo,
    number: u64,
    method: MergeMethod,
    delete_branch: bool,
    created: Instant,
}

#[derive(Default)]
pub struct PendingMerges {
    pending: Mutex<HashMap<String, Pending>>,
    counter: std::sync::atomic::AtomicU64,
}

pub struct Ready {
    pub target: ForgeRepo,
    pub number: u64,
    pub method: MergeMethod,
    pub delete_branch: bool,
}

pub fn is_merge_id(id: &str) -> bool {
    id.starts_with(ID_PREFIX)
}

fn method_name(m: MergeMethod) -> &'static str {
    match m {
        MergeMethod::Merge => "merge commit",
        MergeMethod::Squash => "squash",
        MergeMethod::Rebase => "rebase",
    }
}

fn item(label: &str, value: impl Into<String>, tone: Tone) -> ReadbackItem {
    ReadbackItem { label: label.into(), value: value.into(), tone }
}

fn plural(n: u32, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// Pure read-back from a fetched PR; `blocked` carries the first reason the merge cannot go ahead.
pub fn assess(detail: &PrDetail, method: MergeMethod, delete_branch: bool) -> (Vec<ReadbackItem>, Option<String>) {
    let pr = &detail.pr;
    let mut blocked: Option<String> = None;
    let mut block = |why: String| {
        blocked.get_or_insert(why);
    };
    let mut rb = vec![
        item("Pull request", format!("#{} {}", pr.number, pr.title), Tone::Neutral),
        item("Into", format!("{} from {}", pr.target_branch, pr.source_branch), Tone::Neutral),
    ];

    match pr.state {
        PrState::Merged => block(format!("#{} is already merged", pr.number)),
        PrState::Closed => block(format!("#{} is closed", pr.number)),
        PrState::Draft => block(format!("#{} is still a draft", pr.number)),
        PrState::Open => {}
    }

    if detail.merge_methods.is_empty() || detail.merge_methods.contains(&method) {
        rb.push(item("Method", method_name(method), Tone::Neutral));
    } else {
        rb.push(item("Method", format!("{} is not allowed here", method_name(method)), Tone::Danger));
        block(format!("the {} method is not allowed on this repository", method_name(method)));
    }

    let c = &pr.checks;
    match c.state {
        CheckState::Failed => {
            rb.push(item("Checks", format!("{} of {} failing", c.failed, c.total), Tone::Danger));
            block(format!("checks on #{} are failing", pr.number));
        }
        CheckState::Pending => rb.push(item("Checks", format!("{} still running", c.pending), Tone::Warn)),
        CheckState::Passed => rb.push(item("Checks", format!("{} of {} passed", c.passed, c.total), Tone::Good)),
        CheckState::Skipped | CheckState::None => rb.push(item("Checks", "none reported", Tone::Neutral)),
    }

    let r = &pr.reviews;
    if r.changes_requested > 0 {
        rb.push(item("Reviews", plural(r.changes_requested, "reviewer requests changes", "reviewers request changes"), Tone::Danger));
        block(format!("changes were requested on #{}", pr.number));
    } else if r.approvals > 0 {
        rb.push(item("Reviews", plural(r.approvals, "approval", "approvals"), Tone::Good));
    } else {
        rb.push(item("Reviews", "no approvals yet", Tone::Warn));
    }

    match detail.mergeable {
        Some(false) => {
            rb.push(item("Mergeable", "conflicts with the target branch", Tone::Danger));
            block(format!("#{} has conflicts with {}", pr.number, pr.target_branch));
        }
        Some(true) => rb.push(item("Mergeable", "yes", Tone::Good)),
        None => rb.push(item("Mergeable", "the forge has not decided yet", Tone::Warn)),
    }

    rb.push(if delete_branch {
        item("Branch", format!("{} is deleted on the forge", pr.source_branch), Tone::Warn)
    } else {
        item("Branch", format!("{} is kept", pr.source_branch), Tone::Neutral)
    });
    (rb, blocked)
}

impl PendingMerges {
    pub async fn plan(&self, forges: &Forges, repo_path: &str, target: ForgeRepo, op: Operation) -> Result<Clearance> {
        let Operation::MergePullRequest { forge: _, number, method, delete_branch } = op.clone() else {
            return Err(Error::Invalid("not a pull request merge".into()));
        };
        let detail = forges.pr_detail(&target, number).await?;
        let (readback, blocked) = assess(&detail, method, delete_branch);
        let id = format!("{ID_PREFIX}{}", self.counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1);
        let clearance = Clearance {
            id: id.clone(),
            operation: op,
            title: format!(
                "MERGE PR #{number} INTO {} ({})",
                detail.pr.target_branch,
                method_name(method).to_uppercase()
            ),
            readback,
            undo: format!(
                "the merge happens on {}; undo it there by reverting the merge, Gitmur cannot move the remote back",
                forge_ctx::kind_name(target.kind)
            ),
            blocked,
            destructive: delete_branch,
            needs_network: true,
        };
        let mut pending = self.pending.lock().unwrap_or_else(|p| p.into_inner());
        pending.retain(|_, p| p.created.elapsed() < TTL);
        pending.insert(
            id,
            Pending {
                clearance: clearance.clone(),
                repo_path: repo_path.to_string(),
                target,
                number,
                method,
                delete_branch,
                created: Instant::now(),
            },
        );
        Ok(clearance)
    }

    pub fn take(&self, id: &str, repo_path: &str) -> Result<Ready> {
        let mut pending = self.pending.lock().unwrap_or_else(|p| p.into_inner());
        pending.retain(|_, p| p.created.elapsed() < TTL);
        let p = pending.get(id).ok_or(Error::StaleClearance)?;
        if p.repo_path != repo_path {
            return Err(Error::Invalid("this clearance belongs to another repository".into()));
        }
        if let Some(why) = &p.clearance.blocked {
            return Err(Error::Blocked(why.clone()));
        }
        let p = pending.remove(id).ok_or(Error::StaleClearance)?;
        Ok(Ready { target: p.target, number: p.number, method: p.method, delete_branch: p.delete_branch })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detail() -> PrDetail {
        PrDetail {
            pr: PullRequest {
                forge: ForgeKind::Github,
                number: 228,
                title: "Fix it".into(),
                state: PrState::Open,
                column: PrColumn::Approved,
                author: "a".into(),
                source_branch: "fix/x".into(),
                target_branch: "main".into(),
                url: String::new(),
                created_at: 0,
                updated_at: 0,
                checks: ChecksSummary { state: CheckState::Passed, total: 3, passed: 3, failed: 0, pending: 0 },
                reviews: ReviewSummary { approvals: 1, changes_requested: 0, requested_from_me: false },
                mine: false,
                changed_since_seen: false,
                change_note: None,
            },
            body: String::new(),
            commits: 1,
            head_oid: None,
            files: vec![],
            checks: vec![],
            reviewers: vec![],
            threads: vec![],
            mergeable: Some(true),
            merge_methods: vec![MergeMethod::Merge, MergeMethod::Squash],
        }
    }

    #[test]
    fn clean_pr_is_not_blocked() {
        let (rb, blocked) = assess(&detail(), MergeMethod::Squash, true);
        assert!(blocked.is_none());
        assert!(rb.iter().any(|i| i.label == "Branch" && i.tone == Tone::Warn));
    }

    #[test]
    fn blocks_on_failing_checks_changes_and_conflicts() {
        let mut d = detail();
        d.pr.checks = ChecksSummary { state: CheckState::Failed, total: 3, passed: 2, failed: 1, pending: 0 };
        assert!(assess(&d, MergeMethod::Merge, false).1.unwrap().contains("failing"));
        let mut d = detail();
        d.pr.reviews.changes_requested = 1;
        assert!(assess(&d, MergeMethod::Merge, false).1.unwrap().contains("changes"));
        let mut d = detail();
        d.mergeable = Some(false);
        assert!(assess(&d, MergeMethod::Merge, false).1.unwrap().contains("conflicts"));
        assert!(assess(&detail(), MergeMethod::Rebase, false).1.unwrap().contains("not allowed"));
    }

    #[test]
    fn pending_checks_warn_only() {
        let mut d = detail();
        d.pr.checks = ChecksSummary { state: CheckState::Pending, total: 3, passed: 1, failed: 0, pending: 2 };
        assert!(assess(&d, MergeMethod::Merge, false).1.is_none());
    }
}
