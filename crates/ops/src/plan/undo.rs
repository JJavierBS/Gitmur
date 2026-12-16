//! Undo: restores refs, HEAD, and (when a backup exists) the working tree and
//! index to what the journal recorded before an operation.

use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::Tone;

use super::Plan;
use crate::journal::{self, Outcome, Record, Spec};
use crate::repo::{self, RefPattern, short};
use crate::{backup, exec};

fn oid_text(o: &Option<String>) -> String {
    o.as_deref()
        .map(|s| short(s).to_string())
        .unwrap_or_else(|| "nothing".into())
}

fn head_text(v: &Option<String>) -> String {
    match v.as_deref() {
        Some(s) if s.starts_with("refs/") => repo::short_ref(s).to_string(),
        Some(s) => format!("detached at {}", short(s)),
        None => "unknown".into(),
    }
}

/// Refs whose value differs between before and after: (name, before, after).
fn changed_refs(rec: &Record) -> Vec<(String, Option<String>, Option<String>)> {
    let after_of = |name: &str| {
        rec.entry
            .refs_after
            .iter()
            .find(|r| r.name == name)
            .and_then(|r| r.oid.clone())
    };
    let before_of = |name: &str| {
        rec.entry
            .refs_before
            .iter()
            .find(|r| r.name == name)
            .and_then(|r| r.oid.clone())
    };
    let mut names: Vec<&str> = rec
        .entry
        .refs_before
        .iter()
        .chain(&rec.entry.refs_after)
        .map(|r| r.name.as_str())
        .collect();
    names.sort();
    names.dedup();
    names
        .into_iter()
        .filter_map(|n| {
            let (b, a) = (before_of(n), after_of(n));
            (b != a).then(|| (n.to_string(), b, a))
        })
        .collect()
}

