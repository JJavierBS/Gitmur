mod common;

use common::{Repo, undo};
use gitmur_model::model::{DiffSource, LineKind, LineSelection};
use gitmur_model::patch::parse_unified;
use gitmur_ops::{Ops, staging};

/// Indices of lines in hunk `hunk` of `path`'s diff whose text matches one of `texts`.
fn select(
    r: &Repo,
    path: &str,
    source: DiffSource,
    hunk: usize,
    wanted: &[(LineKind, &str)],
) -> LineSelection {
    let diff = match source {
        DiffSource::Unstaged if r.status().contains(&format!("?? {path}")) => {
            let out = std::process::Command::new("git")
                .current_dir(r.path())
                .args(["diff", "--no-index", "--", "/dev/null", path])
                .output()
                .expect("git diff");
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
        DiffSource::Unstaged => r.sh(&["diff", "--", path]),
        DiffSource::Staged => r.sh(&["diff", "--cached", "--", path]),
    };
    let files = parse_unified(&diff);
    let h = &files[0].hunks[hunk];
    let lines = h
        .lines
        .iter()
        .enumerate()
        .filter(|(_, l)| wanted.iter().any(|(k, t)| *k == l.kind && *t == l.text))
        .map(|(i, _)| i as u32)
        .collect::<Vec<_>>();
    assert_eq!(lines.len(), wanted.len(), "selection not found in:\n{diff}");
    LineSelection {
        path: path.into(),
        source,
        hunk: hunk as u32,
        lines,
    }
}

const C: u32 = staging::DEFAULT_CONTEXT;

fn base() -> Repo {
    let r = Repo::new();
    r.commit("f.txt", "a\nb\nc\nd\ne\n", "base");
    r
}

#[test]
fn stage_single_added_line() {
    let r = base();
    r.write("f.txt", "a\nb\nNEW1\nc\nNEW2\nd\ne\n");
    let sel = select(
        &r,
        "f.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Add, "NEW2")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage");
    assert_eq!(r.index_blob("f.txt"), "a\nb\nc\nNEW2\nd\ne\n");
    assert_eq!(r.read("f.txt"), "a\nb\nNEW1\nc\nNEW2\nd\ne\n");
}

#[test]
fn stage_single_deleted_line() {
    let r = base();
    r.write("f.txt", "a\nc\ne\n");
    let sel = select(
        &r,
        "f.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Del, "d")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage");
    assert_eq!(r.index_blob("f.txt"), "a\nb\nc\ne\n");
}

#[test]
fn stage_mixed_selection_then_unstage_part_and_undo() {
    let r = base();
    r.write("f.txt", "a\nB\nc\nD\ne\n");
    let sel = select(
        &r,
        "f.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Del, "b"), (LineKind::Add, "B")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage");
    assert_eq!(r.index_blob("f.txt"), "a\nB\nc\nd\ne\n");

    let all = LineSelection {
        path: "f.txt".into(),
        source: DiffSource::Unstaged,
        hunk: 0,
        lines: vec![],
    };
    staging::stage_lines(&r.git, &all, C).expect("stage rest");
    assert_eq!(r.index_blob("f.txt"), "a\nB\nc\nD\ne\n");

    let sel = select(
        &r,
        "f.txt",
        DiffSource::Staged,
        0,
        &[(LineKind::Del, "d"), (LineKind::Add, "D")],
    );
    let res = staging::unstage_lines(&r.git, &sel, C).expect("unstage");
    assert_eq!(r.index_blob("f.txt"), "a\nB\nc\nd\ne\n");

    let ops = Ops::new();
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.index_blob("f.txt"), "a\nB\nc\nD\ne\n");
}

#[test]
fn stage_line_next_to_missing_newline_at_eof() {
    let r = Repo::new();
    r.write("n.txt", "x\ny");
    r.sh(&["add", "n.txt"]);
    r.sh(&["commit", "-q", "-m", "no eol"]);
    r.write("n.txt", "x\ny\nz\nw");

    let sel = select(
        &r,
        "n.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Add, "z")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage z");
    assert_eq!(r.index_blob("n.txt"), "x\ny\nz\n");

    let sel = select(
        &r,
        "n.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Add, "w")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage w");
    assert_eq!(r.index_blob("n.txt"), "x\ny\nz\nw");

    let sel = select(&r, "n.txt", DiffSource::Staged, 0, &[(LineKind::Add, "z")]);
    staging::unstage_lines(&r.git, &sel, C).expect("unstage z");
    let idx = r.index_blob("n.txt");
    assert!(!idx.contains('z') && idx.ends_with('w'), "{idx:?}");
}

