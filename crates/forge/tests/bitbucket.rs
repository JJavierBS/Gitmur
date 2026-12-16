mod common;

use common::*;
use gitmur_forge::{Method, SecretStore};
use gitmur_model::Error;
use gitmur_model::model::*;

fn routes(e: &Env) {
    e.fake.route(Method::Get, "/pullrequests?state=OPEN", None, 200, fixture("bitbucket_prs_open.json"));
    e.fake.route(Method::Get, "/statuses", None, 200, r#"{"values":[]}"#.into());
    e.fake.route(Method::Get, "/pullrequests/12/statuses", None, 200, fixture("bitbucket_statuses_12.json"));
}

#[tokio::test]
async fn set_token_uses_basic_auth_with_email() {
    let e = env();
    bitbucket_login(&e).await;
    let req = e.fake.sent().pop().unwrap();
    // base64("me@example.com:bbtok")
    assert_eq!(Fake::header_of(&req, "authorization").as_deref(), Some("Basic bWVAZXhhbXBsZS5jb206YmJ0b2s="));
    assert_eq!(e.secrets.get("bitbucket").unwrap().as_deref(), Some("bbtok"));
    let acc = e.forges.accounts().await.unwrap();
    assert_eq!(acc[0].username, "octo");
    let err = e.forges.set_token(ForgeKind::Bitbucket, "", "x").await.unwrap_err();
    assert!(matches!(err, Error::Invalid(_)));
}

#[tokio::test]
async fn lists_open_prs_with_checks_and_review_state() {
    let e = env();
    bitbucket_login(&e).await;
    routes(&e);
    let list = e.forges.list_prs(&bb_repo(), PrFilter::Open).await.unwrap();
    assert_eq!(list.items.len(), 3);
    let a = &list.items[0];
    assert_eq!((a.number, a.mine, a.column), (12, true, PrColumn::ChangesRequested));
    assert_eq!((a.checks.state, a.checks.failed, a.checks.passed), (CheckState::Failed, 1, 1));
    assert_eq!(a.author, "octo");
    let b = &list.items[1];
    assert!(b.reviews.requested_from_me);
    assert_eq!(b.column, PrColumn::AwaitingReview);
    assert_eq!(list.items[2].column, PrColumn::Draft);
}

#[tokio::test]
async fn involves_me_keeps_author_and_reviewer_only() {
    let e = env();
    bitbucket_login(&e).await;
    routes(&e);
    let list = e.forges.list_prs(&bb_repo(), PrFilter::InvolvesMe).await.unwrap();
    let numbers: Vec<u64> = list.items.iter().map(|p| p.number).collect();
    assert_eq!(numbers, vec![12, 13]);
}

#[tokio::test]
async fn merge_maps_strategy_and_reports_block() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Post, "/pullrequests/12/merge", None, 200, "{}".into());
    e.forges.merge_pr(&bb_repo(), 12, MergeMethod::Rebase, true).await.unwrap();
    let body = e.fake.sent().pop().unwrap().body.unwrap();
    assert!(body.contains("\"merge_strategy\":\"fast_forward\"") && body.contains("\"close_source_branch\":true"), "{body}");

    e.fake.route(Method::Post, "/pullrequests/13/merge", None, 409, r#"{"error":{"message":"Merge checks failed"}}"#.into());
    let err = e.forges.merge_pr(&bb_repo(), 13, MergeMethod::Merge, false).await.unwrap_err();
    assert!(matches!(&err, Error::Blocked(m) if m.contains("Merge checks failed")), "{err}");
}