pub(crate) fn plan(git: &Git, id: &str) -> Result<Plan> {
    let rec = journal::find(git, id)?;
    let r = &rec.restore;
    let mut patterns = rec.ref_patterns.clone();
    patterns.extend(
        rec.entry
            .refs_before
            .iter()
            .chain(&rec.entry.refs_after)
            .map(|s| RefPattern::Exact(s.name.clone())),
    );
    let mut spec = Spec::new("undo").refs(patterns.clone());
    spec.restore.undo_of = Some(id.to_string());
    spec.restore.move_worktree = r.move_worktree;
    spec.restore.track_index = r.track_index;
    let touches_files = rec.entry.worktree_backup.is_some() || r.file.is_some() || r.in_progress;
    if touches_files {
        spec = spec.backup();
    }
    if r.remote.is_some()
        || r.config.is_some()
        || r.stash_store.is_some()
        || r.stash_created.is_some()
        || r.file.is_some()
        || r.rename.is_some()
    {
        spec = spec.not_undoable("to redo, run the operation again");
    }
    let mut p = Plan::new(format!("UNDO {}", rec.entry.title), spec);
    p.watch.refs = patterns;
    p.watch.worktree = true;
    p.watch.stash = r.stash_store.is_some() || r.stash_created.is_some();

    if rec.entry.undone {
        p.block("this operation was already undone");
    }
    if !rec.entry.undoable {
        p.block(match &r.note {
            Some(n) => format!("this operation cannot be undone: {n}"),
            None => "this operation cannot be undone".into(),
        });
    }

    let progress_now = repo::in_progress(git)?;
    if r.in_progress {
        match progress_now {
            Some(k) => p.item(
                "First",
                format!("aborts the {} in progress", k.verb()),
                Tone::Warn,
            ),
            None => p.block(
                "the operation was finished or aborted outside Gitmur; its record is out of date",
            ),
        }
    } else if let Some(k) = progress_now
        && !r.worktree_only
        && r.file.is_none()
        && !r.track_index
    {
        p.block(format!(
            "a {} is in progress; continue or abort it first",
            k.verb()
        ));
    }

    let changes = changed_refs(&rec);
    for (name, before, after) in &changes {
        let now = repo::ref_oid(git, name)?;
        if !r.in_progress && &now != after && !r.worktree_only {
            p.block(format!(
                "{} moved since (now {}, expected {}); undo the later operations first",
                repo::short_ref(name),
                oid_text(&now),
                oid_text(after)
            ));
        }
        let value = match before {
            Some(b) => format!("back to {}", short(b)),
            None => "deleted (it did not exist before)".into(),
        };
        p.item(
            &format!("Restores {}", repo::short_ref(name)),
            value,
            Tone::Neutral,
        );
    }

    let head_now = repo::head(git)?.journal_value();
    let head_moves = rec.entry.head_before != rec.entry.head_after;
    if !r.in_progress && !r.worktree_only && head_moves && head_now != rec.entry.head_after {
        p.block(format!(
            "HEAD moved since (now {}); undo the later operations first",
            head_text(&head_now)
        ));
    }
    if head_moves && !r.worktree_only {
        p.item(
            "HEAD",
            format!("back to {}", head_text(&rec.entry.head_before)),
            Tone::Neutral,
        );
    }

    let mut does_something = !changes.is_empty() || (head_moves && !r.worktree_only);
    if let Some(b) = &rec.entry.worktree_backup {
        does_something = true;
        let differ = backup::differing_paths(git, b)?;
        p.item(
            "Files and index",
            if r.worktree_only {
                "working-tree files restored from the backup"
            } else {
                "restored exactly as they were before"
            },
            Tone::Neutral,
        );
        if !differ.is_empty() {
            let n: Vec<&str> = differ.iter().map(String::as_str).collect();
            p.item(
                "Replaced",
                format!(
                    "{} differ from the backup ({}); your current state is backed up first",
                    repo::plural(n.len(), "file", "files"),
                    repo::list_preview(&n, 4)
                ),
                Tone::Warn,
            );
        }
    } else if r.move_worktree && (head_moves || !changes.is_empty()) {
        p.item(
            "Files",
            "follow the branch; uncommitted changes are kept, and undo stops if they conflict",
            Tone::Neutral,
        );
    }
    if r.track_index {
        does_something = true;
        let now = backup::index_tree_now(git)?;
        if now != r.index_after {
            p.block("the index changed since; undo the later staging first");
        }
        p.item("Index", "restored to what was staged before", Tone::Neutral);
    }
    if let Some(s) = &r.stash_store {
        does_something = true;
        p.item(
            "Stash",
            format!("re-adds \"{}\" as stash@{{0}}", s.message),
            Tone::Neutral,
        );
    }
    if let Some(oid) = &r.stash_created {
        does_something = true;
        if repo::stash_oids(git)?.contains(oid) {
            p.item(
                "Stash",
                format!("removes the stash entry it created ({})", short(oid)),
                Tone::Neutral,
            );
        } else {
            p.item(
                "Stash",
                "the entry it created is already gone; nothing to remove",
                Tone::Warn,
            );
        }
    }
    if let Some(rem) = &r.remote {
        does_something = true;
        p.needs_network = true;
        p.destructive = true;
        let value = match &rem.old {
            Some(o) => format!(
                "force-pushes {}/{} back to {}",
                rem.remote,
                rem.branch,
                short(o)
            ),
            None => format!("deletes {}/{} on the remote", rem.remote, rem.branch),
        };
        p.item("Remote", value, Tone::Danger);
    }
    if let Some(c) = &r.config {
        does_something = true;
        if let Some(name) = &c.remove_remote {
            p.item("Remote", format!("removes {name}"), Tone::Neutral);
        }
        if !c.entries.is_empty() {
            p.item(
                "Settings",
                format!(
                    "restores {}",
                    repo::plural(c.entries.len(), "config entry", "config entries")
                ),
                Tone::Neutral,
            );
        }
    }
    if let Some((cur, orig)) = &r.rename {
        does_something = true;
        p.item(
            "Branch",
            format!("renames {cur} back to {orig}"),
            Tone::Neutral,
        );
    }
    if let Some(f) = &r.file {
        does_something = true;
        let extra = if f.unmerge {
            " and marks it conflicted again"
        } else {
            ""
        };
        p.item(
            "File",
            format!("puts {} back as it was{extra}", f.path),
            Tone::Neutral,
        );
    }
    if !does_something {
        p.block("nothing to undo; the repository already matches the state before");
    }
    p.undo(if p.spec.undoable {
        "undo this undo to redo the operation"
    } else {
        "run the operation again to redo it"
    });

    let rec2 = rec.clone();
    p.run(move |git, progress| {
        apply(git, &rec2, progress)?;
        journal::update(git, &rec2.entry.id, |r| r.entry.undone = true)?;
        Ok(Outcome::done(format!("undid {}", rec2.entry.title)))
    });
    Ok(p)
}

