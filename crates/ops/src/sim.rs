//! Conflict prediction with `git merge-tree --write-tree`. Only objects are
//! written (trees, and commits chained with `commit-tree` during a replay);
//! the working tree, the index and refs are never touched.

use gitmur_model::cli::Git;
use gitmur_model::model::Oid;
use gitmur_model::{Error, Result};

use crate::exec;
use crate::repo::{self, CommitInfo};

#[derive(Debug, Clone)]
pub(crate) struct MergeSim {
    pub tree: Oid,
    pub conflicts: Vec<String>,
}

impl MergeSim {
    pub fn clean(&self) -> bool {
        self.conflicts.is_empty()
    }
}

/// `None` when this git cannot simulate (older than 2.38, or 2.40 for `merge_base`).
pub(crate) fn merge(
    git: &Git,
    ours: &str,
    theirs: &str,
    merge_base: Option<&str>,
) -> Result<Option<MergeSim>> {
    let base_arg = merge_base.map(|b| format!("--merge-base={b}"));
    let mut args = vec![
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        "--allow-unrelated-histories",
    ];
    if let Some(b) = &base_arg {
        args.push(b);
    }
    args.push(ours);
    args.push(theirs);
    let out = exec::output(git, &args, &[], None)?;
    match out.status {
        0 | 1 => {
            let text = out.stdout_str();
            let mut parts = text.split('\0').filter(|s| !s.is_empty());
            let tree = parts.next().unwrap_or("").trim().to_string();
            let mut conflicts: Vec<String> = parts.map(str::to_string).collect();
            conflicts.dedup();
            if out.status == 1 && conflicts.is_empty() {
                conflicts.push("(tree-level conflict)".into());
            }
            Ok(Some(MergeSim { tree, conflicts }))
        }
        129 => Ok(None),
        _ => Err(Error::Git(format!(
            "conflict prediction failed: {}",
            out.stderr.trim()
        ))),
    }
}

#[derive(Debug, Clone)]
pub(crate) enum Replay {
    Clean,
    Conflict {
        at: CommitInfo,
        files: Vec<String>,
        applied: usize,
    },
    Unavailable,
}

/// One step of a replay: apply `commit` (relative to its first parent) on `tip`.
pub(crate) struct Step<'a> {
    pub commit: &'a CommitInfo,
    /// Squash/fixup: the result replaces the tip instead of stacking on it.
    pub meld: bool,
}

/// Replays commits one by one onto `onto`, as rebase/cherry-pick would, and
/// reports the first commit that would stop with conflicts.
pub(crate) fn replay(git: &Git, onto: &str, steps: &[Step<'_>]) -> Result<Replay> {
    let mut tip = onto.to_string();
    for (i, step) in steps.iter().enumerate() {
        let c = step.commit;
        let base = match c.parents.first() {
            Some(p) => p.clone(),
            None => empty_tree_commit(git)?,
        };
        let Some(sim) = merge(git, &tip, &c.oid, Some(&base))? else {
            return Ok(Replay::Unavailable);
        };
        if !sim.clean() {
            return Ok(Replay::Conflict {
                at: c.clone(),
                files: sim.conflicts,
                applied: i,
            });
        }
        let parent = if step.meld {
            first_parent(git, &tip)?
        } else {
            Some(tip.clone())
        };
        tip = commit_tree(git, &sim.tree, parent.as_deref())?;
    }
    Ok(Replay::Clean)
}

/// Reverting `commit` on `tip`: a merge whose base is the commit and whose
/// "theirs" is its parent.
pub(crate) fn revert(git: &Git, tip: &str, commit: &CommitInfo) -> Result<Option<MergeSim>> {
    let parent = match commit.parents.first() {
        Some(p) => p.clone(),
        None => empty_tree_commit(git)?,
    };
    merge(git, tip, &parent, Some(&commit.oid))
}

fn first_parent(git: &Git, rev: &str) -> Result<Option<Oid>> {
    Ok(repo::commit_info(git, rev)?.parents.into_iter().next())
}

fn commit_tree(git: &Git, tree: &str, parent: Option<&str>) -> Result<Oid> {
    let mut args = vec!["commit-tree", tree, "-m", "gitmur replay simulation"];
    if let Some(p) = parent {
        args.push("-p");
        args.push(p);
    }
    let env = [
        ("GIT_AUTHOR_NAME", "gitmur"),
        ("GIT_AUTHOR_EMAIL", "gitmur@localhost"),
        ("GIT_COMMITTER_NAME", "gitmur"),
        ("GIT_COMMITTER_EMAIL", "gitmur@localhost"),
    ];
    let mut cmd_args = vec!["-c", "commit.gpgsign=false"];
    cmd_args.extend(args);
    Ok(exec::run_env(git, &cmd_args, &env)?.trim().to_string())
}

/// Root commits have no parent to diff against; an empty-tree commit stands in.
fn empty_tree_commit(git: &Git) -> Result<Oid> {
    let tree = exec::run_input(
        git,
        &["hash-object", "-t", "tree", "-w", "--stdin"],
        &[],
        b"",
    )?;
    commit_tree(git, tree.trim(), None)
}
