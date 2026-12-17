use std::collections::HashMap;
use std::ops::Deref;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use gitmur_forge::{Forges, Store};
use gitmur_git::{GraphEngine, Repo};
use gitmur_model::{Error, Result};
use gitmur_ops::Ops;

use crate::customize::Customize;
use crate::merge::PendingMerges;
use crate::terminal::Terminals;
use crate::watcher::Watcher;

pub struct Inner {
    pub graph: Arc<GraphEngine>,
    pub ops: Ops,
    pub store: Arc<Store>,
    pub forges: Forges,
    pub merges: PendingMerges,
    pub terminals: Terminals,
    pub customize: Customize,
    repos: Mutex<HashMap<String, Repo>>,
    watchers: Mutex<HashMap<String, Watcher>>,
}

/// Cheap to clone so commands can move it into blocking tasks.
#[derive(Clone)]
pub struct AppState(Arc<Inner>);

impl Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl AppState {
    pub fn new(store: Arc<Store>, customize: Customize) -> Self {
        Self(Arc::new(Inner {
            graph: Arc::new(GraphEngine::new()),
            ops: Ops::new(),
            forges: Forges::new(store.clone()),
            store,
            merges: PendingMerges::default(),
            terminals: Terminals::default(),
            customize,
            repos: Mutex::new(HashMap::new()),
            watchers: Mutex::new(HashMap::new()),
        }))
    }

    /// Handle for a path the UI already opened; opens and caches it otherwise.
    pub fn repo(&self, path: &str) -> Result<Repo> {
        if let Some(r) = lock(&self.repos).get(path) {
            return Ok(r.clone());
        }
        let repo = Repo::open(Path::new(path))?;
        self.remember(path, &repo);
        Ok(repo)
    }

    pub fn remember(&self, path: &str, repo: &Repo) {
        let workdir = repo.workdir().to_string_lossy().into_owned();
        let mut repos = lock(&self.repos);
        repos.insert(path.to_string(), repo.clone());
        repos.insert(workdir, repo.clone());
    }

    pub fn set_watcher(&self, repo: &Repo, watcher: Watcher) {
        let key = repo.workdir().to_string_lossy().into_owned();
        lock(&self.watchers).insert(key, watcher);
    }

    pub fn has_watcher(&self, repo: &Repo) -> bool {
        lock(&self.watchers).contains_key(repo.workdir().to_string_lossy().as_ref())
    }

    /// Forgets the handle and stops the watcher for a repo the UI no longer shows.
    pub fn close(&self, path: &str) {
        let mut repos = lock(&self.repos);
        let workdir = repos.get(path).map(|r| r.workdir().to_string_lossy().into_owned());
        repos.retain(|k, r| k != path && workdir.as_deref().is_none_or(|w| r.workdir().to_string_lossy() != w));
        drop(repos);
        let mut watchers = lock(&self.watchers);
        watchers.remove(path);
        if let Some(w) = workdir {
            watchers.remove(&w);
        }
    }

    pub fn after_write(&self, repo: &Repo) {
        self.graph.invalidate(repo);
    }
}

pub fn blocking_failed(e: impl std::fmt::Display) -> Error {
    Error::Storage(format!("background task failed: {e}"))
}

/// Runs blocking git work off the async runtime.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(blocking_failed)?
}
