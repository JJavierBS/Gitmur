mod common;

use common::{Repo, git_in};
use gitmur_ops::{Ops, edit, former, journal};
use gitmur_model::model::{DiffSource, Operation};

#[test]
fn undo_still_works_after_taking_over_the_former_history() {
    let r = Repo::new();
    let dir = r.dir.path();
    std::fs::write(dir.join("a.txt"), "one\n").unwrap();
    git_in(dir, &["add", "."]);
    git_in(dir, &["commit", "-qm", "first"]);
    std::fs::write(dir.join("a.txt"), "two\n").unwrap();
    let ops = Ops::new();
    let c = ops.plan(&r.git, Operation::Discard { paths: vec!["a.txt".into()] }).unwrap();
    ops.execute(&r.git, &c.id, &mut |_| {}).unwrap();

    // Put the history back where the former name kept it.
    for l in git_in(dir, &["for-each-ref", "--format=%(objectname) %(refname)", "refs/gitmur/"]).lines() {
        let (oid, name) = l.split_once(' ').unwrap();
        git_in(dir, &["update-ref", &name.replace("refs/gitmur/", "refs/visor/"), oid]);
        git_in(dir, &["update-ref", "-d", name]);
    }
    std::fs::rename(dir.join(".git/gitmur"), dir.join(".git/visor")).unwrap();
    assert!(journal::list(&r.git).unwrap().is_empty());

    former::adopt(&r.git).unwrap();
    former::adopt(&r.git).unwrap();
    assert!(git_in(dir, &["for-each-ref", "refs/visor/"]).is_empty());
    let entry = journal::list(&r.git).unwrap().remove(0);
    let c = ops.plan(&r.git, Operation::Undo { journal_id: entry.id }).unwrap();
    assert_eq!(c.blocked, None);
    ops.execute(&r.git, &c.id, &mut |_| {}).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "two\n");
    assert_eq!(edit::open(&r.git, "a.txt", DiffSource::Unstaged).unwrap().text, "two\n");
}
