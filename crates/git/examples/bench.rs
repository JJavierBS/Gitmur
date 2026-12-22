//! Times the reads behind the main screens on a real repository:
//! `cargo run --release -p gitmur-git --example bench -- /path/to/repo`
use std::time::{Duration, Instant};

use gitmur_git::{GraphEngine, Repo, status};
use gitmur_model::Result;
use gitmur_model::model::GraphScope;

const RUNS: usize = 15;

fn median(mut run: impl FnMut() -> Result<()>) -> Result<Duration> {
    let mut times = Vec::with_capacity(RUNS);
    for _ in 0..RUNS {
        let start = Instant::now();
        run()?;
        times.push(start.elapsed());
    }
    times.sort();
    Ok(times[RUNS / 2])
}

fn main() -> Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| ".".into());
    let repo = Repo::open(path.as_ref())?;
    let all = GraphScope::All;
    let engine = GraphEngine::new();
    let total = engine.chunk(&repo, all, 0, 1)?.total;
    engine.search(&repo, all, "warm up", 1)?;
    engine.lines(&repo, all, 0, 1)?;
    println!("{total} commits, median of {RUNS} runs");

    let report = |label: &str, time: Duration| println!("{label:<44}{:>9.2} ms", time.as_secs_f64() * 1000.0);
    report("graph of the whole history, first 400 rows", median(|| GraphEngine::new().chunk(&repo, all, 0, 400).map(drop))?);
    report("next 400 rows", median(|| engine.chunk(&repo, all, total / 2, 400).map(drop))?);
    report("horizontal graph, 1000 commits", median(|| engine.lines(&repo, all, total / 2, 1000).map(drop))?);
    report("search every message and author", median(|| engine.search(&repo, all, "rebase conflict", 1000).map(drop))?);
    report("working tree status", median(|| status::working_status(&repo).map(drop))?);
    Ok(())
}
