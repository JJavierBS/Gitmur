#![allow(dead_code)]

use std::path::Path;
use std::process::Command;

use tempfile::TempDir;
use gitmur_model::cli::Git;
use gitmur_model::model::{Clearance, Operation, Tone};
use gitmur_ops::{ExecResult, Ops};

pub struct Repo {
    pub dir: TempDir,
    pub git: Git,
}

pub fn git_in(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_EDITOR", "true")
        .output()
        .expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn configure(dir: &Path) {
    for (k, v) in [
        ("user.name", "Test"),
        ("user.email", "test@example.com"),
        ("commit.gpgsign", "false"),
        ("tag.gpgsign", "false"),
        ("core.autocrlf", "false"),
        ("merge.conflictstyle", "merge"),
        ("rebase.autosquash", "false"),
        ("pull.rebase", "false"),
    ] {
        git_in(dir, &["config", k, v]);
    }
}

impl Repo {
    pub fn new() -> Repo {
        let dir = tempfile::tempdir().expect("tempdir");
        git_in(dir.path(), &["init", "-q", "-b", "main"]);
        configure(dir.path());
        let git = Git::new(dir.path());
        Repo { dir, git }
    }

    /// Clone of `bare` with test config.
    pub fn clone_of(bare: &Path) -> Repo {
        let dir = tempfile::tempdir().expect("tempdir");
        git_in(dir.path(), &["clone", "-q", &bare.to_string_lossy(), "."]);
        configure(dir.path());
        let git = Git::new(dir.path());
        Repo { dir, git }
    }

    pub fn path(&self) -> &Path {
        self.dir.path()
    }

    pub fn sh(&self, args: &[&str]) -> String {
        git_in(self.path(), args)
    }

    pub fn write(&self, path: &str, content: &str) {
        let p = self.path().join(path);
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).expect("mkdir");
        }
        std::fs::write(p, content).expect("write");
    }

    pub fn read(&self, path: &str) -> String {
        std::fs::read_to_string(self.path().join(path)).expect("read")
    }

    pub fn exists(&self, path: &str) -> bool {
        self.path().join(path).exists()
    }

    pub fn commit(&self, path: &str, content: &str, msg: &str) -> String {
        self.write(path, content);
        self.sh(&["add", "--", path]);
        self.sh(&["commit", "-q", "-m", msg]);
        self.rev("HEAD")
    }

    pub fn rev(&self, rev: &str) -> String {
        self.sh(&["rev-parse", rev]).trim().to_string()
    }

    pub fn branch(&self) -> String {
        self.sh(&["rev-parse", "--abbrev-ref", "HEAD"])
            .trim()
            .to_string()
    }

    pub fn status(&self) -> String {
        self.sh(&["status", "--porcelain"])
    }

    pub fn subjects(&self, range: &str) -> Vec<String> {
        self.sh(&["log", "--format=%s", range])
            .lines()
            .map(str::to_string)
            .collect()
    }

    pub fn staged_diff(&self) -> String {
        self.sh(&["diff", "--cached"])
    }

    pub fn index_blob(&self, path: &str) -> String {
        self.sh(&["show", &format!(":{path}")])
    }
}

pub fn plan(ops: &Ops, repo: &Repo, op: Operation) -> Clearance {
    ops.plan(&repo.git, op).expect("plan")
}

pub fn run(ops: &Ops, repo: &Repo, op: Operation) -> (Clearance, ExecResult) {
    let c = plan(ops, repo, op);
    assert!(
        c.blocked.is_none(),
        "unexpectedly blocked: {:?}\n{:#?}",
        c.blocked,
        c.readback
    );
    let r = ops.execute(&repo.git, &c.id, &mut |_| {}).expect("execute");
    (c, r)
}

pub fn undo(ops: &Ops, repo: &Repo, journal_id: &str) -> ExecResult {
    run(
        ops,
        repo,
        Operation::Undo {
            journal_id: journal_id.to_string(),
        },
    )
    .1
}

pub fn item<'a>(c: &'a Clearance, label: &str) -> Option<&'a gitmur_model::model::ReadbackItem> {
    c.readback.iter().find(|i| i.label == label)
}

pub fn has_tone(c: &Clearance, label: &str, tone: Tone) -> bool {
    item(c, label).is_some_and(|i| i.tone == tone)
}
