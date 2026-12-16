use gitmur_model::cli::Git;
use gitmur_model::model::{DiffSource, LineSelection, ResetMode, Tone};
use gitmur_model::{Error, Result};

use super::{Plan, commit_line, commit_list};
use crate::exec;
use crate::journal::{Outcome, Spec, StashRestore};
use crate::repo::{self, RefPattern, short};
use crate::{lines, sim, staging};

pub(super) fn reset(git: &Git, target: &str, mode: ResetMode) -> Result<Plan> {
    repo::check_arg("reset target", target)?;
    let head = repo::head(git)?;
    let oid = repo::resolve_commit(git, target)?;
    let mode_word = match mode {
        ResetMode::Soft => "SOFT",
        ResetMode::Mixed => "MIXED",
        ResetMode::Hard => "HARD",
    };
    let shown = if target.len() >= 40 {
        short(target)
    } else {
        target
    };
    let mut spec = Spec::new("reset").refs(
        head.symbolic
            .iter()
            .map(|s| RefPattern::Exact(s.clone()))
            .collect(),
    );
    if mode != ResetMode::Soft {
        spec = spec.backup();
    }
    let mut p = Plan::new(
        format!("RESET {} TO {shown} ({mode_word})", head.label()),
        spec,
    );
    p.watch.worktree = true;
    if let Some(reason) = repo::blocked_by_progress(git)? {
        p.block(reason);
    }
    let Some(tip) = head.oid.clone() else {
        p.block("the current branch has no commits yet");
        return Ok(p);
    };
    let info = repo::commit_info(git, &oid)?;
    p.item(
        "Moves",
        format!(
            "{} from {} to {}",
            head.label(),
            short(&tip),
            commit_line(&info)
        ),
        Tone::Neutral,
    );

    let leaving = repo::commits(git, &[&format!("{oid}..{tip}")])?;
    let gaining = repo::commits(git, &[&format!("{tip}..{oid}")])?;
    if !leaving.is_empty() {
        p.item(
            "Commits leaving the branch",
            format!("{}: {}", leaving.len(), commit_list(&leaving, 3)),
            Tone::Warn,
        );
        let mut args = vec![tip.as_str(), "--not", oid.as_str()];
        let exclude = head.branch().map(|b| format!("--exclude={b}"));
        if let Some(e) = &exclude {
            args.push(e);
        }
        args.extend(["--branches", "--remotes", "--tags"]);
        let orphaned = repo::commits(git, &args)?;
        if !orphaned.is_empty() {
            p.item(
                "Commits lost",
                format!(
                    "{} would be on no branch (undo can bring them back)",
                    repo::plural(orphaned.len(), "commit", "commits")
                ),
                Tone::Danger,
            );
            p.destructive = true;
        }
    }
    if !gaining.is_empty() {
        p.item(
            "Commits gained",
            format!("{}: {}", gaining.len(), commit_list(&gaining, 3)),
            Tone::Neutral,
        );
    }

    let status = repo::status(git)?;
    let dirty = status.tracked_dirty();
    match mode {
        ResetMode::Soft => {
            p.item(
                "Index and files",
                "unchanged; the difference shows up as staged changes",
                Tone::Neutral,
            );
            if oid == tip {
                p.block("HEAD is already there; a soft reset would change nothing");
            }
        }
        ResetMode::Mixed => {
            p.item(
                "Index",
                "reset to the target; staged changes become unstaged",
                Tone::Neutral,
            );
            p.item("Files", "unchanged", Tone::Good);
            if oid == tip && !dirty.iter().any(|e| e.staged()) {
                p.block("nothing is staged and HEAD is already there");
            }
        }
        ResetMode::Hard => {
            if dirty.is_empty() {
                p.item("Uncommitted changes", "none", Tone::Good);
                if oid == tip {
                    p.block("nothing to reset: HEAD is already there and the tree is clean");
                }
            } else {
                let names: Vec<&str> = dirty.iter().map(|e| e.path.as_str()).collect();
                p.item(
                    "Uncommitted changes lost",
                    format!(
                        "{} ({}); backed up for undo",
                        repo::plural(names.len(), "file", "files"),
                        repo::list_preview(&names, 4)
                    ),
                    Tone::Danger,
                );
                p.destructive = true;
            }
            let u = status.untracked().len();
            if u > 0 {
                p.item("Untracked files", format!("{u} kept"), Tone::Neutral);
            }
        }
    }
    p.undo(match mode {
        ResetMode::Soft => format!("undo moves {} back to {}", head.label(), short(&tip)),
        _ => format!(
            "undo moves {} back to {} and restores your files and index from the backup",
            head.label(),
            short(&tip)
        ),
    });
    p.run(move |git, _| {
        let flag = match mode {
            ResetMode::Soft => "--soft",
            ResetMode::Mixed => "--mixed",
            ResetMode::Hard => "--hard",
        };
        exec::run(git, &["reset", "-q", flag, &oid])?;
        Ok(Outcome::done(format!("reset to {}", short(&oid))))
    });
    Ok(p)
}

