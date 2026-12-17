//! Which build starts: the one that was opened, or a version the user made from it.

use std::path::{Path, PathBuf};

/// Set on a version started through another build; holds the path of that build.
pub const BASE: &str = "GITMUR_BASE";
/// Set to check that a fresh build starts: no window, no user data, and it quits once loaded.
pub const SMOKE: &str = "GITMUR_SMOKE";
/// Starts that may end before the window loads until a version is given up on.
const MAX_FAILED_STARTS: u32 = 2;

pub fn is_smoke() -> bool {
    std::env::var_os(SMOKE).is_some()
}

pub fn program(root: &Path, id: &str) -> PathBuf {
    root.join("versions").join(id).join("gitmur")
}

pub fn active(root: &Path) -> Option<String> {
    let id = std::fs::read_to_string(root.join("active")).ok()?.trim().to_string();
    (!id.is_empty() && program(root, &id).is_file()).then_some(id)
}

/// The version to start instead of `exe`, if any. A version loses its place when it keeps failing
/// to start, and gives way to an `exe` that was built after it.
fn choose(root: &Path, exe: &Path) -> Option<String> {
    let id = active(root)?;
    let built = |p: &Path| p.metadata().and_then(|m| m.modified()).ok();
    if built(&program(root, &id)) <= built(exe) {
        return None;
    }
    let trial = root.join("trial");
    let failed = std::fs::read_to_string(&trial).ok().and_then(|t| t.trim().strip_prefix(&id)?.trim().parse().ok()).unwrap_or(0);
    if failed >= MAX_FAILED_STARTS {
        let _ = std::fs::remove_file(root.join("active"));
        let _ = std::fs::remove_file(trial);
        return None;
    }
    std::fs::write(trial, format!("{id} {}", failed + 1)).ok()?;
    Some(id)
}

/// Replaces this process with the user's version when there is one.
pub fn hand_over(root: &Path) {
    use std::os::unix::process::CommandExt;
    if is_smoke() || std::env::var_os(BASE).is_some() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    if let Some(id) = choose(root, &exe) {
        // Only returns when it could not start; then this build carries on.
        let error = std::process::Command::new(program(root, &id)).args(std::env::args_os().skip(1)).env(BASE, &exe).exec();
        eprintln!("gitmur: could not start the version {id}: {error}");
    }
}

/// The window loaded, so the running version works.
pub fn started(root: &Path) {
    let _ = std::fs::remove_file(root.join("trial"));
}

/// The build that was opened, whether or not it handed over to a version.
pub fn base_exe() -> Option<PathBuf> {
    std::env::var_os(BASE).map(PathBuf::from).or_else(|| std::env::current_exe().ok())
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, SystemTime};

    use super::*;

    fn file(path: &Path, age: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let f = std::fs::File::create(path).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(age)).unwrap();
    }

    #[test]
    fn a_version_runs_until_it_fails_twice_or_a_newer_build_is_opened() {
        let dir = tempfile::tempdir().unwrap();
        let (root, exe) = (dir.path(), dir.path().join("base/gitmur"));
        file(&exe, 100);
        assert_eq!(choose(root, &exe), None);
        file(&program(root, "v1"), 50);
        std::fs::write(root.join("active"), "v1").unwrap();

        assert_eq!(choose(root, &exe).as_deref(), Some("v1"));
        started(root);
        for _ in 0..2 {
            assert_eq!(choose(root, &exe).as_deref(), Some("v1"));
        }
        assert_eq!(choose(root, &exe), None, "two starts never loaded the window");
        assert_eq!(active(root), None);

        std::fs::write(root.join("active"), "v1").unwrap();
        file(&exe, 10);
        assert_eq!(choose(root, &exe), None, "the opened build is newer");
    }
}
