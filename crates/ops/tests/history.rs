mod common;

use std::time::Duration;

use common::{Repo, has_tone, item, plan, run, undo};
use gitmur_model::Error;
use gitmur_model::model::{Operation, TodoAction, TodoItem, Tone};
use gitmur_ops::{Ops, journal, rebase};

/// main: base -> m1 (edits a.txt line 2). feature: base -> f1 (edits a.txt or b.txt).
fn diverged(conflicting: bool) -> Repo {
    let r = Repo::new();
    r.commit("a.txt", "one\ntwo\nthree\n", "base");
    r.sh(&["checkout", "-q", "-b", "feature"]);
    if conflicting {
        r.commit("a.txt", "one\nTWO feature\nthree\n", "f1");
    } else {
        r.commit("b.txt", "bee\n", "f1");
    }
    r.commit("c.txt", "sea\n", "f2");
    r.sh(&["checkout", "-q", "main"]);
    r.commit("a.txt", "one\ntwo main\nthree\n", "m1");
    r.sh(&["checkout", "-q", "feature"]);
    r
}

#[test]
fn rebase_clean_prediction_and_execution_then_undo() {
    let r = diverged(false);
    let ops = Ops::new();
    let before = r.rev("feature");
    let c = plan(
        &ops,
        &r,
        Operation::Rebase {
            onto: "main".into(),
        },
    );
    assert_eq!(c.title, "REBASE feature ONTO main");
    assert!(has_tone(&c, "Conflicts", Tone::Good), "{:#?}", c.readback);
    assert!(item(&c, "Commits to replay").is_some_and(|i| i.value.starts_with("2:")));
    let res = ops.execute(&r.git, &c.id, &mut |_| {}).expect("rebase");
    assert!(!res.stopped);
    assert_eq!(r.subjects("main..feature"), vec!["f2", "f1"]);
    assert_eq!(r.rev("feature~2"), r.rev("main"));

    undo(&ops, &r, res.journal_id.as_deref().expect("journaled"));
    assert_eq!(r.rev("feature"), before);
    assert_eq!(r.branch(), "feature");
}

#[test]
fn rebase_predicts_conflict_without_touching_the_repo() {
    let r = diverged(true);
    let ops = Ops::new();
    let head = r.rev("HEAD");
    let c = plan(
        &ops,
        &r,
        Operation::Rebase {
            onto: "main".into(),
        },
    );
    let conflicts = item(&c, "Conflicts").expect("conflict line");
    assert_eq!(conflicts.tone, Tone::Danger);
    assert!(
        conflicts.value.contains("commit 1 of 2"),
        "{}",
        conflicts.value
    );
    assert!(
        conflicts.value.contains("f1") && conflicts.value.contains("a.txt"),
        "{}",
        conflicts.value
    );
    assert_eq!(r.rev("HEAD"), head);
    assert!(r.status().is_empty());

    let res = ops
        .execute(&r.git, &c.id, &mut |_| {})
        .expect("rebase runs");
    assert!(res.stopped, "{}", res.message);
    assert!(res.message.contains("a.txt"));

    let id = res.journal_id.expect("journaled");
    undo(&ops, &r, &id);
    assert_eq!(r.rev("feature"), head);
    assert_eq!(r.branch(), "feature");
    assert!(!r.path().join(".git/rebase-merge").exists());
}

#[test]
fn rebase_stopped_then_resolved_and_continued() {
    let r = diverged(true);
    let ops = Ops::new();
    let (_, res) = run(
        &ops,
        &r,
        Operation::Rebase {
            onto: "main".into(),
        },
    );
    assert!(res.stopped);
    let blocked = plan(&ops, &r, Operation::Continue);
    assert!(
        blocked
            .blocked
            .as_deref()
            .is_some_and(|b| b.contains("a.txt"))
    );

    gitmur_ops::conflict::resolve(&r.git, "a.txt", "one\ntwo both\nthree\n").expect("resolve");
    let (_, done) = run(&ops, &r, Operation::Continue);
    assert!(!done.stopped, "{}", done.message);
    assert_eq!(r.branch(), "feature");
    assert_eq!(r.read("a.txt"), "one\ntwo both\nthree\n");
}

