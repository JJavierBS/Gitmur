use gitmur_model::cli::Git;
use gitmur_model::model::{TodoAction, TodoItem, Tone};
use gitmur_model::{Error, Result};

use super::{Plan, commit_line, commit_list};
use crate::exec;
use crate::journal::{Outcome, Spec};
use crate::rebase;
use crate::repo::{self, CommitInfo, Head, RefPattern, Status, short};
use crate::sim::{self, Replay, Step};

/// Ref patterns for operations that move HEAD's branch.
fn head_refs(head: &Head) -> Vec<RefPattern> {
    head.symbolic
        .iter()
        .map(|s| RefPattern::Exact(s.clone()))
        .collect()
}

/// Shared preconditions: a born HEAD and no sequence in progress.
fn common_blocks(git: &Git, p: &mut Plan, head: &Head) -> Result<()> {
    if head.unborn() {
        p.block("the current branch has no commits yet");
    }
    if let Some(reason) = repo::blocked_by_progress(git)? {
        p.block(reason);
    }
    Ok(())
}

/// Blocks when local changes touch paths the operation rewrites.
fn dirty_overlap(p: &mut Plan, status: &Status, touched: &[String]) {
    let dirty = status.dirty_paths();
    let untracked: Vec<&str> = status.untracked().iter().map(|e| e.path.as_str()).collect();
    let hit: Vec<&str> = touched
        .iter()
        .map(String::as_str)
        .filter(|t| dirty.contains(t) || untracked.contains(t))
        .collect();
    if !hit.is_empty() {
        p.item(
            "Local changes in the way",
            repo::list_preview(&hit, 5),
            Tone::Danger,
        );
        p.block(format!(
            "local changes to {} would be overwritten; commit or stash them first",
            repo::list_preview(&hit, 3)
        ));
    } else {
        p.carried_changes(status);
    }
}

fn replay_items(p: &mut Plan, result: &Replay, total: usize) {
    match result {
        Replay::Clean => p.item("Conflicts", "none predicted", Tone::Good),
        Replay::Conflict { at, files, applied } => {
            let names: Vec<&str> = files.iter().map(String::as_str).collect();
            p.item(
                "Conflicts",
                format!(
                    "predicted at commit {} of {total} ({}) in {}",
                    applied + 1,
                    commit_line(at),
                    repo::list_preview(&names, 5)
                ),
                Tone::Danger,
            );
            p.item(
                "Stops",
                "the operation will pause there so you can resolve, continue or abort",
                Tone::Warn,
            );
        }
        Replay::Unavailable => p.item(
            "Conflicts",
            "cannot be predicted with this git version (needs 2.40+)",
            Tone::Warn,
        ),
    }
}

fn merge_sim_item(p: &mut Plan, sim: Option<&sim::MergeSim>) {
    match sim {
        Some(s) if s.clean() => p.item("Conflicts", "none predicted", Tone::Good),
        Some(s) => {
            let names: Vec<&str> = s.conflicts.iter().map(String::as_str).collect();
            p.item(
                "Conflicts",
                format!("predicted in {}", repo::list_preview(&names, 5)),
                Tone::Danger,
            );
            p.item(
                "Stops",
                "the operation will pause so you can resolve, continue or abort",
                Tone::Warn,
            );
        }
        None => p.item(
            "Conflicts",
            "cannot be predicted with this git version (needs 2.38+)",
            Tone::Warn,
        ),
    }
}

