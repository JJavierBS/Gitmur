mod common;

use common::*;
use gitmur_forge::{Method, SecretStore};
use gitmur_model::Error;
use gitmur_model::model::*;

#[tokio::test]
async fn set_token_validates_then_stores_in_secret_store() {
    let e = env();
    e.fake.route(Method::Get, "api.github.com/user", None, 401, "{}".into());
    let err = e.forges.set_token(ForgeKind::Github, "", "bad").await.unwrap_err();
    assert!(err.to_string().contains("token was rejected"), "{err}");
    assert_eq!(e.secrets.get("github").unwrap(), None);

    github_login(&e).await;
    assert_eq!(e.secrets.get("github").unwrap().as_deref(), Some("ghp_secret"));
    let accounts = e.forges.accounts().await.unwrap();
    assert_eq!(accounts, vec![Account { kind: ForgeKind::Github, username: "octo".into(), source: "keychain".into() }]);
    let req = e.fake.sent().pop().unwrap();
    assert_eq!(Fake::header_of(&req, "authorization").as_deref(), Some("Bearer ghp_secret"));
}

#[tokio::test]
async fn gh_cli_import_and_env_token() {
    let e = env_with(&[], Some("gho_cli"));
    e.fake.route(Method::Get, "api.github.com/user", None, 200, fixture("github_user.json"));
    let acc = e.forges.import_gh_cli().await.unwrap().unwrap();
    assert_eq!((acc.username.as_str(), acc.source.as_str()), ("octo", "gh-cli"));

    let none = env();
    assert!(none.forges.import_gh_cli().await.unwrap().is_none());

    let from_env = env_with(&[("GITHUB_TOKEN", "envtok")], None);
    from_env.fake.route(Method::Get, "api.github.com/user", None, 200, fixture("github_user.json"));
    let accounts = from_env.forges.accounts().await.unwrap();
    assert_eq!(accounts[0].source, "env");
    assert_eq!(accounts[0].username, "octo");
    assert!(from_env.forges.remove_account(ForgeKind::Github).await.is_err());
}

#[tokio::test]
async fn lists_open_prs_with_derived_fields() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    let list = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    assert!(!list.stale && list.error.is_none());
    assert_eq!(list.items.len(), 3);

    let a = &list.items[0];
    assert_eq!((a.number, a.mine, a.column), (228, true, PrColumn::ChangesRequested));
    assert_eq!(a.checks.state, CheckState::Failed);
    assert_eq!((a.checks.total, a.checks.passed, a.checks.failed), (3, 2, 1));
    assert_eq!((a.reviews.approvals, a.reviews.changes_requested), (1, 1));
    assert_eq!(a.updated_at, 1_772_615_730);

    let b = &list.items[1];
    assert_eq!((b.column, b.mine, b.reviews.requested_from_me, b.checks.state), (PrColumn::AwaitingReview, false, true, CheckState::None));

    let c = &list.items[2];
    assert_eq!((c.column, c.state, c.checks.state), (PrColumn::Draft, PrState::Draft, CheckState::Pending));
}

#[tokio::test]
async fn involves_me_filters_client_side() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    let list = e.forges.list_prs(&gh_repo(), PrFilter::InvolvesMe).await.unwrap();
    let numbers: Vec<u64> = list.items.iter().map(|p| p.number).collect();
    assert_eq!(numbers, vec![228, 230]);
}

#[tokio::test]
async fn changed_since_seen_flow() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    let first = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    assert!(first.items.iter().all(|p| !p.changed_since_seen));

    // The failing check turns green and two comments arrive.
    let updated = fixture("github_prs_open.json")
        .replace("\"conclusion\":\"FAILURE\"", "\"conclusion\":\"SUCCESS\"")
        .replace("\"comments\":{\"totalCount\":3}", "\"comments\":{\"totalCount\":5}");
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, updated);
    let second = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    let a = &second.items[0];
    assert!(a.changed_since_seen);
    assert_eq!(a.change_note.as_deref(), Some("checks went from 1 failing to passing; 2 new comments"));
    assert!(!second.items[1].changed_since_seen);

    e.forges.mark_pr_seen(&gh_repo(), 228).await.unwrap();
    let third = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    assert!(!third.items[0].changed_since_seen);
}

#[tokio::test]
async fn detail_maps_threads_files_and_merge_methods() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequest(number"), 200, fixture("github_pr_detail.json"));
    let d = e.forges.pr_detail(&gh_repo(), 228).await.unwrap();
    assert_eq!(d.commits, 4);
    assert_eq!(d.mergeable, Some(true));
    assert_eq!(d.merge_methods, vec![MergeMethod::Merge, MergeMethod::Squash]);
    assert_eq!(d.files[1].status, ChangeStatus::Added);
    assert_eq!(d.threads[0].line, Some(42));
    assert_eq!(d.threads[0].comments[0].author, "mona");
    assert_eq!(d.checks[0].state, CheckState::Failed);
    let states: Vec<_> = d.reviewers.iter().map(|r| (r.login.as_str(), r.state)).collect();
    assert_eq!(states, vec![("mona", ReviewState::ChangesRequested), ("zed", ReviewState::Pending)]);
    assert_eq!(d.head_oid.as_deref(), Some("1111111111111111111111111111111111111111"));
}

#[tokio::test]
async fn diff_is_parsed() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Get, "/pulls/228", None, 200, fixture("github_diff.patch"));
    let files = e.forges.pr_diff(&gh_repo(), 228).await.unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "src/lane.rs");
    assert_eq!(files[0].status, ChangeStatus::Added);
    let req = e.fake.sent().pop().unwrap();
    assert_eq!(Fake::header_of(&req, "accept").as_deref(), Some("application/vnd.github.diff"));
}

