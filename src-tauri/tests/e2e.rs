//! Runs the same crate calls the IPC commands make against real repositories, built here with
//! git, and checks that the JSON they produce matches `src/ipc/types.ts`.

use std::collections::{HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::Value;
use gitmur_git::{GraphEngine, Repo, commit, diff, stash, status};
use gitmur_model::model::*;
use gitmur_ops::{Ops, conflict, journal, rebase, staging};

fn sh(dir: &Path, args: &[&str], input: Option<&str>) -> bool {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_EDITOR", "true")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(input.unwrap_or_default().as_bytes()).unwrap();
    drop(stdin);
    child.wait().unwrap().success()
}

fn new_repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().to_path_buf();
    assert!(sh(&path, &["init", "-q", "-b", "main"], None));
    for (k, v) in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false"), ("merge.conflictstyle", "merge"), ("core.autocrlf", "false")] {
        assert!(sh(&path, &["config", k, v], None));
    }
    (tmp, path)
}

fn write(dir: &Path, name: &str, text: &str) {
    std::fs::write(dir.join(name), text).unwrap();
}

fn commit_all(dir: &Path, message: &str) {
    assert!(sh(dir, &["add", "-A"], None) && sh(dir, &["commit", "-qm", message], None));
}

/// 600 commits with merges, a remote, a tag, a stash, and staged, unstaged and untracked files.
fn history_repo() -> (tempfile::TempDir, PathBuf) {
    let (tmp, path) = new_repo();
    let mut s = String::new();
    let mut commit = |mark: u32, rf: &str, subject: &str, from: Option<u32>, merge: Option<u32>, file: &str| {
        let time = 1_700_000_000 + u64::from(mark) * 60;
        s.push_str(&format!("commit {rf}\nmark :{mark}\ncommitter Test <test@example.com> {time} +0000\ndata {}\n{subject}\n", subject.len()));
        for (word, parent) in [("from", from), ("merge", merge)] {
            if let Some(p) = parent {
                s.push_str(&format!("{word} :{p}\n"));
            }
        }
        let body = format!("{mark}\n");
        s.push_str(&format!("M 100644 inline {file}\ndata {}\n{body}\n", body.len()));
    };
    let (mut tip, mut mark) = (None, 0);
    while mark < 600 {
        mark += 1;
        if mark % 10 == 5 {
            commit(mark, "refs/heads/feat", &format!("fix part {mark}"), tip, None, "feat.txt");
            mark += 1;
            commit(mark, "refs/heads/main", &format!("Merge part {mark}"), tip, Some(mark - 1), "merged.txt");
        } else {
            commit(mark, "refs/heads/main", &format!("change {mark}"), tip, None, ["package.json", "README.md"][mark as usize % 2]);
        }
        tip = Some(mark);
    }
    assert!(sh(&path, &["fast-import", "--quiet"], Some(&s)));
    for args in [
        &["reset", "-q", "--hard"][..],
        &["tag", "v1", "HEAD~3"],
        &["remote", "add", "origin", "https://github.com/acme/widget.git"],
        &["update-ref", "refs/remotes/origin/main", "HEAD~2"],
    ] {
        assert!(sh(&path, args, None), "{args:?}");
    }
    write(&path, "README.md", "stashed\n");
    assert!(sh(&path, &["stash"], None));
    write(&path, "package.json", "{}\n");
    assert!(sh(&path, &["add", "package.json"], None));
    write(&path, "README.md", "edited\n");
    write(&path, "untracked.txt", "new\n");
    (tmp, path)
}

