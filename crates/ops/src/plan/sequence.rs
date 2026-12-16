use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::Tone;

use super::integrate::run_sequencer;
use super::{Plan, commit_line};
use crate::journal::Spec;
use crate::repo::{self, InProgress, RefPattern, short};
use crate::{exec, rebase};

struct State {
    kind: InProgress,
    /// Branch being rebased, when a rebase is in progress.
    branch: Option<String>,
    /// Where an abort returns to.
    orig: Option<String>,
    /// Commit the operation stopped at.
    current: Option<String>,
    step: Option<(u32, u32)>,
}

fn read(path: std::path::PathBuf) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn state(git: &Git) -> Result<Option<State>> {
    let Some(kind) = repo::in_progress(git)? else {
        return Ok(None);
    };
    let dir = repo::git_dir(git)?;
    let head = repo::head(git)?;
    let st = match kind {
        InProgress::Rebase => {
            let rd = if dir.join("rebase-merge").is_dir() {
                dir.join("rebase-merge")
            } else {
                dir.join("rebase-apply")
            };
            let step = match (
                read(rd.join("msgnum")).or_else(|| read(rd.join("next"))),
                read(rd.join("end")).or_else(|| read(rd.join("last"))),
            ) {
                (Some(a), Some(b)) => a.parse().ok().zip(b.parse().ok()),
                _ => None,
            };
            State {
                kind,
                branch: read(rd.join("head-name")).filter(|h| h.starts_with("refs/")),
                orig: read(rd.join("orig-head")),
                current: read(rd.join("stopped-sha")).or(read(dir.join("REBASE_HEAD"))),
                step,
            }
        }
        InProgress::Merge => State {
            kind,
            branch: head.symbolic.clone(),
            orig: head.oid.clone(),
            current: read(dir.join("MERGE_HEAD")),
            step: None,
        },
        InProgress::CherryPick => State {
            kind,
            branch: head.symbolic.clone(),
            orig: read(dir.join("sequencer").join("head")).or(head.oid.clone()),
            current: read(dir.join("CHERRY_PICK_HEAD")),
            step: None,
        },
        InProgress::Revert => State {
            kind,
            branch: head.symbolic.clone(),
            orig: read(dir.join("sequencer").join("head")).or(head.oid.clone()),
            current: read(dir.join("REVERT_HEAD")),
            step: None,
        },
    };
    Ok(Some(st))
}

fn spec_for(kind: &'static str, st: &State) -> Spec {
    let mut s = Spec::new(kind).refs(
        st.branch
            .iter()
            .map(|b| RefPattern::Exact(b.clone()))
            .collect(),
    );
    s.finishes_sequence = true;
    s
}

fn describe(git: &Git, p: &mut Plan, st: &State) -> Result<()> {
    if let Some(b) = &st.branch {
        p.item("Branch", repo::short_ref(b).to_string(), Tone::Neutral);
    }
    if let Some((a, b)) = st.step {
        p.item("Step", format!("{a} of {b}"), Tone::Neutral);
    }
    if let Some(c) = &st.current
        && let Ok(info) = repo::commit_info(git, c)
    {
        p.item("Stopped at", commit_line(&info), Tone::Neutral);
    }
    Ok(())
}