fn pull_json() -> String {
    r#"{"head":{"ref":"feat/graph-engine","sha":"abc","repo":{"full_name":"acme/widgets"}},"base":{"ref":"main","repo":{"full_name":"acme/widgets"}}}"#.into()
}

#[tokio::test]
async fn merge_squash_deletes_branch() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Get, "/pulls/228", None, 200, pull_json());
    e.fake.route(Method::Put, "/pulls/228/merge", None, 200, r#"{"merged":true}"#.into());
    e.fake.route(Method::Delete, "/git/refs/heads/feat/graph-engine", None, 204, String::new());
    let msg = e.forges.merge_pr(&gh_repo(), 228, MergeMethod::Squash, true).await.unwrap();
    assert!(msg.contains("Merged #228") && msg.contains("deleted branch feat/graph-engine"), "{msg}");
    let put = e.fake.sent().into_iter().find(|r| r.method == Method::Put).unwrap();
    assert!(put.body.unwrap().contains("\"merge_method\":\"squash\""));
}

#[tokio::test]
async fn merge_blocked_carries_reason_and_skips_delete() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Get, "/pulls/228", None, 200, pull_json());
    e.fake.route(Method::Put, "/pulls/228/merge", None, 405, r#"{"message":"Required status check \"build\" is expected."}"#.into());
    let err = e.forges.merge_pr(&gh_repo(), 228, MergeMethod::Merge, true).await.unwrap_err();
    assert!(matches!(&err, Error::Blocked(m) if m.contains("#228") && m.contains("Required status check")), "{err}");
    assert!(e.fake.sent().iter().all(|r| r.method != Method::Delete));
}

#[tokio::test]
async fn review_requires_message_unless_approving() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "/pulls/5/reviews", None, 200, "{}".into());
    assert!(matches!(
        e.forges.submit_review(&gh_repo(), 5, ReviewEvent::RequestChanges, " ").await,
        Err(Error::Invalid(_))
    ));
    e.forges.submit_review(&gh_repo(), 5, ReviewEvent::Approve, "").await.unwrap();
    let req = e.fake.sent().pop().unwrap();
    assert!(req.body.unwrap().contains("\"event\":\"APPROVE\""));
}

#[tokio::test]
async fn issues_skip_pull_requests_and_link_branches() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Get, "/repos/acme/widgets/issues?", None, 200, fixture("github_issues.json"));
    let filter = IssueFilter { state: IssueState::Open, assigned_to_me: true, label: Some("bug".into()), search: None };
    let branches = vec!["main".to_string(), "fix/244-graph-jumps".to_string()];
    let list = e.forges.list_issues(&gh_repo(), &filter, &branches).await.unwrap();
    assert_eq!(list.items.len(), 2);
    assert_eq!(list.items[0].linked_branch.as_deref(), Some("fix/244-graph-jumps"));
    assert_eq!(list.items[1].linked_branch, None);
    let url = e.fake.sent().pop().unwrap().url;
    assert!(url.contains("assignee=octo") && url.contains("labels=bug") && url.contains("state=open"), "{url}");
}

#[tokio::test]
async fn issue_search_uses_search_endpoint() {
    let e = env();
    github_login(&e).await;
    let body = format!("{{\"items\":{}}}", fixture("github_issues.json"));
    e.fake.route(Method::Get, "/search/issues", None, 200, body);
    let filter = IssueFilter { state: IssueState::Open, assigned_to_me: false, label: None, search: Some("graph jumps".into()) };
    let list = e.forges.list_issues(&gh_repo(), &filter, &[]).await.unwrap();
    assert_eq!(list.items.len(), 2);
    let url = e.fake.sent().pop().unwrap().url;
    assert!(url.contains("graph%20jumps"), "{url}");
}

#[tokio::test]
async fn issue_detail_suggests_branch() {
    let e = env();
    github_login(&e).await;
    let issues = fixture("github_issues.json");
    let first: serde_json::Value = serde_json::from_str(&issues).unwrap();
    e.fake.route(Method::Get, "/issues/244", None, 200, first[0].to_string());
    e.fake.route(Method::Get, "/issues/244/comments", None, 200,
        r#"[{"id":9,"user":{"login":"mona"},"body":"+1","created_at":"2026-02-02T00:00:00Z"}]"#.into());
    let d = e.forges.issue_detail(&gh_repo(), 244, &[]).await.unwrap();
    assert_eq!(d.suggested_branch, "fix/244-graph-jumps-on-resize");
    assert_eq!(d.comments.len(), 1);
    assert_eq!(d.body, "It jumps.");
}

#[tokio::test]
async fn no_account_without_cache_is_an_error() {
    let e = env();
    let err = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap_err();
    assert!(matches!(err, Error::NoAccount(_)));
}

#[tokio::test]
async fn reply_uses_thread_mutation() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("addPullRequestReviewThreadReply"), 200,
        r#"{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"C2","author":{"login":"octo"},"body":"done","createdAt":"2026-03-04T09:15:30Z"}}}}"#.into());
    let c = e.forges.pr_reply(&gh_repo(), 228, "T1", "done").await.unwrap();
    assert_eq!((c.id.as_str(), c.author.as_str(), c.created_at), ("C2", "octo", 1_772_615_730));
    let body = e.fake.sent().pop().unwrap().body.unwrap();
    assert!(body.contains("\"thread\":\"T1\""), "{body}");
    assert!(matches!(e.forges.pr_reply(&gh_repo(), 228, "T1", " ").await, Err(Error::Invalid(_))));
}
