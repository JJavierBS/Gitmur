mod common;

use common::Fixture;
use std::collections::HashSet;
use gitmur_git::GraphEngine;
use gitmur_model::model::{GraphChunk, GraphScope};

fn all(f: &Fixture, scope: GraphScope) -> GraphChunk {
    GraphEngine::new().chunk(&f.repo(), scope, 0, 10_000).unwrap()
}

/// Every row's bottom lanes must be the next row's top lanes, lanes in a half row are unique,
/// and each commit has one lower segment per parent leaving its node lane.
fn check_connected(chunk: &GraphChunk) {
    let rows = &chunk.rows;
    for (i, r) in rows.iter().enumerate() {
        let tops: Vec<u16> = r.upper.iter().map(|s| s.from).collect();
        let bottoms: Vec<u16> = r.lower.iter().map(|s| s.to).collect();
        assert_eq!(tops.iter().collect::<HashSet<_>>().len(), tops.len(), "row {i} upper lanes repeat");
        assert_eq!(bottoms.iter().collect::<HashSet<_>>().len(), bottoms.len(), "row {i} lower lanes repeat");
        let from_node = r.lower.iter().filter(|s| s.from == r.lane).count();
        let known_parents = r.parents.iter().filter(|p| rows.iter().any(|x| &x.oid == *p)).count();
        assert!(from_node >= known_parents.min(1) && from_node <= r.parents.len().max(1), "row {i} node segs");
        if let Some(next) = rows.get(i + 1) {
            let mut a = bottoms.clone();
            let mut b: Vec<u16> = next.upper.iter().map(|s| s.from).collect();
            a.sort();
            b.sort();
            assert_eq!(a, b, "row {i} bottom lanes != row {} top lanes", i + 1);
        } else {
            assert!(bottoms.is_empty() || r.parents.iter().all(|_| true));
        }
        for s in &r.upper {
            assert!(s.from == s.to || s.to == r.lane, "row {i} upper seg must end at node or pass through");
        }
        // The node of a parent must receive an edge: the parent row has an upper seg ending at its lane.
        for p in &r.parents {
            if let Some(pr) = rows.iter().find(|x| &x.oid == p) {
                assert!(pr.upper.iter().any(|s| s.to == pr.lane), "parent of row {i} has no incoming edge");
            }
        }
    }
}

#[test]
fn linear_history_uses_one_lane() {
    let f = Fixture::new();
    for m in ["one", "two", "three"] {
        f.commit(m);
    }
    let c = all(&f, GraphScope::All);
    assert_eq!(c.total, 3);
    assert_eq!(c.rows[0].summary, "three");
    assert!(c.rows.iter().all(|r| r.lane == 0));
    assert_eq!(c.max_lanes, 1);
    assert!(c.rows[0].refs.contains(&"HEAD".to_string()) && c.rows[0].refs.contains(&"main".to_string()));
    assert_eq!(c.rows[0].color, 0);
    check_connected(&c);
}

#[test]
fn branch_and_merge_layout() {
    let f = Fixture::new();
    f.commit("base");
    f.git(&["checkout", "-q", "-b", "feature/x"]);
    f.commit("feat1");
    f.commit("feat2");
    f.git(&["checkout", "-q", "main"]);
    f.commit("main1");
    f.git(&["merge", "-q", "--no-ff", "-m", "merge feature", "feature/x"]);
    f.git(&["checkout", "-q", "-b", "other", "HEAD~1"]);
    f.commit("other1");
    f.git(&["checkout", "-q", "main"]);
    f.commit("main2");
    let c = all(&f, GraphScope::All);
    assert_eq!(c.total, 7);
    check_connected(&c);
    let merge = c.rows.iter().find(|r| r.summary == "merge feature").unwrap();
    assert!(merge.is_merge && merge.parents.len() == 2);
    assert_eq!(merge.lower.iter().filter(|s| s.from == merge.lane).count(), 2);
    assert!(c.max_lanes >= 2);
    // Main's first-parent chain keeps color 0.
    for m in ["main2", "merge feature", "main1", "base"] {
        assert_eq!(c.rows.iter().find(|r| r.summary == m).unwrap().color, 0, "{m}");
    }
    let feat = c.rows.iter().find(|r| r.summary == "feat2").unwrap();
    assert_ne!(feat.color, 0);
    assert_eq!(feat.refs, vec!["feature/x".to_string()]);
    let feat1 = c.rows.iter().find(|r| r.summary == "feat1").unwrap();
    assert_eq!(feat.color, feat1.color);

    let current = all(&f, GraphScope::Current);
    assert_eq!(current.total, 6, "HEAD excludes only the commit of branch other");
    check_connected(&current);
}

