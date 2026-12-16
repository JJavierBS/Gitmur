//! Read helpers the planners share. All go through the git CLI.

use std::path::{Path, PathBuf};

use gitmur_model::cli::Git;
use gitmur_model::model::{Oid, RefSnapshot};
use gitmur_model::{Error, Result};

use crate::exec;

pub(crate) fn short(oid: &str) -> &str {
    &oid[..oid.len().min(7)]
}

/// Rejects values that git would parse as options.
pub(crate) fn check_arg(what: &str, value: &str) -> Result<()> {
    if value.is_empty() {
        return Err(Error::Invalid(format!("{what} is empty")));
    }
    if value.starts_with('-') {
        return Err(Error::Invalid(format!(
            "{what} '{value}' cannot start with '-'"
        )));
    }
    Ok(())
}

pub(crate) fn check_path(path: &str) -> Result<()> {
    let p = Path::new(path);
    if path.is_empty()
        || p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(Error::Invalid(format!(
            "'{path}' is not a path inside the repository"
        )));
    }
    Ok(())
}

pub(crate) fn git_dir(git: &Git) -> Result<PathBuf> {
    let out = exec::run(git, &["rev-parse", "--absolute-git-dir"])
        .map_err(|_| Error::NotARepo(git.workdir().display().to_string()))?;
    Ok(PathBuf::from(out.trim()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Head {
    /// Full ref name when HEAD is symbolic, e.g. `refs/heads/main`.
    pub symbolic: Option<String>,
    pub oid: Option<Oid>,
}

impl Head {
    pub fn branch(&self) -> Option<&str> {
        self.symbolic
            .as_deref()
            .and_then(|s| s.strip_prefix("refs/heads/"))
    }

    pub fn unborn(&self) -> bool {
        self.oid.is_none()
    }

    /// Short label for titles: branch name, or `HEAD` when detached.
    pub fn label(&self) -> String {
        self.branch()
            .map(str::to_string)
            .unwrap_or_else(|| "HEAD".into())
    }

    /// The journal representation: the symbolic ref, or the detached oid.
    pub fn journal_value(&self) -> Option<String> {
        self.symbolic.clone().or_else(|| self.oid.clone())
    }
}

pub(crate) fn head(git: &Git) -> Result<Head> {
    let sym = exec::output(git, &["symbolic-ref", "-q", "HEAD"], &[], None)?;
    let symbolic = if sym.ok() {
        Some(sym.stdout_str().trim().to_string())
    } else {
        None
    };
    Ok(Head {
        symbolic,
        oid: ref_oid(git, "HEAD")?,
    })
}

/// Oid a ref or revision points at, without peeling; `None` when it does not exist.
pub(crate) fn ref_oid(git: &Git, name: &str) -> Result<Option<Oid>> {
    let out = exec::output(
        git,
        &["rev-parse", "-q", "--verify", "--end-of-options", name],
        &[],
        None,
    )?;
    Ok(if out.ok() {
        Some(out.stdout_str().trim().to_string())
    } else {
        None
    })
}

pub(crate) fn ref_exists(git: &Git, name: &str) -> Result<bool> {
    Ok(ref_oid(git, name)?.is_some())
}

pub(crate) fn resolve_commit(git: &Git, rev: &str) -> Result<Oid> {
    check_arg("revision", rev)?;
    let spec = format!("{rev}^{{commit}}");
    ref_oid(git, &spec)?.ok_or_else(|| Error::NotFound(format!("no commit named '{rev}'")))
}

pub(crate) fn is_ancestor(git: &Git, ancestor: &str, of: &str) -> Result<bool> {
    let out = exec::output(
        git,
        &["merge-base", "--is-ancestor", ancestor, of],
        &[],
        None,
    )?;
    match out.status {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err(exec::git_error(&["merge-base"], &out.stderr, "")),
    }
}

pub(crate) fn merge_base(git: &Git, a: &str, b: &str) -> Result<Option<Oid>> {
    let out = exec::output(git, &["merge-base", a, b], &[], None)?;
    Ok(if out.ok() {
        Some(out.stdout_str().trim().to_string())
    } else {
        None
    })
}

pub(crate) fn count(git: &Git, args: &[&str]) -> Result<u32> {
    let mut full = vec!["rev-list", "--count"];
    full.extend_from_slice(args);
    let out = exec::run(git, &full)?;
    Ok(out.trim().parse().unwrap_or(0))
}

#[derive(Debug, Clone)]
pub(crate) struct CommitInfo {
    pub oid: Oid,
    pub parents: Vec<Oid>,
    pub summary: String,
}

/// `git log` over `args`, oldest first when `reverse`.
pub(crate) fn commits(git: &Git, args: &[&str]) -> Result<Vec<CommitInfo>> {
    let mut full = vec!["log", "--format=%H%x1f%P%x1f%s%x1e"];
    full.extend_from_slice(args);
    let out = exec::run(git, &full)?;
    Ok(out
        .split('\x1e')
        .filter_map(|rec| {
            let rec = rec.trim_start_matches('\n');
            let mut parts = rec.splitn(3, '\x1f');
            let oid = parts.next()?.trim().to_string();
            if oid.is_empty() {
                return None;
            }
            let parents = parts
                .next()
                .unwrap_or("")
                .split_whitespace()
                .map(str::to_string)
                .collect();
            let summary = parts.next().unwrap_or("").trim_end().to_string();
            Some(CommitInfo {
                oid,
                parents,
                summary,
            })
        })
        .collect())
}

pub(crate) fn commit_info(git: &Git, oid: &str) -> Result<CommitInfo> {
    commits(git, &["-1", oid])?
        .into_iter()
        .next()
        .ok_or_else(|| Error::NotFound(format!("commit {oid}")))
}

/// Commits `git rebase` would replay from HEAD onto `onto`, oldest first:
/// no merges, no patches already upstream.
pub(crate) fn replay_list(git: &Git, onto: &str, tip: &str) -> Result<Vec<CommitInfo>> {
    let range = format!("{onto}...{tip}");
    commits(
        git,
        &[
            "--reverse",
            "--no-merges",
            "--right-only",
            "--cherry-pick",
            &range,
        ],
    )
}

/// `branch@{upstream}` as a full ref, if configured and present.
pub(crate) fn upstream(git: &Git, branch: &str) -> Result<Option<String>> {
    let out = exec::run(
        git,
        &[
            "for-each-ref",
            "--format=%(upstream)",
            &format!("refs/heads/{branch}"),
        ],
    )?;
    let up = out.trim();
    if up.is_empty() {
        return Ok(None);
    }
    Ok(if ref_exists(git, up)? {
        Some(up.to_string())
    } else {
        None
    })
}

pub(crate) fn short_ref(full: &str) -> &str {
    full.strip_prefix("refs/heads/")
        .or_else(|| full.strip_prefix("refs/remotes/"))
        .or_else(|| full.strip_prefix("refs/tags/"))
        .unwrap_or(full)
}

pub(crate) fn changed_paths(git: &Git, from: &str, to: &str) -> Result<Vec<String>> {
    let out = exec::run(
        git,
        &["diff", "--name-only", "-z", "--no-renames", from, to, "--"],
    )?;
    Ok(split_z(&out))
}

pub(crate) fn split_z(s: &str) -> Vec<String> {
    s.split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect()
}

pub(crate) fn remotes(git: &Git) -> Result<Vec<String>> {
    Ok(exec::run(git, &["remote"])?
        .lines()
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .collect())
}

pub(crate) fn remote_url(git: &Git, remote: &str) -> Result<Option<String>> {
    let out = exec::output(git, &["remote", "get-url", remote], &[], None)?;
    Ok(if out.ok() {
        Some(out.stdout_str().trim().to_string())
    } else {
        None
    })
}

pub(crate) fn valid_branch_name(git: &Git, name: &str) -> Result<bool> {
    if name.starts_with('-') || name == "HEAD" {
        return Ok(false);
    }
    Ok(exec::output(git, &["check-ref-format", "--branch", name], &[], None)?.ok())
}

pub(crate) fn valid_ref_name(git: &Git, full: &str) -> Result<bool> {
    Ok(exec::output(git, &["check-ref-format", full], &[], None)?.ok())
}

/// Current values of refs. `Exact` names are reported even when absent.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "name")]
pub(crate) enum RefPattern {
    Exact(String),
    Prefix(String),
}

pub(crate) fn snapshot(git: &Git, patterns: &[RefPattern]) -> Result<Vec<RefSnapshot>> {
    let mut out: Vec<RefSnapshot> = Vec::new();
    let prefixes: Vec<&str> = patterns
        .iter()
        .map(|p| match p {
            RefPattern::Exact(n) | RefPattern::Prefix(n) => n.as_str(),
        })
        .collect();
    if !prefixes.is_empty() {
        let mut args = vec!["for-each-ref", "--format=%(objectname) %(refname)"];
        args.extend(prefixes.iter().copied());
        for line in exec::run(git, &args)?.lines() {
            if let Some((oid, name)) = line.split_once(' ') {
                out.push(RefSnapshot {
                    name: name.to_string(),
                    oid: Some(oid.to_string()),
                });
            }
        }
    }
    for p in patterns {
        if let RefPattern::Exact(n) = p
            && !out.iter().any(|r| &r.name == n)
        {
            out.push(RefSnapshot {
                name: n.clone(),
                oid: None,
            });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out.dedup_by(|a, b| a.name == b.name);
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StatusEntry {
    pub x: char,
    pub y: char,
    pub path: String,
    pub orig: Option<String>,
}

impl StatusEntry {
    pub fn untracked(&self) -> bool {
        self.x == '?'
    }
    pub fn ignored(&self) -> bool {
        self.x == '!'
    }
    pub fn conflicted(&self) -> bool {
        matches!(
            (self.x, self.y),
            ('D', 'D') | ('A', 'U') | ('U', _) | (_, 'U') | ('A', 'A')
        )
    }
    pub fn staged(&self) -> bool {
        !self.untracked() && !self.conflicted() && self.x != ' '
    }
    pub fn unstaged(&self) -> bool {
        !self.untracked() && !self.conflicted() && self.y != ' '
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Status {
    pub entries: Vec<StatusEntry>,
}

impl Status {
    pub fn tracked_dirty(&self) -> Vec<&StatusEntry> {
        self.entries
            .iter()
            .filter(|e| !e.untracked() && !e.ignored())
            .collect()
    }
    pub fn untracked(&self) -> Vec<&StatusEntry> {
        self.entries.iter().filter(|e| e.untracked()).collect()
    }
    pub fn is_clean(&self) -> bool {
        self.tracked_dirty().is_empty()
    }
    /// Paths with local changes (both sides of a rename).
    pub fn dirty_paths(&self) -> Vec<&str> {
        let mut v = Vec::new();
        for e in self.tracked_dirty() {
            v.push(e.path.as_str());
            if let Some(o) = &e.orig {
                v.push(o.as_str());
            }
        }
        v
    }
}

pub(crate) fn status(git: &Git) -> Result<Status> {
    let out = exec::run(
        git,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
    )?;
    let mut entries = Vec::new();
    let mut parts = out.split('\0');
    while let Some(rec) = parts.next() {
        if rec.len() < 4 {
            continue;
        }
        let mut chars = rec.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');
        let path = rec[3..].to_string();
        let orig = if matches!(x, 'R' | 'C') {
            parts.next().map(str::to_string)
        } else {
            None
        };
        entries.push(StatusEntry { x, y, path, orig });
    }
    Ok(Status { entries })
}

/// Sequencer operation in progress in the working tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InProgress {
    Rebase,
    Merge,
    CherryPick,
    Revert,
}

impl InProgress {
    pub fn verb(self) -> &'static str {
        match self {
            InProgress::Rebase => "rebase",
            InProgress::Merge => "merge",
            InProgress::CherryPick => "cherry-pick",
            InProgress::Revert => "revert",
        }
    }
}

pub(crate) fn in_progress(git: &Git) -> Result<Option<InProgress>> {
    let dir = git_dir(git)?;
    Ok(
        if dir.join("rebase-merge").is_dir() || dir.join("rebase-apply").is_dir() {
            Some(InProgress::Rebase)
        } else if dir.join("MERGE_HEAD").is_file() {
            Some(InProgress::Merge)
        } else if dir.join("CHERRY_PICK_HEAD").is_file() {
            Some(InProgress::CherryPick)
        } else if dir.join("REVERT_HEAD").is_file() {
            Some(InProgress::Revert)
        } else {
            None
        },
    )
}

pub(crate) fn blocked_by_progress(git: &Git) -> Result<Option<String>> {
    Ok(in_progress(git)?
        .map(|p| format!("a {} is in progress; continue or abort it first", p.verb())))
}

/// Paths with conflicts still unresolved in the index.
pub(crate) fn unmerged_paths(git: &Git) -> Result<Vec<String>> {
    let out = exec::run(git, &["diff", "--name-only", "--diff-filter=U", "-z"])?;
    let mut v = split_z(&out);
    v.dedup();
    Ok(v)
}

pub(crate) fn list_preview(items: &[&str], max: usize) -> String {
    let mut s = items
        .iter()
        .take(max)
        .copied()
        .collect::<Vec<_>>()
        .join(", ");
    if items.len() > max {
        s.push_str(&format!(" and {} more", items.len() - max));
    }
    s
}

pub(crate) fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// Oids of the stash reflog, newest first (`stash@{0}` is index 0).
pub(crate) fn stash_oids(git: &Git) -> Result<Vec<Oid>> {
    if !ref_exists(git, "refs/stash")? {
        return Ok(Vec::new());
    }
    Ok(
        exec::run(git, &["log", "-g", "--format=%H", "refs/stash", "--"])?
            .lines()
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .collect(),
    )
}

pub(crate) fn stash_message(git: &Git, index: u32) -> Result<String> {
    let out = exec::run(
        git,
        &[
            "log",
            "-g",
            "--format=%gs",
            "-1",
            &format!("stash@{{{index}}}"),
            "--",
        ],
    )?;
    Ok(out.trim().to_string())
}

pub(crate) fn tree_of(git: &Git, rev: &str) -> Result<Oid> {
    Ok(exec::run(git, &["rev-parse", &format!("{rev}^{{tree}}")])?
        .trim()
        .to_string())
}

/// Local config entries whose key starts with `prefix` (e.g. `branch.main.`), in file order.
pub(crate) fn config_entries(git: &Git, prefix: &str) -> Result<Vec<(String, String)>> {
    let out = exec::output(git, &["config", "--local", "--list", "-z"], &[], None)?;
    if !out.ok() {
        return Ok(Vec::new());
    }
    Ok(out
        .stdout_str()
        .split('\0')
        .filter_map(|rec| {
            let (k, v) = rec.split_once('\n').unwrap_or((rec, ""));
            k.starts_with(prefix)
                .then(|| (k.to_string(), v.to_string()))
        })
        .collect())
}

/// Worktree (other than this one) that has `branch` checked out.
pub(crate) fn checked_out_elsewhere(git: &Git, branch: &str) -> Result<Option<String>> {
    let out = exec::output(git, &["worktree", "list", "--porcelain"], &[], None)?;
    if !out.ok() {
        return Ok(None);
    }
    let me = std::fs::canonicalize(git.workdir()).unwrap_or_else(|_| git.workdir().to_path_buf());
    let full = format!("refs/heads/{branch}");
    let text = out.stdout_str();
    for block in text.split("\n\n") {
        let mut path = None;
        let mut on = false;
        for line in block.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = Some(p.to_string());
            } else if line.strip_prefix("branch ") == Some(full.as_str()) {
                on = true;
            }
        }
        if let (true, Some(p)) = (on, path) {
            let canon = std::fs::canonicalize(&p).unwrap_or_else(|_| PathBuf::from(&p));
            if canon != me {
                return Ok(Some(p));
            }
        }
    }
    Ok(None)
}
