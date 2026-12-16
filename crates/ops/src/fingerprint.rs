//! What a clearance's read-back depended on. If any of it moved between plan
//! and execute, the read-back is no longer true and the clearance is stale.

use std::hash::{DefaultHasher, Hash, Hasher};

use gitmur_model::Result;
use gitmur_model::cli::Git;

use crate::exec;
use crate::repo::{self, RefPattern};

#[derive(Debug, Clone, Default)]
pub(crate) struct Watch {
    pub refs: Vec<RefPattern>,
    pub worktree: bool,
    pub stash: bool,
}

pub(crate) fn compute(git: &Git, watch: &Watch) -> Result<u64> {
    let mut h = DefaultHasher::new();
    let head = repo::head(git)?;
    head.symbolic.hash(&mut h);
    head.oid.hash(&mut h);
    for r in repo::snapshot(git, &watch.refs)? {
        r.name.hash(&mut h);
        r.oid.hash(&mut h);
    }
    exec::output(git, &["ls-files", "--stage", "-z"], &[], None)?
        .stdout
        .hash(&mut h);
    repo::in_progress(git)?.map(|p| p.verb()).hash(&mut h);
    if watch.worktree {
        exec::output(
            git,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
            &[],
            None,
        )?
        .stdout
        .hash(&mut h);
    }
    if watch.stash {
        repo::stash_oids(git)?.hash(&mut h);
    }
    Ok(h.finish())
}
