use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::Tone;

use super::{Plan, commit_line};
use crate::exec;
use crate::journal::{Outcome, Spec};
use crate::repo::{self, RefPattern, short};

pub(super) fn create(git: &Git, name: &str, target: &str, message: Option<&str>) -> Result<Plan> {
    repo::check_arg("tag name", name)?;
    repo::check_arg("tag target", target)?;
    let full = format!("refs/tags/{name}");
    let mut p = Plan::new(
        format!(
            "TAG {} AS {name}",
            if target.len() >= 40 {
                short(target)
            } else {
                target
            }
        ),
        Spec::new("createTag").refs(vec![RefPattern::Exact(full.clone())]),
    );
    if !repo::valid_ref_name(git, &full)? {
        p.block(format!("'{name}' is not a valid tag name"));
    } else if repo::ref_exists(git, &full)? {
        p.block(format!("a tag named {name} already exists"));
    }
    let oid = repo::resolve_commit(git, target)?;
    p.item(
        "Points at",
        commit_line(&repo::commit_info(git, &oid)?),
        Tone::Neutral,
    );
    p.item(
        "Kind",
        match message {
            Some(_) => "annotated (with message)",
            None => "lightweight",
        },
        Tone::Neutral,
    );
    p.item(
        "Remote",
        "not pushed; push tags separately to share it",
        Tone::Neutral,
    );
    p.undo(format!("undo deletes {name}"));
    let name = name.to_string();
    let message = message.map(str::to_string);
    p.run(move |git, _| {
        match &message {
            Some(m) => exec::run(git, &["tag", "-a", "-m", m, &name, &oid])?,
            None => exec::run(git, &["tag", &name, &oid])?,
        };
        Ok(Outcome::done(format!("tagged {} as {name}", short(&oid))))
    });
    Ok(p)
}

pub(super) fn delete(git: &Git, name: &str) -> Result<Plan> {
    repo::check_arg("tag name", name)?;
    let full = format!("refs/tags/{name}");
    let mut p = Plan::new(
        format!("DELETE TAG {name}"),
        Spec::new("deleteTag").refs(vec![RefPattern::Exact(full.clone())]),
    );
    let Some(obj) = repo::ref_oid(git, &full)? else {
        p.block(format!("there is no tag named {name}"));
        return Ok(p);
    };
    if let Some(c) = repo::ref_oid(git, &format!("{full}^{{commit}}"))? {
        p.item(
            "Points at",
            commit_line(&repo::commit_info(git, &c)?),
            Tone::Neutral,
        );
    }
    p.item(
        "Remote",
        "copies already pushed stay on the remote",
        Tone::Warn,
    );
    p.undo(format!("undo recreates {name} ({})", short(&obj)));
    let name = name.to_string();
    p.run(move |git, _| {
        exec::run(git, &["tag", "-d", &name])?;
        Ok(Outcome::done(format!("deleted tag {name}")))
    });
    Ok(p)
}
