use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::{ForcePush, Tone};

use super::integrate::run_sequencer;
use super::{Plan, commit_list};
use crate::exec;
use crate::journal::{ConfigRestore, Outcome, RemoteRestore, Spec};
use crate::repo::{self, RefPattern, short};
use crate::sim::{self, Replay, Step};

fn remote_refs(remote: &str) -> RefPattern {
    RefPattern::Prefix(format!("refs/remotes/{remote}/"))
}

fn check_remote(git: &Git, p: &mut Plan, remote: &str) -> Result<Option<String>> {
    let url = repo::remote_url(git, remote)?;
    if url.is_none() {
        p.block(format!("there is no remote named {remote}"));
    }
    Ok(url)
}

/// Counts ref changes between two snapshots for a short summary.
fn ref_changes(
    before: &[gitmur_model::model::RefSnapshot],
    after: &[gitmur_model::model::RefSnapshot],
) -> (usize, usize, usize) {
    let (mut added, mut updated, mut removed) = (0, 0, 0);
    for a in after {
        match before
            .iter()
            .find(|b| b.name == a.name)
            .and_then(|b| b.oid.as_ref())
        {
            None if a.oid.is_some() => added += 1,
            Some(old) if a.oid.as_ref() != Some(old) => {
                if a.oid.is_some() {
                    updated += 1
                } else {
                    removed += 1
                }
            }
            _ => {}
        }
    }
    removed += before
        .iter()
        .filter(|b| b.oid.is_some() && !after.iter().any(|a| a.name == b.name))
        .count();
    (added, updated, removed)
}

pub(super) fn fetch(git: &Git, remote: Option<&str>, prune: bool) -> Result<Plan> {
    let all = repo::remotes(git)?;
    let targets: Vec<String> = match remote {
        Some(r) => {
            repo::check_arg("remote", r)?;
            vec![r.to_string()]
        }
        None => all.clone(),
    };
    let label = remote
        .map(str::to_string)
        .unwrap_or_else(|| "ALL REMOTES".into());
    let mut refs: Vec<RefPattern> = targets.iter().map(|r| remote_refs(r)).collect();
    refs.push(RefPattern::Prefix("refs/tags/".into()));
    let mut p = Plan::new(
        format!("FETCH {label}{}", if prune { " (PRUNE)" } else { "" }),
        Spec::new("fetch").refs(refs),
    );
    p.needs_network = true;
    if targets.is_empty() {
        p.block("this repository has no remotes");
    }
    for r in &targets {
        if let Some(url) = check_remote(git, &mut p, r)? {
            p.item("Remote", format!("{r} ({url})"), Tone::Neutral);
        }
    }
    p.item(
        "Changes",
        "remote-tracking branches and tags only; your branches and files are not touched",
        Tone::Good,
    );
    if prune {
        p.item(
            "Prune",
            "deletes remote-tracking branches that no longer exist on the remote",
            Tone::Warn,
        );
    }
    p.undo("undo puts remote-tracking branches and tags back where they were");
    let remote = remote.map(str::to_string);
    let patterns = p.spec.refs.clone();
    p.run(move |git, progress| {
        let before = repo::snapshot(git, &patterns)?;
        let mut args = vec!["fetch", "--progress"];
        if prune {
            args.push("--prune");
        }
        match &remote {
            Some(r) => args.push(r),
            None => args.push("--all"),
        }
        let out = exec::stream(git, &args, &[], progress)?;
        if !out.ok() {
            return Err(network_error(&args, &out.stderr));
        }
        let after = repo::snapshot(git, &patterns)?;
        let (a, u, r) = ref_changes(&before, &after);
        Ok(Outcome::done(if a + u + r == 0 {
            "already up to date".to_string()
        } else {
            format!("{a} new, {u} updated, {r} removed")
        }))
    });
    Ok(p)
}

fn network_error(args: &[&str], stderr: &str) -> gitmur_model::Error {
    let lower = stderr.to_lowercase();
    if lower.contains("could not resolve host")
        || lower.contains("could not read from remote")
        || lower.contains("connection")
        || lower.contains("authentication failed")
        || lower.contains("terminal prompts disabled")
    {
        gitmur_model::Error::Network(stderr.trim().lines().last().unwrap_or("").to_string())
    } else {
        exec::git_error(args, stderr, "")
    }
}

