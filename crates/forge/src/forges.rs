use std::future::Future;
use std::sync::Arc;

use serde::Serialize;
use serde::de::DeserializeOwned;
use gitmur_model::model::*;
use gitmur_model::{Error, Result};

use crate::accounts::{Accounts, Credentials, EnvLookup, KeyringSecrets, SOURCE_GH_CLI, SOURCE_KEYCHAIN, SecretStore};
use crate::bitbucket::Bitbucket;
use crate::cache::{Fingerprint, apply_seen};
use crate::github::Github;
use crate::http::{Api, ReqwestTransport, Transport};
use crate::store::{Store, kind_key};
use crate::timefmt;

pub type TokenSource = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// OS-facing pieces, replaceable in tests.
#[derive(Clone)]
pub struct Platform {
    pub secrets: Arc<dyn SecretStore>,
    pub env: EnvLookup,
    /// Output of `gh auth token`, when the GitHub CLI is installed and signed in.
    pub gh_token: TokenSource,
}

impl Platform {
    pub fn system() -> Self {
        Self {
            secrets: Arc::new(KeyringSecrets),
            env: Arc::new(|name| std::env::var(name).ok()),
            gh_token: Arc::new(gh_cli_token),
        }
    }
}

fn gh_cli_token() -> Option<String> {
    let out = std::process::Command::new("gh")
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let token = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (!token.is_empty()).then_some(token)
}

enum Client {
    Github(Github),
    Bitbucket(Bitbucket),
}

pub struct Forges {
    store: Arc<Store>,
    accounts: Arc<Accounts>,
    transport: Arc<dyn Transport>,
    gh_token: TokenSource,
}

fn blocking_failed(e: tokio::task::JoinError) -> Error {
    Error::Storage(format!("background task failed: {e}"))
}

/// Message for `Cached::error`: the variant prefix is noise in the UI.
fn user_message(e: &Error) -> String {
    match e {
        Error::Forge(m) | Error::Invalid(m) | Error::NotFound(m) | Error::Blocked(m) => m.clone(),
        Error::Network(m) => format!("could not reach the forge: {m}"),
        other => other.to_string(),
    }
}

impl Forges {
    pub fn new(store: Arc<Store>) -> Self {
        Self::with_parts(store, Arc::new(ReqwestTransport::new()), Platform::system())
    }

    pub fn with_parts(store: Arc<Store>, transport: Arc<dyn Transport>, platform: Platform) -> Self {
        let accounts = Arc::new(Accounts::new(store.clone(), platform.secrets, platform.env));
        Self { store, accounts, transport, gh_token: platform.gh_token }
    }

    fn api(&self, kind: ForgeKind) -> Api {
        Api::new(self.transport.clone(), kind)
    }

    // ---- accounts

