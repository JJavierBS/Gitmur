//! SQLite persistence: recent repos, settings, account metadata, list cache and PR seen-state.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use directories::ProjectDirs;
use rusqlite::{Connection, OptionalExtension, params};
use gitmur_model::model::{ForgeKind, ForgeRepo, RecentRepo, Settings, Timestamp};
use gitmur_model::{Error, Result};

use crate::cache::{Fingerprint, SeenStates};
use crate::timefmt;

const MAX_RECENT: i64 = 20;

/// Index = target `user_version` minus one. Append only.
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE recent (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        opened_at INTEGER NOT NULL,
        touched INTEGER NOT NULL
     );
     CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE accounts (
        kind TEXT PRIMARY KEY,
        auth_user TEXT,
        login TEXT NOT NULL,
        account_id TEXT,
        source TEXT NOT NULL
     );
     CREATE TABLE list_cache (
        key TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
     );
     CREATE TABLE pr_state (
        forge TEXT NOT NULL,
        repo TEXT NOT NULL,
        number INTEGER NOT NULL,
        latest TEXT NOT NULL,
        seen TEXT,
        PRIMARY KEY (forge, repo, number)
     );",
];

/// Non-secret account metadata; the token itself lives in the keychain.
#[derive(Debug, Clone, PartialEq)]
pub struct AccountRow {
    pub kind: ForgeKind,
    /// Credential user for Basic auth (Bitbucket email); unused for GitHub.
    pub auth_user: Option<String>,
    /// Display login (GitHub login, Bitbucket nickname).
    pub login: String,
    /// Stable id used to recognise "me" (Bitbucket account_id).
    pub account_id: Option<String>,
    /// `keychain` or `gh-cli`.
    pub source: String,
}

pub struct Store {
    conn: Mutex<Connection>,
}

fn db(e: rusqlite::Error) -> Error {
    Error::Storage(e.to_string())
}

pub fn kind_key(kind: ForgeKind) -> &'static str {
    match kind {
        ForgeKind::Github => "github",
        ForgeKind::Bitbucket => "bitbucket",
    }
}

fn kind_from_key(s: &str) -> Option<ForgeKind> {
    match s {
        "github" => Some(ForgeKind::Github),
        "bitbucket" => Some(ForgeKind::Bitbucket),
        _ => None,
    }
}

const FORMER_NAME: &str = "visor";

fn repo_key(repo: &ForgeRepo) -> String {
    format!("{}/{}", repo.owner, repo.repo)
}

/// Copies the store kept under the app's former name, once. The original stays as it was.
fn adopt_former(old: &Path, new: &Path) -> Result<()> {
    if new.exists() || !old.exists() {
        return Ok(());
    }
    if let Some(parent) = new.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let target = new.to_string_lossy();
    Connection::open(old).and_then(|c| c.execute("VACUUM INTO ?1", [target.as_ref()])).map_err(db)?;
    Ok(())
}

impl Store {
    /// `<platform data dir>/gitmur.sqlite3`.
    pub fn default_path() -> Result<PathBuf> {
        let dirs = ProjectDirs::from("dev", "gitmur", "Gitmur")
            .ok_or_else(|| Error::Storage("could not determine the user data directory".into()))?;
        Ok(dirs.data_dir().join("gitmur.sqlite3"))
    }

