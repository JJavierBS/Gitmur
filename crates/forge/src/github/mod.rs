//! GitHub client: GraphQL for PR list/detail, REST for writes, issues and diffs.

mod board;
mod gql;
pub mod map;

use serde_json::json;
use gitmur_model::model::*;
use gitmur_model::patch::parse_unified;
use gitmur_model::{Error, Result};

use crate::cache::Fingerprint;
use crate::http::{Api, HttpRequest, Method, error_message};
use crate::urlenc::{encode_component, encode_path};

pub const API: &str = "https://api.github.com";
const JSON_ACCEPT: &str = "application/vnd.github+json";
const API_VERSION: &str = "2022-11-28";

pub struct Github {
    api: Api,
    token: String,
    login: String,
}

pub struct ListedPr {
    pub pr: PullRequest,
    pub fingerprint: Fingerprint,
}

impl Github {
    pub fn new(api: Api, token: String, login: String) -> Self {
        Self { api, token, login }
    }

    /// Validates a token and returns its login.
    pub async fn validate(api: &Api, token: &str) -> Result<String> {
        #[derive(serde::Deserialize)]
        struct Me {
            login: String,
        }
        let req = auth(HttpRequest::get(format!("{API}/user")), token);
        let me: Me = api.json(req, "your GitHub account").await?;
        Ok(me.login)
    }

    fn rest(&self, method: Method, path: &str) -> HttpRequest {
        auth(HttpRequest::new(method, format!("{API}{path}")), &self.token)
    }

    fn repo_path(repo: &ForgeRepo) -> String {
        format!("/repos/{}/{}", encode_component(&repo.owner), encode_component(&repo.repo))
    }

    fn what(repo: &ForgeRepo) -> String {
        format!("repository {}/{}", repo.owner, repo.repo)
    }

    async fn graphql<T: serde::de::DeserializeOwned>(
        &self,
        query: String,
        variables: serde_json::Value,
        repo: &ForgeRepo,
    ) -> Result<gql::Response<T>> {
        let req = auth(HttpRequest::new(Method::Post, format!("{API}/graphql")), &self.token)
            .json(&json!({ "query": query, "variables": variables }));
        self.api.json(req, &Self::what(repo)).await
    }

    fn graphql_error<T>(resp: &gql::Response<T>, repo: &ForgeRepo) -> Error {
        if resp.errors.iter().any(|e| e.kind.as_deref() == Some("NOT_FOUND")) {
            return Error::NotFound(format!("{} was not found, or the token has no access to it", Self::what(repo)));
        }
        let msg = resp.errors.first().map(|e| e.message.as_str()).unwrap_or("empty response");
        Error::Forge(format!("GitHub could not answer for {}: {msg}", Self::what(repo)))
    }

    pub async fn list_prs(&self, repo: &ForgeRepo, filter: PrFilter) -> Result<Vec<ListedPr>> {
        let (states, first) = match filter {
            PrFilter::Merged => ("[MERGED]", 30),
            PrFilter::Open | PrFilter::InvolvesMe => ("[OPEN]", 50),
        };
        let resp: gql::Response<gql::ListData> = self
            .graphql(
                gql::list_query(states, first),
                json!({ "owner": repo.owner, "name": repo.repo }),
                repo,
            )
            .await?;
        let Some(data) = resp.data.as_ref().filter(|d| d.repository.is_some()) else {
            return Err(Self::graphql_error(&resp, repo));
        };
        let viewer = &data.viewer.login;
        let nodes = data.repository.as_ref().map(|r| &r.pull_requests).into_iter().flat_map(|n| n.iter());
        Ok(nodes
            .filter(|n| filter != PrFilter::InvolvesMe || map::involves(n, viewer))
            .map(|n| {
                let m = map::map_pr(n, viewer);
                ListedPr { pr: m.pr, fingerprint: m.fingerprint }
            })
            .collect())
    }

    pub async fn pr_detail(&self, repo: &ForgeRepo, number: u64) -> Result<(PrDetail, Fingerprint)> {
        let resp: gql::Response<gql::DetailData> = self
            .graphql(
                gql::detail_query(),
                json!({ "owner": repo.owner, "name": repo.repo, "number": number }),
                repo,
            )
            .await?;
        let found = resp.data.as_ref().and_then(|d| {
            let r = d.repository.as_ref()?;
            Some((r.pull_request.as_ref()?, r, d.viewer.login.as_str()))
        });
        match found {
            Some((node, r, viewer)) => Ok(map::map_detail(node, r, viewer)),
            None if resp.errors.is_empty() => {
                Err(Error::NotFound(format!("pull request #{number} in {}/{}", repo.owner, repo.repo)))
            }
            None => Err(Self::graphql_error(&resp, repo)),
        }
    }

