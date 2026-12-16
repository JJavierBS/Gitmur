mod common;

use common::*;
use gitmur_forge::Method;
use gitmur_model::Error;
use gitmur_model::model::*;

#[tokio::test]
async fn offline_serves_cached_list_as_stale() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    let fresh = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();

    e.fake.set_offline(true);
    let cached = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    assert!(cached.stale);
    assert!(cached.error.as_deref().unwrap().contains("could not reach"));
    assert_eq!(cached.items.len(), fresh.items.len());
    assert_eq!(cached.fetched_at, fresh.fetched_at);
}

#[tokio::test]
async fn offline_without_cache_is_a_network_error() {
    let e = env();
    github_login(&e).await;
    e.fake.set_offline(true);
    let err = e.forges.list_prs(&gh_repo(), PrFilter::Merged).await.unwrap_err();
    assert!(matches!(err, Error::Network(_)), "{err}");
}

#[tokio::test]
async fn cache_is_keyed_by_filter() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    e.fake.set_offline(true);
    assert!(e.forges.list_prs(&gh_repo(), PrFilter::Merged).await.is_err());
}

#[tokio::test]
async fn rejected_token_falls_back_to_cache_with_actionable_message() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 200, fixture("github_prs_open.json"));
    e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    e.fake.route(Method::Post, "graphql", Some("pullRequests("), 401, "{}".into());
    let cached = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap();
    assert!(cached.stale);
    assert_eq!(cached.error.as_deref(), Some("GitHub token was rejected; update it in Settings"));
}

#[tokio::test]
async fn rate_limit_and_missing_repo_messages() {
    let e = env();
    github_login(&e).await;
    e.fake.route_with_headers(Method::Post, "graphql", None, 403,
        &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "1772615730")], "{}".into());
    let err = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap_err();
    assert!(err.to_string().contains("rate limit") && err.to_string().contains("09:15 UTC"), "{err}");

    e.fake.route(Method::Post, "graphql", None, 200,
        r#"{"data":{"viewer":{"login":"octo"},"repository":null},"errors":[{"type":"NOT_FOUND","message":"Could not resolve"}]}"#.into());
    let err = e.forges.list_prs(&gh_repo(), PrFilter::Open).await.unwrap_err();
    assert!(matches!(err, Error::NotFound(_)), "{err}");
}
