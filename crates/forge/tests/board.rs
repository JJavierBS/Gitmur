mod common;

use common::*;
use gitmur_forge::Method;
use gitmur_model::Error;
use gitmur_model::model::*;

fn to(item: Option<&str>, status: Option<&str>) -> BoardMove {
    BoardMove {
        project: "P1".into(),
        status_field: "F1".into(),
        node_id: "I250".into(),
        item: item.map(Into::into),
        status: status.map(Into::into),
    }
}

#[tokio::test]
async fn board_maps_projects_pulls_and_placements() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", Some("projectsV2"), 200, fixture("github_issue_board.json"));
    let branches = vec!["fix/250-dark".to_string()];
    let list = e.forges.issue_board(&gh_repo(), &branches).await.unwrap();
    let board = &list.items[0];
    let projects: Vec<_> = board.projects.iter().map(|p| (p.id.as_str(), p.can_edit)).collect();
    assert_eq!(projects, vec![("P1", true), ("P4", false)]);
    assert_eq!(board.projects[0].statuses.len(), 3);
    assert_eq!((board.open_total, board.project_access), (140, true));

    let card = &board.cards[0];
    assert_eq!(card.pull.as_ref().map(|p| (p.number, p.draft)), Some((301, false)));
    assert_eq!(card.placements, vec![BoardPlacement { project: "P1".into(), item: "IT1".into(), status: Some("o2".into()) }]);
    assert_eq!(board.cards[1].issue.linked_branch.as_deref(), Some("fix/250-dark"));
    assert_eq!(board.cards[1].placements[0].status, None);
    assert_eq!(board.cards[2].issue.state, IssueState::Closed);

    e.fake.set_offline(true);
    let cached = e.forges.issue_board(&gh_repo(), &[]).await.unwrap();
    assert!(cached.stale);
    assert_eq!(cached.items[0].cards[1].issue.linked_branch, None);
}

#[tokio::test]
async fn board_works_without_project_scope() {
    let e = env();
    github_login(&e).await;
    let mut plain: serde_json::Value = serde_json::from_str(&fixture("github_issue_board.json")).unwrap();
    let repository = &mut plain["data"]["repository"];
    repository.as_object_mut().unwrap().remove("projectsV2");
    for list in ["open", "closed"] {
        for issue in repository[list]["nodes"].as_array_mut().unwrap() {
            issue.as_object_mut().unwrap().remove("projectItems");
        }
    }
    e.fake.route(Method::Post, "graphql", None, 200, plain.to_string());
    e.fake.route(Method::Post, "graphql", Some("projectsV2"), 200,
        r#"{"data":null,"errors":[{"type":"INSUFFICIENT_SCOPES","message":"needs read:project"}]}"#.into());
    let list = e.forges.issue_board(&gh_repo(), &[]).await.unwrap();
    let board = &list.items[0];
    assert!(!board.project_access && board.projects.is_empty());
    assert_eq!(board.cards.len(), 3);
}

#[tokio::test]
async fn moving_adds_the_issue_first_when_needed() {
    let e = env();
    github_login(&e).await;
    let ok = r#"{"data":{"x":{"projectV2Item":{"id":"IT9"}}}}"#;
    e.fake.route(Method::Post, "graphql", Some("updateProjectV2ItemFieldValue"), 200, ok.into());
    e.fake.route(Method::Post, "graphql", Some("clearProjectV2ItemFieldValue"), 200, ok.into());
    e.fake.route(Method::Post, "graphql", Some("addProjectV2ItemById"), 200,
        r#"{"data":{"addProjectV2ItemById":{"item":{"id":"IT9"}}}}"#.into());

    e.forges.move_issue(&gh_repo(), &to(None, Some("o2"))).await.unwrap();
    let sent = e.fake.sent();
    let bodies: Vec<_> = sent.iter().filter_map(|r| r.body.as_deref()).collect();
    assert_eq!(bodies.len(), 2);
    assert!(bodies[0].contains("\"content\":\"I250\""));
    assert!(bodies[1].contains("\"item\":\"IT9\"") && bodies[1].contains("\"option\":\"o2\""));

    e.forges.move_issue(&gh_repo(), &to(Some("IT2"), None)).await.unwrap();
    assert!(e.fake.sent().pop().unwrap().body.unwrap().contains("clearProjectV2ItemFieldValue"));
}

#[tokio::test]
async fn moving_reports_a_token_without_project_access() {
    let e = env();
    github_login(&e).await;
    e.fake.route(Method::Post, "graphql", None, 200,
        r#"{"data":null,"errors":[{"type":"INSUFFICIENT_SCOPES","message":"needs project"}]}"#.into());
    let err = e.forges.move_issue(&gh_repo(), &to(Some("IT2"), Some("o1"))).await.unwrap_err();
    assert!(matches!(&err, Error::Forge(m) if m.contains("Projects")), "{err}");
}

#[tokio::test]
async fn bitbucket_board_has_open_and_closed_issues_without_projects() {
    let e = env();
    bitbucket_login(&e).await;
    e.fake.route(Method::Get, "/issues", None, 200, fixture("bitbucket_issues.json"));
    let list = e.forges.issue_board(&bb_repo(), &[]).await.unwrap();
    assert!(list.items[0].projects.is_empty());
    assert!(!list.items[0].cards.is_empty());
    assert!(e.forges.move_issue(&bb_repo(), &to(None, None)).await.is_err());
}
