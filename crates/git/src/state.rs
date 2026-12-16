use std::path::Path;

use gitmur_model::model::{RepoState};
use gitmur_model::{Result};

use crate::repo::Repo;
use crate::util::{read_git, short};

impl Repo {
    pub fn state(&self) -> Result<RepoState> {
        let dir = self.git_dir();
        for sub in ["rebase-merge", "rebase-apply"] {
            let d = dir.join(sub);
            if d.is_dir() {
                return Ok(self.rebase_state(&d, sub == "rebase-merge"));
            }
        }
        if let Some(oid) = read(dir, "MERGE_HEAD") {
            let head = read(dir, "MERGE_MSG")
                .and_then(|m| merge_name(&m))
                .or_else(|| Some(short(&oid)));
            return Ok(RepoState::Merging { head });
        }
        if let Some(oid) = read(dir, "CHERRY_PICK_HEAD") {
            return Ok(RepoState::CherryPicking { oid: Some(oid) });
        }
        if let Some(oid) = read(dir, "REVERT_HEAD") {
            return Ok(RepoState::Reverting { oid: Some(oid) });
        }
        if dir.join("BISECT_LOG").is_file() {
            return Ok(RepoState::Bisecting);
        }
        Ok(RepoState::Clean)
    }

    fn rebase_state(&self, d: &Path, merge_backend: bool) -> RepoState {
        let (step, total) = if merge_backend {
            (num(d, "msgnum"), num(d, "end"))
        } else {
            (num(d, "next"), num(d, "last"))
        };
        let onto = read(d, "onto").map(|oid| self.name_commit(&oid));
        let branch = read(d, "head-name").map(|n| n.strip_prefix("refs/heads/").unwrap_or(&n).to_string()).filter(|n| n != "detached HEAD");
        let stopped_at = read(d, "stopped-sha")
            .or_else(|| read(self.git_dir(), "REBASE_HEAD"))
            .map(|s| self.resolve(&s));
        RepoState::Rebasing { step, total, onto, branch, stopped_at }
    }

    fn resolve(&self, rev: &str) -> String {
        read_git(&self.git(), &["rev-parse", "--verify", "--quiet", rev]).map(|s| s.trim().to_string()).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| rev.to_string())
    }

    /// A branch name pointing exactly at the commit, else its short id.
    fn name_commit(&self, oid: &str) -> String {
        let out = read_git(&self.git(), &["for-each-ref", "--points-at", oid, "--format=%(refname:short)", "refs/heads", "refs/remotes"]).unwrap_or_default();
        out.lines().next().map(str::to_string).unwrap_or_else(|| short(oid))
    }
}

fn read(dir: &Path, name: &str) -> Option<String> {
    let s = std::fs::read_to_string(dir.join(name)).ok()?;
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

fn num(dir: &Path, name: &str) -> u32 {
    read(dir, name).and_then(|s| s.parse().ok()).unwrap_or(0)
}

/// "Merge branch 'x' into y" -> "x".
fn merge_name(msg: &str) -> Option<String> {
    let first = msg.lines().next()?;
    let start = first.find('\'')? + 1;
    let end = start + first[start..].find('\'')?;
    Some(first[start..end].to_string())
}