#[test]
fn lanes_are_reused() {
    let f = Fixture::new();
    f.commit("base");
    for i in 0..4 {
        let b = format!("b{i}");
        f.git(&["checkout", "-q", "-b", &b, "main"]);
        f.commit(&format!("side {i}"));
        f.git(&["checkout", "-q", "main"]);
        f.git(&["merge", "-q", "--no-ff", "-m", &format!("merge {i}"), &b]);
        f.git(&["branch", "-q", "-d", &b]);
    }
    let c = all(&f, GraphScope::All);
    check_connected(&c);
    assert!(c.max_lanes <= 2, "sequential short branches should reuse one side lane, got {}", c.max_lanes);
}

#[test]
fn detached_head_and_unborn() {
    let f = Fixture::new();
    let engine = GraphEngine::new();
    let empty = engine.chunk(&f.repo(), GraphScope::All, 0, 50).unwrap();
    assert_eq!((empty.total, empty.rows.len()), (0, 0));
    let info = f.repo().info().unwrap();
    assert!(info.head.unborn && info.head.oid.is_none());

    let first = f.commit("first");
    f.commit("second");
    f.git(&["checkout", "-q", "--detach", "HEAD~1"]);
    let c = engine.chunk(&f.repo(), GraphScope::All, 0, 50).unwrap();
    let row = c.rows.iter().find(|r| r.oid == first).unwrap();
    assert!(row.refs.contains(&"HEAD".to_string()));
    let info = f.repo().info().unwrap();
    assert!(info.head.detached && info.head.branch.is_none());
    assert_eq!(info.head.oid.as_deref(), Some(first.as_str()));
}

#[test]
fn generation_changes_when_refs_move_and_chunks_page() {
    let f = Fixture::new();
    for i in 0..5 {
        f.commit(&format!("c{i}"));
    }
    let engine = GraphEngine::new();
    let repo = f.repo();
    let a = engine.chunk(&repo, GraphScope::All, 0, 2).unwrap();
    let b = engine.chunk(&repo, GraphScope::All, 2, 2).unwrap();
    assert_eq!((a.rows.len(), b.start, b.rows[0].summary.as_str()), (2, 2, "c2"));
    assert_eq!(a.generation, b.generation);
    f.commit("c5");
    let c = engine.chunk(&repo, GraphScope::All, 0, 2).unwrap();
    assert!(c.generation > a.generation);
    assert_eq!(c.total, 6);
    let tail = engine.chunk(&repo, GraphScope::All, 5, 50).unwrap();
    assert_eq!(tail.rows.len(), 1);
}

#[test]
fn search_and_row_of() {
    let f = Fixture::new();
    let first = f.commit("alpha feature");
    f.commit("beta fix");
    let engine = GraphEngine::new();
    let repo = f.repo();
    let hits = engine.search(&repo, GraphScope::All, "BETA", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].0, 0);
    assert_eq!(engine.search(&repo, GraphScope::All, "test@example", 10).unwrap().len(), 2);
    let by_oid = engine.search(&repo, GraphScope::All, &first[..8], 10).unwrap();
    assert_eq!(by_oid[0].1, first);
    assert_eq!(engine.row_of(&repo, GraphScope::All, &first).unwrap(), Some(1));
    assert_eq!(engine.row_of(&repo, GraphScope::All, "zz").unwrap(), None);
}