#[tokio::test]
async fn detail_builds_threads_files_and_methods() {
    let e = env();
    bitbucket_login(&e).await;
    let one = serde_json::from_str::<serde_json::Value>(&fixture("bitbucket_prs_open.json")).unwrap()["values"][0].to_string();
    e.fake.route(Method::Get, "/pullrequests/12", None, 200, one);
    e.fake.route(Method::Get, "/pullrequests/12/diffstat", None, 200,
        r#"{"values":[{"status":"renamed","lines_added":3,"lines_removed":1,"old":{"path":"a.rs"},"new":{"path":"b.rs"}}]}"#.into());
    e.fake.route(Method::Get, "/pullrequests/12/statuses", None, 200, fixture("bitbucket_statuses_12.json"));
    e.fake.route(Method::Get, "/pullrequests/12/commits", None, 200, r#"{"values":[{},{}],"size":2}"#.into());
    e.fake.route(Method::Get, "/pullrequests/12/comments", None, 200, r#"{"values":[
      {"id":1,"content":{"raw":"nit"},"user":{"nickname":"mona"},"created_on":"2026-03-03T08:00:00+00:00","inline":{"path":"b.rs","to":7}},
      {"id":2,"content":{"raw":"fixed"},"user":{"nickname":"octo"},"created_on":"2026-03-03T09:00:00+00:00","parent":{"id":1}},
      {"id":3,"content":{"raw":"general"},"user":{"nickname":"mona"},"created_on":"2026-03-03T10:00:00+00:00"},
      {"id":4,"content":{"raw":"gone"},"user":{"nickname":"mona"},"created_on":"2026-03-03T11:00:00+00:00","deleted":true}]}"#.into());
    let d = e.forges.pr_detail(&bb_repo(), 12).await.unwrap();
    assert_eq!(d.commits, 2);
    assert_eq!(d.files[0].old_path.as_deref(), Some("a.rs"));
    assert_eq!(d.threads.len(), 2);
    assert_eq!((d.threads[0].path.as_deref(), d.threads[0].line, d.threads[0].comments.len()), (Some("b.rs"), Some(7), 2));
    assert_eq!(d.threads[1].path, None);
    assert_eq!(d.merge_methods, vec![MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase]);
    assert_eq!(d.reviewers[0].state, ReviewState::ChangesRequested);
}

#[tokio::test]
async fn diff_is_parsed() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Get, "/pullrequests/12/diff", None, 200, fixture("github_diff.patch"));
    assert_eq!(e.forges.pr_diff(&bb_repo(), 12).await.unwrap()[0].path, "src/lane.rs");
}

#[tokio::test]
async fn inline_comment_posts_path_and_line() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Post, "/pullrequests/12/comments", None, 201,
        r#"{"id":5,"content":{"raw":"hi"},"user":{"nickname":"octo"},"created_on":"2026-03-03T08:00:00+00:00"}"#.into());
    let c = e.forges.pr_inline_comment(&bb_repo(), 12, "hi", "b.rs", 7).await.unwrap();
    assert_eq!(c.id, "5");
    let body = e.fake.sent().pop().unwrap().body.unwrap();
    assert!(body.contains("\"path\":\"b.rs\"") && body.contains("\"to\":7"), "{body}");
}

#[tokio::test]
async fn issues_labels_from_kind_and_disabled_tracker() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Get, "/issues?", None, 200, fixture("bitbucket_issues.json"));
    let filter = IssueFilter { state: IssueState::Open, assigned_to_me: true, label: Some("Bug".into()), search: Some("graph".into()) };
    let list = e.forges.list_issues(&bb_repo(), &filter, &["fix/244-x".to_string()]).await.unwrap();
    assert_eq!(list.items.len(), 1);
    assert_eq!(list.items[0].labels.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), vec!["bug", "graph"]);
    assert_eq!(list.items[0].linked_branch.as_deref(), Some("fix/244-x"));
    let url = e.fake.sent().pop().unwrap().url;
    assert!(url.contains("assignee.account_id") || url.contains("assignee.account_id".replace('.', "%2E").as_str()), "{url}");

    e.fake.route(Method::Get, "/issues?", None, 404, r#"{"type":"error","error":{"message":"No issue tracker"}}"#.into());
    let off = e.forges.list_issues(&bb_repo(), &filter, &[]).await.unwrap();
    assert!(off.items.is_empty() && !off.stale);
    assert!(off.error.unwrap().contains("disabled"));
}

#[tokio::test]
async fn reply_posts_parent_id() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Post, "/pullrequests/12/comments", None, 201,
        r#"{"id":8,"content":{"raw":"ok"},"user":{"nickname":"octo"},"created_on":"2026-03-03T08:00:00+00:00"}"#.into());
    let c = e.forges.pr_reply(&bb_repo(), 12, "1", "ok").await.unwrap();
    assert_eq!(c.id, "8");
    let body = e.fake.sent().pop().unwrap().body.unwrap();
    assert!(body.contains("\"parent\":{\"id\":1}"), "{body}");
    assert!(matches!(e.forges.pr_reply(&bb_repo(), 12, "abc", "x").await, Err(Error::Invalid(_))));
}