fn update_line(name: &str, before: &Option<String>, after: &Option<String>, check: bool) -> String {
    let zero = "0000000000000000000000000000000000000000";
    let old = if check {
        after.clone().unwrap_or_else(|| zero.to_string())
    } else {
        String::new()
    };
    match before {
        Some(b) => format!("update {name} {b} {old}\n"),
        None => format!("delete {name} {old}\n"),
    }
}

fn set_refs(
    git: &Git,
    changes: &[(String, Option<String>, Option<String>)],
    check: bool,
) -> Result<()> {
    if changes.is_empty() {
        return Ok(());
    }
    let mut stdin = String::new();
    for (n, b, a) in changes {
        stdin.push_str(&update_line(n, b, a, check));
    }
    exec::run_input(
        git,
        &["update-ref", "-m", "gitmur undo", "--stdin"],
        &[],
        stdin.as_bytes(),
    )?;
    Ok(())
}

fn set_head(git: &Git, value: &Option<String>) -> Result<()> {
    match value.as_deref() {
        Some(s) if s.starts_with("refs/") => {
            exec::run(git, &["symbolic-ref", "-m", "gitmur undo", "HEAD", s])?;
        }
        Some(oid) => {
            exec::run(
                git,
                &["update-ref", "--no-deref", "-m", "gitmur undo", "HEAD", oid],
            )?;
        }
        None => {}
    }
    Ok(())
}