/// Runs a sequencer command; a non-zero exit that leaves the operation in
/// progress is a stop for the user, not a failure.
pub(crate) fn run_sequencer(
    git: &Git,
    args: &[&str],
    env: &[(&str, &str)],
    progress: &mut dyn FnMut(&str),
) -> Result<Outcome> {
    let out = exec::stream(git, args, env, progress)?;
    if out.ok() {
        if let Some(state) = repo::in_progress(git)? {
            return Ok(Outcome {
                message: format!("{} paused for editing", state.verb()),
                stopped: true,
            });
        }
        return Ok(Outcome::done(format!(
            "{} finished",
            args.first().copied().unwrap_or("git")
        )));
    }
    if let Some(state) = repo::in_progress(git)? {
        let conflicts = repo::unmerged_paths(git)?;
        let names: Vec<&str> = conflicts.iter().map(String::as_str).collect();
        let message = if conflicts.is_empty() {
            format!("{} stopped: {}", state.verb(), last_line(&out.stderr))
        } else {
            format!(
                "{} stopped with conflicts in {}; resolve them, then continue or abort",
                state.verb(),
                repo::list_preview(&names, 5)
            )
        };
        return Ok(Outcome {
            message,
            stopped: true,
        });
    }
    Err(exec::git_error(args, &out.stderr, &out.stdout_str()))
}

fn last_line(s: &str) -> &str {
    s.lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
}

pub(super) fn merge(git: &Git, target: &str, no_ff: bool) -> Result<Plan> {
    repo::check_arg("merge target", target)?;
    let head = repo::head(git)?;
    let title = format!(
        "MERGE {target} INTO {}{}",
        head.label(),
        if no_ff { " (NO FAST-FORWARD)" } else { "" }
    );
    let mut p = Plan::new(
        title,
        Spec::new("merge").refs(head_refs(&head)).move_worktree(),
    );
    p.watch.worktree = true;
    common_blocks(git, &mut p, &head)?;
    let theirs = repo::resolve_commit(git, target)?;
    let Some(ours) = head.oid.clone() else {
        return Ok(p);
    };

    let incoming = repo::commits(git, &[&format!("{ours}..{theirs}")])?;
    if incoming.is_empty() {
        p.block(format!("{} already contains {target}", head.label()));
        return Ok(p);
    }
    p.item(
        "Commits to merge",
        format!("{}: {}", incoming.len(), commit_list(&incoming, 3)),
        Tone::Neutral,
    );
    let ff = repo::is_ancestor(git, &ours, &theirs)?;
    let base = repo::merge_base(git, &ours, &theirs)?;
    let touched = match &base {
        Some(b) => repo::changed_paths(git, b, &theirs)?,
        None => repo::changed_paths(git, &crate::backup::empty_tree(git)?, &theirs)?,
    };
    if ff && !no_ff {
        p.item(
            "Fast-forward",
            format!("yes: {} moves to {}", head.label(), short(&theirs)),
            Tone::Good,
        );
        p.item("Conflicts", "none (fast-forward)", Tone::Good);
    } else {
        p.item(
            "Fast-forward",
            if ff {
                "possible but disabled: creates a merge commit"
            } else {
                "no: creates a merge commit"
            },
            Tone::Neutral,
        );
        let sim = sim::merge(git, &ours, &theirs, None)?;
        merge_sim_item(&mut p, sim.as_ref());
    }
    p.item(
        "Files affected",
        repo::plural(touched.len(), "file", "files"),
        Tone::Neutral,
    );
    let status = repo::status(git)?;
    dirty_overlap(&mut p, &status, &touched);
    p.undo(format!(
        "undo moves {} back to {}",
        head.label(),
        short(&ours)
    ));

    let target = target.to_string();
    p.run(move |git, progress| {
        let ff_flag = if no_ff { "--no-ff" } else { "--ff" };
        // Merging by name keeps the user's label in markers and the message;
        // the name must still point at the previewed commit.
        if repo::resolve_commit(git, &target)? != theirs {
            return Err(Error::StaleClearance);
        }
        let mut o = run_sequencer(
            git,
            &["merge", "--no-edit", ff_flag, &target],
            &[],
            progress,
        )?;
        if !o.stopped {
            o.message = format!("merged {target}");
        }
        Ok(o)
    });
    Ok(p)
}

