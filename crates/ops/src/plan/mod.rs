//! Planners: one per operation family. Each inspects the repository, writes
//! the read-back and returns the action to run once cleared.

mod branch;
mod integrate;
mod remote;
mod sequence;
mod tag;
pub(crate) mod undo;
mod worktree;

use gitmur_model::cli::Git;
use gitmur_model::model::{Operation, ReadbackItem, Tone};
use gitmur_model::{Error, Result};

use crate::fingerprint::Watch;
use crate::journal::{Action, Outcome, Spec};
use crate::repo::{self, Status};

pub(crate) struct Plan {
    pub title: String,
    pub readback: Vec<ReadbackItem>,
    pub undo: String,
    pub blocked: Option<String>,
    pub destructive: bool,
    pub needs_network: bool,
    pub watch: Watch,
    pub spec: Spec,
    pub action: Option<Action>,
}

impl Plan {
    pub fn new(title: impl Into<String>, spec: Spec) -> Self {
        Self {
            title: title.into(),
            readback: Vec::new(),
            undo: String::new(),
            blocked: None,
            destructive: false,
            needs_network: false,
            watch: Watch::default(),
            spec,
            action: None,
        }
    }

    pub fn item(&mut self, label: &str, value: impl Into<String>, tone: Tone) {
        self.readback.push(ReadbackItem {
            label: label.to_string(),
            value: value.into(),
            tone,
        });
    }

    /// Keeps the first reason: it is the one the user must fix first.
    pub fn block(&mut self, reason: impl Into<String>) {
        if self.blocked.is_none() {
            self.blocked = Some(reason.into());
        }
    }

    pub fn run(
        &mut self,
        action: impl FnOnce(&Git, &mut dyn FnMut(&str)) -> Result<Outcome> + Send + 'static,
    ) {
        self.action = Some(Box::new(action));
    }

    pub fn undo(&mut self, text: impl Into<String>) {
        self.undo = text.into();
    }

    /// Read-back line for uncommitted changes that an operation leaves in place.
    pub fn carried_changes(&mut self, status: &Status) {
        let n = status.tracked_dirty().len();
        let u = status.untracked().len();
        if n == 0 && u == 0 {
            self.item("Uncommitted changes", "none", Tone::Good);
        } else {
            let mut v = Vec::new();
            if n > 0 {
                v.push(repo::plural(n, "changed file", "changed files"));
            }
            if u > 0 {
                v.push(repo::plural(u, "untracked file", "untracked files"));
            }
            self.item(
                "Uncommitted changes",
                format!("{} stay as they are", v.join(" and ")),
                Tone::Neutral,
            );
        }
    }
}

pub(crate) fn plan(git: &Git, op: &Operation) -> Result<Plan> {
    let mut p = match op {
        Operation::Checkout { target } => branch::checkout(git, target)?,
        Operation::CreateBranch {
            name,
            from,
            checkout,
        } => branch::create(git, name, from, *checkout)?,
        Operation::DeleteBranch { name, force } => branch::delete(git, name, *force)?,
        Operation::RenameBranch { from, to } => branch::rename(git, from, to)?,
        Operation::DeleteRemoteBranch { remote, branch } => {
            remote::delete_branch(git, remote, branch)?
        }
        Operation::Merge { target, no_ff } => integrate::merge(git, target, *no_ff)?,
        Operation::Rebase { onto } => integrate::rebase(git, onto)?,
        Operation::InteractiveRebase { onto, todo } => integrate::interactive(git, onto, todo)?,
        Operation::CherryPick { oids } => integrate::cherry_pick(git, oids)?,
        Operation::Revert { oid } => integrate::revert(git, oid)?,
        Operation::Reset { target, mode } => worktree::reset(git, target, *mode)?,
        Operation::Fetch { remote, prune } => remote::fetch(git, remote.as_deref(), *prune)?,
        Operation::Pull { rebase } => remote::pull(git, *rebase)?,
        Operation::Push {
            remote,
            branch,
            force,
            set_upstream,
        } => remote::push(git, remote, branch, *force, *set_upstream)?,
        Operation::StashPush {
            message,
            include_untracked,
        } => worktree::stash_push(git, message.as_deref(), *include_untracked)?,
        Operation::StashApply { index, pop } => worktree::stash_apply(git, *index, *pop)?,
        Operation::StashDrop { index } => worktree::stash_drop(git, *index)?,
        Operation::Discard { paths } => worktree::discard(git, paths)?,
        Operation::DiscardLines { selection } => worktree::discard_lines(git, selection)?,
        Operation::CreateTag {
            name,
            target,
            message,
        } => tag::create(git, name, target, message.as_deref())?,
        Operation::DeleteTag { name } => tag::delete(git, name)?,
        Operation::AddRemote { name, url } => remote::add_remote(git, name, url)?,
        Operation::RemoveRemote { name } => remote::remove_remote(git, name)?,
        Operation::Continue => sequence::continue_(git)?,
        Operation::Abort => sequence::abort(git)?,
        Operation::Skip => sequence::skip(git)?,
        Operation::MergePullRequest { .. } => {
            return Err(Error::Invalid(
                "pull requests are merged through the forge, not gitmur-ops".into(),
            ));
        }
        Operation::Undo { journal_id } => undo::plan(git, journal_id)?,
    };
    if p.watch.refs.is_empty() {
        p.watch.refs = p.spec.refs.clone();
    }
    if p.blocked.is_some() {
        p.action = None;
    }
    if p.action.is_none() && p.blocked.is_none() {
        p.block("nothing to do");
    }
    Ok(p)
}

/// Paths with local changes that switching from `from` to `to` would overwrite.
pub(crate) fn overwritten_by_switch(
    git: &Git,
    status: &Status,
    from: Option<&str>,
    to: &str,
) -> Result<Vec<String>> {
    let base = match from {
        Some(f) => f.to_string(),
        None => crate::backup::empty_tree(git)?,
    };
    let changed = repo::changed_paths(git, &base, to)?;
    let dirty = status.dirty_paths();
    let untracked: Vec<&str> = status.untracked().iter().map(|e| e.path.as_str()).collect();
    Ok(changed
        .into_iter()
        .filter(|p| dirty.contains(&p.as_str()) || untracked.contains(&p.as_str()))
        .collect())
}

pub(crate) fn commit_line(c: &repo::CommitInfo) -> String {
    format!("{} {}", repo::short(&c.oid), c.summary)
}

pub(crate) fn commit_list(cs: &[repo::CommitInfo], max: usize) -> String {
    let lines: Vec<String> = cs.iter().take(max).map(commit_line).collect();
    let mut s = lines.join("; ");
    if cs.len() > max {
        s.push_str(&format!("; and {} more", cs.len() - max));
    }
    s
}
