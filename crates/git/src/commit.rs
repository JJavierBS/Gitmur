use gitmur_model::cli::Git;
use gitmur_model::model::{ChangeStatus, CommitDetail, FileDiff, Signature};
use gitmur_model::{Error, Result};

use crate::changes::changes;
use crate::diff::{empty, finish};
use crate::graph::refset;
use crate::repo::Repo;
use crate::util::{gix_err, read_git};

pub fn detail(repo: &Repo, oid: &str) -> Result<CommitDetail> {
    let g = repo.local();
    let id = g.rev_parse_single(oid).map_err(|_| Error::NotFound(format!("commit {oid}")))?.detach();
    let commit = g.find_commit(id).map_err(|_| Error::NotFound(format!("commit {oid}")))?;
    let d = commit.decode().map_err(gix_err)?;
    let message = d.message();
    let (author, committer) = (d.author().map_err(gix_err)?, d.committer().map_err(gix_err)?);
    let sig = |s: gix::actor::SignatureRef<'_>| Signature { name: s.name.to_string(), email: s.email.to_string(), time: s.seconds() };
    let parents: Vec<String> = d.parents().map(|p| p.to_string()).collect();
    let signed = d.extra_headers().find("gpgsig").is_some();
    let full = id.to_string();
    let files = commit_changes(&repo.git(), &full, parents.first().map(String::as_str))?;
    let refs = refset::collect(&g)?.labels.remove(&id).unwrap_or_default();
    Ok(CommitDetail {
        oid: full,
        summary: message.summary().to_string(),
        body: message.body().map(|b| b.to_string().trim().to_string()).unwrap_or_default(),
        author: sig(author),
        committer: sig(committer),
        parents,
        files,
        refs,
        signed: Some(signed),
    })
}

fn commit_changes(git: &Git, oid: &str, parent: Option<&str>) -> Result<Vec<gitmur_model::model::FileChange>> {
    match parent {
        Some(p) => changes(git, &["diff-tree", "--no-commit-id"], &[p, oid]),
        None => changes(git, &["diff-tree", "--no-commit-id", "--root"], &[oid]),
    }
}

/// Diff of one file against the first parent (empty tree for a root commit).
pub fn file_diff(repo: &Repo, oid: &str, path: &str, context: u32) -> Result<FileDiff> {
    let git = repo.git();
    let full = read_git(&git, &["rev-parse", "--verify", &format!("{oid}^{{commit}}")])
        .map_err(|_| Error::NotFound(format!("commit {oid}")))?
        .trim()
        .to_string();
    let parent = read_git(&git, &["rev-parse", "--verify", "--quiet", &format!("{full}^1")]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    diff_one(&git, parent.as_deref(), &full, path, context)
}

pub(crate) fn diff_one(git: &Git, parent: Option<&str>, oid: &str, path: &str, context: u32) -> Result<FileDiff> {
    let files = commit_changes(git, oid, parent)?;
    let Some(change) = files.iter().find(|f| f.path == path) else {
        return Ok(empty(path, ChangeStatus::Modified));
    };
    let u = format!("-U{context}");
    let mut args = vec!["--no-optional-locks", "--literal-pathspecs", "diff-tree", "-p", "-M", "--no-color", "--no-ext-diff", "--no-commit-id", &u];
    match parent {
        Some(p) => args.push(p),
        None => args.push("--root"),
    }
    args.push(oid);
    args.push("--");
    args.push(path);
    if let Some(old) = &change.old_path {
        args.push(old);
    }
    let out = git.run(&args)?;
    let mut diff = finish(&out, path, None);
    diff.status = change.status;
    diff.old_path = change.old_path.clone();
    diff.binary |= change.binary;
    Ok(diff)
}

/// Message of HEAD, for pre-filling an amend. Empty on an unborn branch.
pub fn last_message(repo: &Repo) -> Result<String> {
    let out = repo.git().run_raw(&["log", "-1", "--format=%B"])?;
    Ok(if out.ok() { out.stdout.trim_end().to_string() } else { String::new() })
}