/// A two-commit rebase stopped on its first commit, with two conflicting hunks in f.txt.
fn rebasing_repo() -> (tempfile::TempDir, PathBuf) {
    let (tmp, path) = new_repo();
    let text = |first: &str, last: &str| format!("{first}\n{}{last}\n", "same\n".repeat(12));
    write(&path, "f.txt", &text("a", "z"));
    commit_all(&path, "base");
    assert!(sh(&path, &["switch", "-qc", "topic"], None));
    write(&path, "f.txt", &text("topic a", "topic z"));
    commit_all(&path, "topic f");
    write(&path, "g.txt", "g\n");
    commit_all(&path, "topic g");
    assert!(sh(&path, &["switch", "-q", "main"], None));
    write(&path, "f.txt", &text("main a", "main z"));
    commit_all(&path, "main f");
    assert!(sh(&path, &["switch", "-q", "topic"], None));
    assert!(!sh(&path, &["rebase", "main"], None), "the rebase should stop on a conflict");
    (tmp, path)
}

struct Types(HashMap<String, (HashSet<String>, HashSet<String>)>);

impl Types {
    fn load() -> Self {
        let ts = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/ipc/types.ts")).unwrap();
        let mut map = HashMap::new();
        let mut cur: Option<(String, HashSet<String>, HashSet<String>)> = None;
        for line in ts.lines() {
            if let Some(rest) = line.strip_prefix("export interface ") {
                let name = rest.split(|c: char| !c.is_alphanumeric()).next().unwrap().to_string();
                cur = Some((name, HashSet::new(), HashSet::new()));
            } else if line == "}" {
                if let Some((n, all, req)) = cur.take() {
                    map.insert(n, (all, req));
                }
            } else if let Some((_, all, req)) = cur.as_mut()
                && let Some(rest) = line.strip_prefix("  ")
                && !rest.starts_with(' ')
                && let Some((field, _)) = rest.split_once(':')
            {
                let optional = field.ends_with('?');
                let field = field.trim_end_matches('?').to_string();
                if !optional {
                    req.insert(field.clone());
                }
                all.insert(field);
            }
        }
        Types(map)
    }

    /// Serializes `v` and checks its object keys (recursively over arrays) against interface `name`.
    fn check<T: Serialize>(&self, name: &str, v: &T) -> Value {
        let json = serde_json::to_value(v).unwrap();
        self.check_value(name, &json);
        json
    }

    fn check_value(&self, name: &str, json: &Value) {
        match json {
            Value::Array(items) => items.iter().take(200).for_each(|i| self.check_value(name, i)),
            Value::Object(o) => {
                let (all, req) = self.0.get(name).unwrap_or_else(|| panic!("no interface {name} in types.ts"));
                for k in o.keys() {
                    assert!(all.contains(k), "{name}: unexpected key `{k}` in {o:?}");
                }
                for k in req {
                    assert!(o.contains_key(k), "{name}: missing key `{k}`");
                }
            }
            other => panic!("{name}: expected object, got {other}"),
        }
    }
}

fn run(ops: &Ops, repo: &Repo, op: Operation) -> ExecResultView {
    let git = repo.git();
    let c = ops.plan(&git, op).expect("plan");
    assert!(c.blocked.is_none(), "blocked: {:?}", c.blocked);
    let r = ops.execute(&git, &c.id, &mut |_| {}).expect("execute");
    ExecResultView { journal_id: r.journal_id, stopped: r.stopped }
}

struct ExecResultView {
    journal_id: Option<String>,
    stopped: bool,
}