/// Read-back lines shared by rebase and interactive rebase.
fn rewrite_items(git: &Git, p: &mut Plan, head: &Head, base: &str, tip: &str) -> Result<bool> {
    let pushed = commits_on_remotes(git, base, tip)?;
    if pushed > 0 {
        p.item(
            "Already pushed",
            format!(
                "{} rewritten here exist on a remote; pushing afterwards needs force-with-lease",
                repo::plural(pushed, "commit", "commits")
            ),
            Tone::Warn,
        );
    }
    if let Some(b) = head.branch()
        && let Some(up) = repo::upstream(git, b)?
    {
        let behind = repo::count(git, &[&format!("HEAD..{up}")])?;
        if behind > 0 {
            p.item(
                "Upstream",
                format!(
                    "{} has {} you do not have",
                    repo::short_ref(&up),
                    repo::plural(behind as usize, "commit", "commits")
                ),
                Tone::Warn,
            );
        }
    }
    Ok(pushed > 0)
}

fn commits_on_remotes(git: &Git, base: &str, tip: &str) -> Result<usize> {
    let total = repo::count(git, &["--no-merges", &format!("{base}..{tip}")])?;
    let local_only = repo::count(git, &["--no-merges", tip, "--not", base, "--remotes"])?;
    Ok(total.saturating_sub(local_only) as usize)
}

fn require_clean(p: &mut Plan, status: &Status, verb: &str) {
    if status.is_clean() {
        let u = status.untracked().len();
        if u > 0 {
            p.item(
                "Uncommitted changes",
                format!(
                    "{} stay as they are",
                    repo::plural(u, "untracked file", "untracked files")
                ),
                Tone::Neutral,
            );
        } else {
            p.item("Uncommitted changes", "none", Tone::Good);
        }
    } else {
        let n = status.tracked_dirty().len();
        p.item(
            "Uncommitted changes",
            repo::plural(n, "changed file", "changed files"),
            Tone::Danger,
        );
        p.item(
            "Stash needed",
            "yes: stash or commit them before the rebase",
            Tone::Warn,
        );
        p.block(format!(
            "{verb} needs a clean working tree; commit or stash your {} first",
            repo::plural(n, "change", "changes")
        ));
    }
}

pub(super) fn rebase(git: &Git, onto: &str) -> Result<Plan> {
    repo::check_arg("rebase target", onto)?;
    let head = repo::head(git)?;
    let mut p = Plan::new(
        format!("REBASE {} ONTO {onto}", head.label()),
        Spec::new("rebase").refs(head_refs(&head)).move_worktree(),
    );
    p.watch.worktree = true;
    common_blocks(git, &mut p, &head)?;
    let onto_oid = repo::resolve_commit(git, onto)?;
    let Some(tip) = head.oid.clone() else {
        return Ok(p);
    };

    let replay = repo::replay_list(git, &onto_oid, &tip)?;
    let new_base = repo::commits(git, &[&format!("{tip}..{onto_oid}")])?;
    p.item(
        "Onto",
        format!("{onto} at {}", short(&onto_oid)),
        Tone::Neutral,
    );
    if new_base.is_empty() && repo::is_ancestor(git, &onto_oid, &tip)? {
        p.block(format!("{} is already based on {onto}", head.label()));
        return Ok(p);
    }
    p.item(
        "New base commits",
        format!("{} from {onto}", new_base.len()),
        Tone::Neutral,
    );
    if replay.is_empty() {
        p.item(
            "Commits to replay",
            "none: fast-forwards to the target",
            Tone::Good,
        );
    } else {
        p.item(
            "Commits to replay",
            format!("{}: {}", replay.len(), commit_list(&replay, 4)),
            Tone::Neutral,
        );
        p.item(
            "Rewrites history",
            format!(
                "{} get new ids",
                repo::plural(replay.len(), "commit", "commits")
            ),
            Tone::Warn,
        );
        let steps: Vec<Step<'_>> = replay
            .iter()
            .map(|c| Step {
                commit: c,
                meld: false,
            })
            .collect();
        let result = sim::replay(git, &onto_oid, &steps)?;
        replay_items(&mut p, &result, replay.len());
    }
    p.destructive = !replay.is_empty() && rewrite_items(git, &mut p, &head, &onto_oid, &tip)?;
    let status = repo::status(git)?;
    require_clean(&mut p, &status, "rebase");
    p.undo(format!(
        "undo moves {} back to {}",
        head.label(),
        short(&tip)
    ));

    p.run(move |git, progress| {
        let mut o = run_sequencer(git, &["rebase", &onto_oid], &[], progress)?;
        if !o.stopped {
            o.message = format!("rebased onto {}", short(&onto_oid));
        }
        Ok(o)
    });
    Ok(p)
}

