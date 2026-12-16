mod common;

use common::{Repo, plan, run, undo};
use gitmur_model::model::{ConflictPick, Operation, Tone};
use gitmur_ops::{Ops, conflict};

fn conflicted(style: &str) -> Repo {
    let r = Repo::new();
    r.sh(&["config", "merge.conflictstyle", style]);
    r.commit(
        "a.txt",
        "top\nmiddle\nbottom\nend1\nend2\nend3\nend4\nlast\n",
        "base",
    );
    r.sh(&["checkout", "-q", "-b", "theirs"]);
    r.commit(
        "a.txt",
        "top\nmiddle THEIRS\nbottom\nend1\nend2\nend3\nend4\nlast THEIRS\n",
        "theirs",
    );
    r.sh(&["checkout", "-q", "main"]);
    r.commit(
        "a.txt",
        "top\nmiddle OURS\nbottom\nend1\nend2\nend3\nend4\nlast OURS\n",
        "ours",
    );
    let ops = Ops::new();
    let (_, res) = run(
        &ops,
        &r,
        Operation::Merge {
            target: "theirs".into(),
            no_ff: false,
        },
    );
    assert!(res.stopped);
    r
}

#[test]
fn parse_merge_style_and_pick_then_resolve() {
    let r = conflicted("merge");
    let f = conflict::file(&r.git, "a.txt").expect("parse");
    assert!(!f.binary);
    assert_eq!(f.ours_label, "HEAD");
    assert_eq!(f.theirs_label, "theirs");
    assert_eq!(f.hunks.len(), 2);
    assert_eq!(f.hunks[0].ours, vec!["middle OURS"]);
    assert_eq!(f.hunks[0].theirs, vec!["middle THEIRS"]);
    assert_eq!(f.hunks[0].base, None);
    assert_eq!(f.hunks[0].start_line, 1);

    let f = conflict::pick(&r.git, "a.txt", 0, ConflictPick::Theirs).expect("pick");
    assert_eq!(f.hunks.len(), 1);
    assert!(f.merged.starts_with("top\nmiddle THEIRS\nbottom\n"));
    let f = conflict::pick(&r.git, "a.txt", 0, ConflictPick::BothOursFirst).expect("pick both");
    assert!(f.hunks.is_empty());
    assert!(f.merged.ends_with("last OURS\nlast THEIRS\n"));

    let ops = Ops::new();
    let c = plan(&ops, &r, Operation::Continue);
    assert!(c.blocked.is_some(), "still unmerged in the index");

    let res = conflict::resolve(&r.git, "a.txt", &f.merged).expect("resolve");
    assert!(r.status().contains("M  a.txt"), "{}", r.status());
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert!(r.status().contains("UU a.txt"), "{}", r.status());
    assert_eq!(r.read("a.txt"), f.merged);

    conflict::resolve(&r.git, "a.txt", &f.merged).expect("resolve again");
    let c = plan(&ops, &r, Operation::Continue);
    assert!(
        c.readback
            .iter()
            .any(|i| i.label == "Conflicts" && i.tone == Tone::Good)
    );
    let res = ops.execute(&r.git, &c.id, &mut |_| {}).expect("continue");
    assert!(!res.stopped);
    assert_eq!(
        r.sh(&["rev-list", "--parents", "-n1", "HEAD"])
            .split_whitespace()
            .count(),
        3
    );
}

#[test]
fn parse_diff3_and_zdiff3_styles() {
    for style in ["diff3", "zdiff3"] {
        let r = conflicted(style);
        let f = conflict::file(&r.git, "a.txt").expect("parse");
        assert_eq!(f.hunks.len(), 2, "{style}");
        assert_eq!(
            f.hunks[0].base.as_deref(),
            Some(&["middle".to_string()][..]),
            "{style}"
        );
        let f = conflict::pick(&r.git, "a.txt", 1, ConflictPick::Ours).expect("pick");
        assert!(f.merged.ends_with("last OURS\n"), "{style}: {}", f.merged);
    }
}

#[test]
fn abort_merge_backs_up_edits_and_undo_restores_them() {
    let r = conflicted("merge");
    r.write("a.txt", "my careful resolution\n");
    let ops = Ops::new();
    let (c, res) = run(&ops, &r, Operation::Abort);
    assert_eq!(c.title, "ABORT MERGE");
    assert!(!r.path().join(".git/MERGE_HEAD").exists());
    assert!(r.read("a.txt").contains("OURS"));
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.read("a.txt"), "my careful resolution\n");
}

#[test]
fn binary_conflicts_are_flagged() {
    let r = Repo::new();
    r.write("b.bin", "\0base");
    r.sh(&["add", "b.bin"]);
    r.sh(&["commit", "-q", "-m", "base"]);
    r.sh(&["checkout", "-q", "-b", "theirs"]);
    r.write("b.bin", "\0theirs");
    r.sh(&["commit", "-q", "-am", "theirs"]);
    r.sh(&["checkout", "-q", "main"]);
    r.write("b.bin", "\0ours");
    r.sh(&["commit", "-q", "-am", "ours"]);
    let ops = Ops::new();
    let (_, res) = run(
        &ops,
        &r,
        Operation::Merge {
            target: "theirs".into(),
            no_ff: false,
        },
    );
    assert!(res.stopped);
    let f = conflict::file(&r.git, "b.bin").expect("parse");
    assert!(f.binary);
    assert!(conflict::pick(&r.git, "b.bin", 0, ConflictPick::BothOursFirst).is_err());
    conflict::pick(&r.git, "b.bin", 0, ConflictPick::Theirs).expect("theirs");
    assert_eq!(
        std::fs::read(r.path().join("b.bin")).expect("read"),
        b"\0theirs"
    );
}