#[test]
fn merge_fast_forward_and_no_ff() {
    let r = Repo::new();
    r.commit("a.txt", "a\n", "base");
    r.sh(&["checkout", "-q", "-b", "topic"]);
    let tip = r.commit("b.txt", "b\n", "topic work");
    r.sh(&["checkout", "-q", "main"]);
    let ops = Ops::new();

    let c = plan(
        &ops,
        &r,
        Operation::Merge {
            target: "topic".into(),
            no_ff: false,
        },
    );
    assert_eq!(c.title, "MERGE topic INTO main");
    assert!(has_tone(&c, "Fast-forward", Tone::Good));
    ops.discard(&c.id);

    let base = r.rev("main");
    let (c, res) = run(
        &ops,
        &r,
        Operation::Merge {
            target: "topic".into(),
            no_ff: true,
        },
    );
    assert!(item(&c, "Fast-forward").is_some_and(|i| i.value.contains("disabled")));
    assert!(has_tone(&c, "Conflicts", Tone::Good));
    assert_eq!(
        r.sh(&["rev-list", "--parents", "-n1", "main"])
            .split_whitespace()
            .count(),
        3
    );
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("main"), base);

    run(
        &ops,
        &r,
        Operation::Merge {
            target: "topic".into(),
            no_ff: false,
        },
    );
    assert_eq!(r.rev("main"), tip);
    let again = plan(
        &ops,
        &r,
        Operation::Merge {
            target: "topic".into(),
            no_ff: false,
        },
    );
    assert!(again.blocked.is_some());
}

#[test]
fn merge_predicts_conflicts() {
    let r = diverged(true);
    r.sh(&["checkout", "-q", "main"]);
    let ops = Ops::new();
    let c = plan(
        &ops,
        &r,
        Operation::Merge {
            target: "feature".into(),
            no_ff: false,
        },
    );
    assert!(
        item(&c, "Conflicts").is_some_and(|i| i.tone == Tone::Danger && i.value.contains("a.txt"))
    );
    assert!(item(&c, "Fast-forward").is_some_and(|i| i.value.starts_with("no")));
}

#[test]
fn cherry_pick_applies_and_undoes() {
    let r = diverged(false);
    r.sh(&["checkout", "-q", "main"]);
    let pick = r.rev("feature~1");
    let ops = Ops::new();
    let before = r.rev("main");
    let (c, res) = run(
        &ops,
        &r,
        Operation::CherryPick {
            oids: vec![pick.clone()],
        },
    );
    assert!(c.title.starts_with("CHERRY-PICK "));
    assert!(has_tone(&c, "Conflicts", Tone::Good));
    assert_eq!(r.subjects("-1"), vec!["f1"]);
    assert_eq!(r.read("b.txt"), "bee\n");
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("main"), before);
    assert!(!r.exists("b.txt"));
}

#[test]
fn revert_creates_commit() {
    let r = Repo::new();
    r.commit("a.txt", "a\n", "base");
    let bad = r.commit("a.txt", "a\nbad\n", "bad");
    let ops = Ops::new();
    let (c, _) = run(&ops, &r, Operation::Revert { oid: bad });
    assert!(has_tone(&c, "Conflicts", Tone::Good));
    assert_eq!(r.read("a.txt"), "a\n");
}

fn linear() -> (Repo, Vec<String>) {
    let r = Repo::new();
    r.commit("base.txt", "base\n", "base");
    let mut oids = Vec::new();
    for i in 1..=4 {
        oids.push(r.commit(&format!("f{i}.txt"), &format!("{i}\n"), &format!("c{i}")));
    }
    (r, oids)
}

