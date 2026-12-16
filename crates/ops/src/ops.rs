use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use gitmur_model::cli::Git;
use gitmur_model::model::{Clearance, Operation};
use gitmur_model::{Error, Result};

use crate::fingerprint::{self, Watch};
use crate::journal::{self, Action, Spec};
use crate::{ids, plan};

pub const CLEARANCE_TTL: Duration = Duration::from_secs(10 * 60);

/// Result of running a cleared operation (or a direct journaled write).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub journal_id: Option<String>,
    pub message: String,
    /// The repository stopped mid-operation (conflicts, `edit` step) and needs the user.
    pub stopped: bool,
}

struct Pending {
    clearance: Clearance,
    workdir: PathBuf,
    created: Instant,
    fingerprint: u64,
    watch: Watch,
    spec: Spec,
    action: Option<Action>,
}

/// Plans operations into clearances and runs them once the user agrees.
/// Pending clearances live in memory only.
pub struct Ops {
    pending: Mutex<HashMap<String, Pending>>,
    ttl: Duration,
}

impl Default for Ops {
    fn default() -> Self {
        Self::new()
    }
}

impl Ops {
    pub fn new() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            ttl: CLEARANCE_TTL,
        }
    }

    /// Same as `new` with a custom expiry; meant for tests.
    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            ttl,
        }
    }

    pub fn plan(&self, git: &Git, op: Operation) -> Result<Clearance> {
        let p = plan::plan(git, &op)?;
        let fingerprint = fingerprint::compute(git, &p.watch)?;
        let clearance = Clearance {
            id: format!("c{}", ids::new_id()),
            operation: op,
            title: p.title,
            readback: p.readback,
            undo: p.undo,
            blocked: p.blocked,
            destructive: p.destructive,
            needs_network: p.needs_network,
        };
        let mut pending = self.lock()?;
        pending.retain(|_, v| v.created.elapsed() < self.ttl);
        pending.insert(
            clearance.id.clone(),
            Pending {
                clearance: clearance.clone(),
                workdir: git.workdir().to_path_buf(),
                created: Instant::now(),
                fingerprint,
                watch: p.watch,
                spec: p.spec,
                action: p.action,
            },
        );
        Ok(clearance)
    }

    /// Runs a clearance once. Fails with `StaleClearance` when it expired or the
    /// repository moved since it was planned.
    pub fn execute(
        &self,
        git: &Git,
        clearance_id: &str,
        progress: &mut dyn FnMut(&str),
    ) -> Result<ExecResult> {
        let pending = self
            .lock()?
            .remove(clearance_id)
            .ok_or(Error::StaleClearance)?;
        if pending.created.elapsed() >= self.ttl {
            return Err(Error::StaleClearance);
        }
        if pending.workdir != git.workdir() {
            return Err(Error::Invalid(
                "this clearance was planned for another repository".into(),
            ));
        }
        if let Some(reason) = &pending.clearance.blocked {
            return Err(Error::Blocked(reason.clone()));
        }
        if fingerprint::compute(git, &pending.watch)? != pending.fingerprint {
            return Err(Error::StaleClearance);
        }
        let action = pending
            .action
            .ok_or_else(|| Error::Blocked("nothing to do".into()))?;
        journal::journaled(
            git,
            &pending.clearance.title,
            pending.spec,
            action,
            progress,
        )
    }

    /// Drops a pending clearance the user dismissed.
    pub fn discard(&self, clearance_id: &str) {
        if let Ok(mut p) = self.lock() {
            p.remove(clearance_id);
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Pending>>> {
        self.pending
            .lock()
            .map_err(|_| Error::Storage("clearance store lock poisoned".into()))
    }
}