pub(super) fn stash_push(
    git: &Git,
    message: Option<&str>,
    include_untracked: bool,
) -> Result<Plan> {
    let mut spec = Spec::new("stashPush").backup();
    spec.restore.drops_created_stash = true;
    let title = match message {
        Some(m) => format!("STASH CHANGES AS \"{m}\""),
        None => "STASH CHANGES".to_string(),
    };
    let mut p = Plan::new(title, spec);
    p.watch.worktree = true;
    p.watch.stash = true;
    let head = repo::head(git)?;
    if head.unborn() {
        p.block("stash needs at least one commit");
    }
    if !repo::unmerged_paths(git)?.is_empty() {
        p.block("resolve the conflicts first; stash cannot save unmerged files");
    }
    let status = repo::status(git)?;
    let staged = status.entries.iter().filter(|e| e.staged()).count();
    let unstaged = status.entries.iter().filter(|e| e.unstaged()).count();
    let untracked = status.untracked().len();
    let files = status.tracked_dirty().len() + if include_untracked { untracked } else { 0 };
    if files == 0 {
        p.block(if untracked > 0 {
            "only untracked files changed; include untracked files to stash them"
        } else {
            "nothing to stash"
        });
    }
    p.item("Files stashed", files.to_string(), Tone::Neutral);
    p.item(
        "Breakdown",
        format!(
            "{staged} staged, {unstaged} unstaged, {} untracked",
            if include_untracked { untracked } else { 0 }
        ),
        Tone::Neutral,
    );
    if untracked > 0 && !include_untracked {
        p.item(
            "Left in place",
            repo::plural(untracked, "untracked file", "untracked files"),
            Tone::Neutral,
        );
    }
    p.item(
        "Working tree after",
        format!("clean, matching {}", head.label()),
        Tone::Neutral,
    );
    p.undo("undo puts the changes back and removes the new stash entry");
    let message = message.map(str::to_string);
    p.run(move |git, _| {
        let mut args = vec!["stash", "push", "-q"];
        if include_untracked {
            args.push("--include-untracked");
        }
        if let Some(m) = &message {
            args.push("-m");
            args.push(m);
        }
        exec::run(git, &args)?;
        Ok(Outcome::done("changes stashed as stash@{0}"))
    });
    Ok(p)
}

fn stash_oid(git: &Git, p: &mut Plan, index: u32) -> Result<Option<String>> {
    let oids = repo::stash_oids(git)?;
    let oid = oids.get(index as usize).cloned();
    if oid.is_none() {
        p.block(format!("there is no stash@{{{index}}}"));
    }
    Ok(oid)
}