pub(super) fn continue_(git: &Git) -> Result<Plan> {
    let Some(st) = state(git)? else {
        let mut p = Plan::new("CONTINUE", Spec::new("continue"));
        p.block("no merge, rebase, cherry-pick or revert is in progress");
        return Ok(p);
    };
    let verb = st.kind.verb();
    let spec = spec_for("continue", &st)
        .not_undoable(format!("undo the original {verb} from history instead"));
    let mut p = Plan::new(format!("CONTINUE {}", verb.to_uppercase()), spec);
    p.watch.worktree = true;
    describe(git, &mut p, &st)?;
    let unmerged = repo::unmerged_paths(git)?;
    if unmerged.is_empty() {
        p.item("Conflicts", "all resolved", Tone::Good);
    } else {
        let n: Vec<&str> = unmerged.iter().map(String::as_str).collect();
        p.item("Unresolved", repo::list_preview(&n, 5), Tone::Danger);
        p.block(format!(
            "{} still {} conflicts: {}",
            repo::plural(n.len(), "file", "files"),
            if n.len() == 1 { "has" } else { "have" },
            repo::list_preview(&n, 3)
        ));
    }
    let status = repo::status(git)?;
    let unstaged: Vec<&str> = status
        .entries
        .iter()
        .filter(|e| e.unstaged())
        .map(|e| e.path.as_str())
        .collect();
    if !unstaged.is_empty() {
        p.item(
            "Not staged",
            format!(
                "{} (not included in the commit)",
                repo::list_preview(&unstaged, 4)
            ),
            Tone::Warn,
        );
    }
    p.undo(format!("continuing is not undone on its own; undo the original {verb} to return to where you started"));
    let kind = st.kind;
    p.run(move |git, progress| {
        let editor = rebase::continue_editor(git)?;
        let env = [("GIT_EDITOR", editor.as_str())];
        let args: &[&str] = match kind {
            InProgress::Rebase => &["rebase", "--continue"],
            InProgress::Merge => &["merge", "--continue"],
            InProgress::CherryPick => &["cherry-pick", "--continue"],
            InProgress::Revert => &["revert", "--continue"],
        };
        let mut o = run_sequencer(git, args, &env, progress)?;
        if !o.stopped {
            o.message = format!("{} finished", kind.verb());
        }
        Ok(o)
    });
    Ok(p)
}

pub(super) fn abort(git: &Git) -> Result<Plan> {
    let Some(st) = state(git)? else {
        let mut p = Plan::new("ABORT", Spec::new("abort"));
        p.block("no merge, rebase, cherry-pick or revert is in progress");
        return Ok(p);
    };
    let verb = st.kind.verb();
    let mut spec = spec_for("abort", &st).backup();
    spec.restore.worktree_only = true;
    let mut p = Plan::new(format!("ABORT {}", verb.to_uppercase()), spec);
    p.watch.worktree = true;
    describe(git, &mut p, &st)?;
    if let Some(o) = &st.orig {
        let label = st.branch.as_deref().map(repo::short_ref).unwrap_or("HEAD");
        p.item(
            "Returns to",
            format!("{label} at {}", short(o)),
            Tone::Neutral,
        );
    }
    let status = repo::status(git)?;
    let touched = status.tracked_dirty().len();
    if touched > 0 {
        p.item(
            "Working-tree edits",
            format!(
                "{} reset; backed up for undo",
                repo::plural(touched, "file", "files")
            ),
            Tone::Warn,
        );
    }
    p.undo("undo puts your working-tree edits back from the backup; the operation itself is not resumed");
    let kind = st.kind;
    p.run(move |git, progress| {
        let args = [kind.verb(), "--abort"];
        let out = exec::stream(git, &args, &[], progress)?;
        if !out.ok() {
            return Err(exec::git_error(&args, &out.stderr, &out.stdout_str()));
        }
        Ok(crate::journal::Outcome::done(format!(
            "{} aborted",
            kind.verb()
        )))
    });
    Ok(p)
}

pub(super) fn skip(git: &Git) -> Result<Plan> {
    let Some(st) = state(git)? else {
        let mut p = Plan::new("SKIP", Spec::new("skip"));
        p.block("no rebase, cherry-pick or revert is in progress");
        return Ok(p);
    };
    let verb = st.kind.verb();
    let spec = spec_for("skip", &st).backup().not_undoable(format!(
        "undo the original {verb} from history instead; your edits are in the backup"
    ));
    let mut p = Plan::new(format!("SKIP COMMIT IN {}", verb.to_uppercase()), spec);
    p.watch.worktree = true;
    if st.kind == InProgress::Merge {
        p.block("a merge has a single step; continue or abort it");
    }
    describe(git, &mut p, &st)?;
    if let Some(c) = &st.current
        && let Ok(info) = repo::commit_info(git, c)
    {
        p.item("Commit dropped", commit_line(&info), Tone::Danger);
    }
    p.item(
        "Edits to this step",
        "discarded (kept in a backup)",
        Tone::Warn,
    );
    p.destructive = true;
    p.undo(format!(
        "undo the original {verb} from history to get the skipped commit back"
    ));
    let kind = st.kind;
    p.run(move |git, progress| {
        let editor = rebase::continue_editor(git)?;
        let env = [("GIT_EDITOR", editor.as_str())];
        let mut o = run_sequencer(git, &[kind.verb(), "--skip"], &env, progress)?;
        if !o.stopped {
            o.message = format!("{} finished", kind.verb());
        }
        Ok(o)
    });
    Ok(p)
}
