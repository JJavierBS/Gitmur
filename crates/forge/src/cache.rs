//! Seen-state: what a PR looked like when the user last opened it, and how to
//! describe the difference.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use gitmur_model::model::{CheckState, ChecksSummary, PullRequest, Timestamp};

/// The facets of a PR that matter to someone who already looked at it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    pub head_sha: Option<String>,
    pub checks: ChecksSummary,
    pub approvals: u32,
    pub changes_requested: u32,
    pub comments: u32,
    /// Kept for display and debugging; every activity bumps it, including the user's own, so it
    /// does not count as a material change by itself.
    pub updated_at: Timestamp,
}

impl Fingerprint {
    pub fn of(pr: &PullRequest, head_sha: Option<String>, comments: u32) -> Self {
        Self {
            head_sha,
            checks: pr.checks.clone(),
            approvals: pr.reviews.approvals,
            changes_requested: pr.reviews.changes_requested,
            comments,
            updated_at: pr.updated_at,
        }
    }
}

pub type SeenStates = HashMap<u64, (Option<Fingerprint>, Fingerprint)>;

/// `None` when nothing material changed; otherwise a short human note.
pub fn change_note(seen: &Fingerprint, now: &Fingerprint) -> Option<String> {
    let mut parts = Vec::new();

    if let (Some(a), Some(b)) = (&seen.head_sha, &now.head_sha)
        && a != b
    {
        parts.push("new commits pushed".to_string());
    }

    if seen.checks.state != now.checks.state || seen.checks.failed != now.checks.failed {
        parts.push(format!("checks went from {} to {}", checks_label(&seen.checks), checks_label(&now.checks)));
    }

    if now.comments > seen.comments {
        let n = now.comments - seen.comments;
        parts.push(format!("{n} new comment{}", plural(n)));
    }

    if now.changes_requested > seen.changes_requested {
        parts.push("changes requested".to_string());
    } else if now.changes_requested < seen.changes_requested {
        parts.push("requested changes cleared".to_string());
    }
    if now.approvals > seen.approvals {
        let n = now.approvals - seen.approvals;
        parts.push(format!("{n} new approval{}", plural(n)));
    } else if now.approvals < seen.approvals {
        parts.push("an approval was withdrawn".to_string());
    }

    (!parts.is_empty()).then(|| parts.join("; "))
}

fn plural(n: u32) -> &'static str {
    if n == 1 { "" } else { "s" }
}

fn checks_label(c: &ChecksSummary) -> String {
    match c.state {
        CheckState::Passed => "passing".into(),
        CheckState::Failed => format!("{} failing", c.failed.max(1)),
        CheckState::Pending => "running".into(),
        CheckState::Skipped => "skipped".into(),
        CheckState::None => "no checks".into(),
    }
}

/// Fills `changed_since_seen` / `change_note` from stored fingerprints. PRs the store has never
/// recorded stay unchanged.
pub fn apply_seen(prs: &mut [PullRequest], states: &SeenStates) {
    for pr in prs {
        let note = states
            .get(&pr.number)
            .and_then(|(seen, latest)| seen.as_ref().and_then(|s| change_note(s, latest)));
        pr.changed_since_seen = note.is_some();
        pr.change_note = note;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fp() -> Fingerprint {
        Fingerprint {
            head_sha: Some("aaa".into()),
            checks: ChecksSummary { state: CheckState::Passed, total: 3, passed: 3, failed: 0, pending: 0 },
            approvals: 1,
            changes_requested: 0,
            comments: 2,
            updated_at: 10,
        }
    }

    #[test]
    fn identical_is_unchanged_even_if_updated_at_moved() {
        let mut later = fp();
        later.updated_at = 99;
        assert_eq!(change_note(&fp(), &later), None);
    }

    #[test]
    fn checks_regression_is_described() {
        let mut now = fp();
        now.checks = ChecksSummary { state: CheckState::Failed, total: 3, passed: 2, failed: 1, pending: 0 };
        assert_eq!(change_note(&fp(), &now).as_deref(), Some("checks went from passing to 1 failing"));
    }

    #[test]
    fn comments_commits_and_reviews_combine() {
        let mut now = fp();
        now.comments = 4;
        now.head_sha = Some("bbb".into());
        now.changes_requested = 1;
        assert_eq!(
            change_note(&fp(), &now).as_deref(),
            Some("new commits pushed; 2 new comments; changes requested")
        );
        let mut one = fp();
        one.comments = 3;
        assert_eq!(change_note(&fp(), &one).as_deref(), Some("1 new comment"));
    }
}