fn stash_files(git: &Git, oid: &str) -> Result<Vec<String>> {
    let mut files = repo::changed_paths(git, &format!("{oid}^1"), oid)?;
    if repo::ref_oid(git, &format!("{oid}^3"))?.is_some() {
        let out = exec::run(
            git,
            &["ls-tree", "-r", "-z", "--name-only", &format!("{oid}^3")],
        )?;
        files.extend(repo::split_z(&out));
    }
    Ok(files)
}

pub(super) fn stash_apply(git: &Git, index: u32, pop: bool) -> Result<Plan> {
    let verb = if pop { "POP" } else { "APPLY" };
    let mut spec = Spec::new(if pop { "stashPop" } else { "stashApply" }).backup();
    let mut p = Plan::new(format!("{verb} STASH@{{{index}}}"), Spec::default());
    p.watch.worktree = true;
    p.watch.stash = true;
    if let Some(reason) = repo::blocked_by_progress(git)? {
        p.block(reason);
    }
    let Some(oid) = stash_oid(git, &mut p, index)? else {
        p.spec = spec;
        return Ok(p);
    };
    let message = repo::stash_message(git, index)?;
    p.item("Stash", message.clone(), Tone::Neutral);
    let files = stash_files(git, &oid)?;
    let names: Vec<&str> = files.iter().map(String::as_str).collect();
    p.item(
        "Files",
        format!("{} ({})", files.len(), repo::list_preview(&names, 4)),
        Tone::Neutral,
    );
    let head = repo::head(git)?;
    if let Some(h) = &head.oid {
        match sim::merge(git, h, &oid, Some(&format!("{oid}^1")))? {
            Some(s) if s.clean() => p.item("Conflicts", "none predicted", Tone::Good),
            Some(s) => {
                let n: Vec<&str> = s.conflicts.iter().map(String::as_str).collect();
                p.item(
                    "Conflicts",
                    format!("predicted in {}", repo::list_preview(&n, 5)),
                    Tone::Danger,
                );
                if pop {
                    p.item(
                        "Stash entry",
                        "kept, because conflicts stop the pop",
                        Tone::Warn,
                    );
                }
            }
            None => p.item(
                "Conflicts",
                "cannot be predicted with this git version",
                Tone::Warn,
            ),
        }
    }
    let status = repo::status(git)?;
    let dirty = status.dirty_paths();
    let untracked: Vec<&str> = status.untracked().iter().map(|e| e.path.as_str()).collect();
    let hit: Vec<&str> = names
        .iter()
        .copied()
        .filter(|n| dirty.contains(n) || untracked.contains(n))
        .collect();
    if !hit.is_empty() {
        p.block(format!(
            "local changes to {} would be overwritten; commit or stash them first",
            repo::list_preview(&hit, 3)
        ));
    } else {
        p.carried_changes(&status);
    }
    if pop {
        p.item("Stash entry", "removed after a clean apply", Tone::Neutral);
        spec.restore.stash_store = Some(StashRestore {
            oid: oid.clone(),
            message,
        });
        p.undo("undo restores your files as they were and puts the stash entry back");
    } else {
        p.undo("undo restores your files as they were");
    }
    p.spec = spec;
    p.run(move |git, _| {
        let current = repo::stash_oids(git)?;
        if current.get(index as usize) != Some(&oid) {
            return Err(Error::StaleClearance);
        }
        let out = exec::output(
            git,
            &[
                "stash",
                if pop { "pop" } else { "apply" },
                "-q",
                &format!("stash@{{{index}}}"),
            ],
            &[],
            None,
        )?;
        if out.ok() {
            return Ok(Outcome::done(if pop {
                "stash applied and dropped"
            } else {
                "stash applied"
            }));
        }
        let conflicts = repo::unmerged_paths(git)?;
        if conflicts.is_empty() {
            return Err(exec::git_error(&["stash"], &out.stderr, &out.stdout_str()));
        }
        let n: Vec<&str> = conflicts.iter().map(String::as_str).collect();
        Ok(Outcome {
            message: format!(
                "applied with conflicts in {}; the stash entry was kept",
                repo::list_preview(&n, 5)
            ),
            stopped: true,
        })
    });
    Ok(p)
}