fn todo_item(action: TodoAction, oid: &str, message: Option<&str>) -> TodoItem {
    TodoItem {
        action,
        oid: oid.into(),
        summary: String::new(),
        message: message.map(str::to_string),
    }
}

#[test]
fn rebase_todo_lists_commits_in_replay_order() {
    let (r, oids) = linear();
    let todo = rebase::todo(&r.git, "HEAD~4").expect("todo");
    let got: Vec<&str> = todo.iter().map(|t| t.oid.as_str()).collect();
    assert_eq!(got, oids.iter().map(String::as_str).collect::<Vec<_>>());
    assert!(todo.iter().all(|t| t.action == TodoAction::Pick));
}

#[test]
fn interactive_rebase_reorder_squash_drop_reword() {
    let (r, o) = linear();
    let ops = Ops::new();
    let todo = vec![
        todo_item(TodoAction::Pick, &o[2], None),
        todo_item(TodoAction::Pick, &o[0], Some("c1 and c2 together")),
        todo_item(TodoAction::Squash, &o[1], None),
        todo_item(TodoAction::Drop, &o[3], None),
    ];
    let c = plan(
        &ops,
        &r,
        Operation::InteractiveRebase {
            onto: "HEAD~4".into(),
            todo,
        },
    );
    assert!(has_tone(&c, "Order", Tone::Warn));
    assert!(has_tone(&c, "Commits dropped", Tone::Danger));
    assert!(c.destructive);
    let res = ops.execute(&r.git, &c.id, &mut |_| {}).expect("rebase -i");
    assert!(!res.stopped, "{}", res.message);
    assert_eq!(r.subjects("HEAD~2..HEAD"), vec!["c1 and c2 together", "c3"]);
    assert!(r.exists("f1.txt") && r.exists("f2.txt") && r.exists("f3.txt"));
    assert!(!r.exists("f4.txt"));

    let todo = rebase::todo(&r.git, "HEAD~2").expect("todo");
    let reword = vec![
        todo_item(
            TodoAction::Reword,
            &todo[0].oid,
            Some("third, reworded\n\nwith a body"),
        ),
        todo_item(TodoAction::Pick, &todo[1].oid, None),
    ];
    run(
        &ops,
        &r,
        Operation::InteractiveRebase {
            onto: "HEAD~2".into(),
            todo: reword,
        },
    );
    assert_eq!(
        r.subjects("HEAD~2..HEAD"),
        vec!["c1 and c2 together", "third, reworded"]
    );
    assert_eq!(
        r.sh(&["log", "-1", "--format=%b", "HEAD~1"]).trim(),
        "with a body"
    );

    undo(&ops, &r, &journal::list(&r.git).expect("journal")[0].id);
    assert_eq!(r.subjects("HEAD~1..HEAD"), vec!["c1 and c2 together"]);
}

#[test]
fn interactive_rebase_rejects_foreign_commit() {
    let (r, _) = linear();
    let ops = Ops::new();
    let base = r.rev("HEAD~4");
    let err = ops.plan(
        &r.git,
        Operation::InteractiveRebase {
            onto: "HEAD~2".into(),
            todo: vec![todo_item(TodoAction::Pick, &base, None)],
        },
    );
    assert!(matches!(err, Err(Error::Invalid(_))));
}

#[test]
fn stale_clearance_is_refused() {
    let r = diverged(false);
    let ops = Ops::new();
    let c = plan(
        &ops,
        &r,
        Operation::Rebase {
            onto: "main".into(),
        },
    );
    r.commit("d.txt", "dee\n", "sneaky");
    assert!(matches!(
        ops.execute(&r.git, &c.id, &mut |_| {}),
        Err(Error::StaleClearance)
    ));
    assert!(
        matches!(
            ops.execute(&r.git, &c.id, &mut |_| {}),
            Err(Error::StaleClearance)
        ),
        "clearances are single-use"
    );

    let quick = Ops::with_ttl(Duration::from_millis(1));
    let c = plan(
        &quick,
        &r,
        Operation::Rebase {
            onto: "main".into(),
        },
    );
    std::thread::sleep(Duration::from_millis(5));
    assert!(matches!(
        quick.execute(&r.git, &c.id, &mut |_| {}),
        Err(Error::StaleClearance)
    ));
}