    pub async fn pr_diff(&self, repo: &ForgeRepo, number: u64) -> Result<Vec<FileDiff>> {
        let req = self
            .rest(Method::Get, &format!("{}/pulls/{number}", Self::repo_path(repo)))
            .header("Accept", "application/vnd.github.diff");
        let resp = self.api.call(req, &format!("the diff of #{number}")).await?;
        Ok(parse_unified(&resp.body))
    }

    pub async fn submit_review(&self, repo: &ForgeRepo, number: u64, event: ReviewEvent, body: &str) -> Result<()> {
        let event_name = match event {
            ReviewEvent::Approve => "APPROVE",
            ReviewEvent::RequestChanges => "REQUEST_CHANGES",
            ReviewEvent::Comment => "COMMENT",
        };
        if event != ReviewEvent::Approve && body.trim().is_empty() {
            return Err(Error::Invalid("GitHub needs a message for this kind of review".into()));
        }
        let req = self
            .rest(Method::Post, &format!("{}/pulls/{number}/reviews", Self::repo_path(repo)))
            .json(&json!({ "event": event_name, "body": body }));
        self.api.call(req, &format!("a review on #{number}")).await?;
        Ok(())
    }

    pub async fn pr_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        self.post_comment(repo, number, body).await
    }

    pub async fn pr_inline_comment(
        &self,
        repo: &ForgeRepo,
        number: u64,
        body: &str,
        path: &str,
        line: u32,
    ) -> Result<Comment> {
        let head = self.pull_info(repo, number).await?;
        let req = self
            .rest(Method::Post, &format!("{}/pulls/{number}/comments", Self::repo_path(repo)))
            .json(&json!({ "body": body, "commit_id": head.head.sha, "path": path, "line": line, "side": "RIGHT" }));
        let c: map::RestComment = self.api.json(req, &format!("a comment on #{number}")).await?;
        Ok(map::map_rest_comment(&c))
    }

    /// `thread_id` is the GraphQL node id from `ReviewThread.id`.
    pub async fn pr_reply(&self, repo: &ForgeRepo, thread_id: &str, body: &str) -> Result<Comment> {
        let resp: gql::Response<gql::ReplyData> = self
            .graphql(
                gql::REPLY_MUTATION.to_string(),
                json!({ "thread": thread_id, "body": body }),
                repo,
            )
            .await?;
        let comment = resp.data.as_ref().and_then(|d| d.reply.as_ref()).and_then(|r| r.comment.as_ref());
        match comment {
            Some(c) => Ok(Comment {
                id: c.id.clone(),
                author: c.author.as_ref().map(|a| a.login.clone()).unwrap_or_else(|| "ghost".into()),
                body: c.body.clone(),
                created_at: crate::timefmt::parse_or_zero(c.created_at.as_deref()),
            }),
            None => Err(Self::graphql_error(&resp, repo)),
        }
    }

    async fn post_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        let req = self
            .rest(Method::Post, &format!("{}/issues/{number}/comments", Self::repo_path(repo)))
            .json(&json!({ "body": body }));
        let c: map::RestComment = self.api.json(req, &format!("a comment on #{number}")).await?;
        Ok(map::map_rest_comment(&c))
    }

    async fn pull_info(&self, repo: &ForgeRepo, number: u64) -> Result<PullInfo> {
        let req = self.rest(Method::Get, &format!("{}/pulls/{number}", Self::repo_path(repo)));
        self.api.json(req, &format!("pull request #{number}")).await
    }

    /// Returns a one-line summary of what happened.
    pub async fn merge_pr(
        &self,
        repo: &ForgeRepo,
        number: u64,
        method: MergeMethod,
        delete_branch: bool,
    ) -> Result<String> {
        let info = self.pull_info(repo, number).await?;
        let method_name = match method {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
        };
        let req = self
            .rest(Method::Put, &format!("{}/pulls/{number}/merge", Self::repo_path(repo)))
            .json(&json!({ "merge_method": method_name }));
        let resp = self.api.raw(req).await?;
        if !resp.is_success() {
            if matches!(resp.status, 405 | 409 | 422) {
                let reason = error_message(&resp.body).unwrap_or_else(|| "GitHub refused the merge".into());
                return Err(Error::Blocked(format!("#{number} cannot be merged: {reason}")));
            }
            return Err(crate::http::map_status(ForgeKind::Github, &resp, &format!("the merge of #{number}")));
        }

        let mut message = format!("Merged #{number}");
        let same_repo = info.head.repo.as_ref().is_some_and(|r| {
            info.base.repo.as_ref().is_some_and(|b| r.full_name.eq_ignore_ascii_case(&b.full_name))
        });
        if delete_branch && same_repo {
            let branch = &info.head.r#ref;
            let req = self.rest(
                Method::Delete,
                &format!("{}/git/refs/heads/{}", Self::repo_path(repo), encode_path(branch)),
            );
            match self.api.raw(req).await {
                Ok(r) if r.is_success() || r.status == 404 || r.status == 422 => {
                    message.push_str(&format!("; deleted branch {branch}"));
                }
                Ok(r) => message.push_str(&format!("; could not delete branch {branch} (HTTP {})", r.status)),
                Err(e) => message.push_str(&format!("; could not delete branch {branch}: {e}")),
            }
        } else if delete_branch {
            message.push_str("; the branch lives in a fork, so it was left alone");
        }
        Ok(message)
    }

    pub async fn list_issues(
        &self,
        repo: &ForgeRepo,
        filter: &IssueFilter,
        local_branches: &[String],
    ) -> Result<Vec<Issue>> {
        let state = match filter.state {
            IssueState::Open => "open",
            IssueState::Closed => "closed",
        };
        let search = filter.search.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let raw: Vec<map::RestIssue> = if let Some(text) = search {
            let mut q = format!("repo:{}/{} is:issue is:{state}", repo.owner, repo.repo);
            if let Some(label) = &filter.label {
                q.push_str(&format!(" label:\"{}\"", label.replace('"', "")));
            }
            if filter.assigned_to_me {
                q.push_str(&format!(" assignee:{}", self.login));
            }
            q.push(' ');
            q.push_str(text);
            let req = self.rest(
                Method::Get,
                &format!("/search/issues?q={}&sort=updated&order=desc&per_page=50", encode_component(&q)),
            );
            let result: map::SearchResult = self.api.json(req, "the issue search").await?;
            result.items
        } else {
            let mut path = format!(
                "{}/issues?state={state}&sort=updated&direction=desc&per_page=50",
                Self::repo_path(repo)
            );
            if let Some(label) = &filter.label {
                path.push_str(&format!("&labels={}", encode_component(label)));
            }
            if filter.assigned_to_me {
                path.push_str(&format!("&assignee={}", encode_component(&self.login)));
            }
            self.api.json(self.rest(Method::Get, &path), &Self::what(repo)).await?
        };
        Ok(raw
            .iter()
            .filter(|i| i.pull_request.is_none())
            .map(|i| map::map_issue(i, local_branches))
            .collect())
    }

    pub async fn issue_detail(&self, repo: &ForgeRepo, number: u64, local_branches: &[String]) -> Result<IssueDetail> {
        let base = format!("{}/issues/{number}", Self::repo_path(repo));
        let what = format!("issue #{number}");
        let raw: map::RestIssue = self.api.json(self.rest(Method::Get, &base), &what).await?;
        let comments: Vec<map::RestComment> = self
            .api
            .json(self.rest(Method::Get, &format!("{base}/comments?per_page=100")), &what)
            .await?;
        let issue = map::map_issue(&raw, local_branches);
        let suggested_branch = crate::branch::suggest_branch_name(&issue);
        Ok(IssueDetail {
            issue,
            body: raw.body.unwrap_or_default(),
            comments: comments.iter().map(map::map_rest_comment).collect(),
            suggested_branch,
        })
    }

    pub async fn issue_comment(&self, repo: &ForgeRepo, number: u64, body: &str) -> Result<Comment> {
        self.post_comment(repo, number, body).await
    }

    pub async fn set_issue_state(&self, repo: &ForgeRepo, number: u64, state: IssueState) -> Result<()> {
        let body = match state {
            IssueState::Open => json!({ "state": "open" }),
            IssueState::Closed => json!({ "state": "closed", "state_reason": "completed" }),
        };
        let req = self.rest(Method::Patch, &format!("{}/issues/{number}", Self::repo_path(repo))).json(&body);
        self.api.call(req, &format!("issue #{number}")).await?;
        Ok(())
    }
}

fn auth(req: HttpRequest, token: &str) -> HttpRequest {
    req.header("Authorization", format!("Bearer {token}"))
        .header("Accept", JSON_ACCEPT)
        .header("X-GitHub-Api-Version", API_VERSION)
}

#[derive(serde::Deserialize)]
struct PullInfo {
    head: PullSide,
    base: PullSide,
}

#[derive(serde::Deserialize)]
struct PullSide {
    r#ref: String,
    #[serde(default)]
    sha: String,
    repo: Option<PullRepo>,
}

#[derive(serde::Deserialize)]
struct PullRepo {
    full_name: String,
}
