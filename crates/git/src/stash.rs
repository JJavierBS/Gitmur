use gitmur_model::model::{ChangeStatus, FileChange, FileDiff, StashEntry};
use gitmur_model::{Error, Result};

use crate::changes::changes;
use crate::commit::diff_one;
use crate::repo::Repo;
use crate::util::read_git;

pub fn list(repo: &Repo) -> Result<Vec<StashEntry>> {
    let git = repo.git();
    let out = read_git(&git, &["stash", "list", "--format=%H%x1f%gs%x1f%ct"])?;
    let mut entries = Vec::new();
    for (index, line) in out.lines().enumerate() {
        let mut f = line.split('\u{1f}');
        let (Some(oid), Some(subject), Some(time)) = (f.next(), f.next(), f.next()) else { continue };
        let (branch, message) = split_subject(subject);
        let files = stash_files(repo, oid)?;
        entries.push(StashEntry { index: index as u32, oid: oid.to_string(), message, branch, time: time.parse().unwrap_or(0), files });
    }
    Ok(entries)
}

pub fn file_diff(repo: &Repo, index: u32, path: &str, context: u32) -> Result<FileDiff> {
    let git = repo.git();
    let oid = read_git(&git, &["rev-parse", "--verify", &format!("stash@{{{index}}}")])
        .map_err(|_| Error::NotFound(format!("stash@{{{index}}}")))?
        .trim()
        .to_string();
    let base = format!("{oid}^1");
    let tracked = diff_one(&git, Some(&base), &oid, path, context)?;
    if !tracked.hunks.is_empty() || tracked.binary {
        return Ok(tracked);
    }
    if let Some(third) = untracked_commit(repo, &oid) {
        let mut d = diff_one(&git, None, &third, path, context)?;
        if !d.hunks.is_empty() || d.binary {
            d.status = ChangeStatus::Untracked;
            return Ok(d);
        }
    }
    Ok(tracked)
}

fn stash_files(repo: &Repo, oid: &str) -> Result<Vec<FileChange>> {
    let git = repo.git();
    let base = format!("{oid}^1");
    let mut files = changes(&git, &["diff-tree", "--no-commit-id"], &[&base, oid])?;
    if let Some(third) = untracked_commit(repo, oid) {
        for mut f in changes(&git, &["diff-tree", "--no-commit-id", "--root"], &[&third])? {
            f.status = ChangeStatus::Untracked;
            files.push(f);
        }
    }
    Ok(files)
}

/// `git stash -u` stores untracked files in a third parent.
fn untracked_commit(repo: &Repo, oid: &str) -> Option<String> {
    let out = read_git(&repo.git(), &["rev-parse", "--verify", "--quiet", &format!("{oid}^3")]).ok()?;
    let s = out.trim();
    (!s.is_empty()).then(|| s.to_string())
}

fn split_subject(subject: &str) -> (Option<String>, String) {
    let rest = subject.strip_prefix("WIP on ").or_else(|| subject.strip_prefix("On "));
    match rest.and_then(|r| r.split_once(": ")) {
        Some((branch, message)) => (Some(branch.to_string()), message.to_string()),
        None => (None, subject.to_string()),
    }
}