    pub fn open_default() -> Result<Self> {
        let path = Self::default_path()?;
        if let Some(old) = ProjectDirs::from("dev", FORMER_NAME, "Visor") {
            adopt_former(&old.data_dir().join("visor.sqlite3"), &path)?;
        }
        Self::open(&path)
    }

    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path).map_err(db)?;
        Self::init(conn, true)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory().map_err(db)?, false)
    }

    fn init(mut conn: Connection, wal: bool) -> Result<Self> {
        conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(db)?;
        if wal {
            conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(())).map_err(db)?;
        }
        migrate(&mut conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| Error::Storage("database lock poisoned".into()))
    }

    // ---- recent repos

    pub fn recent_repos(&self) -> Result<Vec<RecentRepo>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare("SELECT path, name, opened_at FROM recent ORDER BY touched DESC LIMIT ?1")
            .map_err(db)?;
        let rows = stmt
            .query_map([MAX_RECENT], |r| {
                Ok(RecentRepo { path: r.get(0)?, name: r.get(1)?, opened_at: r.get(2)? })
            })
            .map_err(db)?;
        rows.collect::<std::result::Result<_, _>>().map_err(db)
    }

    pub fn add_recent(&self, path: &str, name: &str) -> Result<()> {
        self.add_recent_at(path, name, timefmt::now())
    }

    pub fn add_recent_at(&self, path: &str, name: &str, opened_at: Timestamp) -> Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(db)?;
        tx.execute(
            "INSERT INTO recent (path, name, opened_at, touched)
             VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(touched), 0) + 1 FROM recent))
             ON CONFLICT(path) DO UPDATE SET
                name = excluded.name,
                opened_at = excluded.opened_at,
                touched = excluded.touched",
            params![path, name, opened_at],
        )
        .map_err(db)?;
        tx.execute(
            "DELETE FROM recent WHERE path NOT IN (SELECT path FROM recent ORDER BY touched DESC LIMIT ?1)",
            [MAX_RECENT],
        )
        .map_err(db)?;
        tx.commit().map_err(db)
    }

    pub fn remove_recent(&self, path: &str) -> Result<()> {
        self.conn()?.execute("DELETE FROM recent WHERE path = ?1", [path]).map_err(db)?;
        Ok(())
    }

    // ---- settings

    pub fn settings(&self) -> Result<Settings> {
        let conn = self.conn()?;
        let json: Option<String> = conn
            .query_row("SELECT value FROM kv WHERE key = 'settings'", [], |r| r.get(0))
            .optional()
            .map_err(db)?;
        Ok(json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        let json = serde_json::to_string(settings).map_err(|e| Error::Storage(e.to_string()))?;
        self.conn()?
            .execute(
                "INSERT INTO kv (key, value) VALUES ('settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [json],
            )
            .map_err(db)?;
        Ok(())
    }

    // ---- account metadata

    pub fn account_row(&self, kind: ForgeKind) -> Result<Option<AccountRow>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT auth_user, login, account_id, source FROM accounts WHERE kind = ?1",
            [kind_key(kind)],
            |r| {
                Ok(AccountRow {
                    kind,
                    auth_user: r.get(0)?,
                    login: r.get(1)?,
                    account_id: r.get(2)?,
                    source: r.get(3)?,
                })
            },
        )
        .optional()
        .map_err(db)
    }

    pub fn account_rows(&self) -> Result<Vec<AccountRow>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare("SELECT kind, auth_user, login, account_id, source FROM accounts ORDER BY kind")
            .map_err(db)?;
        let rows = stmt
            .query_map([], |r| {
                let kind: String = r.get(0)?;
                Ok((
                    kind,
                    AccountRow {
                        kind: ForgeKind::Github,
                        auth_user: r.get(1)?,
                        login: r.get(2)?,
                        account_id: r.get(3)?,
                        source: r.get(4)?,
                    },
                ))
            })
            .map_err(db)?;
        let mut out = Vec::new();
        for row in rows {
            let (kind, mut acc) = row.map_err(db)?;
            if let Some(k) = kind_from_key(&kind) {
                acc.kind = k;
                out.push(acc);
            }
        }
        Ok(out)
    }

    pub fn save_account_row(&self, row: &AccountRow) -> Result<()> {
        self.conn()?
            .execute(
                "INSERT INTO accounts (kind, auth_user, login, account_id, source)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(kind) DO UPDATE SET
                    auth_user = excluded.auth_user,
                    login = excluded.login,
                    account_id = excluded.account_id,
                    source = excluded.source",
                params![kind_key(row.kind), row.auth_user, row.login, row.account_id, row.source],
            )
            .map_err(db)?;
        Ok(())
    }

    pub fn delete_account_row(&self, kind: ForgeKind) -> Result<()> {
        self.conn()?.execute("DELETE FROM accounts WHERE kind = ?1", [kind_key(kind)]).map_err(db)?;
        Ok(())
    }

    // ---- list cache

    pub fn cache_get(&self, key: &str) -> Result<Option<(String, Timestamp)>> {
        let conn = self.conn()?;
        conn.query_row("SELECT json, fetched_at FROM list_cache WHERE key = ?1", [key], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .map_err(db)
    }

    pub fn cache_put(&self, key: &str, json: &str, fetched_at: Timestamp) -> Result<()> {
        self.conn()?
            .execute(
                "INSERT INTO list_cache (key, json, fetched_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at",
                params![key, json, fetched_at],
            )
            .map_err(db)?;
        Ok(())
    }

    // ---- PR seen-state

    /// Records the latest fingerprints. A PR seen for the first time is treated as already seen,
    /// so only changes after first sight are flagged.
    pub fn record_pr_states(&self, forge: ForgeKind, repo: &ForgeRepo, items: &[(u64, Fingerprint)]) -> Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(db)?;
        for (number, fp) in items {
            let json = serde_json::to_string(fp).map_err(|e| Error::Storage(e.to_string()))?;
            tx.execute(
                "INSERT INTO pr_state (forge, repo, number, latest, seen) VALUES (?1, ?2, ?3, ?4, ?4)
                 ON CONFLICT(forge, repo, number) DO UPDATE SET latest = excluded.latest",
                params![kind_key(forge), repo_key(repo), *number as i64, json],
            )
            .map_err(db)?;
        }
        tx.commit().map_err(db)
    }

    /// Returns false when nothing was recorded for that PR yet.
    pub fn mark_pr_seen(&self, forge: ForgeKind, repo: &ForgeRepo, number: u64) -> Result<bool> {
        let n = self
            .conn()?
            .execute(
                "UPDATE pr_state SET seen = latest WHERE forge = ?1 AND repo = ?2 AND number = ?3",
                params![kind_key(forge), repo_key(repo), number as i64],
            )
            .map_err(db)?;
        Ok(n > 0)
    }

    pub fn pr_states(&self, forge: ForgeKind, repo: &ForgeRepo) -> Result<SeenStates> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare("SELECT number, seen, latest FROM pr_state WHERE forge = ?1 AND repo = ?2")
            .map_err(db)?;
        let rows = stmt
            .query_map(params![kind_key(forge), repo_key(repo)], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?))
            })
            .map_err(db)?;
        let mut out = HashMap::new();
        for row in rows {
            let (number, seen, latest) = row.map_err(db)?;
            let Ok(latest) = serde_json::from_str::<Fingerprint>(&latest) else { continue };
            let seen = seen.and_then(|s| serde_json::from_str(&s).ok());
            out.insert(number as u64, (seen, latest));
        }
        Ok(out)
    }
}