pub(super) fn interactive(git: &Git, onto: &str, todo: &[TodoItem]) -> Result<Plan> {
    repo::check_arg("rebase target", onto)?;
    let head = repo::head(git)?;
    let mut p = Plan::new(
        format!("REWRITE {} ONTO {onto} (INTERACTIVE)", head.label()),
        Spec::new("interactiveRebase")
            .refs(head_refs(&head))
            .move_worktree(),
    );
    p.watch.worktree = true;
    common_blocks(git, &mut p, &head)?;
    let onto_oid = repo::resolve_commit(git, onto)?;
    let Some(tip) = head.oid.clone() else {
        return Ok(p);
    };
    let available = repo::replay_list(git, &onto_oid, &tip)?;

    let mut items: Vec<TodoItem> = Vec::with_capacity(todo.len());
    for t in todo {
        let full = repo::resolve_commit(git, &t.oid)?;
        if !available.iter().any(|c| c.oid == full) {
            return Err(Error::Invalid(format!(
                "commit {} is not between {onto} and {}",
                short(&full),
                head.label()
            )));
        }
        if items.iter().any(|i| i.oid == full) {
            return Err(Error::Invalid(format!(
                "commit {} appears twice in the plan",
                short(&full)
            )));
        }
        items.push(TodoItem {
            oid: full,
            ..t.clone()
        });
    }
    // Commits left out of the plan are dropped, as git does with deleted lines.
    for c in &available {
        if !items.iter().any(|i| i.oid == c.oid) {
            items.push(TodoItem {
                action: TodoAction::Drop,
                oid: c.oid.clone(),
                summary: c.summary.clone(),
                message: None,
            });
        }
    }
    if items.is_empty() {
        p.block(format!(
            "there are no commits between {onto} and {}",
            head.label()
        ));
        return Ok(p);
    }
    p.item(
        "Onto",
        format!("{onto} at {}", short(&onto_oid)),
        Tone::Neutral,
    );

    let count = |a: TodoAction| items.iter().filter(|i| i.action == a).count();
    let mut parts = Vec::new();
    for (a, word) in [
        (TodoAction::Pick, "pick"),
        (TodoAction::Reword, "reword"),
        (TodoAction::Edit, "edit"),
        (TodoAction::Squash, "squash"),
        (TodoAction::Fixup, "fixup"),
        (TodoAction::Drop, "drop"),
    ] {
        let n = count(a);
        if n > 0 {
            parts.push(format!("{n} {word}"));
        }
    }
    p.item("Steps", parts.join(", "), Tone::Neutral);

    let kept: Vec<&TodoItem> = items
        .iter()
        .filter(|i| i.action != TodoAction::Drop)
        .collect();
    if let Some(first) = kept.first()
        && matches!(first.action, TodoAction::Squash | TodoAction::Fixup)
    {
        p.block("the first kept commit cannot be squashed or fixed up: there is nothing before it to meld into");
    }
    let order_now: Vec<&str> = kept.iter().map(|i| i.oid.as_str()).collect();
    let order_before: Vec<&str> = available
        .iter()
        .map(|c| c.oid.as_str())
        .filter(|o| order_now.contains(o))
        .collect();
    if order_now != order_before {
        p.item(
            "Order",
            "changed: commits are replayed in the new order",
            Tone::Warn,
        );
    }
    let find = |oid: &str| available.iter().find(|c| c.oid == oid);
    let dropped: Vec<CommitInfo> = items
        .iter()
        .filter(|i| i.action == TodoAction::Drop)
        .filter_map(|i| find(&i.oid).cloned())
        .collect();
    if !dropped.is_empty() {
        p.item("Commits dropped", commit_list(&dropped, 4), Tone::Danger);
        p.destructive = true;
    }
    let edits: Vec<CommitInfo> = items
        .iter()
        .filter(|i| i.action == TodoAction::Edit)
        .filter_map(|i| find(&i.oid).cloned())
        .collect();
    if !edits.is_empty() {
        p.item(
            "Stops for editing at",
            commit_list(&edits, 4),
            Tone::Neutral,
        );
    }
    let rewords = items
        .iter()
        .filter(|i| i.message.is_some() || i.action == TodoAction::Reword)
        .count();
    if rewords > 0 {
        p.item("Messages changed", rewords.to_string(), Tone::Neutral);
    }

    let infos: Vec<(CommitInfo, bool)> = kept
        .iter()
        .filter_map(|i| {
            find(&i.oid).map(|c| {
                (
                    c.clone(),
                    matches!(i.action, TodoAction::Squash | TodoAction::Fixup),
                )
            })
        })
        .collect();
    let steps: Vec<Step<'_>> = infos
        .iter()
        .map(|(c, meld)| Step {
            commit: c,
            meld: *meld,
        })
        .collect();
    let result = sim::replay(git, &onto_oid, &steps)?;
    replay_items(&mut p, &result, steps.len());

    let pushed = rewrite_items(git, &mut p, &head, &onto_oid, &tip)?;
    p.destructive |= pushed;
    let status = repo::status(git)?;
    require_clean(&mut p, &status, "interactive rebase");
    p.undo(format!(
        "undo moves {} back to {}",
        head.label(),
        short(&tip)
    ));

    p.run(move |git, progress| {
        let script = rebase::prepare_script(git, &items)?;
        let env = [
            ("GIT_SEQUENCE_EDITOR", script.sequence_editor.as_str()),
            ("GIT_EDITOR", script.editor.as_str()),
        ];
        let args = [
            "-c",
            "rebase.missingCommitsCheck=ignore",
            "-c",
            "rebase.abbreviateCommands=false",
            "-c",
            "rebase.updateRefs=false",
            "rebase",
            "-i",
            "--no-autosquash",
            &onto_oid,
        ];
        let mut o = run_sequencer(git, &args, &env, progress)?;
        if !o.stopped {
            o.message = format!("rewrote history onto {}", short(&onto_oid));
        }
        Ok(o)
    });
    Ok(p)
}