pub(super) fn pull(git: &Git, rebase: bool) -> Result<Plan> {
    let head = repo::head(git)?;
    let branch = head.branch().map(str::to_string);
    let mut refs: Vec<RefPattern> = head
        .symbolic
        .iter()
        .map(|s| RefPattern::Exact(s.clone()))
        .collect();
    let upstream = match &branch {
        Some(b) => repo::upstream(git, b)?,
        None => None,
    };
    let remote = branch.as_deref().and_then(|b| {
        repo::config_entries(git, &format!("branch.{b}.remote"))
            .ok()
            .and_then(|v| v.into_iter().next().map(|(_, v)| v))
    });
    if let Some(r) = &remote {
        refs.push(remote_refs(r));
    }
    let mode = if rebase { "REBASE" } else { "MERGE" };
    let mut p = Plan::new(
        format!("PULL INTO {} ({mode})", head.label()),
        Spec::new("pull").refs(refs).move_worktree(),
    );
    p.needs_network = true;
    p.watch.worktree = true;
    if branch.is_none() {
        p.block("HEAD is detached; check out a branch to pull into");
    }
    if let Some(reason) = repo::blocked_by_progress(git)? {
        p.block(reason);
    }
    let Some(up) = upstream else {
        if branch.is_some() {
            p.block(format!(
                "{} has no upstream; push with set upstream or configure one first",
                head.label()
            ));
        }
        return Ok(p);
    };
    let upn = repo::short_ref(&up).to_string();
    p.item(
        "From",
        format!("{upn} (as of the last fetch; the remote may have moved)"),
        Tone::Neutral,
    );
    let Some(tip) = head.oid.clone() else {
        return Ok(p);
    };
    let up_oid = repo::resolve_commit(git, &up)?;
    let incoming = repo::commits(git, &[&format!("{tip}..{up_oid}")])?;
    let local = repo::commits(git, &[&format!("{up_oid}..{tip}")])?;
    p.item(
        "Incoming commits",
        format!("{} known so far", incoming.len()),
        Tone::Neutral,
    );
    let status = repo::status(git)?;
    if local.is_empty() {
        p.item("Result", "fast-forward", Tone::Good);
        if !incoming.is_empty() {
            let touched = repo::changed_paths(git, &tip, &up_oid)?;
            overlap_block(&mut p, &status, &touched);
        }
    } else if rebase {
        p.item(
            "Result",
            format!("rebases {} local commits onto {upn}", local.len()),
            Tone::Warn,
        );
        let replay = repo::replay_list(git, &up_oid, &tip)?;
        let steps: Vec<Step<'_>> = replay
            .iter()
            .map(|c| Step {
                commit: c,
                meld: false,
            })
            .collect();
        match sim::replay(git, &up_oid, &steps)? {
            Replay::Clean => p.item("Conflicts", "none predicted", Tone::Good),
            Replay::Conflict { at, files, .. } => {
                let n: Vec<&str> = files.iter().map(String::as_str).collect();
                p.item(
                    "Conflicts",
                    format!(
                        "predicted at {} in {}",
                        super::commit_line(&at),
                        repo::list_preview(&n, 5)
                    ),
                    Tone::Danger,
                )
            }
            Replay::Unavailable => p.item(
                "Conflicts",
                "cannot be predicted with this git version",
                Tone::Warn,
            ),
        }
        if !status.is_clean() {
            p.item(
                "Stash needed",
                "yes: pull with rebase needs a clean working tree",
                Tone::Warn,
            );
            p.block("commit or stash your changes before pulling with rebase");
        } else {
            p.carried_changes(&status);
        }
    } else {
        p.item(
            "Result",
            format!(
                "creates a merge commit joining {} local commits with {upn}",
                local.len()
            ),
            Tone::Neutral,
        );
        match sim::merge(git, &tip, &up_oid, None)? {
            Some(s) if s.clean() => p.item("Conflicts", "none predicted", Tone::Good),
            Some(s) => {
                let n: Vec<&str> = s.conflicts.iter().map(String::as_str).collect();
                p.item(
                    "Conflicts",
                    format!("predicted in {}", repo::list_preview(&n, 5)),
                    Tone::Danger,
                )
            }
            None => p.item(
                "Conflicts",
                "cannot be predicted with this git version",
                Tone::Warn,
            ),
        }
        let base = repo::merge_base(git, &tip, &up_oid)?.unwrap_or_else(|| tip.clone());
        let touched = repo::changed_paths(git, &base, &up_oid)?;
        overlap_block(&mut p, &status, &touched);
    }
    p.undo(format!(
        "undo moves {} back to {} and restores {upn}",
        head.label(),
        short(&tip)
    ));
    p.run(move |git, progress| {
        let args = [
            "pull",
            "--progress",
            "--no-edit",
            if rebase { "--rebase" } else { "--no-rebase" },
        ];
        match run_sequencer(git, &args, &[], progress) {
            Ok(mut o) => {
                if !o.stopped {
                    o.message = "pulled".into();
                }
                Ok(o)
            }
            Err(gitmur_model::Error::Git(m)) => Err(network_error(&args, &m)),
            Err(e) => Err(e),
        }
    });
    Ok(p)
}

