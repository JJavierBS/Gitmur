mod common;

use common::Fixture;
use gitmur_git::{commit, diff, stash, status, Repo};
use gitmur_model::model::{ChangeStatus, DiffSource, ForgeKind, LineKind, RefKind, RepoState};

#[test]
fn commit_detail_with_rename_binary_and_root() {
    let f = Fixture::new();
    f.write("a.txt", &(1..=30).map(|i| format!("line {i}\n")).collect::<String>());
    f.write("img.bin", "\0\u{1}\u{2}binary");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "root"]);
    let root = f.git(&["rev-parse", "HEAD"]);

    f.git(&["mv", "a.txt", "renamed.txt"]);
    f.write("renamed.txt", &(1..=30).map(|i| if i == 5 { "line 55\n".into() } else { format!("line {i}\n") }).collect::<String>());
    f.write("img.bin", "\0\u{1}\u{2}binary2");
    f.write("new.txt", "x\ny\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "second\n\nbody text"]);
    let second = f.git(&["rev-parse", "HEAD"]);
    let repo = f.repo();

    let d = commit::detail(&repo, &second).unwrap();
    assert_eq!(d.summary, "second");
    assert_eq!(d.body, "body text");
    assert_eq!(d.signed, Some(false));
    assert_eq!(d.parents, vec![root.clone()]);
    assert!(d.refs.contains(&"HEAD".to_string()));
    let ren = d.files.iter().find(|x| x.path == "renamed.txt").unwrap();
    assert_eq!(ren.status, ChangeStatus::Renamed);
    assert_eq!(ren.old_path.as_deref(), Some("a.txt"));
    assert_eq!((ren.additions, ren.deletions), (1, 1));
    let bin = d.files.iter().find(|x| x.path == "img.bin").unwrap();
    assert!(bin.binary);
    assert_eq!(d.files.iter().find(|x| x.path == "new.txt").unwrap().additions, 2);

    let fd = commit::file_diff(&repo, &second, "renamed.txt", 3).unwrap();
    assert_eq!(fd.status, ChangeStatus::Renamed);
    assert_eq!(fd.old_path.as_deref(), Some("a.txt"));
    assert_eq!(fd.hunks.len(), 1);
    let dels: Vec<_> = fd.hunks[0].lines.iter().filter(|l| l.kind == LineKind::Del).collect();
    assert_eq!(dels[0].text, "line 5");
    assert!(!dels[0].emphasis.is_empty(), "paired lines carry word emphasis");

    let root_diff = commit::file_diff(&repo, &root, "a.txt", 3).unwrap();
    assert_eq!(root_diff.status, ChangeStatus::Added);
    assert_eq!(root_diff.hunks[0].lines.len(), 30);
    assert!(commit::file_diff(&repo, &second, "img.bin", 3).unwrap().binary);
    assert_eq!(commit::last_message(&repo).unwrap(), "second\n\nbody text");
}

#[test]
fn last_message_on_unborn_is_empty() {
    let f = Fixture::new();
    assert_eq!(commit::last_message(&f.repo()).unwrap(), "");
}

