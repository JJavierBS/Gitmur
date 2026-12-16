//! Takes over the undo history a repository kept under the app's former name.

use gitmur_model::Result;
use gitmur_model::cli::Git;

use crate::exec;
use crate::repo;

const FORMER_REFS: &str = "refs/visor/";

/// Moves `<git-dir>/visor` and `refs/visor/*` to the current name. Does nothing when there is no
/// former history or a current one already exists.
pub fn adopt(git: &Git) -> Result<()> {
    let dir = repo::git_dir(git)?;
    let (old, new) = (dir.join("visor"), dir.join("gitmur"));
    if !old.is_dir() || new.exists() {
        return Ok(());
    }
    // Refs first: if this stops halfway, the history is still where the next run looks for it.
    let refs = exec::run(git, &["for-each-ref", "--format=%(objectname) %(refname)", FORMER_REFS])?;
    let mut stdin = String::new();
    for (oid, name) in refs.lines().filter_map(|l| l.split_once(' ')) {
        let rest = &name[FORMER_REFS.len()..];
        stdin.push_str(&format!("update refs/gitmur/{rest} {oid}\ndelete {name} {oid}\n"));
    }
    if !stdin.is_empty() {
        exec::run_input(git, &["update-ref", "--stdin"], &[], stdin.as_bytes())?;
    }
    std::fs::rename(old, new)?;
    Ok(())
}