pub(super) fn cherry_pick(git: &Git, oids: &[String]) -> Result<Plan> {
    let head = repo::head(git)?;
    let names: Vec<&str> = oids
        .iter()
        .map(|o| if o.len() >= 40 { short(o) } else { o.as_str() })
        .collect();
    let mut p = Plan::new(
        format!(
            "CHERRY-PICK {} ONTO {}",
            repo::list_preview(&names, 3),
            head.label()
        ),
        Spec::new("cherryPick")
            .refs(head_refs(&head))
            .move_worktree(),
    );
    p.watch.worktree = true;
    common_blocks(git, &mut p, &head)?;
    if oids.is_empty() {
        p.block("no commits selected");
        return Ok(p);
    }
    let mut commits = Vec::new();
    for o in oids {
        let full = repo::resolve_commit(git, o)?;
        commits.push(repo::commit_info(git, &full)?);
    }
    let Some(tip) = head.oid.clone() else {
        return Ok(p);
    };
    p.item(
        "Commits to apply",
        format!("{}: {}", commits.len(), commit_list(&commits, 4)),
        Tone::Neutral,
    );
    if let Some(m) = commits.iter().find(|c| c.parents.len() > 1) {
        p.block(format!(
            "{} is a merge commit; picking merges is not supported here",
            short(&m.oid)
        ));
    }
    let mut already = Vec::new();
    for c in &commits {
        if repo::is_ancestor(git, &c.oid, &tip)? {
            already.push(c.clone());
        }
    }
    if !already.is_empty() {
        p.item(
            "Already on this branch",
            commit_list(&already, 3),
            Tone::Warn,
        );
    }
    let steps: Vec<Step<'_>> = commits
        .iter()
        .map(|c| Step {
            commit: c,
            meld: false,
        })
        .collect();
    let result = sim::replay(git, &tip, &steps)?;
    replay_items(&mut p, &result, commits.len());
    let mut touched = Vec::new();
    for c in &commits {
        let parent = match c.parents.first() {
            Some(p) => p.clone(),
            None => crate::backup::empty_tree(git)?,
        };
        touched.extend(repo::changed_paths(git, &parent, &c.oid)?);
    }
    touched.sort();
    touched.dedup();
    p.item(
        "Files affected",
        repo::plural(touched.len(), "file", "files"),
        Tone::Neutral,
    );
    let status = repo::status(git)?;
    dirty_overlap(&mut p, &status, &touched);
    p.undo(format!(
        "undo moves {} back to {}",
        head.label(),
        short(&tip)
    ));

    let list: Vec<String> = commits.iter().map(|c| c.oid.clone()).collect();
    p.run(move |git, progress| {
        let mut args = vec!["cherry-pick"];
        args.extend(list.iter().map(String::as_str));
        let mut o = run_sequencer(git, &args, &[], progress)?;
        if !o.stopped {
            o.message = format!("applied {}", repo::plural(list.len(), "commit", "commits"));
        }
        Ok(o)
    });
    Ok(p)
}