#[test]
fn stage_part_of_untracked_new_file_and_unstage_it() {
    let r = base();
    r.write("new.txt", "one\ntwo\nthree\n");
    let sel = select(
        &r,
        "new.txt",
        DiffSource::Unstaged,
        0,
        &[(LineKind::Add, "one"), (LineKind::Add, "three")],
    );
    staging::stage_lines(&r.git, &sel, C).expect("stage new");
    assert_eq!(r.index_blob("new.txt"), "one\nthree\n");

    let sel = select(
        &r,
        "new.txt",
        DiffSource::Staged,
        0,
        &[(LineKind::Add, "one")],
    );
    staging::unstage_lines(&r.git, &sel, C).expect("partial unstage");
    assert_eq!(r.index_blob("new.txt"), "three\n");

    let all = LineSelection {
        path: "new.txt".into(),
        source: DiffSource::Staged,
        hunk: 0,
        lines: vec![],
    };
    staging::unstage_lines(&r.git, &all, C).expect("full unstage");
    assert!(r.status().contains("?? new.txt"), "{}", r.status());
}

#[test]
fn stage_and_unstage_paths_including_deletions_and_unborn_head() {
    let r = Repo::new();
    r.write("x.txt", "x\n");
    staging::stage(&r.git, &["x.txt".into()]).expect("stage on unborn");
    assert!(r.status().contains("A  x.txt"));
    staging::unstage(&r.git, &["x.txt".into()]).expect("unstage on unborn");
    assert!(r.status().contains("?? x.txt"));

    let r = base();
    std::fs::remove_file(r.path().join("f.txt")).expect("rm");
    r.write("g.txt", "g\n");
    staging::stage(&r.git, &["f.txt".into(), "g.txt".into()]).expect("stage");
    let s = r.status();
    assert!(s.contains("D  f.txt") && s.contains("A  g.txt"), "{s}");
    let res = staging::unstage(&r.git, &["f.txt".into()]).expect("unstage");
    assert!(r.status().contains(" D f.txt"));
    undo(&Ops::new(), &r, res.journal_id.as_deref().expect("id"));
    assert!(r.status().contains("D  f.txt"));
}

#[test]
fn commit_and_undo_keeps_changes_staged() {
    let r = base();
    let before = r.rev("HEAD");
    assert!(matches!(
        staging::commit(&r.git, "nothing", false),
        Err(gitmur_model::Error::Blocked(_))
    ));
    r.write("f.txt", "changed\n");
    staging::stage(&r.git, &["f.txt".into()]).expect("stage");
    let res = staging::commit(&r.git, "change f\n\nbody", false).expect("commit");
    assert_eq!(r.subjects("-1"), vec!["change f"]);
    undo(&Ops::new(), &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("HEAD"), before);
    assert!(r.status().contains("M  f.txt"));
}

#[test]
fn first_commit_on_unborn_branch_can_be_undone() {
    let r = Repo::new();
    r.write("a.txt", "a\n");
    staging::stage(&r.git, &["a.txt".into()]).expect("stage");
    let res = staging::commit(&r.git, "root", false).expect("commit");
    undo(&Ops::new(), &r, res.journal_id.as_deref().expect("id"));
    assert!(
        r.sh(&["branch", "--list"]).trim().is_empty(),
        "branch is unborn again"
    );
    assert!(r.status().contains("A  a.txt"));
}

#[test]
fn amend_and_undo_restores_previous_commit() {
    let r = base();
    let original = r.rev("HEAD");
    r.write("g.txt", "g\n");
    staging::stage(&r.git, &["g.txt".into()]).expect("stage");
    let res = staging::commit(&r.git, "base, amended", true).expect("amend");
    assert_ne!(r.rev("HEAD"), original);
    assert_eq!(r.subjects("-1"), vec!["base, amended"]);
    assert_eq!(r.sh(&["rev-list", "--count", "HEAD"]).trim(), "1");
    let ops = Ops::new();
    undo(&ops, &r, res.journal_id.as_deref().expect("id"));
    assert_eq!(r.rev("HEAD"), original);
    assert!(r.status().contains("A  g.txt"));
}
