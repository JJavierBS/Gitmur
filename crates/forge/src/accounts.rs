//! Account credentials. Secrets live in the OS keychain behind `SecretStore`;
//! non-secret metadata lives in `Store`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use gitmur_model::model::{Account, ForgeKind};
use gitmur_model::{Error, Result};

use crate::store::{AccountRow, Store};

pub const KEYCHAIN_SERVICE: &str = "dev.gitmur.app";
const FORMER_KEYCHAIN_SERVICE: &str = "dev.visor.app";
pub const SOURCE_KEYCHAIN: &str = "keychain";
pub const SOURCE_GH_CLI: &str = "gh-cli";
pub const SOURCE_ENV: &str = "env";

/// Keychain entry user name for a forge.
pub fn secret_user(kind: ForgeKind) -> &'static str {
    match kind {
        ForgeKind::Github => "github",
        ForgeKind::Bitbucket => "bitbucket",
    }
}

pub trait SecretStore: Send + Sync {
    fn get(&self, user: &str) -> Result<Option<String>>;
    fn set(&self, user: &str, secret: &str) -> Result<()>;
    fn delete(&self, user: &str) -> Result<()>;
}

/// macOS Keychain, or the Secret Service (gnome-keyring, KeePassXC, ...) on Linux.
/// The `keyring` crate's default `v1` feature selects the store per platform.
pub struct KeyringSecrets;

fn keychain_error(e: keyring::Error) -> Error {
    let hint = if cfg!(target_os = "linux") {
        " (is a Secret Service such as gnome-keyring or KeePassXC running and unlocked?)"
    } else {
        ""
    };
    Error::Storage(format!("could not use the system keychain: {e}{hint}"))
}

impl KeyringSecrets {
    fn entry(user: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(KEYCHAIN_SERVICE, user).map_err(keychain_error)
    }
}

impl KeyringSecrets {
    /// Moves a token saved under the app's former name to the current one.
    fn adopt_former(user: &str) -> Result<Option<String>> {
        let Ok(old) = keyring::Entry::new(FORMER_KEYCHAIN_SERVICE, user) else { return Ok(None) };
        let Ok(secret) = old.get_password() else { return Ok(None) };
        Self::entry(user)?.set_password(&secret).map_err(keychain_error)?;
        let _ = old.delete_credential();
        Ok(Some(secret))
    }
}

impl SecretStore for KeyringSecrets {
    fn get(&self, user: &str) -> Result<Option<String>> {
        match Self::entry(user)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Self::adopt_former(user),
            Err(e) => Err(keychain_error(e)),
        }
    }

    fn set(&self, user: &str, secret: &str) -> Result<()> {
        Self::entry(user)?.set_password(secret).map_err(keychain_error)
    }

    fn delete(&self, user: &str) -> Result<()> {
        if let Ok(old) = keyring::Entry::new(FORMER_KEYCHAIN_SERVICE, user) {
            let _ = old.delete_credential();
        }
        match Self::entry(user)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keychain_error(e)),
        }
    }
}

#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl SecretStore for MemorySecrets {
    fn get(&self, user: &str) -> Result<Option<String>> {
        Ok(self.0.lock().map_err(poisoned)?.get(user).cloned())
    }

    fn set(&self, user: &str, secret: &str) -> Result<()> {
        self.0.lock().map_err(poisoned)?.insert(user.into(), secret.into());
        Ok(())
    }

    fn delete(&self, user: &str) -> Result<()> {
        self.0.lock().map_err(poisoned)?.remove(user);
        Ok(())
    }
}

fn poisoned<T>(_: std::sync::PoisonError<T>) -> Error {
    Error::Storage("internal lock poisoned".into())
}

/// Everything needed to authenticate against a forge.
#[derive(Clone, PartialEq, Eq)]
pub struct Credentials {
    pub kind: ForgeKind,
    pub token: String,
    /// Basic-auth user (Bitbucket email).
    pub auth_user: Option<String>,
    /// Empty until resolved for env tokens.
    pub login: String,
    pub account_id: Option<String>,
    pub source: String,
}

impl std::fmt::Debug for Credentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credentials")
            .field("kind", &self.kind)
            .field("login", &self.login)
            .field("source", &self.source)
            .finish_non_exhaustive()
    }
}

pub type EnvLookup = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

pub struct Accounts {
    store: Arc<Store>,
    secrets: Arc<dyn SecretStore>,
    env: EnvLookup,
    resolved: Mutex<HashMap<ForgeKind, Credentials>>,
}

impl Accounts {
    pub fn new(store: Arc<Store>, secrets: Arc<dyn SecretStore>, env: EnvLookup) -> Self {
        Self { store, secrets, env, resolved: Mutex::default() }
    }

    /// Stored account first, then `GITHUB_TOKEN` for GitHub.
    pub fn credentials(&self, kind: ForgeKind) -> Result<Credentials> {
        if let Some(c) = self.resolved.lock().map_err(poisoned)?.get(&kind) {
            return Ok(c.clone());
        }
        let creds = self.load(kind)?.ok_or_else(|| Error::NoAccount(crate::http::forge_name(kind).into()))?;
        self.resolved.lock().map_err(poisoned)?.insert(kind, creds.clone());
        Ok(creds)
    }

