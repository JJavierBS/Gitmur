//! Forge-neutral derivations shared by the GitHub and Bitbucket mappers.

use gitmur_model::model::{CheckState, ChecksSummary, PrColumn, PrState};

pub fn checks_summary(states: &[CheckState]) -> ChecksSummary {
    let count = |s: CheckState| states.iter().filter(|x| **x == s).count() as u32;
    let passed = count(CheckState::Passed);
    let failed = count(CheckState::Failed);
    let pending = count(CheckState::Pending);
    let skipped = count(CheckState::Skipped);
    let total = states.len() as u32;
    let state = if total == 0 {
        CheckState::None
    } else if failed > 0 {
        CheckState::Failed
    } else if pending > 0 {
        CheckState::Pending
    } else if passed > 0 {
        CheckState::Passed
    } else if skipped > 0 {
        CheckState::Skipped
    } else {
        CheckState::None
    };
    ChecksSummary { state, total, passed, failed, pending }
}

pub fn column(state: PrState, approvals: u32, changes_requested: u32) -> PrColumn {
    match state {
        PrState::Draft => PrColumn::Draft,
        PrState::Merged | PrState::Closed => PrColumn::Closed,
        PrState::Open if changes_requested > 0 => PrColumn::ChangesRequested,
        PrState::Open if approvals > 0 => PrColumn::Approved,
        PrState::Open => PrColumn::AwaitingReview,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_prefers_failure_then_pending() {
        use CheckState::*;
        assert_eq!(checks_summary(&[Passed, Failed, Pending]).state, Failed);
        assert_eq!(checks_summary(&[Passed, Pending]).state, Pending);
        assert_eq!(checks_summary(&[Passed, Skipped]).state, Passed);
        assert_eq!(checks_summary(&[Skipped]).state, Skipped);
        let s = checks_summary(&[]);
        assert_eq!((s.state, s.total), (None, 0));
    }

    #[test]
    fn column_rules() {
        assert_eq!(column(PrState::Draft, 2, 0), PrColumn::Draft);
        assert_eq!(column(PrState::Open, 2, 1), PrColumn::ChangesRequested);
        assert_eq!(column(PrState::Open, 1, 0), PrColumn::Approved);
        assert_eq!(column(PrState::Open, 0, 0), PrColumn::AwaitingReview);
        assert_eq!(column(PrState::Merged, 1, 0), PrColumn::Closed);
    }
}
