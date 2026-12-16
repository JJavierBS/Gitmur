//! Operation history with undo data, stored as JSON lines under
//! `<git-dir>/gitmur/journal.jsonl`. Objects a record may need for undo are
//! kept alive by refs under `refs/gitmur/` until the record is pruned.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use gitmur_model::cli::Git;
use gitmur_model::model::{JournalEntry, Oid, RefSnapshot};
use gitmur_model::{Error, Result};

use crate::ExecResult;
use crate::backup;
use crate::exec;
use crate::ids;
use crate::repo::{self, RefPattern};

pub const DEFAULT_RETENTION_DAYS: u32 = 30;

static FILE_LOCK: Mutex<()> = Mutex::new(());

/// Entries newest first.
pub fn list(git: &Git) -> Result<Vec<JournalEntry>> {
    let mut v: Vec<JournalEntry> = load(git)?.into_iter().map(|r| r.entry).collect();
    v.reverse();
    Ok(v)
}

/// Removes entries older than `retention_days` and the refs that kept their
/// objects alive. Returns how many entries were removed.
pub fn prune(git: &Git, retention_days: u32) -> Result<usize> {
    let cutoff = ids::now() - i64::from(retention_days) * 86_400;
    let _guard = FILE_LOCK
        .lock()
        .map_err(|_| Error::Storage("journal lock poisoned".into()))?;
    let records = load_unlocked(git)?;
    let (old, keep): (Vec<Record>, Vec<Record>) =
        records.into_iter().partition(|r| r.entry.time < cutoff);
    if old.is_empty() {
        return Ok(0);
    }
    save_unlocked(git, &keep)?;
    let mut stdin = String::new();
    let refs = exec::run(git, &["for-each-ref", "--format=%(refname)", "refs/gitmur/"])?;
    for name in refs.lines() {
        if old.iter().any(|r| owns_ref(&r.entry.id, name)) {
            stdin.push_str(&format!("delete {name}\n"));
        }
    }
    if !stdin.is_empty() {
        exec::run_input(git, &["update-ref", "--stdin"], &[], stdin.as_bytes())?;
    }
    Ok(old.len())
}

