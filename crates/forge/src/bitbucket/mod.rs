//! Bitbucket Cloud REST 2.0 client. Authentication is Basic `email:api_token`
//! (API tokens replace the deprecated app passwords).

pub mod map;

use serde_json::json;
use tokio::task::JoinSet;
use gitmur_model::model::*;
use gitmur_model::patch::parse_unified;
use gitmur_model::{Error, Result};

use crate::cache::Fingerprint;
use crate::http::{Api, HttpRequest, Method, error_message, map_status};
use crate::urlenc::{base64, encode_component};
use map::{BbComment, BbIssue, BbPr, BbStatus, DiffStatEntry, Me, Page};

pub const API: &str = "https://api.bitbucket.org/2.0";
const STATUS_FETCH_CONCURRENCY: usize = 8;

pub const TRACKER_DISABLED: &str =
    "the issue tracker is disabled for this Bitbucket repository (or the repository was not found)";

#[derive(Clone)]
pub struct Bitbucket {
    api: Api,
    auth_header: String,
    me: Me,
}

pub struct ListedPr {
    pub pr: PullRequest,
    pub fingerprint: Fingerprint,
}

/// What `GET /user` tells us about the token's owner.
pub struct Identity {
    pub login: String,
    pub account_id: Option<String>,
}

fn basic(email: &str, token: &str) -> String {
    format!("Basic {}", base64(format!("{email}:{token}").as_bytes()))
}

impl Bitbucket {
    pub fn new(api: Api, email: &str, token: &str, account_id: Option<String>) -> Self {
        Self { api, auth_header: basic(email, token), me: Me { account_id, uuid: None } }
    }

    pub async fn validate(api: &Api, email: &str, token: &str) -> Result<Identity> {
        let req = HttpRequest::get(format!("{API}/user"))
            .header("Authorization", basic(email, token))
            .header("Accept", "application/json");
        let user: map::BbUser = api.json(req, "your Bitbucket account").await?;
        Ok(Identity { login: user.name(), account_id: user.account_id.or(user.uuid) })
    }

    fn req(&self, method: Method, path: &str) -> HttpRequest {
        HttpRequest::new(method, format!("{API}{path}"))
            .header("Authorization", self.auth_header.clone())
            .header("Accept", "application/json")
    }

    fn repo_path(repo: &ForgeRepo) -> String {
        format!("/repositories/{}/{}", encode_component(&repo.owner), encode_component(&repo.repo))
    }

    fn what(repo: &ForgeRepo) -> String {
        format!("repository {}/{}", repo.owner, repo.repo)
    }

    async fn statuses(&self, repo: &ForgeRepo, number: u64) -> Result<Vec<BbStatus>> {
        let path = format!("{}/pullrequests/{number}/statuses?pagelen=50", Self::repo_path(repo));
        let page: Page<BbStatus> = self.api.json(self.req(Method::Get, &path), &format!("checks of #{number}")).await?;
        Ok(page.values)
    }

    pub async fn list_prs(&self, repo: &ForgeRepo, filter: PrFilter) -> Result<Vec<ListedPr>> {
        let (state, pagelen) = match filter {
            PrFilter::Merged => ("MERGED", 30),
            PrFilter::Open | PrFilter::InvolvesMe => ("OPEN", 50),
        };
        let path = format!(
            "{}/pullrequests?state={state}&pagelen={pagelen}&sort=-updated_on",
            Self::repo_path(repo)
        );
        let page: Page<BbPr> = self.api.json(self.req(Method::Get, &path), &Self::what(repo)).await?;
        let prs: Vec<BbPr> = page
            .values
            .into_iter()
            .filter(|p| filter != PrFilter::InvolvesMe || map::involves(p, &self.me))
            .collect();

        let mut statuses = if state == "OPEN" { self.fetch_statuses(repo, &prs).await } else { Default::default() };
        Ok(prs
            .iter()
            .map(|p| {
                let s = statuses.remove(&p.id).unwrap_or_default();
                let m = map::map_pr(p, &s, &self.me);
                ListedPr { pr: m.pr, fingerprint: m.fingerprint }
            })
            .collect())
    }

    /// One request per PR; a failure only costs that PR its checks.
    async fn fetch_statuses(&self, repo: &ForgeRepo, prs: &[BbPr]) -> std::collections::HashMap<u64, Vec<BbStatus>> {
        let mut out = std::collections::HashMap::new();
        for batch in prs.chunks(STATUS_FETCH_CONCURRENCY) {
            let mut set = JoinSet::new();
            for pr in batch {
                let (client, repo, id) = (self.clone(), repo.clone(), pr.id);
                set.spawn(async move { (id, client.statuses(&repo, id).await) });
            }
            while let Some(joined) = set.join_next().await {
                match joined {
                    Ok((id, Ok(s))) => {
                        out.insert(id, s);
                    }
                    Ok((id, Err(e))) => tracing::warn!("checks for Bitbucket PR #{id} unavailable: {e}"),
                    Err(e) => tracing::warn!("checks task failed: {e}"),
                }
            }
        }
        out
    }

