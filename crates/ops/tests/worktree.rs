mod common;

use common::{Repo, has_tone, item, plan, run, undo};
use gitmur_model::model::{DiffSource, LineSelection, Operation, ResetMode, Tone};
use gitmur_ops::{Ops, journal};

#[test]
fn reset_hard_then_undo_restores_worktree_index_and_untracked() {
    let r = Repo::new();
    r.commit("a.txt", "v1\n", "one");
    let tip = r.commit("a.txt", "v2\n", "two");
    r.write("a.txt", "v2 dirty\n");
    r.write("staged.txt", "staged\n");
    r.sh(&["add", "staged.txt"]);
    r.write("notes.txt", "untracked\n");
    let ops = Ops::new();

    let c = plan(
        &ops,
        &r,
        Operation::Reset {
            target: "HEAD~1".into(),
            mode: ResetMode::Hard,
        },
    );
    assert!(
        c.title.starts_with("RESET main TO HEAD~1 (HARD)"),
        "{}",
        c.title
    );
    assert!(has_tone(&c, "Uncommitted changes lost", Tone::Danger));
    assert!(has_tone(&c, "Commits lost", Tone::Danger));
    assert!(c.destructive);
    let res = ops.execute(&r.git, &c.id, &mut |_| {}).expect("reset");
    assert_eq!(r.read("a.txt"), "v1\n");
    assert!(!r.exists("staged.txt"));

    let entry = &journal::list(&r.git).expect("journal")[0];
    assert!(entry.worktree_backup.is_some());
    assert!(entry.undoable);

    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("main"), tip);
    assert_eq!(r.read("a.txt"), "v2 dirty\n");
    assert_eq!(r.read("staged.txt"), "staged\n");
    assert_eq!(r.read("notes.txt"), "untracked\n");
    let status = r.status();
    assert!(status.contains(" M a.txt"), "{status}");
    assert!(status.contains("A  staged.txt"), "{status}");
    assert!(status.contains("?? notes.txt"), "{status}");
}

#[test]
fn reset_soft_undo_moves_branch_only() {
    let r = Repo::new();
    r.commit("a.txt", "1\n", "one");
    let tip = r.commit("a.txt", "2\n", "two");
    let ops = Ops::new();
    let (_, res) = run(
        &ops,
        &r,
        Operation::Reset {
            target: "HEAD~1".into(),
            mode: ResetMode::Soft,
        },
    );
    assert!(r.status().contains("M  a.txt"));
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("HEAD"), tip);
    assert!(r.status().is_empty());
}

#[test]
fn checkout_blocked_by_dirty_tree() {
    let r = Repo::new();
    r.commit("a.txt", "base\n", "base");
    r.sh(&["checkout", "-q", "-b", "other"]);
    r.commit("a.txt", "other\n", "other");
    r.sh(&["checkout", "-q", "main"]);
    r.write("a.txt", "local edit\n");
    let ops = Ops::new();
    let c = plan(
        &ops,
        &r,
        Operation::Checkout {
            target: "other".into(),
        },
    );
    assert!(
        c.blocked.as_deref().is_some_and(|b| b.contains("a.txt")),
        "{:?}",
        c.blocked
    );
    assert!(has_tone(&c, "Would overwrite", Tone::Danger));
    assert!(matches!(
        ops.execute(&r.git, &c.id, &mut |_| {}),
        Err(gitmur_model::Error::Blocked(_))
    ));

    r.sh(&["checkout", "--", "a.txt"]);
    r.write("new.txt", "carry me\n");
    let (c, res) = run(
        &ops,
        &r,
        Operation::Checkout {
            target: "other".into(),
        },
    );
    assert_eq!(c.title, "CHECKOUT other");
    assert_eq!(r.branch(), "other");
    assert_eq!(r.read("new.txt"), "carry me\n");
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.branch(), "main");

    let oid = r.rev("other");
    let (c, _) = run(
        &ops,
        &r,
        Operation::Checkout {
            target: oid.clone(),
        },
    );
    assert!(c.title.ends_with("(DETACHED)"));
    assert!(has_tone(&c, "HEAD becomes", Tone::Warn));
    assert_eq!(r.branch(), "HEAD");
}