    fn load(&self, kind: ForgeKind) -> Result<Option<Credentials>> {
        if let Some(row) = self.store.account_row(kind)?
            && let Some(token) = self.secrets.get(secret_user(kind))?
        {
            return Ok(Some(Credentials {
                kind,
                token,
                auth_user: row.auth_user,
                login: row.login,
                account_id: row.account_id,
                source: row.source,
            }));
        }
        if kind == ForgeKind::Github
            && let Some(token) = (self.env)("GITHUB_TOKEN").map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
        {
            return Ok(Some(Credentials {
                kind,
                token,
                auth_user: None,
                login: String::new(),
                account_id: None,
                source: SOURCE_ENV.into(),
            }));
        }
        Ok(None)
    }

    /// Persists a validated credential: token in the keychain, metadata in the store.
    pub fn save(&self, creds: &Credentials) -> Result<()> {
        self.secrets.set(secret_user(creds.kind), &creds.token)?;
        self.store.save_account_row(&AccountRow {
            kind: creds.kind,
            auth_user: creds.auth_user.clone(),
            login: creds.login.clone(),
            account_id: creds.account_id.clone(),
            source: creds.source.clone(),
        })?;
        self.resolved.lock().map_err(poisoned)?.insert(creds.kind, creds.clone());
        Ok(())
    }

    /// Records the login discovered for an env token so later calls skip the lookup.
    pub fn remember_login(&self, kind: ForgeKind, login: &str, account_id: Option<String>) -> Result<()> {
        if let Some(c) = self.resolved.lock().map_err(poisoned)?.get_mut(&kind) {
            c.login = login.to_string();
            c.account_id = account_id;
        }
        Ok(())
    }

    pub fn remove(&self, kind: ForgeKind) -> Result<()> {
        if self.store.account_row(kind)?.is_none() {
            let env_only = kind == ForgeKind::Github && self.load(kind)?.is_some();
            return if env_only {
                Err(Error::Invalid("this token comes from the GITHUB_TOKEN environment variable; unset it there".into()))
            } else {
                Ok(())
            };
        }
        self.secrets.delete(secret_user(kind))?;
        self.store.delete_account_row(kind)?;
        self.resolved.lock().map_err(poisoned)?.remove(&kind);
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Account>> {
        let mut out = Vec::new();
        for kind in [ForgeKind::Github, ForgeKind::Bitbucket] {
            if let Some(c) = self.load(kind)? {
                let known = self.resolved.lock().map_err(poisoned)?.get(&kind).map(|c| c.login.clone());
                let username = match (c.login.as_str(), known) {
                    ("", Some(login)) if !login.is_empty() => login,
                    ("", _) => "GITHUB_TOKEN".to_string(),
                    (login, _) => login.to_string(),
                };
                out.push(Account { kind, username, source: c.source });
            }
        }
        Ok(out)
    }

    pub fn needs_login_lookup(&self, kind: ForgeKind) -> bool {
        self.credentials(kind).is_ok_and(|c| c.login.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accounts(env: &'static [(&str, &str)]) -> (Accounts, Arc<MemorySecrets>, Arc<Store>) {
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecrets::default());
        let env: EnvLookup =
            Arc::new(move |k| env.iter().find(|(name, _)| *name == k).map(|(_, v)| v.to_string()));
        (Accounts::new(store.clone(), secrets.clone(), env), secrets, store)
    }

    fn creds(kind: ForgeKind) -> Credentials {
        Credentials {
            kind,
            token: "tok".into(),
            auth_user: None,
            login: "octo".into(),
            account_id: None,
            source: SOURCE_KEYCHAIN.into(),
        }
    }

    #[test]
    fn no_account_by_default() {
        let (a, _, _) = accounts(&[]);
        assert!(matches!(a.credentials(ForgeKind::Github), Err(Error::NoAccount(_))));
        assert!(a.list().unwrap().is_empty());
    }

    #[test]
    fn save_puts_secret_in_store_and_metadata_in_db() {
        let (a, secrets, store) = accounts(&[]);
        a.save(&creds(ForgeKind::Github)).unwrap();
        assert_eq!(secrets.get("github").unwrap().as_deref(), Some("tok"));
        assert_eq!(store.account_row(ForgeKind::Github).unwrap().unwrap().login, "octo");
        let listed = a.list().unwrap();
        assert_eq!(listed, vec![Account { kind: ForgeKind::Github, username: "octo".into(), source: "keychain".into() }]);
        a.remove(ForgeKind::Github).unwrap();
        assert_eq!(secrets.get("github").unwrap(), None);
        assert!(a.list().unwrap().is_empty());
    }

    #[test]
    fn env_token_is_fallback_and_read_only() {
        let (a, _, _) = accounts(&[("GITHUB_TOKEN", "envtok")]);
        let c = a.credentials(ForgeKind::Github).unwrap();
        assert_eq!((c.token.as_str(), c.source.as_str()), ("envtok", "env"));
        assert!(matches!(a.remove(ForgeKind::Github), Err(Error::Invalid(_))));
        assert!(a.credentials(ForgeKind::Bitbucket).is_err());
    }

    #[test]
    fn stored_account_beats_env() {
        let (a, _, _) = accounts(&[("GITHUB_TOKEN", "envtok")]);
        a.save(&creds(ForgeKind::Github)).unwrap();
        assert_eq!(a.credentials(ForgeKind::Github).unwrap().token, "tok");
    }
}