    pub async fn pr_detail(&self, repo: &ForgeRepo, number: u64) -> Result<(PrDetail, Fingerprint)> {
        let base = format!("{}/pullrequests/{number}", Self::repo_path(repo));
        let what = format!("pull request #{number}");
        let get = |suffix: &str| self.req(Method::Get, &format!("{base}{suffix}"));

        let (pr, stat, statuses, comments, commits) = tokio::try_join!(
            self.api.json::<BbPr>(get(""), &what),
            self.api.json::<Page<DiffStatEntry>>(get("/diffstat?pagelen=100"), &what),
            self.api.json::<Page<BbStatus>>(get("/statuses?pagelen=50"), &what),
            self.api.json::<Page<BbComment>>(get("/comments?pagelen=100"), &what),
            self.api.json::<Page<serde_json::Value>>(get("/commits?pagelen=100"), &what),
        )?;

        let mapped = map::map_pr(&pr, &statuses.values, &self.me);
        let detail = PrDetail {
            body: pr.description.clone(),
            commits: commits.size.unwrap_or(commits.values.len() as u32),
            head_oid: pr.source.commit.as_ref().and_then(|c| c.hash.clone()),
            files: stat.values.iter().filter_map(map::map_diffstat).collect(),
            checks: statuses.values.iter().map(map::map_check).collect(),
            reviewers: map::reviewers(&pr),
            threads: map::map_threads(&comments.values),
            mergeable: None,
            merge_methods: map::merge_methods(&pr),
            pr: mapped.pr,
        };
        Ok((detail, mapped.fingerprint))
    }

    pub async fn pr_diff(&self, repo: &ForgeRepo, number: u64) -> Result<Vec<FileDiff>> {
        let path = format!("{}/pullrequests/{number}/diff", Self::repo_path(repo));
        let req = self.req(Method::Get, &path).header("Accept", "text/plain");
        let resp = self.api.call(req, &format!("the diff of #{number}")).await?;
        Ok(parse_unified(&resp.body))
    }

    pub async fn submit_review(&self, repo: &ForgeRepo, number: u64, event: ReviewEvent, body: &str) -> Result<()> {
        let base = format!("{}/pullrequests/{number}", Self::repo_path(repo));
        let what = format!("a review on #{number}");
        match event {
            ReviewEvent::Approve | ReviewEvent::RequestChanges => {
                let action = if event == ReviewEvent::Approve { "approve" } else { "request-changes" };
                self.api.call(self.req(Method::Post, &format!("{base}/{action}")), &what).await?;
                if !body.trim().is_empty() {
                    self.pr_comment(repo, number, body).await?;
                }
            }
            ReviewEvent::Comment => {
                if body.trim().is_empty() {
                    return Err(Error::Invalid("write a comment first".into()));
                }
                self.pr_comment(repo, number, body).await?;
            }
        }
        Ok(())
    }

