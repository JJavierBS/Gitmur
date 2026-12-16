//! Index writes: whole paths, single lines, and commits. Each is journaled;
//! staging undo restores the previous index, commit undo moves the branch back
//! (a soft reset) and leaves the committed changes staged.

use gitmur_model::cli::Git;
use gitmur_model::model::{DiffSource, LineSelection};
use gitmur_model::{Error, Result};

use crate::ExecResult;
use crate::exec;
use crate::journal::{self, Outcome, Spec};
use crate::lines;
use crate::repo::{self, RefPattern, short};

/// Context lines used when the caller does not say otherwise (git's default).
pub const DEFAULT_CONTEXT: u32 = 3;

fn index_spec(kind: &'static str) -> Spec {
    let mut s = Spec::new(kind);
    s.restore.track_index = true;
    s
}

fn no_progress(_: &str) {}

pub(crate) fn is_untracked(git: &Git, path: &str) -> Result<bool> {
    let tracked = exec::output(git, &["ls-files", "--error-unmatch", "--", path], &[], None)?.ok();
    Ok(!tracked && git.workdir().join(path).exists())
}

/// Raw `git diff` bytes for one path, as the UI shows it.
pub(crate) fn raw_diff(git: &Git, path: &str, source: DiffSource, context: u32) -> Result<Vec<u8>> {
    repo::check_path(path)?;
    let u = format!("-U{context}");
    let out = match source {
        DiffSource::Unstaged if is_untracked(git, path)? => {
            let o = exec::output(
                git,
                &[
                    "diff",
                    "--no-index",
                    "--no-color",
                    "--no-ext-diff",
                    &u,
                    "--",
                    "/dev/null",
                    path,
                ],
                &[],
                None,
            )?;
            if o.status > 1 {
                return Err(exec::git_error(&["diff"], &o.stderr, ""));
            }
            o
        }
        DiffSource::Unstaged => exec::output(
            git,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-renames",
                &u,
                "--",
                path,
            ],
            &[],
            None,
        )?
        .into_result(&["diff"])?,
        DiffSource::Staged => exec::output(
            git,
            &[
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--no-renames",
                &u,
                "--",
                path,
            ],
            &[],
            None,
        )?
        .into_result(&["diff"])?,
    };
    Ok(out.stdout)
}

fn paths_title(verb: &str, paths: &[String]) -> String {
    let p: Vec<&str> = paths.iter().map(String::as_str).collect();
    format!("{verb} {}", repo::list_preview(&p, 3))
}

/// Stages whole paths: modified, deleted and untracked files alike.
pub fn stage(git: &Git, paths: &[String]) -> Result<ExecResult> {
    if paths.is_empty() {
        return Err(Error::Invalid("no paths to stage".into()));
    }
    for p in paths {
        repo::check_path(p)?;
    }
    let paths = paths.to_vec();
    let title = paths_title("STAGE", &paths);
    journal::journaled(
        git,
        &title,
        index_spec("stage"),
        Box::new(move |git, _| {
            let mut args = vec!["add", "-A", "--"];
            args.extend(paths.iter().map(String::as_str));
            exec::run(git, &args)?;
            Ok(Outcome::done(format!(
                "staged {}",
                repo::plural(paths.len(), "path", "paths")
            )))
        }),
        &mut no_progress,
    )
}

/// Staged renames whose new path is in `paths`: their old path must be
/// unstaged too, or the deletion half would stay staged.
fn rename_sources(git: &Git, paths: &[String]) -> Result<Vec<String>> {
    if repo::head(git)?.unborn() {
        return Ok(Vec::new());
    }
    let out = exec::run(git, &["diff", "--cached", "-M", "--name-status", "-z"])?;
    let mut parts = out.split('\0');
    let mut extra = Vec::new();
    while let Some(status) = parts.next() {
        if status.starts_with('R') || status.starts_with('C') {
            let (Some(old), Some(new)) = (parts.next(), parts.next()) else {
                break;
            };
            if status.starts_with('R')
                && paths.iter().any(|p| p == new)
                && !paths.iter().any(|p| p == old)
            {
                extra.push(old.to_string());
            }
        } else if !status.is_empty() {
            parts.next();
        }
    }
    Ok(extra)
}