fn overlap_block(p: &mut Plan, status: &repo::Status, touched: &[String]) {
    let dirty = status.dirty_paths();
    let hit: Vec<&str> = touched
        .iter()
        .map(String::as_str)
        .filter(|t| dirty.contains(t))
        .collect();
    if hit.is_empty() {
        p.carried_changes(status);
    } else {
        p.block(format!(
            "local changes to {} would be overwritten; commit or stash them first",
            repo::list_preview(&hit, 3)
        ));
    }
}

pub(super) fn push(
    git: &Git,
    remote: &str,
    branch: &str,
    force: ForcePush,
    set_upstream: bool,
) -> Result<Plan> {
    repo::check_arg("remote", remote)?;
    repo::check_arg("branch", branch)?;
    let local_ref = format!("refs/heads/{branch}");
    let tracking = format!("refs/remotes/{remote}/{branch}");
    let title = match force {
        ForcePush::WithLease => format!("FORCE-PUSH {branch} TO {remote} (WITH LEASE)"),
        ForcePush::None => format!("PUSH {branch} TO {remote}"),
    };
    let mut p = Plan::new(
        title,
        Spec::new("push").refs(vec![RefPattern::Exact(tracking.clone())]),
    );
    p.needs_network = true;
    let url = check_remote(git, &mut p, remote)?;
    if let Some(u) = &url {
        p.item("Remote", format!("{remote} ({u})"), Tone::Neutral);
    }
    let Some(local) = repo::ref_oid(git, &local_ref)? else {
        p.block(format!("there is no local branch named {branch}"));
        return Ok(p);
    };
    let remote_tip = repo::ref_oid(git, &tracking)?;
    match &remote_tip {
        None => {
            let new = repo::commits(git, &[&local, "--not", &format!("--remotes={remote}")])?;
            p.item(
                "Remote branch",
                format!("does not exist yet; creates {remote}/{branch}"),
                Tone::Neutral,
            );
            p.item(
                "Commits to push",
                format!(
                    "{}{}",
                    new.len(),
                    if new.is_empty() {
                        String::new()
                    } else {
                        format!(": {}", commit_list(&new, 3))
                    }
                ),
                Tone::Neutral,
            );
        }
        Some(rt) => {
            let ahead = repo::commits(git, &[&format!("{rt}..{local}")])?;
            let behind = repo::commits(git, &[&format!("{local}..{rt}")])?;
            if ahead.is_empty() && behind.is_empty() {
                p.block(format!(
                    "nothing to push; {branch} matches {remote}/{branch}"
                ));
            }
            p.item(
                "Commits to push",
                format!(
                    "{}{}",
                    ahead.len(),
                    if ahead.is_empty() {
                        String::new()
                    } else {
                        format!(": {}", commit_list(&ahead, 3))
                    }
                ),
                Tone::Neutral,
            );
            if behind.is_empty() {
                p.item("Fast-forward", "yes", Tone::Good);
            } else {
                p.item(
                    "Upstream divergence",
                    format!(
                        "{remote}/{branch} has {} not in {branch}",
                        repo::plural(behind.len(), "commit", "commits")
                    ),
                    Tone::Warn,
                );
                match force {
                    ForcePush::None => {
                        p.item(
                            "Force-push needed",
                            "yes: pull first, or push with force-with-lease",
                            Tone::Danger,
                        );
                        if !ahead.is_empty() || behind.is_empty() {
                            p.block(format!(
                                "{remote}/{branch} has {} you do not have; pull first or force-push with lease",
                                repo::plural(behind.len(), "commit", "commits")
                            ));
                        } else {
                            p.block(format!(
                                "{branch} is behind {remote}/{branch}; there is nothing to push"
                            ));
                        }
                    }
                    ForcePush::WithLease => {
                        p.item(
                            "Overwrites on remote",
                            format!("{}: {}", behind.len(), commit_list(&behind, 3)),
                            Tone::Danger,
                        );
                        p.item(
                            "Lease",
                            format!(
                                "only if {remote}/{branch} is still at {} (your last fetch)",
                                short(rt)
                            ),
                            Tone::Neutral,
                        );
                        p.destructive = true;
                    }
                }
            }
        }
    }
    let current_up = repo::upstream(git, branch)?;
    if set_upstream {
        p.item(
            "Upstream",
            format!("{branch} will track {remote}/{branch}"),
            Tone::Neutral,
        );
    } else if current_up.is_none() {
        p.item(
            "Upstream",
            "not set; enable set upstream to track the remote branch",
            Tone::Neutral,
        );
    }
    p.item("Network", format!("contacts {remote}"), Tone::Neutral);
    p.undo(match &remote_tip {
        Some(rt) => format!(
            "undo force-pushes {remote}/{branch} back to {} (needs network)",
            short(rt)
        ),
        None => format!("undo deletes {remote}/{branch} on the remote (needs network)"),
    });
    p.spec.restore.remote = Some(RemoteRestore {
        remote: remote.to_string(),
        branch: branch.to_string(),
        old: remote_tip.clone(),
        new: Some(local.clone()),
    });
    let (remote, branch) = (remote.to_string(), branch.to_string());
    p.run(move |git, progress| {
        let refspec = format!("{local}:refs/heads/{branch}");
        let lease = format!("--force-with-lease=refs/heads/{branch}:{}", remote_tip.clone().unwrap_or_default());
        let mut args = vec!["push", "--progress", "--porcelain"];
        if force == ForcePush::WithLease {
            args.push(&lease);
        }
        args.push(&remote);
        args.push(&refspec);
        let out = exec::stream(git, &args, &[], progress)?;
        if !out.ok() {
            let detail = format!("{}\n{}", out.stderr, out.stdout_str());
            if detail.contains("stale info") || detail.contains("[rejected]") {
                return Err(gitmur_model::Error::Blocked(format!(
                    "{remote}/{branch} changed on the remote since your last fetch; fetch and review before pushing"
                )));
            }
            return Err(network_error(&args, &detail));
        }
        // An explicit oid refspec does not update the remote-tracking ref by itself.
        exec::run(git, &["update-ref", "-m", "push", &format!("refs/remotes/{remote}/{branch}"), &local])?;
        if set_upstream {
            exec::run(git, &["branch", &format!("--set-upstream-to={remote}/{branch}"), &branch])?;
        }
        Ok(Outcome::done(format!("pushed {branch} to {remote}")))
    });
    Ok(p)
}