fn owns_ref(id: &str, name: &str) -> bool {
    name == backup::backup_ref(id) || name.starts_with(&backup::keep_ref_prefix(id))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StashRestore {
    pub oid: Oid,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteRestore {
    pub remote: String,
    pub branch: String,
    /// Remote branch tip before the operation; `None` when it did not exist.
    pub old: Option<Oid>,
    /// Remote branch tip the operation left; `None` when it deleted the branch.
    pub new: Option<Oid>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfigRestore {
    /// Undo removes this remote (it was added by the operation).
    pub remove_remote: Option<String>,
    /// Config entries to recreate, in order (`git config --add`).
    pub entries: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileRestore {
    pub path: String,
    /// Blob with the file's content before the change; `None` when it did not exist.
    pub blob: Option<Oid>,
    /// Re-create the conflict in the index (`checkout -m`) before writing the blob.
    pub unmerge: bool,
}

/// How undo puts things back, beyond the ref and HEAD snapshots.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Restore {
    /// HEAD moves with the working tree (`reset --keep` / `checkout`) rather than by ref update alone.
    #[serde(default)]
    pub move_worktree: bool,
    #[serde(default)]
    pub track_index: bool,
    #[serde(default)]
    pub index_before: Option<Oid>,
    #[serde(default)]
    pub index_after: Option<Oid>,
    #[serde(default)]
    pub stash_store: Option<StashRestore>,
    /// The operation created a stash entry; undo drops it.
    #[serde(default)]
    pub drops_created_stash: bool,
    #[serde(default)]
    pub stash_created: Option<Oid>,
    #[serde(default)]
    pub remote: Option<RemoteRestore>,
    #[serde(default)]
    pub config: Option<ConfigRestore>,
    /// Branch rename to reverse: (current name, original name).
    #[serde(default)]
    pub rename: Option<(String, String)>,
    #[serde(default)]
    pub file: Option<FileRestore>,
    /// Undo only rewrites working-tree files from the backup (refs stay).
    #[serde(default)]
    pub worktree_only: bool,
    #[serde(default)]
    pub in_progress: bool,
    #[serde(default)]
    pub undo_of: Option<String>,
    /// Why undo is unavailable, or what it cannot cover.
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub undo_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    #[serde(flatten)]
    pub entry: JournalEntry,
    #[serde(default)]
    pub ref_patterns: Vec<RefPattern>,
    #[serde(default)]
    pub restore: Restore,
}

/// What to snapshot and how to undo, decided when the operation is planned.
#[derive(Debug, Clone, Default)]
pub(crate) struct Spec {
    pub kind: &'static str,
    pub refs: Vec<RefPattern>,
    pub backup: bool,
    pub undoable: bool,
    pub restore: Restore,
    /// Continue/Skip/Abort: update the record of the operation that stopped.
    pub finishes_sequence: bool,
}

impl Spec {
    pub fn new(kind: &'static str) -> Self {
        Self {
            kind,
            undoable: true,
            ..Default::default()
        }
    }
    pub fn refs(mut self, refs: Vec<RefPattern>) -> Self {
        self.refs = refs;
        self
    }
    pub fn backup(mut self) -> Self {
        self.backup = true;
        self
    }
    pub fn move_worktree(mut self) -> Self {
        self.restore.move_worktree = true;
        self
    }
    pub fn not_undoable(mut self, why: impl Into<String>) -> Self {
        self.undoable = false;
        self.restore.note = Some(why.into());
        self
    }
}

pub(crate) struct Outcome {
    pub message: String,
    pub stopped: bool,
}

impl Outcome {
    pub fn done(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            stopped: false,
        }
    }
}

pub(crate) type Action = Box<dyn FnOnce(&Git, &mut dyn FnMut(&str)) -> Result<Outcome> + Send>;

fn path(git: &Git) -> Result<PathBuf> {
    Ok(repo::git_dir(git)?.join("gitmur").join("journal.jsonl"))
}

pub(crate) fn load(git: &Git) -> Result<Vec<Record>> {
    let _guard = FILE_LOCK
        .lock()
        .map_err(|_| Error::Storage("journal lock poisoned".into()))?;
    load_unlocked(git)
}

fn load_unlocked(git: &Git) -> Result<Vec<Record>> {
    let p = path(git)?;
    let text = match fs::read_to_string(&p) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(Error::Storage(format!("cannot read {}: {e}", p.display()))),
    };
    Ok(text
        .lines()
        .filter_map(|l| serde_json::from_str::<Record>(l).ok())
        .collect())
}

fn save_unlocked(git: &Git, records: &[Record]) -> Result<()> {
    let p = path(git)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = p.with_extension("jsonl.tmp");
    let mut f = fs::File::create(&tmp)?;
    for r in records {
        let line = serde_json::to_string(r).map_err(|e| Error::Storage(e.to_string()))?;
        writeln!(f, "{line}")?;
    }
    f.sync_all()?;
    fs::rename(&tmp, &p)?;
    Ok(())
}

fn append(git: &Git, record: &Record) -> Result<()> {
    let _guard = FILE_LOCK
        .lock()
        .map_err(|_| Error::Storage("journal lock poisoned".into()))?;
    let p = path(git)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir)?;
    }
    let line = serde_json::to_string(record).map_err(|e| Error::Storage(e.to_string()))?;
    let mut f = fs::OpenOptions::new().create(true).append(true).open(&p)?;
    writeln!(f, "{line}")?;
    Ok(())
}

pub(crate) fn update(git: &Git, id: &str, f: impl FnOnce(&mut Record)) -> Result<()> {
    let _guard = FILE_LOCK
        .lock()
        .map_err(|_| Error::Storage("journal lock poisoned".into()))?;
    let mut records = load_unlocked(git)?;
    let Some(r) = records.iter_mut().find(|r| r.entry.id == id) else {
        return Err(Error::NotFound(format!("journal entry {id}")));
    };
    f(r);
    save_unlocked(git, &records)
}

pub(crate) fn find(git: &Git, id: &str) -> Result<Record> {
    load(git)?
        .into_iter()
        .find(|r| r.entry.id == id)
        .ok_or_else(|| Error::NotFound(format!("history entry {id}")))
}