/// Removes paths from the index, keeping the working-tree files.
pub fn unstage(git: &Git, paths: &[String]) -> Result<ExecResult> {
    if paths.is_empty() {
        return Err(Error::Invalid("no paths to unstage".into()));
    }
    for p in paths {
        repo::check_path(p)?;
    }
    let mut all = paths.to_vec();
    all.extend(rename_sources(git, paths)?);
    let unborn = repo::head(git)?.unborn();
    let title = paths_title("UNSTAGE", paths);
    journal::journaled(
        git,
        &title,
        index_spec("unstage"),
        Box::new(move |git, _| {
            let mut args = if unborn {
                vec!["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--"]
            } else {
                vec!["reset", "-q", "--"]
            };
            args.extend(all.iter().map(String::as_str));
            let out = exec::output(git, &args, &[], None)?;
            // `git reset` exits 1 when unstaged changes remain; that is not a failure.
            if !out.ok() && !(out.status == 1 && out.stderr.trim().is_empty()) {
                return Err(exec::git_error(&args, &out.stderr, ""));
            }
            Ok(Outcome::done(format!(
                "unstaged {}",
                repo::plural(all.len(), "path", "paths")
            )))
        }),
        &mut no_progress,
    )
}

fn apply_selection(
    git: &Git,
    sel: &LineSelection,
    context: u32,
    kind: &'static str,
) -> Result<ExecResult> {
    let (expected, reverse, verb) = match kind {
        "stageLines" => (DiffSource::Unstaged, false, "STAGE"),
        _ => (DiffSource::Staged, true, "UNSTAGE"),
    };
    if sel.source != expected {
        return Err(Error::Invalid(format!(
            "{} works on {} lines",
            verb.to_lowercase(),
            if expected == DiffSource::Unstaged {
                "unstaged"
            } else {
                "staged"
            }
        )));
    }
    let diff = raw_diff(git, &sel.path, sel.source, context)?;
    let file = lines::parse(&diff).ok_or_else(|| {
        Error::Invalid(format!(
            "{} has no changes to {}",
            sel.path,
            verb.to_lowercase()
        ))
    })?;
    let patch = lines::build_patch(&file, &sel.path, sel.hunk as usize, &sel.lines, reverse)?;
    let title = format!("{verb} SELECTED LINES IN {}", sel.path);
    journal::journaled(
        git,
        &title,
        index_spec(kind),
        Box::new(move |git, _| {
            let mut args = vec!["apply", "--cached", "--whitespace=nowarn"];
            if reverse {
                args.push("--reverse");
            }
            args.push("-");
            exec::run_input(git, &args, &[], &patch)?;
            Ok(Outcome::done(format!(
                "{}d selected lines",
                verb.to_lowercase()
            )))
        }),
        &mut no_progress,
    )
}

/// Stages the selected lines of an unstaged diff produced with `context` lines.
pub fn stage_lines(git: &Git, sel: &LineSelection, context: u32) -> Result<ExecResult> {
    apply_selection(git, sel, context, "stageLines")
}

/// Unstages the selected lines of a staged diff produced with `context` lines.
pub fn unstage_lines(git: &Git, sel: &LineSelection, context: u32) -> Result<ExecResult> {
    apply_selection(git, sel, context, "unstageLines")
}

/// Commits the index (or amends HEAD). Hooks and signing follow the user's config.
pub fn commit(git: &Git, message: &str, amend: bool) -> Result<ExecResult> {
    if message.trim().is_empty() {
        return Err(Error::Invalid("the commit message is empty".into()));
    }
    let head = repo::head(git)?;
    if amend && head.unborn() {
        return Err(Error::Invalid("there is no commit to amend yet".into()));
    }
    if !repo::unmerged_paths(git)?.is_empty() {
        return Err(Error::Blocked(
            "resolve and stage every conflicted file before committing".into(),
        ));
    }
    let progress = repo::in_progress(git)?;
    let nothing_staged = if head.unborn() {
        exec::run(git, &["ls-files"])?.trim().is_empty()
    } else {
        exec::output(git, &["diff", "--cached", "--quiet"], &[], None)?.ok()
    };
    if nothing_staged && !amend && progress != Some(repo::InProgress::Merge) {
        return Err(Error::Blocked("nothing is staged to commit".into()));
    }
    let mut spec = Spec::new(if amend { "amend" } else { "commit" }).refs(
        head.symbolic
            .iter()
            .map(|s| RefPattern::Exact(s.clone()))
            .collect(),
    );
    spec.finishes_sequence = progress.is_some();
    let summary = message.lines().next().unwrap_or("").trim();
    let title = if amend {
        format!("AMEND {} WITH \"{summary}\"", head.label())
    } else {
        format!("COMMIT \"{summary}\" ON {}", head.label())
    };
    let message = message.to_string();
    journal::journaled(
        git,
        &title,
        spec,
        Box::new(move |git, _| {
            let mut args = vec!["commit", "-q", "-F", "-"];
            if amend {
                args.push("--amend");
            }
            exec::run_input(git, &args, &[], message.as_bytes())?;
            let oid = repo::ref_oid(git, "HEAD")?.unwrap_or_default();
            Ok(Outcome::done(format!(
                "{} {}",
                if amend { "amended as" } else { "committed" },
                short(&oid)
            )))
        }),
        &mut no_progress,
    )
}
