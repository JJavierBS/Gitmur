//! Working-tree backups: a commit whose tree is the full working tree
//! (tracked and untracked, honouring ignores) and whose second parent holds the
//! index, like `git stash create` plus untracked files. Kept alive by
//! `refs/gitmur/backup/<journal id>`.

use std::path::PathBuf;

use gitmur_model::cli::Git;
use gitmur_model::model::Oid;
use gitmur_model::{Error, Result};

use crate::exec;
use crate::repo;

const IDENT: [(&str, &str); 4] = [
    ("GIT_AUTHOR_NAME", "gitmur"),
    ("GIT_AUTHOR_EMAIL", "gitmur@localhost"),
    ("GIT_COMMITTER_NAME", "gitmur"),
    ("GIT_COMMITTER_EMAIL", "gitmur@localhost"),
];

pub(crate) fn backup_ref(id: &str) -> String {
    format!("refs/gitmur/backup/{id}")
}

pub(crate) fn keep_ref_prefix(id: &str) -> String {
    format!("refs/gitmur/keep/{id}/")
}

fn commit_tree(git: &Git, tree: &str, parents: &[&str], message: &str) -> Result<Oid> {
    let mut args = vec![
        "-c",
        "commit.gpgsign=false",
        "commit-tree",
        tree,
        "-m",
        message,
    ];
    for p in parents {
        args.push("-p");
        args.push(p);
    }
    Ok(exec::run_env(git, &args, &IDENT)?.trim().to_string())
}

struct TempIndex(PathBuf);

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Snapshots index and working tree; returns the backup commit.
pub(crate) fn create(git: &Git, id: &str, label: &str) -> Result<Oid> {
    let head = repo::ref_oid(git, "HEAD")?;
    let head_parents: Vec<&str> = head.as_deref().into_iter().collect();

    // An index with unmerged entries cannot be written as a tree; the backup
    // then records only the working tree.
    let index_tree = exec::output(git, &["write-tree"], &[], None)?;
    let index_commit = if index_tree.ok() {
        let tree = index_tree.stdout_str().trim().to_string();
        Some(commit_tree(
            git,
            &tree,
            &head_parents,
            &format!("gitmur index backup: {label}"),
        )?)
    } else {
        None
    };

    let work_tree = create_tree_only(git, id)?;

    let mut parents: Vec<String> = head.into_iter().collect();
    if let Some(i) = index_commit {
        if parents.is_empty() {
            // Keeps the index at parent position 2 even without HEAD.
            let empty = empty_tree(git)?;
            parents.push(commit_tree(git, &empty, &[], "gitmur empty base")?);
        }
        parents.push(i);
    }
    let parent_refs: Vec<&str> = parents.iter().map(String::as_str).collect();
    let backup = commit_tree(
        git,
        &work_tree,
        &parent_refs,
        &format!("gitmur backup: {label}"),
    )?;
    exec::run(
        git,
        &["update-ref", "-m", "gitmur backup", &backup_ref(id), &backup],
    )?;
    Ok(backup)
}

/// Index tree recorded in a backup, if the index could be captured.
fn index_tree(git: &Git, backup: &str) -> Result<Option<Oid>> {
    let info = repo::commit_info(git, backup)?;
    match info.parents.get(1) {
        Some(p) => Ok(Some(repo::tree_of(git, p)?)),
        None => Ok(None),
    }
}

/// Makes working tree and index match the backup exactly (ignored files are
/// left alone). Files that were untracked at backup time come back untracked.
pub(crate) fn restore(git: &Git, backup: &str) -> Result<()> {
    if repo::ref_oid(git, &format!("{backup}^{{commit}}"))?.is_none() {
        return Err(Error::NotFound(format!(
            "backup {} no longer exists",
            repo::short(backup)
        )));
    }
    let work_tree = repo::tree_of(git, backup)?;
    exec::run(git, &["read-tree", "--reset", "-u", &work_tree])?;
    // Untracked files that did not exist at backup time were created by the
    // operation being undone; the undo's own backup still holds them.
    let extra = repo::split_z(&exec::run(
        git,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?);
    for path in extra {
        let full = git.workdir().join(&path);
        if full.is_file() || full.is_symlink() {
            std::fs::remove_file(&full)?;
        }
    }
    let index = match index_tree(git, backup)? {
        Some(t) => t,
        None => match repo::ref_oid(git, "HEAD")? {
            Some(_) => repo::tree_of(git, "HEAD")?,
            None => empty_tree(git)?,
        },
    };
    exec::run(git, &["read-tree", &index])?;
    let _ = exec::output(git, &["update-index", "-q", "--refresh"], &[], None)?;
    Ok(())
}

/// Number of paths whose content differs between the backup and the current working tree.
pub(crate) fn differing_paths(git: &Git, backup: &str) -> Result<Vec<String>> {
    let tmp_id = format!("cmp-{}", crate::ids::new_id());
    let current = create_tree_only(git, &tmp_id)?;
    let tree = repo::tree_of(git, backup)?;
    let out = exec::run(
        git,
        &[
            "diff-tree",
            "-r",
            "--name-only",
            "-z",
            "--no-renames",
            &tree,
            &current,
        ],
    )?;
    Ok(repo::split_z(&out))
}

/// Working-tree tree object without creating commits or refs.
pub(crate) fn create_tree_only(git: &Git, id: &str) -> Result<Oid> {
    let git_dir = repo::git_dir(git)?;
    let tmp = TempIndex(git_dir.join(format!("gitmur-tree-{id}.index")));
    let real_index = git_dir.join("index");
    if real_index.is_file() {
        std::fs::copy(&real_index, &tmp.0)?;
    }
    let tmp_path = tmp.0.to_string_lossy().into_owned();
    let env = [("GIT_INDEX_FILE", tmp_path.as_str())];
    exec::run_env(git, &["add", "-A", "--", "."], &env)?;
    Ok(exec::run_env(git, &["write-tree"], &env)?
        .trim()
        .to_string())
}

/// Index tree, or `None` while conflicts are unresolved.
pub(crate) fn index_tree_now(git: &Git) -> Result<Option<Oid>> {
    let out = exec::output(git, &["write-tree"], &[], None)?;
    Ok(if out.ok() {
        Some(out.stdout_str().trim().to_string())
    } else {
        None
    })
}

pub(crate) fn empty_tree(git: &Git) -> Result<Oid> {
    Ok(exec::run_input(
        git,
        &["hash-object", "-t", "tree", "-w", "--stdin"],
        &[],
        b"",
    )?
    .trim()
    .to_string())
}
