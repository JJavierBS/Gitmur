mod common;

use common::{Repo, git_in, has_tone, item, plan, run, undo};
use gitmur_model::model::{ForcePush, Operation, Tone};
use gitmur_ops::Ops;

fn bare_with_clone() -> (tempfile::TempDir, Repo) {
    let bare = tempfile::tempdir().expect("tempdir");
    git_in(bare.path(), &["init", "-q", "--bare", "-b", "main"]);
    let r = Repo::clone_of(bare.path());
    r.commit("a.txt", "a\n", "first");
    r.sh(&["push", "-q", "-u", "origin", "main"]);
    (bare, r)
}

#[test]
fn push_plain_then_force_with_lease_and_undo() {
    let (bare, r) = bare_with_clone();
    let ops = Ops::new();

    let c = plan(
        &ops,
        &r,
        Operation::Push {
            remote: "origin".into(),
            branch: "main".into(),
            force: ForcePush::None,
            set_upstream: false,
        },
    );
    assert!(
        c.blocked
            .as_deref()
            .is_some_and(|b| b.contains("nothing to push")),
        "{:?}",
        c.blocked
    );

    r.commit("a.txt", "a\nb\n", "second");
    let (c, _) = run(
        &ops,
        &r,
        Operation::Push {
            remote: "origin".into(),
            branch: "main".into(),
            force: ForcePush::None,
            set_upstream: false,
        },
    );
    assert!(c.needs_network);
    assert!(has_tone(&c, "Fast-forward", Tone::Good));
    assert_eq!(
        git_in(bare.path(), &["rev-parse", "main"]).trim(),
        r.rev("main")
    );

    let pushed = r.rev("main");
    r.sh(&["commit", "-q", "--amend", "-m", "second, amended"]);
    let c = plan(
        &ops,
        &r,
        Operation::Push {
            remote: "origin".into(),
            branch: "main".into(),
            force: ForcePush::None,
            set_upstream: false,
        },
    );
    assert!(c.blocked.is_some());
    assert!(has_tone(&c, "Force-push needed", Tone::Danger));
    assert!(has_tone(&c, "Upstream divergence", Tone::Warn));

    let (c, res) = run(
        &ops,
        &r,
        Operation::Push {
            remote: "origin".into(),
            branch: "main".into(),
            force: ForcePush::WithLease,
            set_upstream: false,
        },
    );
    assert!(c.title.contains("FORCE-PUSH main TO origin"));
    assert!(c.destructive);
    assert!(has_tone(&c, "Overwrites on remote", Tone::Danger));
    assert_eq!(
        git_in(bare.path(), &["rev-parse", "main"]).trim(),
        r.rev("main")
    );

    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(git_in(bare.path(), &["rev-parse", "main"]).trim(), pushed);
    assert_eq!(r.rev("origin/main"), pushed);
}

#[test]
fn push_new_branch_sets_upstream() {
    let (bare, r) = bare_with_clone();
    r.sh(&["checkout", "-q", "-b", "topic"]);
    r.commit("t.txt", "t\n", "topic");
    let ops = Ops::new();
    let (c, _) = run(
        &ops,
        &r,
        Operation::Push {
            remote: "origin".into(),
            branch: "topic".into(),
            force: ForcePush::None,
            set_upstream: true,
        },
    );
    assert!(item(&c, "Remote branch").is_some_and(|i| i.value.contains("does not exist")));
    assert_eq!(
        git_in(bare.path(), &["rev-parse", "topic"]).trim(),
        r.rev("topic")
    );
    assert_eq!(
        r.sh(&["rev-parse", "--abbrev-ref", "topic@{u}"]).trim(),
        "origin/topic"
    );
}

#[test]
fn fetch_and_pull_fast_forward() {
    let (bare, r) = bare_with_clone();
    let other = Repo::clone_of(bare.path());
    other.commit("o.txt", "o\n", "from other");
    other.sh(&["push", "-q", "origin", "main"]);

    let ops = Ops::new();
    let mut lines = Vec::new();
    let c = plan(
        &ops,
        &r,
        Operation::Fetch {
            remote: Some("origin".into()),
            prune: true,
        },
    );
    assert!(c.needs_network);
    let res = ops
        .execute(&r.git, &c.id, &mut |l| lines.push(l.to_string()))
        .expect("fetch");
    assert!(res.message.contains("1 updated"), "{}", res.message);
    assert_eq!(r.rev("origin/main"), other.rev("main"));

    let c = plan(&ops, &r, Operation::Pull { rebase: false });
    assert!(has_tone(&c, "Result", Tone::Good), "{:#?}", c.readback);
    let res = ops.execute(&r.git, &c.id, &mut |_| {}).expect("pull");
    assert_eq!(r.rev("main"), other.rev("main"));
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert!(!r.exists("o.txt"));
}
