use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::Tone;

use super::{Plan, overwritten_by_switch};
use crate::exec;
use crate::journal::{ConfigRestore, Outcome, Spec};
use crate::repo::{self, RefPattern, short};

enum Target {
    Branch(String),
    Track { remote_ref: String, local: String },
    Detached(String),
}

fn classify(git: &Git, target: &str) -> Result<(Target, String)> {
    let name = target.strip_prefix("refs/heads/").unwrap_or(target);
    if repo::ref_exists(git, &format!("refs/heads/{name}"))? {
        let oid = repo::resolve_commit(git, &format!("refs/heads/{name}"))?;
        return Ok((Target::Branch(name.to_string()), oid));
    }
    let remote = target.strip_prefix("refs/remotes/").unwrap_or(target);
    let remote_ref = format!("refs/remotes/{remote}");
    if repo::ref_exists(git, &remote_ref)?
        && let Some((_, local)) = remote.split_once('/')
    {
        let oid = repo::resolve_commit(git, &remote_ref)?;
        if repo::ref_exists(git, &format!("refs/heads/{local}"))? {
            let local_oid = repo::resolve_commit(git, &format!("refs/heads/{local}"))?;
            return Ok((Target::Branch(local.to_string()), local_oid));
        }
        return Ok((
            Target::Track {
                remote_ref,
                local: local.to_string(),
            },
            oid,
        ));
    }
    let oid = repo::resolve_commit(git, target)?;
    Ok((Target::Detached(oid.clone()), oid))
}

pub(super) fn checkout(git: &Git, target: &str) -> Result<Plan> {
    repo::check_arg("checkout target", target)?;
    let head = repo::head(git)?;
    let (kind, oid) = classify(git, target)?;
    let info = repo::commit_info(git, &oid)?;
    let title = match &kind {
        Target::Branch(b) => format!("CHECKOUT {b}"),
        Target::Track { remote_ref, local } => {
            format!(
                "CHECKOUT {} AS NEW BRANCH {local}",
                repo::short_ref(remote_ref)
            )
        }
        Target::Detached(_) => format!(
            "CHECKOUT {} (DETACHED)",
            if target.len() >= 40 {
                short(target)
            } else {
                target
            }
        ),
    };
    let mut refs = Vec::new();
    if let Target::Track { local, .. } = &kind {
        refs.push(RefPattern::Exact(format!("refs/heads/{local}")));
    }
    let mut p = Plan::new(title, Spec::new("checkout").refs(refs).move_worktree());
    p.watch.worktree = true;

    let from = match &head.oid {
        Some(o) => format!("{} at {}", head.label(), short(o)),
        None => format!("{} (no commits yet)", head.label()),
    };
    p.item("From", from, Tone::Neutral);
    p.item(
        "To",
        format!("{} {}", short(&oid), info.summary),
        Tone::Neutral,
    );

    match &kind {
        Target::Branch(b) => {
            if head.branch() == Some(b.as_str()) {
                p.block(format!("{b} is already checked out"));
            }
            if let Some(path) = repo::checked_out_elsewhere(git, b)? {
                p.block(format!("{b} is checked out in another worktree at {path}"));
            }
            upstream_item(git, &mut p, b)?;
        }
        Target::Track { remote_ref, local } => {
            p.item(
                "Creates",
                format!(
                    "local branch {local} tracking {}",
                    repo::short_ref(remote_ref)
                ),
                Tone::Neutral,
            );
        }
        Target::Detached(_) => {
            p.item(
                "HEAD becomes",
                "detached: new commits belong to no branch until you create one",
                Tone::Warn,
            );
        }
    }

    if let Some(reason) = repo::blocked_by_progress(git)? {
        p.block(reason);
    }
    let status = repo::status(git)?;
    let overwritten = overwritten_by_switch(git, &status, head.oid.as_deref(), &oid)?;
    if !overwritten.is_empty() {
        let names: Vec<&str> = overwritten.iter().map(String::as_str).collect();
        p.item(
            "Would overwrite",
            repo::list_preview(&names, 5),
            Tone::Danger,
        );
        p.block(format!(
            "local changes to {} would be overwritten; commit or stash them first",
            repo::list_preview(&names, 3)
        ));
    }
    if let Some(h) = &head.oid {
        let n = repo::changed_paths(git, h, &oid)?.len();
        p.item(
            "Files that change",
            repo::plural(n, "file", "files"),
            Tone::Neutral,
        );
    }
    p.carried_changes(&status);

    let back = head
        .oid
        .as_deref()
        .map(|o| format!("{} ({})", head.label(), short(o)))
        .unwrap_or(head.label());
    p.undo(match &kind {
        Target::Track { local, .. } => format!("undo switches back to {back} and deletes {local}"),
        _ => format!("undo switches back to {back}"),
    });
    p.run(move |git, _| {
        match kind {
            Target::Branch(b) => exec::run(git, &["checkout", "-q", &b, "--"])?,
            Target::Track { remote_ref, local } => exec::run(
                git,
                &["checkout", "-q", "-b", &local, "--track", &remote_ref, "--"],
            )?,
            Target::Detached(oid) => exec::run(git, &["checkout", "-q", "--detach", &oid, "--"])?,
        };
        Ok(Outcome::done(format!("now at {}", short(&oid))))
    });
    Ok(p)
}