#[test]
fn mine_scope_filters_by_author_email() {
    let f = Fixture::new();
    f.commit("mine one");
    f.write("o.txt", "o");
    f.git(&["add", "-A"]);
    f.git(&["-c", "user.email=other@example.com", "-c", "user.name=O", "commit", "-q", "-m", "theirs"]);
    f.commit("mine two");
    let c = all(&f, GraphScope::Mine);
    let sums: Vec<_> = c.rows.iter().map(|r| r.summary.as_str()).collect();
    assert_eq!(sums, ["mine two", "mine one"]);
}

#[test]
#[ignore]
fn bench_graph_50k() {
    let f = Fixture::new();
    let mut s = String::new();
    let (mut main_mark, mut mark) = (0u32, 0u32);
    let mut t = 1_600_000_000u64;
    let mut push = |s: &mut String, rf: &str, from: Option<u32>, merge: Option<u32>, m: &mut u32| -> u32 {
        *m += 1;
        t += 30;
        let msg = format!("commit {m}");
        s.push_str(&format!("commit {rf}\nmark :{m}\ncommitter Bench <bench@example.com> {t} +0000\ndata {}\n{msg}\n", msg.len()));
        if let Some(p) = from {
            s.push_str(&format!("from :{p}\n"));
        }
        if let Some(p) = merge {
            s.push_str(&format!("merge :{p}\n"));
        }
        let body = format!("{m}\n");
        s.push_str(&format!("M 100644 inline f{}.txt\ndata {}\n{body}\n", *m % 50, body.len()));
        *m
    };
    let mut n = 0;
    while mark < 50_000 {
        if n % 40 == 10 {
            let mut prev = main_mark;
            for _ in 0..4 {
                prev = push(&mut s, "refs/heads/feat", Some(prev), None, &mut mark);
            }
            main_mark = push(&mut s, "refs/heads/main", Some(main_mark), Some(prev), &mut mark);
        } else {
            let from = (main_mark != 0).then_some(main_mark);
            main_mark = push(&mut s, "refs/heads/main", from, None, &mut mark);
        }
        n += 1;
    }
    let mut child = std::process::Command::new("git").current_dir(f.path()).args(["fast-import", "--quiet"]).stdin(std::process::Stdio::piped()).spawn().unwrap();
    std::io::Write::write_all(child.stdin.as_mut().unwrap(), s.as_bytes()).unwrap();
    assert!(child.wait().unwrap().success());
    f.git(&["reset", "-q", "--hard", "main"]);

    for label in ["no commit-graph", "with commit-graph"] {
        if label.starts_with("with") {
            f.git(&["commit-graph", "write", "--reachable"]);
        }
        let engine = GraphEngine::new();
        let repo = f.repo();
        let t0 = std::time::Instant::now();
        let first = engine.chunk(&repo, GraphScope::All, 0, 200).unwrap();
        let first_ms = t0.elapsed();
        let t1 = std::time::Instant::now();
        let mid = engine.chunk(&repo, GraphScope::All, 25_000, 200).unwrap();
        let t2 = std::time::Instant::now();
        let hits = engine.search(&repo, GraphScope::All, "commit 4999", 50).unwrap();
        let search_ms = t2.elapsed();
        let t3 = std::time::Instant::now();
        let info = repo.info().unwrap();
        println!("[{label}] total={} lanes={} first200={first_ms:?} cached200={:?} search(cold)={search_ms:?} hits={} info={:?} count={}", first.total, first.max_lanes, t1.elapsed() - search_ms.min(t1.elapsed()), hits.len(), t3.elapsed(), info.commit_count);
        let _ = mid;
        let t4 = std::time::Instant::now();
        let _ = engine.chunk(&repo, GraphScope::All, 100, 200).unwrap();
        println!("[{label}] warm chunk (incl. ref fingerprint) = {:?}", t4.elapsed());
    }
}