fn apply(git: &Git, rec: &Record, progress: &mut dyn FnMut(&str)) -> Result<()> {
    let r = &rec.restore;
    if r.in_progress
        && let Some(k) = repo::in_progress(git)?
    {
        let out = exec::stream(git, &[k.verb(), "--abort"], &[], progress)?;
        if !out.ok() {
            return Err(exec::git_error(&[k.verb()], &out.stderr, ""));
        }
    }
    // After an abort refs are already back; checking old values would then fail.
    let check = !r.in_progress;

    if let Some(rem) = &r.remote {
        let lease = format!(
            "--force-with-lease=refs/heads/{}:{}",
            rem.branch,
            rem.new.clone().unwrap_or_default()
        );
        let refspec = match &rem.old {
            Some(o) => format!("{o}:refs/heads/{}", rem.branch),
            None => format!(":refs/heads/{}", rem.branch),
        };
        let args = ["push", "--progress", &lease, &rem.remote, &refspec];
        let out = exec::stream(git, &args, &[], progress)?;
        if !out.ok() {
            return Err(exec::git_error(&args, &out.stderr, ""));
        }
    }

    let mut changes = changed_refs(rec);
    if !check {
        // Refs the abort already restored need no update.
        let mut still = Vec::new();
        for (n, b, a) in changes {
            if repo::ref_oid(git, &n)? != b {
                still.push((n, b, a));
            }
        }
        changes = still;
    }
    if let Some((cur, orig)) = &r.rename {
        exec::run(git, &["branch", "-m", cur, orig])?;
        changes.retain(|(n, _, _)| {
            n != &format!("refs/heads/{cur}") && n != &format!("refs/heads/{orig}")
        });
    }

    let head_moves = rec.entry.head_before != rec.entry.head_after;
    if r.worktree_only {
        if let Some(b) = &rec.entry.worktree_backup {
            backup::restore(git, b)?;
        }
    } else if let Some(b) = &rec.entry.worktree_backup {
        set_refs(git, &changes, check)?;
        if head_moves {
            set_head(git, &rec.entry.head_before)?;
        }
        backup::restore(git, b)?;
    } else if r.move_worktree {
        move_with_worktree(git, rec, &changes, check)?;
    } else {
        set_refs(git, &changes, check)?;
        if head_moves {
            set_head(git, &rec.entry.head_before)?;
        }
    }

    if r.track_index
        && let Some(t) = &r.index_before
    {
        exec::run(git, &["read-tree", t])?;
        let _ = exec::output(git, &["update-index", "-q", "--refresh"], &[], None)?;
    }
    if let Some(c) = &r.config {
        if let Some(name) = &c.remove_remote
            && repo::remote_url(git, name)?.is_some()
        {
            exec::run(git, &["remote", "remove", name])?;
        }
        for (k, v) in &c.entries {
            exec::run(git, &["config", "--local", "--add", k, v])?;
        }
    }
    if let Some(f) = &r.file {
        if f.unmerge {
            exec::run(git, &["checkout", "-m", "--", &f.path])?;
        }
        let full = git.workdir().join(&f.path);
        match &f.blob {
            Some(blob) => {
                let out = exec::output(git, &["cat-file", "blob", blob], &[], None)?
                    .into_result(&["cat-file"])?;
                std::fs::write(&full, out.stdout)?;
            }
            None => {
                if full.exists() {
                    std::fs::remove_file(&full)?;
                }
            }
        }
    }
    if let Some(s) = &r.stash_store {
        exec::run(git, &["stash", "store", "-m", &s.message, &s.oid])?;
    }
    if let Some(oid) = &r.stash_created
        && let Some(i) = repo::stash_oids(git)?.iter().position(|o| o == oid)
    {
        exec::run(git, &["stash", "drop", "-q", &format!("stash@{{{i}}}")])?;
    }
    Ok(())
}

/// Moves HEAD back the way a user would (`reset --keep` / `checkout`), so
/// uncommitted changes survive and conflicts stop the undo instead of being lost.
fn move_with_worktree(
    git: &Git,
    rec: &Record,
    changes: &[(String, Option<String>, Option<String>)],
    check: bool,
) -> Result<()> {
    let current = repo::head(git)?;
    let cur = current.symbolic.clone();
    let target = rec.entry.head_before.clone();
    let target_branch = target
        .as_deref()
        .filter(|t| t.starts_with("refs/"))
        .map(str::to_string);

    let (later, now): (Vec<_>, Vec<_>) = changes
        .iter()
        .cloned()
        .partition(|(n, _, _)| Some(n) == cur.as_ref());
    set_refs(git, &now, check)?;

    match (&target_branch, &target) {
        (Some(b), _) if Some(b) == cur.as_ref() => {
            if let Some((_, before, _)) = later.first() {
                match before {
                    Some(oid) => {
                        exec::run(git, &["reset", "-q", "--keep", oid])?;
                    }
                    None => set_refs(git, &later, check)?,
                }
            }
            return Ok(());
        }
        (Some(b), _) => {
            if repo::ref_exists(git, b)? {
                exec::run(git, &["checkout", "-q", repo::short_ref(b), "--"])?;
            } else {
                exec::run(git, &["symbolic-ref", "HEAD", b])?;
            }
        }
        (None, Some(oid)) => {
            exec::run(git, &["checkout", "-q", "--detach", oid, "--"])?;
        }
        (None, None) => {}
    }
    set_refs(git, &later, check)
}