pub(super) fn stash_drop(git: &Git, index: u32) -> Result<Plan> {
    let mut spec = Spec::new("stashDrop");
    let mut p = Plan::new(format!("DROP STASH@{{{index}}}"), Spec::default());
    p.watch.stash = true;
    let Some(oid) = stash_oid(git, &mut p, index)? else {
        p.spec = spec;
        return Ok(p);
    };
    let message = repo::stash_message(git, index)?;
    let files = stash_files(git, &oid)?;
    p.item(
        "Drops",
        format!("{message} ({})", repo::plural(files.len(), "file", "files")),
        Tone::Danger,
    );
    p.item("Commit", short(&oid).to_string(), Tone::Neutral);
    p.destructive = true;
    spec.restore.stash_store = Some(StashRestore {
        oid: oid.clone(),
        message,
    });
    p.spec = spec;
    p.undo("undo re-adds it as stash@{0}");
    p.run(move |git, _| {
        let current = repo::stash_oids(git)?;
        if current.get(index as usize) != Some(&oid) {
            return Err(Error::StaleClearance);
        }
        exec::run(git, &["stash", "drop", "-q", &format!("stash@{{{index}}}")])?;
        Ok(Outcome::done(format!("dropped stash {}", short(&oid))))
    });
    Ok(p)
}

pub(super) fn discard(git: &Git, paths: &[String]) -> Result<Plan> {
    for path in paths {
        repo::check_path(path)?;
    }
    let shown: Vec<&str> = paths.iter().map(String::as_str).collect();
    let mut p = Plan::new(
        format!("DISCARD CHANGES IN {}", repo::list_preview(&shown, 3)),
        Spec::new("discard").backup(),
    );
    p.watch.worktree = true;
    p.destructive = true;
    if paths.is_empty() {
        p.block("no files selected");
        return Ok(p);
    }
    let status = repo::status(git)?;
    let matches = |e: &repo::StatusEntry, p: &str| {
        let p = p.trim_end_matches('/');
        e.path == p || e.path.starts_with(&format!("{p}/"))
    };
    let hit: Vec<repo::StatusEntry> = status
        .entries
        .iter()
        .filter(|e| paths.iter().any(|p| matches(e, p)) && !e.ignored())
        .cloned()
        .collect();
    if hit.is_empty() {
        p.block("there are no changes to discard in the selected paths");
        return Ok(p);
    }
    if hit.iter().any(|e| e.conflicted()) {
        p.block("some selected files have conflicts; resolve or abort instead of discarding");
    }
    let head_has: Vec<String> = if repo::head(git)?.unborn() {
        Vec::new()
    } else {
        let mut args = vec!["ls-tree", "-r", "-z", "--name-only", "HEAD", "--"];
        let hp: Vec<&str> = hit.iter().map(|e| e.path.as_str()).collect();
        args.extend(hp);
        repo::split_z(&exec::run(git, &args)?)
    };
    let mut restore = Vec::new();
    let mut remove_tracked = Vec::new();
    let mut remove_untracked = Vec::new();
    for e in &hit {
        if e.untracked() {
            remove_untracked.push(e.path.clone());
        } else if head_has.contains(&e.path) {
            restore.push(e.path.clone());
        } else {
            remove_tracked.push(e.path.clone());
        }
    }
    if !restore.is_empty() {
        let n: Vec<&str> = restore.iter().map(String::as_str).collect();
        p.item(
            "Reverted to last commit",
            format!(
                "{} ({}), staged and unstaged changes",
                restore.len(),
                repo::list_preview(&n, 4)
            ),
            Tone::Danger,
        );
    }
    if !remove_tracked.is_empty() {
        let n: Vec<&str> = remove_tracked.iter().map(String::as_str).collect();
        p.item(
            "New files deleted",
            format!("{} ({})", n.len(), repo::list_preview(&n, 4)),
            Tone::Danger,
        );
    }
    if !remove_untracked.is_empty() {
        let n: Vec<&str> = remove_untracked.iter().map(String::as_str).collect();
        p.item(
            "Untracked files deleted",
            format!("{} ({})", n.len(), repo::list_preview(&n, 4)),
            Tone::Danger,
        );
    }
    p.item(
        "Backup",
        "a snapshot of all your files is kept for undo",
        Tone::Good,
    );
    p.undo("undo restores the discarded content from the backup");
    p.run(move |git, _| {
        if !restore.is_empty() {
            let mut args = vec!["checkout", "-q", "HEAD", "--"];
            args.extend(restore.iter().map(String::as_str));
            exec::run(git, &args)?;
        }
        if !remove_tracked.is_empty() {
            let mut args = vec!["rm", "-q", "-f", "--"];
            args.extend(remove_tracked.iter().map(String::as_str));
            exec::run(git, &args)?;
        }
        for path in &remove_untracked {
            let full = git.workdir().join(path);
            if full.is_dir() {
                std::fs::remove_dir_all(&full)?;
            } else if full.exists() || full.is_symlink() {
                std::fs::remove_file(&full)?;
            }
        }
        let total = restore.len() + remove_tracked.len() + remove_untracked.len();
        Ok(Outcome::done(format!(
            "discarded changes in {}",
            repo::plural(total, "file", "files")
        )))
    });
    Ok(p)
}

