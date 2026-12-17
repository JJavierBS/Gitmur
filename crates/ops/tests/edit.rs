mod common;

use common::Repo;
use gitmur_model::Error;
use gitmur_model::model::DiffSource::{Staged, Unstaged};
use gitmur_model::model::Operation;
use gitmur_ops::{Ops, edit, journal};

fn repo_with(path: &str, bytes: &[u8]) -> Repo {
    let r = Repo::new();
    std::fs::write(r.dir.path().join(path), bytes).unwrap();
    common::git_in(r.dir.path(), &["add", "."]);
    common::git_in(r.dir.path(), &["commit", "-qm", "first"]);
    r
}

fn bytes(r: &Repo, path: &str) -> Vec<u8> {
    std::fs::read(r.dir.path().join(path)).unwrap()
}

#[test]
fn saves_and_undoes_through_the_journal() {
    let r = repo_with("a.txt", b"one\ntwo\n");
    let f = edit::open(&r.git, "a.txt", Unstaged).unwrap();
    let saved = edit::save(&r.git, "a.txt", "one\n2\n", &f.version, Unstaged).unwrap();
    assert_eq!(bytes(&r, "a.txt"), b"one\n2\n");
    assert_ne!(saved.version, f.version);

    let entry = journal::list(&r.git).unwrap().remove(0);
    assert!(entry.undoable);
    let ops = Ops::new();
    let c = ops.plan(&r.git, Operation::Undo { journal_id: entry.id }).unwrap();
    assert_eq!(c.blocked, None);
    ops.execute(&r.git, &c.id, &mut |_| {}).unwrap();
    assert_eq!(bytes(&r, "a.txt"), b"one\ntwo\n");
}

#[test]
fn refuses_to_overwrite_a_file_changed_elsewhere() {
    let r = repo_with("a.txt", b"one\n");
    let f = edit::open(&r.git, "a.txt", Unstaged).unwrap();
    std::fs::write(r.dir.path().join("a.txt"), "from another editor\n").unwrap();
    assert!(matches!(edit::save(&r.git, "a.txt", "mine\n", &f.version, Unstaged), Err(Error::Blocked(_))));
    assert_eq!(bytes(&r, "a.txt"), b"from another editor\n");
    assert!(journal::list(&r.git).unwrap().is_empty());
}

#[test]
fn saving_without_changes_leaves_no_trace() {
    let r = repo_with("a.txt", b"one\n");
    let f = edit::open(&r.git, "a.txt", Unstaged).unwrap();
    assert_eq!(edit::save(&r.git, "a.txt", "one\n", &f.version, Unstaged).unwrap().version, f.version);
    assert!(journal::list(&r.git).unwrap().is_empty());
}

#[test]
fn keeps_windows_line_endings_and_a_missing_final_newline() {
    let r = repo_with("a.txt", b"one\r\ntwo");
    let f = edit::open(&r.git, "a.txt", Unstaged).unwrap();
    assert_eq!(f.text, "one\ntwo");
    edit::save(&r.git, "a.txt", "one\nnew\ntwo", &f.version, Unstaged).unwrap();
    assert_eq!(bytes(&r, "a.txt"), b"one\r\nnew\r\ntwo");
}

#[test]
fn rejects_what_it_could_damage() {
    let r = repo_with("mixed.txt", b"one\r\ntwo\n");
    std::fs::write(r.dir.path().join("bin"), b"a\0b").unwrap();
    std::fs::write(r.dir.path().join("latin1.txt"), b"a\xf1o\n").unwrap();
    for path in ["mixed.txt", "bin", "latin1.txt", "../x", "/etc/hosts", ".git/config", ".GIT/config"] {
        assert!(matches!(edit::open(&r.git, path, Unstaged), Err(Error::Invalid(_))), "{path}");
    }
    assert!(matches!(edit::open(&r.git, "gone.txt", Unstaged), Err(Error::NotFound(_))));
}

#[cfg(unix)]
#[test]
fn does_not_follow_links_and_keeps_the_mode() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let r = repo_with("run.sh", b"echo one\n");
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret"), "x\n").unwrap();
    symlink(outside.path().join("secret"), r.dir.path().join("link")).unwrap();
    symlink(outside.path(), r.dir.path().join("dir")).unwrap();
    for path in ["link", "dir/secret"] {
        assert!(matches!(edit::open(&r.git, path, Unstaged), Err(Error::Invalid(_))), "{path}");
    }

    let script = r.dir.path().join("run.sh");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let f = edit::open(&r.git, "run.sh", Unstaged).unwrap();
    edit::save(&r.git, "run.sh", "echo two\n", &f.version, Unstaged).unwrap();
    assert_eq!(std::fs::metadata(&script).unwrap().permissions().mode() & 0o777, 0o755);
}

#[test]
fn compares_with_the_index_or_the_last_commit() {
    let r = repo_with("a.txt", b"committed\n");
    std::fs::write(r.dir.path().join("a.txt"), "staged\n").unwrap();
    common::git_in(r.dir.path(), &["add", "a.txt"]);
    std::fs::write(r.dir.path().join("a.txt"), "on disk\n").unwrap();
    assert_eq!(edit::open(&r.git, "a.txt", Unstaged).unwrap().base.as_deref(), Some("staged\n"));
    assert_eq!(edit::open(&r.git, "a.txt", Staged).unwrap().base.as_deref(), Some("committed\n"));

    std::fs::write(r.dir.path().join("new.txt"), "x\n").unwrap();
    assert_eq!(edit::open(&r.git, "new.txt", Unstaged).unwrap().base, None);
}