pub(super) fn delete_branch(git: &Git, remote: &str, branch: &str) -> Result<Plan> {
    repo::check_arg("remote", remote)?;
    repo::check_arg("branch", branch)?;
    let tracking = format!("refs/remotes/{remote}/{branch}");
    let mut p = Plan::new(
        format!("DELETE REMOTE BRANCH {remote}/{branch}"),
        Spec::new("deleteRemoteBranch").refs(vec![RefPattern::Exact(tracking.clone())]),
    );
    p.needs_network = true;
    p.destructive = true;
    check_remote(git, &mut p, remote)?;
    let tip = repo::ref_oid(git, &tracking)?;
    match &tip {
        Some(t) => {
            let info = repo::commit_info(git, t)?;
            p.item(
                "Remote tip",
                format!("{} {} (as of the last fetch)", short(t), info.summary),
                Tone::Neutral,
            );
            let only_there = repo::commits(git, &[t, "--not", "--branches", "--tags"])?;
            if only_there.is_empty() {
                p.item(
                    "Commits only there",
                    "none: every commit is also in a local branch or tag",
                    Tone::Good,
                );
            } else {
                p.item(
                    "Commits only there",
                    format!("{}: {}", only_there.len(), commit_list(&only_there, 3)),
                    Tone::Danger,
                );
            }
            p.undo(format!(
                "undo pushes {} back to {remote}/{branch} (needs network)",
                short(t)
            ));
            p.spec.restore.remote = Some(RemoteRestore {
                remote: remote.into(),
                branch: branch.into(),
                old: Some(t.clone()),
                new: None,
            });
        }
        None => {
            p.item(
                "Remote tip",
                "unknown locally; fetch first to see what it holds",
                Tone::Warn,
            );
            p.spec = p
                .spec
                .clone()
                .not_undoable("the deleted tip was not known locally");
            p.undo("undo is not available: the branch tip was never fetched");
        }
    }
    p.item("Network", format!("contacts {remote}"), Tone::Neutral);
    let (remote, branch) = (remote.to_string(), branch.to_string());
    p.run(move |git, progress| {
        let args = ["push", "--progress", &remote, "--delete", &branch];
        let out = exec::stream(git, &args, &[], progress)?;
        if !out.ok() {
            return Err(network_error(&args, &out.stderr));
        }
        let _ = exec::output(
            git,
            &[
                "update-ref",
                "-d",
                &format!("refs/remotes/{remote}/{branch}"),
            ],
            &[],
            None,
        )?;
        Ok(Outcome::done(format!("deleted {remote}/{branch}")))
    });
    Ok(p)
}