pub(super) fn discard_lines(git: &Git, sel: &LineSelection) -> Result<Plan> {
    repo::check_path(&sel.path)?;
    let mut p = Plan::new(
        format!("DISCARD SELECTED LINES IN {}", sel.path),
        Spec::new("discardLines").backup(),
    );
    p.watch.worktree = true;
    p.destructive = true;
    if sel.source != DiffSource::Unstaged {
        p.block("only unstaged lines can be discarded; unstage them first");
        return Ok(p);
    }
    let diff = staging::raw_diff(
        git,
        &sel.path,
        DiffSource::Unstaged,
        staging::DEFAULT_CONTEXT,
    )?;
    let Some(file) = lines::parse(&diff) else {
        p.block(format!("{} has no unstaged changes", sel.path));
        return Ok(p);
    };
    let patch = lines::build_patch(&file, &sel.path, sel.hunk as usize, &sel.lines, true)?;
    let (adds, dels) = count_changes(&patch);
    p.item(
        "Lines discarded",
        format!("+{adds} -{dels} in {}", sel.path),
        Tone::Danger,
    );
    p.item("Other changes", "kept", Tone::Good);
    p.item(
        "Backup",
        "a snapshot of all your files is kept for undo",
        Tone::Good,
    );
    p.undo("undo restores the file from the backup");
    let untracked = staging::is_untracked(git, &sel.path)?;
    if untracked {
        p.block("the file is untracked; discard the whole file instead");
    }
    p.run(move |git, _| {
        exec::run_input(
            git,
            &["apply", "--reverse", "--whitespace=nowarn", "-"],
            &[],
            &patch,
        )?;
        Ok(Outcome::done("selected lines discarded"))
    });
    Ok(p)
}

pub(crate) fn count_changes(patch: &[u8]) -> (usize, usize) {
    let mut in_hunk = false;
    let (mut a, mut d) = (0, 0);
    for line in patch.split(|&b| b == b'\n') {
        if line.starts_with(b"@@") {
            in_hunk = true;
        } else if in_hunk && line.first() == Some(&b'+') {
            a += 1;
        } else if in_hunk && line.first() == Some(&b'-') {
            d += 1;
        }
    }
    (a, d)
}
