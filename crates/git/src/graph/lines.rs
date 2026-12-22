use std::cmp::Reverse;
use std::collections::HashMap;

use gix::ObjectId;

use super::layout::Layout;
use super::refset::BranchTip;

pub(crate) const NONE: u32 = u32::MAX;

/// Columns a track stays reserved after a branch starts, so its label never runs into the next one.
const LABEL_COLUMNS: u32 = 8;

/// A run of first parents that belongs to one branch. Rows count from the newest commit.
pub(crate) struct Line {
    pub name: Option<String>,
    pub color: u16,
    pub tip: u32,
    pub root: u32,
    /// Row this line branched from, on another line.
    pub fork: u32,
    /// Newest row the line is drawn to: its tip, or the last merge that took the tip.
    pub end: u32,
    /// Oldest merge that took this line in; its message names lines whose branch is gone.
    pub merge: u32,
    pub track: u32,
}

impl Line {
    pub fn start(&self) -> u32 {
        if self.fork == NONE { self.root } else { self.fork }
    }
}

/// A merged parent other than the first one.
pub(crate) struct Link {
    pub from: u32,
    pub to: u32,
}

pub(crate) struct Lines {
    pub lines: Vec<Line>,
    pub links: Vec<Link>,
    pub owner: Vec<u32>,
    /// Next commit on the same line, `NONE` at its tip.
    pub newer: Vec<u32>,
}

/// Git does not record which branch a commit was made on. Commits go to the first line that reaches
/// them through first parents: the trunk, then integration branches, then the rest from the oldest
/// tip, so a branch started from another one hangs from it.
pub(crate) fn build(layout: &Layout, entry_of: impl Fn(&BranchTip) -> Option<ObjectId>) -> Lines {
    let n = layout.oids.len();
    let mut out = Lines { lines: Vec::new(), links: Vec::new(), owner: vec![NONE; n], newer: vec![NONE; n] };
    let mut has_trunk = false;

    let mut tips: Vec<(u32, &BranchTip)> = layout
        .refs
        .branches
        .iter()
        .filter_map(|b| {
            let row = layout.index.get(&b.id).copied();
            let row = row.or_else(|| if rank(&b.name) < 2 { layout.index.get(&entry_of(b)?).copied() } else { None })?;
            Some((row, b))
        })
        .collect();
    let mut newest: HashMap<&str, u32> = HashMap::new();
    for (row, b) in &tips {
        newest.entry(&b.name).and_modify(|r| *r = (*r).min(*row)).or_insert(*row);
    }
    tips.sort_by_key(|(row, b)| (rank(&b.name), Reverse(newest[b.name.as_str()]), b.name.as_str(), *row, b.remote));

    let mut remote_only: HashMap<u32, &str> = HashMap::new();
    for (row, b) in tips {
        let owner = out.owner[row as usize];
        if owner == NONE {
            let id = out.claim(layout, row, Some(b.short.clone()), layout.refs.palette.of(&b.name));
            has_trunk |= id == 0 && rank(&b.name) == 0;
            if b.remote {
                remote_only.insert(id, &b.name);
            }
        } else if !b.remote && remote_only.get(&owner) == Some(&b.name.as_str()) {
            out.lines[owner as usize].name = Some(b.short.clone());
            remote_only.remove(&owner);
        }
    }
    for i in 0..n as u32 {
        if out.owner[i as usize] == NONE {
            out.claim(layout, i, None, layout.geom[i as usize].color);
        }
    }

    for i in 0..n as u32 {
        for &p in layout.parents(i).iter().skip(1).filter(|p| **p != NONE) {
            let line = &mut out.lines[out.owner[p as usize] as usize];
            if line.tip == p {
                line.end = line.end.min(i);
                line.merge = i;
            }
            out.links.push(Link { from: p, to: i });
        }
    }
    assign_tracks(&mut out.lines, has_trunk);
    out
}

impl Lines {
    fn claim(&mut self, layout: &Layout, tip: u32, name: Option<String>, color: u16) -> u32 {
        let id = self.lines.len() as u32;
        let mut row = tip;
        let fork = loop {
            self.owner[row as usize] = id;
            let parent = layout.parents(row).first().copied().unwrap_or(NONE);
            if parent == NONE || self.owner[parent as usize] != NONE {
                break parent;
            }
            self.newer[parent as usize] = row;
            row = parent;
        };
        self.lines.push(Line { name, color, tip, root: row, fork, end: tip, merge: NONE, track: 0 });
        id
    }
}

/// Packs lines from the oldest start on, so new commits never move the tracks of older branches.
fn assign_tracks(lines: &mut [Line], has_trunk: bool) {
    let mut order: Vec<usize> = (usize::from(has_trunk)..lines.len()).collect();
    order.sort_by_key(|&i| (Reverse(lines[i].start()), i));
    let mut busy_until: Vec<u32> = Vec::new();
    for i in order {
        let start = lines[i].start();
        let end = lines[i].end.min(start.saturating_sub(LABEL_COLUMNS));
        let track = match busy_until.iter().position(|e| *e > start) {
            Some(t) => {
                busy_until[t] = end;
                t
            }
            None => {
                busy_until.push(end);
                busy_until.len() - 1
            }
        };
        lines[i].track = track as u32 + u32::from(has_trunk);
    }
}

fn rank(name: &str) -> u8 {
    match name {
        "main" | "master" | "trunk" => 0,
        "develop" | "development" | "dev" | "next" | "staging" => 1,
        _ => 2,
    }
}

/// Branch named by a merge commit's summary, in the wording of git, GitHub, GitLab and Bitbucket.
pub(crate) fn merged_branch(summary: &str) -> Option<String> {
    let quoted = |s: &str| s.split_once('\'').map(|(name, _)| name.to_string());
    let name = if let Some(rest) = summary.strip_prefix("Merge branch '") {
        quoted(rest)
    } else if let Some(rest) = summary.strip_prefix("Merge remote-tracking branch '") {
        quoted(rest)
    } else if let Some(rest) = summary.strip_prefix("Merge pull request #") {
        rest.split_once(" from ").and_then(|(_, s)| s.split_whitespace().next()).and_then(|s| s.split_once('/')).map(|(_, b)| b.to_string())
    } else if let Some(rest) = summary.strip_prefix("Merged in ") {
        rest.split_whitespace().next().map(str::to_string)
    } else {
        None
    };
    name.filter(|n| !n.is_empty())
}

#[cfg(test)]
mod tests {
    use super::merged_branch;

    #[test]
    fn reads_branch_names_from_merge_summaries() {
        let of = |s| merged_branch(s);
        assert_eq!(of("Merge branch 'fix/a' into develop").as_deref(), Some("fix/a"));
        assert_eq!(of("Merge remote-tracking branch 'origin/main'").as_deref(), Some("origin/main"));
        assert_eq!(of("Merge pull request #12 from someone/feat/b").as_deref(), Some("feat/b"));
        assert_eq!(of("Merged in feat/c (pull request #3)").as_deref(), Some("feat/c"));
        assert_eq!(of("Merge branches 'a' and 'b'"), None);
        assert_eq!(of("Release 1.2"), None);
    }
}
