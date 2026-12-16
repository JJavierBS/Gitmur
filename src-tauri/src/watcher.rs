//! Filesystem watcher: turns raw notify events into debounced `repo-changed` events.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use notify::{EventKind, RecursiveMode, Watcher as _};
use tauri::{AppHandle, Emitter};
use gitmur_git::{GraphEngine, Repo};
use gitmur_model::model::RepoChanged;

const QUIET: Duration = Duration::from_millis(250);
const MAX_DELAY: Duration = Duration::from_secs(1);

/// Directories never worth watching; builds and dependency installs would flood the events.
const SKIP_DIRS: &[&str] = &["node_modules", "target", ".venv", "venv", "__pycache__", ".next", ".gradle"];

enum Msg {
    Event(notify::Event),
    Stop,
}

/// Stops the watcher thread when dropped.
pub struct Watcher {
    tx: Sender<Msg>,
}

impl Drop for Watcher {
    fn drop(&mut self) {
        let _ = self.tx.send(Msg::Stop);
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Flags {
    pub refs: bool,
    pub index: bool,
    pub worktree: bool,
}

impl Flags {
    fn any(self) -> bool {
        self.refs || self.index || self.worktree
    }

    fn merge(&mut self, other: Flags) {
        self.refs |= other.refs;
        self.index |= other.index;
        self.worktree |= other.worktree;
    }
}

/// Maps a changed path to the kind of state it affects. Git internals that do not matter
/// (objects, logs, hooks, our own journal) classify as nothing.
pub fn classify(path: &Path, workdir: &Path, git_dir: &Path) -> Flags {
    let mut f = Flags::default();
    if let Ok(rel) = path.strip_prefix(git_dir) {
        let mut parts = rel.components().map(|c| c.as_os_str().to_string_lossy());
        let Some(first) = parts.next() else { return f };
        let name = first.as_ref();
        if name.ends_with(".lock") {
            return f;
        }
        match name {
            "refs" | "packed-refs" | "HEAD" | "rebase-merge" | "rebase-apply" | "sequencer" => f.refs = true,
            "index" => f.index = true,
            _ if name.ends_with("_HEAD") => f.refs = true,
            _ => {}
        }
        return f;
    }
    if let Ok(rel) = path.strip_prefix(workdir) {
        let mut parts = rel.components().map(|c| c.as_os_str().to_string_lossy());
        if parts.any(|p| p == ".git" || SKIP_DIRS.contains(&p.as_ref())) {
            return f;
        }
        f.worktree = true;
    }
    f
}

#[cfg(not(target_os = "macos"))]
fn is_skipped_dir(name: &str) -> bool {
    name == ".git" || SKIP_DIRS.contains(&name)
}

/// inotify has no cheap recursive mode and a node_modules tree can exhaust the watch limit,
/// so on Linux each directory is watched on its own. FSEvents on macOS is recursive for free.
#[cfg(not(target_os = "macos"))]
fn watch_tree(w: &mut notify::RecommendedWatcher, dir: &Path, budget: &mut u32) {
    if *budget == 0 || w.watch(dir, RecursiveMode::NonRecursive).is_err() {
        return;
    }
    *budget -= 1;
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if entry.file_type().is_ok_and(|t| t.is_dir()) && !is_skipped_dir(&name.to_string_lossy()) {
            watch_tree(w, &entry.path(), budget);
        }
    }
}

fn watch_all(w: &mut notify::RecommendedWatcher, workdir: &Path, git_dir: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = w.watch(workdir, RecursiveMode::Recursive);
        // The git dir is normally inside the workdir; a separate one needs its own watch.
        if !git_dir.starts_with(workdir) {
            let _ = w.watch(git_dir, RecursiveMode::Recursive);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut budget = 20_000;
        watch_tree(w, workdir, &mut budget);
        let _ = w.watch(git_dir, RecursiveMode::NonRecursive);
        for sub in ["refs", "rebase-merge", "rebase-apply", "sequencer"] {
            let dir = git_dir.join(sub);
            if dir.is_dir() {
                watch_tree(w, &dir, &mut budget);
            }
        }
    }
}

pub fn start(app: AppHandle, repo: Repo, graph: Arc<GraphEngine>) -> Watcher {
    let (tx, rx) = mpsc::channel::<Msg>();
    let handler_tx = tx.clone();
    std::thread::Builder::new()
        .name("gitmur-watcher".into())
        .spawn(move || run(app, repo, graph, rx, handler_tx))
        .ok();
    Watcher { tx }
}

fn run(app: AppHandle, repo: Repo, graph: Arc<GraphEngine>, rx: mpsc::Receiver<Msg>, tx: Sender<Msg>) {
    let path_key = repo.workdir().to_string_lossy().into_owned();
    // FSEvents reports real paths, so a repository opened through a symlink has to be resolved.
    let real = |p: &Path| -> PathBuf { p.canonicalize().unwrap_or_else(|_| p.to_path_buf()) };
    let workdir = real(repo.workdir());
    let git_dir = real(repo.git_dir());

    let handler = move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            let _ = tx.send(Msg::Event(ev));
        }
    };
    let mut fs_watcher = match notify::recommended_watcher(handler) {
        Ok(w) => w,
        Err(e) => {
            tracing::warn!("cannot watch {}: {e}", workdir.display());
            return;
        }
    };
    watch_all(&mut fs_watcher, &workdir, &git_dir);

    let mut pending = Flags::default();
    let mut first: Option<Instant> = None;
    let mut last = Instant::now();
    loop {
        let msg = match first {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(started) => {
                let due = (last + QUIET).min(started + MAX_DELAY);
                rx.recv_timeout(due.saturating_duration_since(Instant::now()))
            }
        };
        match msg {
            Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => return,
            Ok(Msg::Event(ev)) => {
                if matches!(ev.kind, EventKind::Access(_) | EventKind::Other) {
                    continue;
                }
                let mut flags = Flags::default();
                for p in &ev.paths {
                    flags.merge(classify(p, &workdir, &git_dir));
                    #[cfg(not(target_os = "macos"))]
                    if matches!(ev.kind, EventKind::Create(_)) && flags.worktree && p.is_dir() {
                        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                        if !is_skipped_dir(&name) {
                            watch_tree(&mut fs_watcher, p, &mut 2_000);
                        }
                    }
                }
                if flags.any() {
                    pending.merge(flags);
                    let now = Instant::now();
                    first.get_or_insert(now);
                    last = now;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if !workdir.exists() {
                    return;
                }
                if pending.refs {
                    graph.invalidate(&repo);
                }
                let payload = RepoChanged {
                    path: path_key.clone(),
                    refs: pending.refs,
                    index: pending.index,
                    worktree: pending.worktree,
                };
                let _ = app.emit("repo-changed", payload);
                pending = Flags::default();
                first = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(p: &str) -> Flags {
        classify(Path::new(p), Path::new("/w"), Path::new("/w/.git"))
    }

    #[test]
    fn git_internals() {
        assert!(c("/w/.git/refs/heads/main").refs);
        assert!(c("/w/.git/HEAD").refs);
        assert!(c("/w/.git/packed-refs").refs);
        assert!(c("/w/.git/MERGE_HEAD").refs);
        assert!(c("/w/.git/index").index);
        assert!(!c("/w/.git/index.lock").any());
        assert!(!c("/w/.git/objects/ab/cdef").any());
        assert!(!c("/w/.git/logs/HEAD").any());
        assert!(!c("/w/.git/gitmur/journal.json").any());
    }

    #[test]
    fn worktree() {
        assert!(c("/w/src/main.rs").worktree);
        assert!(!c("/w/node_modules/x/index.js").any());
        assert!(!c("/w/crates/a/target/debug/x").any());
    }
}