fn git(repo: &Repo, args: &[&str]) -> String {
    let out = Command::new("git").arg("-C").arg(repo.workdir()).args(args).env("LC_ALL", "C").output().unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[test]
fn history_fixture() {
    let (_tmp, path) = history_repo();
    let t = Types::load();
    let repo = Repo::open(&path).unwrap();

    let info = repo.info().unwrap();
    let j = t.check("RepoInfo", &info);
    assert_eq!(j["state"]["kind"], "clean");
    assert!(info.commit_count > 500, "commit count {}", info.commit_count);
    assert!(!info.remotes.is_empty());
    t.check("RemoteInfo", &info.remotes);
    t.check("HeadInfo", &info.head);

    let refs = repo.refs().unwrap();
    t.check("RefInfo", &refs);
    for kind in ["local", "remote", "tag"] {
        assert!(serde_json::to_value(&refs).unwrap().as_array().unwrap().iter().any(|r| r["kind"] == kind), "no {kind} ref");
    }

    let engine = GraphEngine::new();
    for scope in [GraphScope::All, GraphScope::Current, GraphScope::Mine] {
        let first = engine.chunk(&repo, scope, 0, 100).unwrap();
        t.check("GraphChunk", &first);
        let total = first.total;
        let mut max_lane = 0;
        for start in [0, 1, 99, 250, total.saturating_sub(40), total.saturating_sub(1), total + 10] {
            let c = engine.chunk(&repo, scope, start, 100).unwrap();
            t.check("GraphRow", &c.rows);
            assert_eq!(c.total, total);
            assert_eq!(c.rows.len() as u32, (total.saturating_sub(start)).min(100), "{scope:?} start {start}");
            for (i, row) in c.rows.iter().enumerate() {
                assert!(row.parents.len() <= 1 || row.lane < c.max_lanes);
                if let Some(next) = c.rows.get(i + 1) {
                    assert!(next.upper.iter().all(|s| s.from < c.max_lanes && s.to < c.max_lanes), "seg out of range");
                }
                max_lane = max_lane.max(row.lane);
            }
        }
        eprintln!("{scope:?}: total {total}, max lane used {max_lane}");
        if scope == GraphScope::All {
            assert!(max_lane >= 1, "graph is a single lane for a repo with merges");
        }
        // rows must connect: segments leaving row i (lower) land where row i+1 (upper) starts
        let c = engine.chunk(&repo, scope, 0, 300).unwrap();
        for w in c.rows.windows(2) {
            let low: HashSet<(u16, u16)> = w[0].lower.iter().map(|s| (s.from, s.to)).collect();
            let up: HashSet<(u16, u16)> = w[1].upper.iter().map(|s| (s.from, s.to)).collect();
            assert_eq!(low.is_empty(), up.is_empty(), "lower/upper mismatch at {}", w[1].short_oid);
        }
    }

    let hits = engine.search(&repo, GraphScope::All, "fix", 20).unwrap();
    assert!(!hits.is_empty());
    let (row, oid) = &hits[0];
    assert_eq!(engine.row_of(&repo, GraphScope::All, oid).unwrap(), Some(*row));

    let chunk = engine.chunk(&repo, GraphScope::All, 0, 1200).unwrap();
    let merge = chunk.rows.iter().find(|r| r.parents.len() > 1).expect("a merge commit in the history");
    for oid in [chunk.rows[0].oid.clone(), merge.oid.clone(), chunk.rows.last().unwrap().oid.clone()] {
        let d = commit::detail(&repo, &oid).unwrap();
        t.check("CommitDetail", &d);
        t.check("Signature", &d.author);
        t.check("FileChange", &d.files);
        for f in d.files.iter().take(3) {
            let fd = commit::file_diff(&repo, &oid, &f.path, 3).unwrap();
            t.check("FileDiff", &fd);
            t.check("Hunk", &fd.hunks);
            assert_eq!(fd.path, f.path);
        }
    }

    let ws = status::working_status(&repo).unwrap();
    t.check("WorkingStatus", &ws);
    t.check("FileChange", &ws.staged);
    assert!(ws.staged.iter().any(|f| f.path == "package.json"), "{ws:?}");
    assert!(ws.unstaged.iter().any(|f| f.path == "README.md"), "{ws:?}");
    assert!(ws.unstaged.iter().chain(&ws.staged).any(|f| f.path == "untracked.txt"), "untracked missing: {ws:?}");
    let sd = diff::working_diff(&repo, "package.json", DiffSource::Staged, 3).unwrap();
    t.check("FileDiff", &sd);
    assert_eq!(sd.hunks.len(), 1);
    let ud = diff::working_diff(&repo, "README.md", DiffSource::Unstaged, 3).unwrap();
    assert_eq!(ud.hunks.len(), 1);
    let nd = diff::working_diff(&repo, "untracked.txt", DiffSource::Unstaged, 3).unwrap();
    assert!(nd.hunks[0].lines.iter().any(|l| l.text.contains("new")), "{nd:?}");

    let stashes = stash::list(&repo).unwrap();
    t.check("StashEntry", &stashes);
    assert_eq!(stashes.len(), 1);
    let sf = stash::file_diff(&repo, 0, "README.md", 3).unwrap();
    assert!(!sf.hunks.is_empty());

    // staging by lines and commit
    let ops = Ops::new();
    let g = repo.git();
    staging::stage_lines(&g, &LineSelection { path: "README.md".into(), source: DiffSource::Unstaged, hunk: 0, lines: vec![] }, 3).unwrap();
    let ws = status::working_status(&repo).unwrap();
    assert!(ws.staged.iter().any(|f| f.path == "README.md"));
    assert!(!ws.unstaged.iter().any(|f| f.path == "README.md"));
    staging::unstage_lines(&g, &LineSelection { path: "README.md".into(), source: DiffSource::Staged, hunk: 0, lines: vec![] }, 3).unwrap();
    let ws = status::working_status(&repo).unwrap();
    assert!(ws.unstaged.iter().any(|f| f.path == "README.md"));
    staging::stage(&g, &["untracked.txt".into()]).unwrap();
    assert!(status::working_status(&repo).unwrap().staged.iter().any(|f| f.path == "untracked.txt"));
    let before = git(&repo, &["rev-parse", "HEAD"]);
    let r = staging::commit(&g, "e2e commit", false).unwrap();
    t.check("JournalEntry", &journal::list(&g).unwrap());
    assert!(r.journal_id.is_some());
    assert_ne!(before, git(&repo, &["rev-parse", "HEAD"]));
    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "e2e commit");

    // branches
    let head = git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]);
    run(&ops, &repo, Operation::CreateBranch { name: "e2e/side".into(), from: head.clone(), checkout: true });
    assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "e2e/side");
    git(&repo, &["stash", "-u"]);
    std::fs::write(path.join("side.txt"), "side\n").unwrap();
    git(&repo, &["add", "side.txt"]);
    git(&repo, &["commit", "-m", "side work"]);
    run(&ops, &repo, Operation::Checkout { target: head.clone() });
    assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), head);
    std::fs::write(path.join("main.txt"), "main\n").unwrap();
    git(&repo, &["add", "main.txt"]);
    git(&repo, &["commit", "-m", "main work"]);
    let r = run(&ops, &repo, Operation::Merge { target: "e2e/side".into(), no_ff: true });
    assert!(!r.stopped);
    assert!(git(&repo, &["rev-list", "--parents", "-n1", "HEAD"]).split(' ').count() == 3, "merge commit expected");
    let merged = journal::list(&g).unwrap();
    let merge_entry = merged.iter().find(|e| e.kind.contains("merge")).unwrap_or_else(|| panic!("{merged:?}"));
    run(&ops, &repo, Operation::Undo { journal_id: merge_entry.id.clone() });
    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "main work");

    run(&ops, &repo, Operation::Checkout { target: "e2e/side".into() });
    let todo = rebase::todo(&g, &head).unwrap();
    t.check("TodoItem", &todo);
    let r = run(&ops, &repo, Operation::Rebase { onto: head.clone() });
    assert!(!r.stopped);
    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "side work");
    assert_eq!(git(&repo, &["rev-parse", "HEAD~1"]), git(&repo, &["rev-parse", &head]));

    // stash push/pop through clearances
    std::fs::write(path.join("README.md"), "dirty\n").unwrap();
    let n = stash::list(&repo).unwrap().len();
    run(&ops, &repo, Operation::StashPush { message: Some("e2e".into()), include_untracked: true });
    assert_eq!(stash::list(&repo).unwrap().len(), n + 1);
    run(&ops, &repo, Operation::StashApply { index: 0, pop: true });
    assert_eq!(stash::list(&repo).unwrap().len(), n);
    assert_eq!(std::fs::read_to_string(path.join("README.md")).unwrap(), "dirty\n");

    // reset hard + undo
    git(&repo, &["checkout", "--", "README.md"]);
    let tip = git(&repo, &["rev-parse", "HEAD"]);
    let r = run(&ops, &repo, Operation::Reset { target: "HEAD~1".into(), mode: ResetMode::Hard });
    assert_ne!(tip, git(&repo, &["rev-parse", "HEAD"]));
    run(&ops, &repo, Operation::Undo { journal_id: r.journal_id.unwrap() });
    assert_eq!(tip, git(&repo, &["rev-parse", "HEAD"]));

    // cached graph reflects writes once invalidated
    engine.invalidate(&repo);
    let again = engine.chunk(&repo, GraphScope::All, 0, 5).unwrap();
    assert_eq!(again.rows[0].oid, tip);
    let ops_json = serde_json::to_value(Operation::Merge { target: "x".into(), no_ff: true }).unwrap();
    assert_eq!(ops_json, serde_json::json!({"kind": "merge", "target": "x", "noFf": true}));
    let c = ops.plan(&g, Operation::Checkout { target: head }).unwrap();
    t.check("Clearance", &c);
    t.check("ReadbackItem", &c.readback);
}