/// Runs `action` with before/after snapshots and records the result.
pub(crate) fn journaled(
    git: &Git,
    title: &str,
    spec: Spec,
    action: Action,
    progress: &mut dyn FnMut(&str),
) -> Result<ExecResult> {
    let id = ids::new_id();
    let head_before = repo::head(git)?;
    let refs_before = repo::snapshot(git, &spec.refs)?;
    let mut restore = spec.restore.clone();
    let mut undoable = spec.undoable;
    if spec.restore.track_index {
        restore.index_before = backup::index_tree_now(git)?;
        if restore.index_before.is_none() {
            undoable = false;
            restore.note =
                Some("the index had unresolved conflicts, so it could not be snapshotted".into());
        }
    }
    let worktree_backup = if spec.backup {
        Some(backup::create(git, &id, title)?)
    } else {
        None
    };
    let watches_stash = restore.stash_store.is_some() || restore.drops_created_stash;
    let stash_before = if watches_stash {
        repo::stash_oids(git)?
    } else {
        Vec::new()
    };
    let config_before = if restore.config.is_some() {
        repo::config_entries(git, "")?
    } else {
        Vec::new()
    };

    let result = action(git, progress);

    let head_after = repo::head(git)?;
    let refs_after = repo::snapshot(git, &spec.refs)?;
    if restore.track_index {
        restore.index_after = backup::index_tree_now(git)?;
    }
    let stash_after = if watches_stash {
        repo::stash_oids(git)?
    } else {
        Vec::new()
    };
    let config_after = if restore.config.is_some() {
        repo::config_entries(git, "")?
    } else {
        Vec::new()
    };
    let changed = head_before != head_after
        || refs_before != refs_after
        || worktree_backup.is_some()
        || restore.index_before != restore.index_after
        || stash_before != stash_after
        || config_before != config_after
        || restore.file.is_some();

    let outcome = match result {
        Ok(o) => o,
        Err(e) => {
            if !changed {
                let _ = exec::output(
                    git,
                    &["update-ref", "-d", &backup::backup_ref(&id)],
                    &[],
                    None,
                );
                return Err(e);
            }
            Outcome {
                message: format!("failed part-way: {e}"),
                stopped: false,
            }
        }
    };

    if restore.drops_created_stash && stash_before != stash_after {
        restore.stash_created = repo::ref_oid(git, "refs/stash")?;
    }
    // A pop that stopped on conflicts keeps its entry; there is nothing to re-add.
    if let Some(s) = &restore.stash_store {
        if stash_after.contains(&s.oid) {
            restore.stash_store = None;
        } else {
            exec::run(
                git,
                &[
                    "update-ref",
                    &format!("{}stash", backup::keep_ref_prefix(&id)),
                    &s.oid,
                ],
            )?;
        }
    }
    restore.in_progress = outcome.stopped && repo::in_progress(git)?.is_some();
    keep_lost_objects(git, &id, &refs_before, &refs_after)?;

    let entry = JournalEntry {
        id: id.clone(),
        time: ids::now(),
        title: title.to_string(),
        kind: spec.kind.to_string(),
        head_before: head_before.journal_value(),
        head_after: head_after.journal_value(),
        refs_before,
        refs_after,
        worktree_backup,
        undoable: undoable && changed,
        undone: false,
    };
    if spec.undoable && !changed && restore.note.is_none() {
        restore.note = Some("the operation changed nothing".into());
    }
    let record = Record {
        entry,
        ref_patterns: spec.refs.clone(),
        restore,
    };
    append(git, &record)?;

    if spec.finishes_sequence {
        finish_stopped_record(git, &id)?;
    }
    let _ = prune(git, DEFAULT_RETENTION_DAYS);

    Ok(ExecResult {
        journal_id: Some(id),
        message: outcome.message,
        stopped: outcome.stopped,
    })
}

/// Pins every oid a ref lost so the objects outlive reflog expiry and gc.
fn keep_lost_objects(
    git: &Git,
    id: &str,
    before: &[RefSnapshot],
    after: &[RefSnapshot],
) -> Result<()> {
    let mut stdin = String::new();
    for (n, b) in before.iter().enumerate() {
        let Some(oid) = &b.oid else { continue };
        let now = after
            .iter()
            .find(|a| a.name == b.name)
            .and_then(|a| a.oid.as_ref());
        if now != Some(oid) {
            stdin.push_str(&format!(
                "update {}{n} {oid}\n",
                backup::keep_ref_prefix(id)
            ));
        }
    }
    if !stdin.is_empty() {
        exec::run_input(git, &["update-ref", "--stdin"], &[], stdin.as_bytes())?;
    }
    Ok(())
}

/// Once a stopped rebase/merge/cherry-pick finishes (or is aborted), its
/// record's "after" state becomes the final one, so undo restores from there.
fn finish_stopped_record(git: &Git, current_id: &str) -> Result<()> {
    if repo::in_progress(git)?.is_some() {
        return Ok(());
    }
    let records = load(git)?;
    let Some(rec) = records
        .iter()
        .rev()
        .find(|r| r.restore.in_progress && r.entry.id != current_id)
    else {
        return Ok(());
    };
    let names: Vec<RefPattern> = rec
        .entry
        .refs_before
        .iter()
        .map(|r| RefPattern::Exact(r.name.clone()))
        .collect();
    let mut patterns = rec.ref_patterns.clone();
    patterns.extend(names);
    let refs_after = repo::snapshot(git, &patterns)?;
    let head_after = repo::head(git)?.journal_value();
    let id = rec.entry.id.clone();
    keep_lost_objects(git, &id, &rec.entry.refs_before, &refs_after)?;
    update(git, &id, |r| {
        r.entry.refs_after = refs_after;
        r.entry.head_after = head_after;
        r.restore.in_progress = false;
    })
}