fn upstream_item(git: &Git, p: &mut Plan, branch: &str) -> Result<()> {
    let Some(up) = repo::upstream(git, branch)? else {
        return Ok(());
    };
    let local = format!("refs/heads/{branch}");
    let ahead = repo::count(git, &[&format!("{up}..{local}")])?;
    let behind = repo::count(git, &[&format!("{local}..{up}")])?;
    let upn = repo::short_ref(&up);
    let (text, tone) = match (ahead, behind) {
        (0, 0) => (format!("up to date with {upn}"), Tone::Good),
        (a, 0) => (format!("{a} ahead of {upn}"), Tone::Neutral),
        (0, b) => (
            format!("{b} behind {upn} (as of the last fetch)"),
            Tone::Warn,
        ),
        (a, b) => (
            format!("diverged from {upn}: {a} ahead, {b} behind"),
            Tone::Warn,
        ),
    };
    p.item("Upstream", text, tone);
    Ok(())
}

pub(super) fn create(git: &Git, name: &str, from: &str, checkout: bool) -> Result<Plan> {
    repo::check_arg("branch name", name)?;
    repo::check_arg("start point", from)?;
    let full = format!("refs/heads/{name}");
    let title = if checkout {
        format!("CREATE BRANCH {name} FROM {from} AND CHECK IT OUT")
    } else {
        format!("CREATE BRANCH {name} FROM {from}")
    };
    let mut spec = Spec::new("createBranch").refs(vec![RefPattern::Exact(full.clone())]);
    if checkout {
        spec = spec.move_worktree();
    }
    let mut p = Plan::new(title, spec);
    p.watch.worktree = checkout;

    if !repo::valid_branch_name(git, name)? {
        p.block(format!("'{name}' is not a valid branch name"));
    } else if repo::ref_exists(git, &full)? {
        p.block(format!("a branch named {name} already exists"));
    }
    let oid = repo::resolve_commit(git, from)?;
    let info = repo::commit_info(git, &oid)?;
    p.item(
        "Starts at",
        format!("{} {}", short(&oid), info.summary),
        Tone::Neutral,
    );
    let remote_ref = format!(
        "refs/remotes/{}",
        from.strip_prefix("refs/remotes/").unwrap_or(from)
    );
    let tracks = !repo::ref_exists(git, &format!("refs/heads/{from}"))?
        && repo::ref_exists(git, &remote_ref)?;
    if tracks {
        p.item(
            "Tracks",
            repo::short_ref(&remote_ref).to_string(),
            Tone::Neutral,
        );
    }
    p.item(
        "Switch to it",
        if checkout { "yes" } else { "no" },
        Tone::Neutral,
    );

    let head = repo::head(git)?;
    if checkout {
        if let Some(reason) = repo::blocked_by_progress(git)? {
            p.block(reason);
        }
        let status = repo::status(git)?;
        let overwritten = overwritten_by_switch(git, &status, head.oid.as_deref(), &oid)?;
        if !overwritten.is_empty() {
            let names: Vec<&str> = overwritten.iter().map(String::as_str).collect();
            p.block(format!(
                "local changes to {} would be overwritten; commit or stash them first",
                repo::list_preview(&names, 3)
            ));
        }
        p.carried_changes(&status);
        p.undo(format!(
            "undo switches back to {} and deletes {name}",
            head.label()
        ));
    } else {
        p.undo(format!("undo deletes {name}"));
    }

    let name = name.to_string();
    p.run(move |git, _| {
        if tracks {
            exec::run(git, &["branch", "--track", &name, &remote_ref])?;
        } else {
            exec::run(git, &["branch", &name, &oid])?;
        }
        if checkout {
            exec::run(git, &["checkout", "-q", &name, "--"])?;
        }
        Ok(Outcome::done(format!("created {name} at {}", short(&oid))))
    });
    Ok(p)
}