pub(super) fn add_remote(git: &Git, name: &str, url: &str) -> Result<Plan> {
    repo::check_arg("remote name", name)?;
    repo::check_arg("remote url", url)?;
    let mut spec = Spec::new("addRemote");
    spec.restore.config = Some(ConfigRestore {
        remove_remote: Some(name.to_string()),
        entries: Vec::new(),
    });
    let mut p = Plan::new(format!("ADD REMOTE {name}"), spec);
    if repo::remote_url(git, name)?.is_some() {
        p.block(format!("a remote named {name} already exists"));
    }
    if !repo::valid_ref_name(git, &format!("refs/remotes/{name}/x"))? {
        p.block(format!("'{name}' is not a valid remote name"));
    }
    p.item("URL", url.to_string(), Tone::Neutral);
    p.item(
        "Network",
        "none now; fetch to download its branches",
        Tone::Good,
    );
    p.undo(format!("undo removes {name}"));
    let (name, url) = (name.to_string(), url.to_string());
    p.run(move |git, _| {
        exec::run(git, &["remote", "add", &name, &url])?;
        Ok(Outcome::done(format!("added remote {name}")))
    });
    Ok(p)
}

pub(super) fn remove_remote(git: &Git, name: &str) -> Result<Plan> {
    repo::check_arg("remote name", name)?;
    let mut spec = Spec::new("removeRemote").refs(vec![remote_refs(name)]);
    let mut p = Plan::new(format!("REMOVE REMOTE {name}"), Spec::default());
    let Some(url) = repo::remote_url(git, name)? else {
        p.block(format!("there is no remote named {name}"));
        p.spec = spec;
        return Ok(p);
    };
    p.item("URL", url, Tone::Neutral);
    let tracking = repo::snapshot(git, &[remote_refs(name)])?;
    p.item(
        "Remote-tracking branches removed",
        tracking.len().to_string(),
        Tone::Warn,
    );
    let mut entries = repo::config_entries(git, &format!("remote.{name}."))?;
    let mut tracking_branches = Vec::new();
    for (k, v) in repo::config_entries(git, "branch.")? {
        if k.ends_with(".remote") && v == name {
            let b = k
                .trim_start_matches("branch.")
                .trim_end_matches(".remote")
                .to_string();
            entries.extend(repo::config_entries(git, &format!("branch.{b}."))?);
            tracking_branches.push(b);
        }
    }
    entries.dedup();
    if !tracking_branches.is_empty() {
        let n: Vec<&str> = tracking_branches.iter().map(String::as_str).collect();
        p.item("Lose their upstream", repo::list_preview(&n, 5), Tone::Warn);
    }
    p.item("On the server", "nothing changes", Tone::Good);
    spec.restore.config = Some(ConfigRestore {
        remove_remote: None,
        entries,
    });
    p.spec = spec;
    p.undo(format!(
        "undo re-adds {name} with its settings and remote-tracking branches"
    ));
    let name = name.to_string();
    p.run(move |git, _| {
        exec::run(git, &["remote", "remove", &name])?;
        Ok(Outcome::done(format!("removed remote {name}")))
    });
    Ok(p)
}