    /// Keychain access can block (unlock prompts), so it never runs on an async worker.
    async fn on_blocking<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Accounts) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let accounts = self.accounts.clone();
        tokio::task::spawn_blocking(move || f(&accounts)).await.map_err(blocking_failed)?
    }

    async fn credentials(&self, kind: ForgeKind) -> Result<Credentials> {
        let mut creds = self.on_blocking(move |a| a.credentials(kind)).await?;
        if kind == ForgeKind::Github && creds.login.is_empty() {
            let login = Github::validate(&self.api(kind), &creds.token).await?;
            let l = login.clone();
            self.on_blocking(move |a| a.remember_login(kind, &l, None)).await?;
            creds.login = login;
        }
        Ok(creds)
    }

    async fn client(&self, kind: ForgeKind) -> Result<Client> {
        let c = self.credentials(kind).await?;
        Ok(match kind {
            ForgeKind::Github => Client::Github(Github::new(self.api(kind), c.token, c.login)),
            ForgeKind::Bitbucket => {
                let email = c.auth_user.ok_or_else(|| Error::NoAccount("Bitbucket".into()))?;
                Client::Bitbucket(Bitbucket::new(self.api(kind), &email, &c.token, c.account_id))
            }
        })
    }

    pub async fn accounts(&self) -> Result<Vec<Account>> {
        if self.accounts.needs_login_lookup(ForgeKind::Github) {
            // Best effort: an env token may be bad or we may be offline; the placeholder name is fine then.
            let _ = self.credentials(ForgeKind::Github).await;
        }
        self.on_blocking(|a| a.list()).await
    }

    /// Validates against the forge first; nothing is stored when the forge rejects it.
    /// For Bitbucket, `username` is the Atlassian account email used for Basic auth.
    pub async fn set_token(&self, kind: ForgeKind, username: &str, token: &str) -> Result<Account> {
        self.store_validated(kind, username.trim(), token.trim(), SOURCE_KEYCHAIN).await
    }

    async fn store_validated(&self, kind: ForgeKind, username: &str, token: &str, source: &str) -> Result<Account> {
        if token.is_empty() {
            return Err(Error::Invalid("the token is empty".into()));
        }
        let creds = match kind {
            ForgeKind::Github => {
                let login = Github::validate(&self.api(kind), token).await?;
                Credentials {
                    kind,
                    token: token.into(),
                    auth_user: None,
                    login,
                    account_id: None,
                    source: source.into(),
                }
            }
            ForgeKind::Bitbucket => {
                if username.is_empty() {
                    return Err(Error::Invalid("Bitbucket needs the email of your Atlassian account".into()));
                }
                let id = Bitbucket::validate(&self.api(kind), username, token).await?;
                Credentials {
                    kind,
                    token: token.into(),
                    auth_user: Some(username.into()),
                    login: id.login,
                    account_id: id.account_id,
                    source: source.into(),
                }
            }
        };
        let account = Account { kind, username: creds.login.clone(), source: creds.source.clone() };
        self.on_blocking(move |a| a.save(&creds)).await?;
        Ok(account)
    }

    pub async fn remove_account(&self, kind: ForgeKind) -> Result<()> {
        self.on_blocking(move |a| a.remove(kind)).await
    }

    /// Adopts the GitHub CLI's token. `Ok(None)` when `gh` is missing or signed out.
    pub async fn import_gh_cli(&self) -> Result<Option<Account>> {
        let source = self.gh_token.clone();
        let token = tokio::task::spawn_blocking(move || source()).await.map_err(blocking_failed)?;
        match token {
            None => Ok(None),
            Some(t) => self.store_validated(ForgeKind::Github, "", &t, SOURCE_GH_CLI).await.map(Some),
        }
    }

    // ---- caching

    fn cache_key(repo: &ForgeRepo, list: &str, filter: &str) -> String {
        format!("{}|{}/{}|{list}|{filter}", kind_key(repo.kind), repo.owner, repo.repo)
    }

    /// Network first; on any failure serve the last good copy, marked stale.
    async fn cached<T: Serialize + DeserializeOwned>(
        &self,
        key: &str,
        fetch: impl Future<Output = Result<(T, Option<String>)>>,
    ) -> Result<Cached<T>> {
        match fetch.await {
            Ok((items, note)) => {
                let fetched_at = timefmt::now();
                match serde_json::to_string(&items) {
                    Ok(json) => {
                        if let Err(e) = self.store.cache_put(key, &json, fetched_at) {
                            tracing::warn!("could not cache {key}: {e}");
                        }
                    }
                    Err(e) => tracing::warn!("could not serialise {key} for the cache: {e}"),
                }
                Ok(Cached { items, fetched_at, stale: false, error: note })
            }
            Err(err) => {
                let hit = self.store.cache_get(key).ok().flatten();
                match hit.and_then(|(json, at)| Some((serde_json::from_str::<T>(&json).ok()?, at))) {
                    Some((items, fetched_at)) => {
                        Ok(Cached { items, fetched_at, stale: true, error: Some(user_message(&err)) })
                    }
                    None => Err(err),
                }
            }
        }
    }

    fn annotate(&self, repo: &ForgeRepo, prs: &mut [PullRequest]) {
        match self.store.pr_states(repo.kind, repo) {
            Ok(states) => apply_seen(prs, &states),
            Err(e) => tracing::warn!("could not read seen-state: {e}"),
        }
    }

    fn record(&self, repo: &ForgeRepo, items: &[(u64, Fingerprint)]) {
        if let Err(e) = self.store.record_pr_states(repo.kind, repo, items) {
            tracing::warn!("could not record seen-state: {e}");
        }
    }

    // ---- pull requests

    pub async fn list_prs(&self, repo: &ForgeRepo, filter: PrFilter) -> Result<Cached<Vec<PullRequest>>> {
        let key = Self::cache_key(repo, "prs", &format!("{filter:?}"));
        let fetch = async {
            let listed: Vec<(PullRequest, Fingerprint)> = match self.client(repo.kind).await? {
                Client::Github(c) => {
                    c.list_prs(repo, filter).await?.into_iter().map(|l| (l.pr, l.fingerprint)).collect()
                }
                Client::Bitbucket(c) => {
                    c.list_prs(repo, filter).await?.into_iter().map(|l| (l.pr, l.fingerprint)).collect()
                }
            };
            let prints: Vec<_> = listed.iter().map(|(pr, fp)| (pr.number, fp.clone())).collect();
            self.record(repo, &prints);
            Ok((listed.into_iter().map(|(pr, _)| pr).collect::<Vec<_>>(), None))
        };
        let mut result = self.cached(&key, fetch).await?;
        self.annotate(repo, &mut result.items);
        Ok(result)
    }

    pub async fn pr_detail(&self, repo: &ForgeRepo, number: u64) -> Result<PrDetail> {
        let (mut detail, fingerprint) = match self.client(repo.kind).await? {
            Client::Github(c) => c.pr_detail(repo, number).await?,
            Client::Bitbucket(c) => c.pr_detail(repo, number).await?,
        };
        self.record(repo, &[(number, fingerprint)]);
        self.annotate(repo, std::slice::from_mut(&mut detail.pr));
        Ok(detail)
    }

    pub async fn pr_diff(&self, repo: &ForgeRepo, number: u64) -> Result<Vec<FileDiff>> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.pr_diff(repo, number).await,
            Client::Bitbucket(c) => c.pr_diff(repo, number).await,
        }
    }

    /// Marks the PR as seen as of its latest known state; fetches it first if never observed.
    pub async fn mark_pr_seen(&self, repo: &ForgeRepo, number: u64) -> Result<()> {
        if !self.store.mark_pr_seen(repo.kind, repo, number)? {
            self.pr_detail(repo, number).await?;
        }
        Ok(())
    }

    pub async fn submit_review(&self, repo: &ForgeRepo, number: u64, event: ReviewEvent, body: &str) -> Result<()> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.submit_review(repo, number, event, body).await,
            Client::Bitbucket(c) => c.submit_review(repo, number, event, body).await,
        }
    }

    pub async fn pr_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.pr_comment(repo, number, body).await,
            Client::Bitbucket(c) => c.pr_comment(repo, number, body).await,
        }
    }

    /// Comment anchored to a line of the new side of the diff.
    pub async fn pr_inline_comment(
        &self,
        repo: &ForgeRepo,
        number: u64,
        body: &str,
        path: &str,
        line: u32,
    ) -> Result<Comment> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.pr_inline_comment(repo, number, body, path, line).await,
            Client::Bitbucket(c) => c.pr_inline_comment(repo, number, body, path, line).await,
        }
    }

    /// Replies on an inline thread; `thread_id` is `ReviewThread.id`.
    pub async fn pr_reply(&self, repo: &ForgeRepo, number: u64, thread_id: &str, body: &str) -> Result<Comment> {
        if body.trim().is_empty() {
            return Err(Error::Invalid("write a reply first".into()));
        }
        match self.client(repo.kind).await? {
            Client::Github(c) => c.pr_reply(repo, thread_id, body).await,
            Client::Bitbucket(c) => c.pr_reply(repo, number, thread_id, body).await,
        }
    }

    /// Returns a one-line summary suitable for the UI.
    pub async fn merge_pr(
        &self,
        repo: &ForgeRepo,
        number: u64,
        method: MergeMethod,
        delete_branch: bool,
    ) -> Result<String> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.merge_pr(repo, number, method, delete_branch).await,
            Client::Bitbucket(c) => c.merge_pr(repo, number, method, delete_branch).await,
        }
    }

    // ---- issues

    pub async fn list_issues(
        &self,
        repo: &ForgeRepo,
        filter: &IssueFilter,
        local_branches: &[String],
    ) -> Result<Cached<Vec<Issue>>> {
        let key = Self::cache_key(repo, "issues", &format!("{filter:?}"));
        let fetch = async {
            match self.client(repo.kind).await? {
                Client::Github(c) => Ok((c.list_issues(repo, filter, local_branches).await?, None)),
                Client::Bitbucket(c) => c.list_issues(repo, filter, local_branches).await,
            }
        };
        let mut result = self.cached(&key, fetch).await?;
        // Cached copies carry the branch list from when they were fetched.
        for issue in &mut result.items {
            issue.linked_branch = crate::branch::linked_branch(issue.number, local_branches);
        }
        Ok(result)
    }

    /// A single board, wrapped in a list so boards of several forges merge like other lists.
    pub async fn issue_board(&self, repo: &ForgeRepo, local_branches: &[String]) -> Result<Cached<Vec<IssueBoard>>> {
        let key = Self::cache_key(repo, "issue_board", "");
        let fetch = async {
            match self.client(repo.kind).await? {
                Client::Github(c) => Ok((vec![c.issue_board(repo, local_branches).await?], None)),
                Client::Bitbucket(c) => {
                    let mut filter =
                        IssueFilter { state: IssueState::Open, assigned_to_me: false, label: None, search: None };
                    let (mut issues, note) = c.list_issues(repo, &filter, local_branches).await?;
                    let open_total = issues.len() as u32;
                    if note.is_none() {
                        filter.state = IssueState::Closed;
                        issues.extend(c.list_issues(repo, &filter, local_branches).await?.0);
                    }
                    let cards = issues
                        .into_iter()
                        .map(|issue| BoardCard { issue, node_id: None, pull: None, placements: vec![] })
                        .collect();
                    let board =
                        IssueBoard { forge: repo.kind, projects: vec![], cards, open_total, project_access: true };
                    Ok((vec![board], note))
                }
            }
        };
        let mut result = self.cached(&key, fetch).await?;
        for card in result.items.iter_mut().flat_map(|b| &mut b.cards) {
            card.issue.linked_branch = crate::branch::linked_branch(card.issue.number, local_branches);
        }
        Ok(result)
    }

    /// Changes the status of an issue in a GitHub project, adding it to the project if needed.
    pub async fn move_issue(&self, repo: &ForgeRepo, to: &BoardMove) -> Result<()> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.move_issue(repo, to).await,
            Client::Bitbucket(_) => Err(Error::Invalid("Bitbucket issues have no project board".into())),
        }
    }

    pub async fn issue_detail(&self, repo: &ForgeRepo, number: u64, local_branches: &[String]) -> Result<IssueDetail> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.issue_detail(repo, number, local_branches).await,
            Client::Bitbucket(c) => c.issue_detail(repo, number, local_branches).await,
        }
    }

    pub async fn issue_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.issue_comment(repo, number, body).await,
            Client::Bitbucket(c) => c.issue_comment(repo, number, body).await,
        }
    }

    pub async fn set_issue_state(&self, repo: &ForgeRepo, number: u64, state: IssueState) -> Result<()> {
        match self.client(repo.kind).await? {
            Client::Github(c) => c.set_issue_state(repo, number, state).await,
            Client::Bitbucket(c) => c.set_issue_state(repo, number, state).await,
        }
    }
}