pub(super) fn delete(git: &Git, name: &str, force: bool) -> Result<Plan> {
    repo::check_arg("branch name", name)?;
    let full = format!("refs/heads/{name}");
    let title = if force {
        format!("DELETE BRANCH {name} (FORCE)")
    } else {
        format!("DELETE BRANCH {name}")
    };
    let mut spec = Spec::new("deleteBranch").refs(vec![RefPattern::Exact(full.clone())]);
    let mut p = Plan::new(title, Spec::default());

    let Some(oid) = repo::ref_oid(git, &full)? else {
        p.block(format!("there is no local branch named {name}"));
        p.spec = spec;
        return Ok(p);
    };
    let info = repo::commit_info(git, &oid)?;
    p.item(
        "Tip",
        format!("{} {}", short(&oid), info.summary),
        Tone::Neutral,
    );

    let head = repo::head(git)?;
    if head.branch() == Some(name) {
        p.block(format!(
            "{name} is checked out; switch to another branch first"
        ));
    }
    if let Some(path) = repo::checked_out_elsewhere(git, name)? {
        p.block(format!(
            "{name} is checked out in another worktree at {path}"
        ));
    }

    let upstream = repo::upstream(git, name)?;
    // Same rule as `git branch -d`: merged into its upstream, or into HEAD when it has none.
    let base = upstream.clone().or_else(|| head.oid.clone());
    let lost = match &base {
        Some(b) => repo::commits(git, &[&oid, "--not", b])?,
        None => repo::commits(git, &[&oid])?,
    };
    let base_label = upstream
        .as_deref()
        .map(repo::short_ref)
        .unwrap_or("HEAD")
        .to_string();
    if lost.is_empty() {
        p.item(
            "Merged",
            format!("fully merged into {base_label}"),
            Tone::Good,
        );
    } else {
        let other_refs = {
            let exclude = format!("--exclude={name}");
            repo::commits(
                git,
                &[&oid, "--not", &exclude, "--branches", "--remotes", "--tags"],
            )?
        };
        p.item(
            "Unmerged commits",
            format!(
                "{} not in {base_label}: {}",
                lost.len(),
                super::commit_list(&lost, 3)
            ),
            if force { Tone::Danger } else { Tone::Warn },
        );
        if !other_refs.is_empty() {
            p.item(
                "Only on this branch",
                format!(
                    "{} would be reachable only through undo",
                    repo::plural(other_refs.len(), "commit", "commits")
                ),
                Tone::Danger,
            );
        }
        if force {
            p.destructive = !other_refs.is_empty();
        } else {
            p.block(format!(
                "{name} has {} not merged into {base_label}; use force delete to drop them",
                repo::plural(lost.len(), "commit", "commits")
            ));
        }
    }
    if let Some(u) = &upstream {
        p.item(
            "Remote branch",
            format!("{} is not touched", repo::short_ref(u)),
            Tone::Neutral,
        );
    }

    let entries = repo::config_entries(git, &format!("branch.{name}."))?;
    spec.restore.config = Some(ConfigRestore {
        remove_remote: None,
        entries,
    });
    p.spec = spec;
    p.undo(format!("undo recreates {name} at {}", short(&oid)));
    let name = name.to_string();
    p.run(move |git, _| {
        exec::run(git, &["branch", if force { "-D" } else { "-d" }, &name])?;
        Ok(Outcome::done(format!(
            "deleted {name} (was {})",
            short(&oid)
        )))
    });
    Ok(p)
}

pub(super) fn rename(git: &Git, from: &str, to: &str) -> Result<Plan> {
    repo::check_arg("branch name", from)?;
    repo::check_arg("new branch name", to)?;
    let from_ref = format!("refs/heads/{from}");
    let to_ref = format!("refs/heads/{to}");
    let mut spec = Spec::new("renameBranch").refs(vec![
        RefPattern::Exact(from_ref.clone()),
        RefPattern::Exact(to_ref.clone()),
    ]);
    spec.restore.rename = Some((to.to_string(), from.to_string()));
    let mut p = Plan::new(format!("RENAME BRANCH {from} TO {to}"), spec);

    match repo::ref_oid(git, &from_ref)? {
        None => p.block(format!("there is no local branch named {from}")),
        Some(oid) => {
            let info = repo::commit_info(git, &oid)?;
            p.item(
                "Tip",
                format!("{} {}", short(&oid), info.summary),
                Tone::Neutral,
            );
        }
    }
    if !repo::valid_branch_name(git, to)? {
        p.block(format!("'{to}' is not a valid branch name"));
    } else if repo::ref_exists(git, &to_ref)? {
        p.block(format!("a branch named {to} already exists"));
    }
    if let Some(u) = repo::upstream(git, from)? {
        p.item(
            "Upstream",
            format!(
                "still {}; the remote branch keeps its name",
                repo::short_ref(&u)
            ),
            Tone::Neutral,
        );
    }
    if repo::head(git)?.branch() == Some(from) {
        p.item("HEAD", format!("follows the rename to {to}"), Tone::Neutral);
    }
    p.undo(format!("undo renames {to} back to {from}"));
    let (from, to) = (from.to_string(), to.to_string());
    p.run(move |git, _| {
        exec::run(git, &["branch", "-m", &from, &to])?;
        Ok(Outcome::done(format!("renamed {from} to {to}")))
    });
    Ok(p)
}