#[test]
fn status_and_working_diffs() {
    let f = Fixture::new();
    f.write("tracked.txt", "one\ntwo\nthree\n");
    f.write("both.txt", "a\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "init"]);
    f.write("tracked.txt", "one\n2\nthree\n");
    f.write("both.txt", "a\nb\n");
    f.git(&["add", "both.txt"]);
    f.write("both.txt", "a\nb\nc\n");
    f.write("fresh/new.txt", "n1\nn2\nn3\n");
    f.write("blob.bin", "\0\0\0");
    let repo = f.repo();

    let st = status::working_status(&repo).unwrap();
    assert_eq!(st.staged.len(), 1);
    assert_eq!(st.staged[0].path, "both.txt");
    assert_eq!((st.staged[0].additions, st.staged[0].deletions), (1, 0));
    let paths: Vec<_> = st.unstaged.iter().map(|c| (c.path.as_str(), c.status)).collect();
    assert!(paths.contains(&("tracked.txt", ChangeStatus::Modified)));
    assert!(paths.contains(&("both.txt", ChangeStatus::Modified)));
    let fresh = st.unstaged.iter().find(|c| c.path == "fresh/new.txt").unwrap();
    assert_eq!((fresh.status, fresh.additions), (ChangeStatus::Untracked, 3));
    assert!(st.unstaged.iter().find(|c| c.path == "blob.bin").unwrap().binary);
    assert!(st.conflicted.is_empty());

    let staged = diff::working_diff(&repo, "both.txt", DiffSource::Staged, 3).unwrap();
    assert_eq!(staged.hunks[0].lines.iter().filter(|l| l.kind == LineKind::Add).count(), 1);
    let unstaged = diff::working_diff(&repo, "both.txt", DiffSource::Unstaged, 3).unwrap();
    assert_eq!(unstaged.hunks[0].lines.iter().filter(|l| l.kind == LineKind::Add).count(), 1);
    let untracked = diff::working_diff(&repo, "fresh/new.txt", DiffSource::Unstaged, 3).unwrap();
    assert_eq!(untracked.status, ChangeStatus::Untracked);
    assert_eq!(untracked.hunks[0].lines.len(), 3);
    assert!(diff::working_diff(&repo, "blob.bin", DiffSource::Unstaged, 3).unwrap().binary);
}

#[test]
fn status_on_unborn_repo_and_too_large_diff() {
    let f = Fixture::new();
    f.write("a.txt", "x\n");
    f.git(&["add", "a.txt"]);
    let repo = f.repo();
    let st = status::working_status(&repo).unwrap();
    assert_eq!(st.staged[0].status, ChangeStatus::Added);
    assert_eq!(diff::working_diff(&repo, "a.txt", DiffSource::Staged, 3).unwrap().hunks.len(), 1);

    f.git(&["commit", "-q", "-m", "x"]);
    f.write("huge.txt", &"line\n".repeat(25_000));
    let d = diff::working_diff(&repo, "huge.txt", DiffSource::Unstaged, 3).unwrap();
    assert!(d.too_large && d.hunks.is_empty());
}

#[test]
fn conflicts_and_state_detection() {
    let f = Fixture::new();
    f.write("c.txt", "base\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "base"]);
    f.git(&["checkout", "-q", "-b", "topic"]);
    f.write("c.txt", "topic\n");
    f.git(&["commit", "-q", "-am", "topic change"]);
    f.git(&["checkout", "-q", "main"]);
    f.write("c.txt", "main\n");
    f.git(&["commit", "-q", "-am", "main change"]);
    let repo = f.repo();
    assert_eq!(repo.state().unwrap(), RepoState::Clean);

    let out = std::process::Command::new("git").current_dir(f.path()).args(["merge", "topic"]).output().unwrap();
    assert!(!out.status.success());
    match repo.state().unwrap() {
        RepoState::Merging { head } => assert_eq!(head.as_deref(), Some("topic")),
        other => panic!("{other:?}"),
    }
    let st = status::working_status(&repo).unwrap();
    assert_eq!(st.conflicted.len(), 1);
    assert_eq!(st.conflicted[0].status, ChangeStatus::Conflicted);
    let d = diff::working_diff(&repo, "c.txt", DiffSource::Unstaged, 3).unwrap();
    assert_eq!(d.status, ChangeStatus::Conflicted);
    f.git(&["merge", "--abort"]);

    f.git(&["checkout", "-q", "topic"]);
    let out = std::process::Command::new("git").current_dir(f.path()).args(["rebase", "main"]).output().unwrap();
    assert!(!out.status.success());
    match repo.state().unwrap() {
        RepoState::Rebasing { step, total, onto, branch, stopped_at } => {
            assert_eq!((step, total), (1, 1));
            assert_eq!(onto.as_deref(), Some("main"));
            assert_eq!(branch.as_deref(), Some("topic"));
            assert_eq!(stopped_at.map(|s| s.len()), Some(40));
        }
        other => panic!("{other:?}"),
    }
    f.git(&["rebase", "--abort"]);

    let out = std::process::Command::new("git").current_dir(f.path()).args(["cherry-pick", "topic"]).output().unwrap();
    assert!(!out.status.success());
    assert!(matches!(repo.state().unwrap(), RepoState::CherryPicking { oid: Some(_) }));
    f.git(&["cherry-pick", "--abort"]);
    f.git(&["bisect", "start"]);
    assert_eq!(repo.state().unwrap(), RepoState::Bisecting);
}

#[test]
fn stash_list_and_diffs() {
    let f = Fixture::new();
    f.write("a.txt", "1\n2\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "init"]);
    f.write("a.txt", "1\n2\n3\n");
    f.write("u.txt", "untracked\n");
    f.git(&["stash", "push", "-u", "-m", "my work"]);
    f.write("a.txt", "changed\n");
    f.git(&["stash", "push"]);
    let repo = f.repo();
    let list = stash::list(&repo).unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].index, 0);
    assert_eq!(list[0].branch.as_deref(), Some("main"));
    assert!(list[0].message.contains("init"), "{:?}", list[0].message);
    assert_eq!(list[1].message, "my work");
    let files: Vec<_> = list[1].files.iter().map(|c| (c.path.as_str(), c.status)).collect();
    assert!(files.contains(&("a.txt", ChangeStatus::Modified)));
    assert!(files.contains(&("u.txt", ChangeStatus::Untracked)));
    let d = stash::file_diff(&repo, 1, "a.txt", 3).unwrap();
    assert_eq!(d.hunks[0].lines.iter().filter(|l| l.kind == LineKind::Add).count(), 1);
    let u = stash::file_diff(&repo, 1, "u.txt", 3).unwrap();
    assert_eq!((u.status, u.hunks.len()), (ChangeStatus::Untracked, 1));
    assert!(repo.refs().unwrap().iter().any(|r| r.kind == RefKind::Stash));
}

#[test]
fn refs_info_with_upstream_and_forge() {
    let origin = Fixture::new();
    origin.commit("one");
    origin.commit("two");
    let clone_dir = tempfile::tempdir().unwrap();
    let dest = clone_dir.path().join("clone");
    let mut lines = Vec::new();
    let repo = Repo::clone_url(origin.path().to_str().unwrap(), &dest, &mut |l| lines.push(l.to_string())).unwrap();
    assert!(!lines.is_empty());
    let g = |args: &[&str]| origin.git_in(&dest, args);
    g(&["config", "user.email", "t@e.com"]);
    g(&["config", "user.name", "T"]);
    g(&["config", "commit.gpgsign", "false"]);
    std::fs::write(dest.join("l.txt"), "l").unwrap();
    g(&["add", "-A"]);
    g(&["commit", "-q", "-m", "local"]);
    origin.commit("three");
    g(&["fetch", "-q"]);
    g(&["tag", "v1"]);
    g(&["remote", "add", "gh", "git@github.com:acme/widget.git"]);

    let info = repo.info().unwrap();
    assert_eq!(info.head.branch.as_deref(), Some("main"));
    assert_eq!(info.upstream.as_deref(), Some("origin/main"));
    assert_eq!((info.ahead, info.behind), (1, 1));
    assert_eq!(info.commit_count, 4);
    let gh = info.remotes.iter().find(|r| r.name == "gh").unwrap();
    assert_eq!(gh.forge.as_ref().unwrap().kind, ForgeKind::Github);
    assert_eq!(info.state, RepoState::Clean);

    let refs = repo.refs().unwrap();
    let main = refs.iter().find(|r| r.short == "main").unwrap();
    assert!(main.is_head && main.color == 0);
    assert_eq!((main.ahead, main.behind), (Some(1), Some(1)));
    assert!(main.last_commit_time.is_some());
    assert!(refs.iter().any(|r| r.short == "origin/main" && r.kind == RefKind::Remote));
    assert!(refs.iter().any(|r| r.short == "v1" && r.kind == RefKind::Tag));
    assert!(!refs.iter().any(|r| r.short.ends_with("/HEAD")));

    let sub = dest.join("deeper");
    std::fs::create_dir_all(&sub).unwrap();
    assert_eq!(Repo::open(&sub).unwrap().workdir(), repo.workdir());
}

#[test]
fn open_and_init_errors() {
    let d = tempfile::tempdir().unwrap();
    assert!(matches!(Repo::open(d.path()), Err(gitmur_model::Error::NotARepo(_))));
    let r = Repo::init(&d.path().join("new")).unwrap();
    assert!(r.info().unwrap().head.unborn);
}