fn migrate(conn: &mut Connection) -> Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(db)?;
    let target = MIGRATIONS.len() as i64;
    if current > target {
        return Err(Error::Storage(
            "the Gitmur database was written by a newer version; update Gitmur".into(),
        ));
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let tx = conn.transaction().map_err(db)?;
        tx.execute_batch(sql).map_err(db)?;
        tx.pragma_update(None, "user_version", i as i64 + 1).map_err(db)?;
        tx.commit().map_err(db)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gitmur_model::model::{CheckState, ChecksSummary};

    fn fp(comments: u32) -> Fingerprint {
        Fingerprint {
            head_sha: Some("abc".into()),
            checks: ChecksSummary { state: CheckState::None, total: 0, passed: 0, failed: 0, pending: 0 },
            approvals: 0,
            changes_requested: 0,
            comments,
            updated_at: 1,
        }
    }

    fn repo() -> ForgeRepo {
        ForgeRepo { kind: ForgeKind::Github, owner: "acme".into(), repo: "widgets".into() }
    }

    #[test]
    fn adopts_the_former_store_once() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (dir.path().join("old.sqlite3"), dir.path().join("sub/new.sqlite3"));
        adopt_former(&old, &new).unwrap();
        assert!(!new.exists());

        let before = Store::open(&old).unwrap();
        before.add_recent("/r/one", "one").unwrap();
        adopt_former(&old, &new).unwrap();
        before.add_recent("/r/two", "two").unwrap();
        adopt_former(&old, &new).unwrap();
        assert_eq!(Store::open(&new).unwrap().recent_repos().unwrap().len(), 1);
    }

    #[test]
    fn recents_upsert_order_and_cap() {
        let s = Store::open_in_memory().unwrap();
        for i in 0..25 {
            s.add_recent_at(&format!("/r/{i}"), &format!("r{i}"), 100 + i).unwrap();
        }
        s.add_recent_at("/r/10", "renamed", 500).unwrap();
        let list = s.recent_repos().unwrap();
        assert_eq!(list.len(), 20);
        assert_eq!(list[0].path, "/r/10");
        assert_eq!(list[0].name, "renamed");
        assert_eq!(list[0].opened_at, 500);
        assert_eq!(list[1].path, "/r/24");
        assert_eq!(list.iter().filter(|r| r.path == "/r/10").count(), 1);
        assert!(!list.iter().any(|r| r.path == "/r/0"));
    }

    #[test]
    fn settings_round_trip_and_default() {
        let s = Store::open_in_memory().unwrap();
        assert_eq!(s.settings().unwrap(), Settings::default());
        let custom = Settings { confirm_before_run: true, diff_context_lines: 7, ..Settings::default() };
        s.save_settings(&custom).unwrap();
        assert_eq!(s.settings().unwrap(), custom);
    }

    #[test]
    fn data_survives_reopen_and_migrations_are_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/gitmur.db");
        {
            let s = Store::open(&path).unwrap();
            s.add_recent_at("/a", "a", 1).unwrap();
        }
        let s = Store::open(&path).unwrap();
        assert_eq!(s.recent_repos().unwrap().len(), 1);
    }

    #[test]
    fn newer_database_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v.db");
        Store::open(&path).unwrap();
        Connection::open(&path).unwrap().pragma_update(None, "user_version", 99).unwrap();
        assert!(matches!(Store::open(&path), Err(Error::Storage(_))));
    }

    #[test]
    fn cache_round_trip() {
        let s = Store::open_in_memory().unwrap();
        assert!(s.cache_get("k").unwrap().is_none());
        s.cache_put("k", "[1]", 10).unwrap();
        s.cache_put("k", "[2]", 20).unwrap();
        assert_eq!(s.cache_get("k").unwrap(), Some(("[2]".into(), 20)));
    }

    #[test]
    fn seen_state_first_sight_then_change_then_mark() {
        let s = Store::open_in_memory().unwrap();
        let r = repo();
        s.record_pr_states(ForgeKind::Github, &r, &[(7, fp(1))]).unwrap();
        s.record_pr_states(ForgeKind::Github, &r, &[(7, fp(3))]).unwrap();
        let st = s.pr_states(ForgeKind::Github, &r).unwrap();
        assert_eq!(st[&7].0.as_ref().unwrap().comments, 1);
        assert_eq!(st[&7].1.comments, 3);
        assert!(s.mark_pr_seen(ForgeKind::Github, &r, 7).unwrap());
        assert!(!s.mark_pr_seen(ForgeKind::Github, &r, 8).unwrap());
        let st = s.pr_states(ForgeKind::Github, &r).unwrap();
        assert_eq!(st[&7].0.as_ref().unwrap().comments, 3);
    }

    #[test]
    fn account_rows_round_trip() {
        let s = Store::open_in_memory().unwrap();
        let row = AccountRow {
            kind: ForgeKind::Bitbucket,
            auth_user: Some("me@example.com".into()),
            login: "me".into(),
            account_id: Some("{abc}".into()),
            source: "keychain".into(),
        };
        s.save_account_row(&row).unwrap();
        assert_eq!(s.account_row(ForgeKind::Bitbucket).unwrap(), Some(row.clone()));
        assert_eq!(s.account_rows().unwrap(), vec![row]);
        s.delete_account_row(ForgeKind::Bitbucket).unwrap();
        assert!(s.account_row(ForgeKind::Bitbucket).unwrap().is_none());
    }
}
