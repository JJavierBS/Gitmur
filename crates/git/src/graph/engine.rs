use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use gitmur_model::model::{BranchLine, GraphChunk, GraphRow, GraphScope, LineChunk, LineFork, LineLink, LineNode, Oid};
use gitmur_model::{Result};

use super::layout::{self, Layout};
use super::lines::{self, Lines, NONE};
use super::refset::{self, BranchTip};
use crate::repo::Repo;
use crate::util::{gix_err, short};

#[derive(Default)]
struct RepoGraph {
    generation: u64,
    fingerprint: Option<u64>,
    layouts: [Option<Arc<Layout>>; 3],
}

/// Caches one compact layout per (repo, scope) and rebuilds it when refs move.
#[derive(Default)]
pub struct GraphEngine {
    repos: Mutex<HashMap<PathBuf, Arc<Mutex<RepoGraph>>>>,
}

impl GraphEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn chunk(&self, repo: &Repo, scope: GraphScope, start: u32, count: u32) -> Result<GraphChunk> {
        let (layout, generation) = self.layout(repo, scope)?;
        let total = layout.oids.len() as u32;
        let from = start.min(total) as usize;
        let to = (start as u64 + count as u64).min(total as u64) as usize;
        let g = repo.local();
        let mut rows = Vec::with_capacity(to - from);
        for i in from..to {
            let oid = layout.oids[i];
            let commit = g.find_commit(oid).map_err(gix_err)?;
            let decoded = commit.decode().map_err(gix_err)?;
            let author = decoded.author().map_err(gix_err)?;
            let message = decoded.message();
            let summary = message.summary().to_string();
            let parents: Vec<Oid> = decoded.parents().map(|p| p.to_string()).collect();
            let geom = layout.geom[i];
            let full = oid.to_string();
            rows.push(GraphRow {
                short_oid: short(&full),
                oid: full,
                summary,
                author_name: author.name.to_string(),
                author_email: author.email.to_string(),
                time: author.seconds(),
                is_merge: parents.len() > 1,
                parents,
                lane: geom.lane,
                color: geom.color,
                upper: layout.upper(i).to_vec(),
                lower: layout.lower(i).to_vec(),
                refs: layout.refs.labels.get(&oid).cloned().unwrap_or_default(),
            });
        }
        Ok(GraphChunk { start: from as u32, rows, total, max_lanes: layout.max_lanes, generation })
    }

    /// Rows `start..start + count` laid out with one horizontal track per branch, with every line and
    /// merge that crosses them.
    pub fn lines(&self, repo: &Repo, scope: GraphScope, start: u32, count: u32) -> Result<LineChunk> {
        let (layout, generation) = self.layout(repo, scope)?;
        let total = layout.oids.len() as u32;
        let built = layout.lines.get_or_init(|| lines::build(&layout, |b| entry_point(repo, &layout, b)));
        let from = start.min(total);
        let to = start.saturating_add(count).min(total);
        let crosses = |newest: u32, oldest: u32| newest < to && oldest >= from;
        let some = |row: u32| (row != NONE).then_some(row);
        let owner = |row: u32| &built.lines[built.owner[row as usize] as usize];

        let nodes = (from..to)
            .map(|row| {
                let line = owner(row);
                let newer = some(built.newer[row as usize]).or(some(line.merge).filter(|_| line.tip == row));
                LineNode { line: built.owner[row as usize], track: line.track, color: line.color, older: layout.parents(row).first().copied().and_then(some), newer }
            })
            .collect();
        let mut branches = Vec::new();
        for (id, line) in built.lines.iter().enumerate().filter(|(_, l)| crosses(l.end, l.start())) {
            let fork = match some(line.fork) {
                Some(row) => {
                    let oid = layout.oids[row as usize].to_string();
                    let base = owner(row);
                    Some(LineFork { row, short_oid: short(&oid), oid, summary: summary_of(repo, &layout, row)?, track: base.track, name: name_of(repo, &layout, built, built.owner[row as usize])? })
                }
                None => None,
            };
            branches.push(BranchLine {
                id: id as u32,
                name: name_of(repo, &layout, built, id as u32)?,
                color: line.color,
                track: line.track,
                tip: line.tip,
                root: line.root,
                end: line.end,
                fork,
            });
        }
        let links = built
            .links
            .iter()
            .filter(|l| crosses(l.to, l.from))
            .map(|l| {
                let line = owner(l.from);
                LineLink { from_row: l.from, from_track: line.track, to_row: l.to, to_track: owner(l.to).track, color: line.color, from_tip: line.tip == l.from }
            })
            .collect();
        Ok(LineChunk { start: from, nodes, lines: branches, links, total, generation })
    }

    pub fn search(&self, repo: &Repo, scope: GraphScope, query: &str, limit: u32) -> Result<Vec<(u32, Oid)>> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let (layout, _) = self.layout(repo, scope)?;
        let hex = q.chars().all(|c| c.is_ascii_hexdigit());
        let text = layout.search.get_or_init(|| build_search_index(repo, &layout));
        let mut out = Vec::new();
        for (i, entry) in text.iter().enumerate() {
            let oid = layout.oids[i].to_string();
            if (hex && oid.starts_with(&q)) || entry.contains(&q) {
                out.push((i as u32, oid));
                if out.len() >= limit as usize {
                    break;
                }
            }
        }
        Ok(out)
    }

    pub fn row_of(&self, repo: &Repo, scope: GraphScope, oid: &str) -> Result<Option<u32>> {
        let (layout, _) = self.layout(repo, scope)?;
        let Ok(id) = gix::ObjectId::from_hex(oid.trim().as_bytes()) else { return Ok(None) };
        Ok(layout.index.get(&id).copied())
    }

    pub fn invalidate(&self, repo: &Repo) {
        if let Some(entry) = self.entry(repo) {
            let mut e = entry.lock().unwrap_or_else(|e| e.into_inner());
            e.fingerprint = None;
        }
    }

    fn entry(&self, repo: &Repo) -> Option<Arc<Mutex<RepoGraph>>> {
        self.repos.lock().unwrap_or_else(|e| e.into_inner()).get(repo.git_dir()).cloned()
    }

    fn layout(&self, repo: &Repo, scope: GraphScope) -> Result<(Arc<Layout>, u64)> {
        let entry = self
            .repos
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(repo.git_dir().to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(RepoGraph { generation: 1, ..Default::default() })))
            .clone();
        let mut state = entry.lock().unwrap_or_else(|e| e.into_inner());
        let fp = refset::fingerprint(&repo.local())?;
        if state.fingerprint != Some(fp) {
            if state.fingerprint.is_some() {
                state.generation += 1;
            }
            state.fingerprint = Some(fp);
            state.layouts = Default::default();
        }
        if let Some(l) = &state.layouts[slot(scope)] {
            return Ok((l.clone(), state.generation));
        }
        let built = Arc::new(layout::build(repo, scope)?);
        state.layouts[slot(scope)] = Some(built.clone());
        Ok((built, state.generation))
    }
}