pub(super) fn revert(git: &Git, oid: &str) -> Result<Plan> {
    let head = repo::head(git)?;
    let full = repo::resolve_commit(git, oid)?;
    let info = repo::commit_info(git, &full)?;
    let mut p = Plan::new(
        format!("REVERT {} ON {}", short(&full), head.label()),
        Spec::new("revert").refs(head_refs(&head)).move_worktree(),
    );
    p.watch.worktree = true;
    common_blocks(git, &mut p, &head)?;
    p.item("Commit to undo", commit_line(&info), Tone::Neutral);
    p.item(
        "Creates",
        format!("a new commit \"Revert \\\"{}\\\"\"", info.summary),
        Tone::Neutral,
    );
    if info.parents.len() > 1 {
        p.block(format!(
            "{} is a merge commit; reverting merges is not supported here",
            short(&full)
        ));
    }
    let Some(tip) = head.oid.clone() else {
        return Ok(p);
    };
    if !repo::is_ancestor(git, &full, &tip)? {
        p.item(
            "Not on this branch",
            format!("{} is not an ancestor of {}", short(&full), head.label()),
            Tone::Warn,
        );
    }
    let sim = sim::revert(git, &tip, &info)?;
    merge_sim_item(&mut p, sim.as_ref());
    let parent = match info.parents.first() {
        Some(p) => p.clone(),
        None => crate::backup::empty_tree(git)?,
    };
    let touched = repo::changed_paths(git, &parent, &full)?;
    p.item(
        "Files affected",
        repo::plural(touched.len(), "file", "files"),
        Tone::Neutral,
    );
    let status = repo::status(git)?;
    dirty_overlap(&mut p, &status, &touched);
    p.undo(format!(
        "undo moves {} back to {}",
        head.label(),
        short(&tip)
    ));

    p.run(move |git, progress| {
        let mut o = run_sequencer(git, &["revert", "--no-edit", &full], &[], progress)?;
        if !o.stopped {
            o.message = format!("reverted {}", short(&full));
        }
        Ok(o)
    });
    Ok(p)
}