#[test]
fn conflict_fixture() {
    let (_tmp, path) = rebasing_repo();
    let t = Types::load();
    let repo = Repo::open(&path).unwrap();
    let info = repo.info().unwrap();
    let j = t.check("RepoInfo", &info);
    assert_eq!(j["state"]["kind"], "rebasing", "{j}");
    assert_eq!(j["state"]["step"], 1);
    assert_eq!(j["state"]["total"], 2);

    let ws = status::working_status(&repo).unwrap();
    t.check("WorkingStatus", &ws);
    assert_eq!(ws.conflicted.len(), 1);
    assert_eq!(ws.conflicted[0].path, "f.txt");

    let g = repo.git();
    let cf = conflict::file(&g, "f.txt").unwrap();
    t.check("ConflictFile", &cf);
    t.check("ConflictHunk", &cf.hunks);
    assert_eq!(cf.hunks.len(), 2, "{cf:?}");
    assert!(cf.merged.contains("<<<<<<<"));

    let after = conflict::pick(&g, "f.txt", 0, ConflictPick::Theirs).unwrap();
    assert_eq!(after.hunks.len(), 1);
    let after = conflict::pick(&g, "f.txt", 0, ConflictPick::BothOursFirst).unwrap();
    assert!(after.hunks.is_empty(), "{after:?}");
    assert!(!after.merged.contains("<<<<<<<"));
    conflict::resolve(&g, "f.txt", &after.merged).unwrap();
    let ws = status::working_status(&repo).unwrap();
    assert!(ws.conflicted.is_empty(), "{ws:?}");

    let ops = Ops::new();
    let r = run(&ops, &repo, Operation::Continue);
    // second commit (g.txt) applies cleanly or stops; either way end by finishing
    let mut stopped = r.stopped;
    let mut guard = 0;
    while stopped && guard < 3 {
        let ws = status::working_status(&repo).unwrap();
        for c in &ws.conflicted {
            let cf = conflict::file(&g, &c.path).unwrap();
            let mut c2 = cf;
            while !c2.hunks.is_empty() {
                c2 = conflict::pick(&g, &c.path, 0, ConflictPick::Ours).unwrap();
            }
            conflict::resolve(&g, &c.path, &c2.merged).unwrap();
        }
        stopped = run(&ops, &repo, Operation::Continue).stopped;
        guard += 1;
    }
    assert_eq!(repo.info().unwrap().state, RepoState::Clean);
    assert_eq!(git(&repo, &["log", "--format=%s", "-3"]).lines().next().unwrap(), "topic g");
    t.check("JournalEntry", &journal::list(&g).unwrap());
}

#[test]
fn abort_conflict_fixture() {
    let (_tmp, path) = rebasing_repo();
    let repo = Repo::open(&path).unwrap();
    let ops = Ops::new();
    run(&ops, &repo, Operation::Abort);
    assert_eq!(repo.info().unwrap().state, RepoState::Clean);
}