#[test]
fn stash_push_apply_pop_drop_and_undo_drop() {
    let r = Repo::new();
    r.commit("a.txt", "base\n", "base");
    let ops = Ops::new();

    let empty = plan(
        &ops,
        &r,
        Operation::StashPush {
            message: None,
            include_untracked: false,
        },
    );
    assert!(empty.blocked.is_some());

    r.write("a.txt", "work\n");
    r.write("u.txt", "untracked\n");
    let (c, push) = run(
        &ops,
        &r,
        Operation::StashPush {
            message: Some("wip".into()),
            include_untracked: true,
        },
    );
    assert_eq!(
        item(&c, "Files stashed").map(|i| i.value.as_str()),
        Some("2")
    );
    assert_eq!(r.read("a.txt"), "base\n");
    assert!(!r.exists("u.txt"));

    undo(&ops, &r, push.journal_id.as_deref().expect("id"));
    assert_eq!(r.read("a.txt"), "work\n");
    assert_eq!(r.read("u.txt"), "untracked\n");
    assert!(
        r.sh(&["stash", "list"]).trim().is_empty(),
        "undo of push removes the entry"
    );

    run(
        &ops,
        &r,
        Operation::StashPush {
            message: Some("wip".into()),
            include_untracked: true,
        },
    );
    let (_, apply) = run(
        &ops,
        &r,
        Operation::StashApply {
            index: 0,
            pop: false,
        },
    );
    assert_eq!(r.read("a.txt"), "work\n");
    assert_eq!(r.sh(&["stash", "list"]).lines().count(), 1);
    undo(&ops, &r, apply.journal_id.as_deref().expect("id"));
    assert_eq!(r.read("a.txt"), "base\n");
    assert!(!r.exists("u.txt"));

    let (_, pop) = run(
        &ops,
        &r,
        Operation::StashApply {
            index: 0,
            pop: true,
        },
    );
    assert!(r.sh(&["stash", "list"]).trim().is_empty());
    undo(&ops, &r, pop.journal_id.as_deref().expect("id"));
    assert_eq!(r.read("a.txt"), "base\n");
    assert_eq!(r.sh(&["stash", "list"]).lines().count(), 1);

    let stash = r.rev("stash@{0}");
    let (c, drop) = run(&ops, &r, Operation::StashDrop { index: 0 });
    assert!(c.destructive);
    assert!(has_tone(&c, "Drops", Tone::Danger));
    assert!(r.sh(&["stash", "list"]).trim().is_empty());
    undo(&ops, &r, drop.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("stash@{0}"), stash);
}

#[test]
fn discard_paths_and_lines_with_undo() {
    let r = Repo::new();
    r.commit("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n", "base");
    r.write("a.txt", "1 changed\n2\n3\n4\n5\n6\n7\n8\n9\n10 changed\n");
    r.write("junk.txt", "junk\n");
    let ops = Ops::new();

    let sel = LineSelection {
        path: "a.txt".into(),
        source: DiffSource::Unstaged,
        hunk: 0,
        lines: vec![],
    };
    let (_, lines) = run(&ops, &r, Operation::DiscardLines { selection: sel });
    assert_eq!(r.read("a.txt"), "1\n2\n3\n4\n5\n6\n7\n8\n9\n10 changed\n");
    undo(&ops, &r, lines.journal_id.as_deref().expect("id"));
    assert_eq!(
        r.read("a.txt"),
        "1 changed\n2\n3\n4\n5\n6\n7\n8\n9\n10 changed\n"
    );

    let (c, res) = run(
        &ops,
        &r,
        Operation::Discard {
            paths: vec!["a.txt".into(), "junk.txt".into()],
        },
    );
    assert!(c.destructive);
    assert!(has_tone(&c, "Untracked files deleted", Tone::Danger));
    assert!(r.status().is_empty());
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.read("junk.txt"), "junk\n");
    assert!(r.read("a.txt").starts_with("1 changed"));
}

#[test]
fn every_operation_family_produces_a_readback() {
    let r = Repo::new();
    r.commit("a.txt", "a\n", "a");
    let ops = Ops::new();
    for op in [
        Operation::Fetch {
            remote: None,
            prune: false,
        },
        Operation::Pull { rebase: false },
        Operation::Continue,
        Operation::Abort,
        Operation::Skip,
        Operation::AddRemote {
            name: "up".into(),
            url: "/nonexistent".into(),
        },
        Operation::RemoveRemote {
            name: "nope".into(),
        },
    ] {
        let c = ops.plan(&r.git, op.clone()).expect("plan");
        let verb = c.title.split_whitespace().next().unwrap_or("");
        assert!(
            !verb.is_empty() && verb == verb.to_uppercase(),
            "{op:?}: {}",
            c.title
        );
    }
    let (_, add) = run(
        &ops,
        &r,
        Operation::AddRemote {
            name: "up".into(),
            url: "/nonexistent".into(),
        },
    );
    undo(&ops, &r, add.journal_id.as_deref().expect("id"));
    assert!(r.sh(&["remote"]).trim().is_empty());
}

#[test]
fn journal_lives_in_git_dir_and_prune_drops_entries_and_refs() {
    let r = Repo::new();
    r.commit("a.txt", "1\n", "one");
    r.write("a.txt", "dirty\n");
    let ops = Ops::new();
    run(
        &ops,
        &r,
        Operation::Reset {
            target: "HEAD".into(),
            mode: ResetMode::Hard,
        },
    );
    assert!(r.path().join(".git/gitmur/journal.jsonl").is_file());
    assert!(!r.sh(&["for-each-ref", "refs/gitmur/"]).trim().is_empty());
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let removed = journal::prune(&r.git, 0).expect("prune");
    assert_eq!(removed, 1);
    assert!(journal::list(&r.git).expect("list").is_empty());
    assert!(r.sh(&["for-each-ref", "refs/gitmur/"]).trim().is_empty());
}
