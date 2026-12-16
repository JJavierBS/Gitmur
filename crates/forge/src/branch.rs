use gitmur_model::model::Issue;

/// `fix/` for bug-like labels, `feat/` otherwise: `fix/244-graph-jumps-on-resize`.
pub fn suggest_branch_name(issue: &Issue) -> String {
    let is_fix = issue.labels.iter().any(|l| {
        let n = l.name.to_ascii_lowercase();
        n.contains("bug") || n.contains("fix")
    });
    let prefix = if is_fix { "fix/" } else { "feat/" };
    let slug = slugify(&issue.title, 40);
    if slug.is_empty() {
        format!("{prefix}{}", issue.number)
    } else {
        format!("{prefix}{}-{slug}", issue.number)
    }
}

/// Lowercase ASCII words joined by hyphens, cut at `max` characters without a trailing hyphen.
pub fn slugify(title: &str, max: usize) -> String {
    let mut out = String::new();
    let mut pending_hyphen = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_hyphen && !out.is_empty() {
                out.push('-');
            }
            pending_hyphen = false;
            out.push(ch.to_ascii_lowercase());
        } else {
            pending_hyphen = true;
        }
    }
    out.truncate(max);
    out.trim_end_matches('-').to_string()
}

/// First local branch whose name contains the issue number as a standalone digit run.
pub fn linked_branch(number: u64, local_branches: &[String]) -> Option<String> {
    let needle = number.to_string();
    local_branches.iter().find(|name| has_number_token(name, &needle)).cloned()
}

fn has_number_token(name: &str, needle: &str) -> bool {
    name.split(|c: char| !c.is_ascii_digit()).any(|run| run == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gitmur_model::model::{ForgeKind, IssueState, Label};

    fn issue(title: &str, labels: &[&str]) -> Issue {
        Issue {
            forge: ForgeKind::Github,
            number: 244,
            title: title.into(),
            state: IssueState::Open,
            labels: labels.iter().map(|n| Label { name: n.to_string(), color: None }).collect(),
            assignees: vec![],
            author: "a".into(),
            milestone: None,
            comments: 0,
            url: String::new(),
            created_at: 0,
            updated_at: 0,
            linked_branch: None,
        }
    }

    #[test]
    fn bug_label_gives_fix_prefix() {
        let i = issue("Graph jumps on resize", &["Bug"]);
        assert_eq!(suggest_branch_name(&i), "fix/244-graph-jumps-on-resize");
    }

    #[test]
    fn default_prefix_is_feat_and_slug_is_trimmed() {
        let i = issue("Add   dark mode -- with a very long explanation that never ends", &["ui"]);
        let name = suggest_branch_name(&i);
        assert!(name.starts_with("feat/244-add-dark-mode-with-a-very-long"));
        assert!(!name.ends_with('-'));
        assert!(name.len() <= "feat/244-".len() + 40);
    }

    #[test]
    fn non_ascii_only_title_falls_back_to_number() {
        assert_eq!(suggest_branch_name(&issue("日本語", &[])), "feat/244");
    }

    #[test]
    fn linked_branch_matches_whole_number_only() {
        let branches = vec!["fix/2441-other".to_string(), "main".into(), "fix/244-graph-jumps".into()];
        assert_eq!(linked_branch(244, &branches).as_deref(), Some("fix/244-graph-jumps"));
        assert_eq!(linked_branch(24, &branches), None);
    }
}