    pub async fn pr_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        self.post_pr_comment(repo, number, json!({ "content": { "raw": body } })).await
    }

    pub async fn pr_inline_comment(
        &self,
        repo: &ForgeRepo,
        number: u64,
        body: &str,
        path: &str,
        line: u32,
    ) -> Result<Comment> {
        self.post_pr_comment(
            repo,
            number,
            json!({ "content": { "raw": body }, "inline": { "path": path, "to": line } }),
        )
        .await
    }

    /// `thread_id` is the root comment id (`ReviewThread.id`).
    pub async fn pr_reply(&self, repo: &ForgeRepo, number: u64, thread_id: &str, body: &str) -> Result<Comment> {
        let parent: u64 = thread_id
            .parse()
            .map_err(|_| Error::Invalid(format!("'{thread_id}' is not a Bitbucket comment id")))?;
        self.post_pr_comment(repo, number, json!({ "content": { "raw": body }, "parent": { "id": parent } })).await
    }

    async fn post_pr_comment(&self, repo: &ForgeRepo, number: u64, body: serde_json::Value) -> Result<Comment> {
        let path = format!("{}/pullrequests/{number}/comments", Self::repo_path(repo));
        let c: BbComment =
            self.api.json(self.req(Method::Post, &path).json(&body), &format!("a comment on #{number}")).await?;
        Ok(map::map_comment(&c))
    }

    pub async fn merge_pr(
        &self,
        repo: &ForgeRepo,
        number: u64,
        method: MergeMethod,
        delete_branch: bool,
    ) -> Result<String> {
        let path = format!("{}/pullrequests/{number}/merge", Self::repo_path(repo));
        let req = self.req(Method::Post, &path).json(&json!({
            "type": "pullrequest",
            "merge_strategy": map::merge_strategy(method),
            "close_source_branch": delete_branch,
        }));
        let resp = self.api.raw(req).await?;
        if !resp.is_success() {
            if matches!(resp.status, 400 | 405 | 409 | 422) {
                let reason = error_message(&resp.body).unwrap_or_else(|| "Bitbucket refused the merge".into());
                return Err(Error::Blocked(format!("#{number} cannot be merged: {reason}")));
            }
            return Err(map_status(ForgeKind::Bitbucket, &resp, &format!("the merge of #{number}")));
        }
        Ok(if delete_branch { format!("Merged #{number}; source branch closed") } else { format!("Merged #{number}") })
    }

    // ---- issues

    /// Returns the issues and, when the tracker is off, a note instead of an error.
    pub async fn list_issues(
        &self,
        repo: &ForgeRepo,
        filter: &IssueFilter,
        local_branches: &[String],
    ) -> Result<(Vec<Issue>, Option<String>)> {
        let states = match filter.state {
            IssueState::Open => &["new", "open", "on hold"][..],
            IssueState::Closed => &["resolved", "closed", "invalid", "duplicate", "wontfix"][..],
        };
        let mut q = format!(
            "({})",
            states.iter().map(|s| format!("state=\"{s}\"")).collect::<Vec<_>>().join(" OR ")
        );
        if filter.assigned_to_me {
            match &self.me.account_id {
                Some(id) => q.push_str(&format!(" AND assignee.account_id=\"{}\"", bb_escape(id))),
                None => return Err(Error::Invalid("could not tell which Bitbucket account is yours".into())),
            }
        }
        if let Some(text) = filter.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let t = bb_escape(text);
            q.push_str(&format!(" AND (title ~ \"{t}\" OR content.raw ~ \"{t}\")"));
        }
        let path = format!(
            "{}/issues?pagelen=50&sort=-updated_on&q={}",
            Self::repo_path(repo),
            encode_component(&q)
        );
        let resp = self.api.raw(self.req(Method::Get, &path)).await?;
        if resp.status == 404 {
            return Ok((Vec::new(), Some(TRACKER_DISABLED.into())));
        }
        if !resp.is_success() {
            return Err(map_status(ForgeKind::Bitbucket, &resp, &Self::what(repo)));
        }
        let page: Page<BbIssue> = resp.json()?;
        let wanted = filter.label.as_deref().map(str::to_ascii_lowercase);
        let issues = page
            .values
            .iter()
            .map(|i| map::map_issue(i, local_branches))
            .filter(|i| {
                wanted.as_ref().is_none_or(|w| i.labels.iter().any(|l| l.name.eq_ignore_ascii_case(w)))
            })
            .collect();
        Ok((issues, None))
    }

    pub async fn issue_detail(&self, repo: &ForgeRepo, number: u64, local_branches: &[String]) -> Result<IssueDetail> {
        let base = format!("{}/issues/{number}", Self::repo_path(repo));
        let what = format!("issue #{number}");
        let (raw, comments) = tokio::try_join!(
            self.api.json::<BbIssue>(self.req(Method::Get, &base), &what),
            self.api.json::<Page<BbComment>>(self.req(Method::Get, &format!("{base}/comments?pagelen=100")), &what),
        )?;
        let comments: Vec<Comment> =
            comments.values.iter().filter(|c| !c.deleted && !c.content.raw.is_empty()).map(map::map_comment).collect();
        let mut issue = map::map_issue(&raw, local_branches);
        issue.comments = comments.len() as u32;
        let suggested_branch = crate::branch::suggest_branch_name(&issue);
        Ok(IssueDetail {
            body: raw.content.map(|c| c.raw).unwrap_or_default(),
            issue,
            comments,
            suggested_branch,
        })
    }

    pub async fn issue_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        let path = format!("{}/issues/{number}/comments", Self::repo_path(repo));
        let req = self.req(Method::Post, &path).json(&json!({ "content": { "raw": body } }));
        let c: BbComment = self.api.json(req, &format!("a comment on issue #{number}")).await?;
        Ok(map::map_comment(&c))
    }

    pub async fn set_issue_state(&self, repo: &ForgeRepo, number: u64, state: IssueState) -> Result<()> {
        let new = match state {
            IssueState::Open => "open",
            IssueState::Closed => "closed",
        };
        let path = format!("{}/issues/{number}/changes", Self::repo_path(repo));
        let req = self.req(Method::Post, &path).json(&json!({ "changes": { "state": { "new": new } } }));
        self.api.call(req, &format!("issue #{number}")).await?;
        Ok(())
    }
}

/// Escapes a value for use inside a quoted Bitbucket query string.
fn bb_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}