#[test]
fn merge_pull_request_is_not_handled_here() {
    let r = Repo::new();
    r.commit("a", "a\n", "a");
    let ops = Ops::new();
    let op = Operation::MergePullRequest {
        forge: gitmur_model::model::ForgeKind::Github,
        number: 1,
        method: gitmur_model::model::MergeMethod::Merge,
        delete_branch: false,
    };
    assert!(matches!(ops.plan(&r.git, op), Err(Error::Invalid(_))));
}

#[test]
fn branch_create_rename_delete_and_undo() {
    let r = Repo::new();
    r.commit("a", "a\n", "a");
    let ops = Ops::new();
    let (c, _) = run(
        &ops,
        &r,
        Operation::CreateBranch {
            name: "topic".into(),
            from: "main".into(),
            checkout: true,
        },
    );
    assert_eq!(c.title, "CREATE BRANCH topic FROM main AND CHECK IT OUT");
    assert_eq!(r.branch(), "topic");
    r.commit("b", "b\n", "b");
    let (_, rn) = run(
        &ops,
        &r,
        Operation::RenameBranch {
            from: "topic".into(),
            to: "topic2".into(),
        },
    );
    assert_eq!(r.branch(), "topic2");
    undo(&ops, &r, rn.journal_id.as_deref().expect("id"));
    assert_eq!(r.branch(), "topic");
    r.sh(&["checkout", "-q", "main"]);

    let c = plan(
        &ops,
        &r,
        Operation::DeleteBranch {
            name: "topic".into(),
            force: false,
        },
    );
    assert!(
        c.blocked
            .as_deref()
            .is_some_and(|b| b.contains("not merged")),
        "{:?}",
        c.blocked
    );
    let tip = r.rev("topic");
    let (c, del) = run(
        &ops,
        &r,
        Operation::DeleteBranch {
            name: "topic".into(),
            force: true,
        },
    );
    assert!(c.destructive);
    undo(&ops, &r, del.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("topic"), tip);
}

#[test]
fn tags_create_delete_undo() {
    let r = Repo::new();
    let head = r.commit("a", "a\n", "a");
    let ops = Ops::new();
    run(
        &ops,
        &r,
        Operation::CreateTag {
            name: "v1".into(),
            target: "HEAD".into(),
            message: Some("release".into()),
        },
    );
    let obj = r.rev("refs/tags/v1");
    assert_ne!(obj, head, "annotated tag object");
    let (_, del) = run(&ops, &r, Operation::DeleteTag { name: "v1".into() });
    undo(&ops, &r, del.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("refs/tags/v1"), obj);
}

#[test]
fn undo_twice_is_blocked_and_undo_can_be_undone() {
    let r = Repo::new();
    r.commit("a", "a\n", "a");
    let ops = Ops::new();
    let (_, res) = run(
        &ops,
        &r,
        Operation::CreateBranch {
            name: "x".into(),
            from: "HEAD".into(),
            checkout: false,
        },
    );
    let id = res.journal_id.expect("id");
    let u = undo(&ops, &r, &id);
    assert!(r.sh(&["branch", "--list", "x"]).trim().is_empty());
    let again = plan(&ops, &r, Operation::Undo { journal_id: id });
    assert!(
        again
            .blocked
            .as_deref()
            .is_some_and(|b| b.contains("already"))
    );
    undo(&ops, &r, u.journal_id.as_deref().expect("id"));
    assert!(!r.sh(&["branch", "--list", "x"]).trim().is_empty());
}