fn summary_of(repo: &Repo, layout: &Layout, row: u32) -> Result<String> {
    let g = repo.local();
    let commit = g.find_commit(layout.oids[row as usize]).map_err(gix_err)?;
    Ok(commit.decode().map_err(gix_err)?.message().summary().to_string())
}

fn name_of(repo: &Repo, layout: &Layout, built: &Lines, id: u32) -> Result<Option<String>> {
    let line = &built.lines[id as usize];
    if line.name.is_some() || line.merge == NONE {
        return Ok(line.name.clone());
    }
    Ok(lines::merged_branch(&summary_of(repo, layout, line.merge)?))
}

/// First commit of the layout on the first-parent chain of a branch whose tip is outside it, such as
/// a trunk that moved on while only the current branch is shown.
fn entry_point(repo: &Repo, layout: &Layout, branch: &BranchTip) -> Option<gix::ObjectId> {
    const MAX_STEPS: usize = 10_000;
    let g = repo.local();
    let mut id = branch.id;
    for _ in 0..MAX_STEPS {
        if layout.index.contains_key(&id) {
            return Some(id);
        }
        id = g.find_commit(id).ok()?.parent_ids().next()?.detach();
    }
    None
}

/// Lowercased "summary / author name / email" per row, decoded in parallel.
fn build_search_index(repo: &Repo, layout: &Layout) -> Vec<String> {
    let n = layout.oids.len();
    let threads = std::thread::available_parallelism().map_or(1, |p| p.get()).min(8);
    let per = n.div_ceil(threads).max(1);
    let mut out = vec![String::new(); n];
    std::thread::scope(|s| {
        for (t, slice) in out.chunks_mut(per).enumerate() {
            s.spawn(move || {
                let g = repo.local();
                for (k, slot) in slice.iter_mut().enumerate() {
                    let oid = layout.oids[t * per + k];
                    if let Ok(c) = g.find_commit(oid)
                        && let Ok(d) = c.decode()
                    {
                        let (name, email) = d.author().map(|a| (a.name.to_string(), a.email.to_string())).unwrap_or_default();
                        *slot = format!("{}\n{}\n{}", d.message().summary(), name, email).to_lowercase();
                    }
                }
            });
        }
    });
    out
}

fn slot(scope: GraphScope) -> usize {
    match scope {
        GraphScope::All => 0,
        GraphScope::Current => 1,
        GraphScope::Mine => 2,
    }
}
