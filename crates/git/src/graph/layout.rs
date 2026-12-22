use std::collections::HashMap;
use std::sync::OnceLock;

use gix::ObjectId;
use gitmur_model::model::{GraphScope, Seg};
use gitmur_model::{Error, Result};

use super::lines::{Lines, NONE};
use super::refset::{self, RefSet};
use crate::repo::Repo;
use crate::util::gix_err;

const FREE: u32 = u32::MAX;

#[derive(Clone, Copy)]
pub(crate) struct Geom {
    pub lane: u16,
    pub color: u16,
    upper_at: u32,
    lower_at: u32,
    end: u32,
}

pub(crate) struct Layout {
    pub oids: Vec<ObjectId>,
    pub index: HashMap<ObjectId, u32>,
    pub geom: Vec<Geom>,
    segs: Vec<Seg>,
    pub max_lanes: u16,
    pub refs: RefSet,
    parent_off: Vec<u32>,
    parent_rows: Vec<u32>,
    pub lines: OnceLock<Lines>,
    pub search: OnceLock<Vec<String>>,
}

impl Layout {
    pub fn upper(&self, row: usize) -> &[Seg] {
        let g = &self.geom[row];
        &self.segs[g.upper_at as usize..g.lower_at as usize]
    }

    pub fn lower(&self, row: usize) -> &[Seg] {
        let g = &self.geom[row];
        &self.segs[g.lower_at as usize..g.end as usize]
    }

    /// Rows of a commit's parents, in order; `NONE` for one outside the layout.
    pub fn parents(&self, row: u32) -> &[u32] {
        &self.parent_rows[self.parent_off[row as usize] as usize..self.parent_off[row as usize + 1] as usize]
    }

    fn empty(refs: RefSet) -> Layout {
        Layout {
            oids: vec![],
            index: HashMap::new(),
            geom: vec![],
            segs: vec![],
            max_lanes: 1,
            refs,
            parent_off: vec![0],
            parent_rows: vec![],
            lines: OnceLock::new(),
            search: OnceLock::new(),
        }
    }
}

struct Lane {
    target: u32,
    color: u16,
}

pub(crate) fn build(repo: &Repo, scope: GraphScope) -> Result<Layout> {
    let g = repo.local();
    let refs = refset::collect(&g)?;
    let mut tips = match scope {
        GraphScope::All => refs.tips.clone(),
        _ => Vec::new(),
    };
    tips.extend(refs.head);
    tips.sort();
    tips.dedup();
    if tips.is_empty() {
        return Ok(Layout::empty(refs));
    }

    let walk = g.rev_walk(tips).sorting(gix::revision::walk::Sorting::DateOrder).all().map_err(gix_err)?;
    let mut oids: Vec<ObjectId> = Vec::new();
    let mut parent_off: Vec<u32> = vec![0];
    let mut parent_ids: Vec<ObjectId> = Vec::new();
    for info in walk {
        let info = info.map_err(gix_err)?;
        oids.push(info.id);
        parent_ids.extend(info.parent_ids.iter().copied());
        parent_off.push(parent_ids.len() as u32);
    }

    if scope == GraphScope::Mine {
        return build_mine(repo, oids, refs);
    }

    let index: HashMap<ObjectId, u32> = oids.iter().enumerate().map(|(i, o)| (*o, i as u32)).collect();
    let (geom, segs, max_lanes) = lay_out(oids.len(), &parent_off, &parent_ids, &index, &oids, &refs);
    let mut parent_rows = Vec::with_capacity(parent_ids.len());
    for i in 0..oids.len() {
        for id in &parent_ids[parent_off[i] as usize..parent_off[i + 1] as usize] {
            // Skewed commit dates can list a parent above its child; such an edge has nowhere to go.
            parent_rows.push(index.get(id).copied().filter(|p| *p > i as u32).unwrap_or(NONE));
        }
    }
    Ok(Layout { oids, index, geom, segs, max_lanes, refs, parent_off, parent_rows, lines: OnceLock::new(), search: OnceLock::new() })
}

fn lay_out(
    n: usize,
    parent_off: &[u32],
    parent_ids: &[ObjectId],
    index: &HashMap<ObjectId, u32>,
    oids: &[ObjectId],
    refs: &RefSet,
) -> (Vec<Geom>, Vec<Seg>, u16) {
    let color_of = |i: u32| -> u16 {
        let oid = &oids[i as usize];
        refs.colors.get(oid).copied().unwrap_or_else(|| refs.palette.of_unnamed(oid.as_bytes()))
    };
    let mut lanes: Vec<Lane> = Vec::new();
    let mut geom = Vec::with_capacity(n);
    let mut segs: Vec<Seg> = Vec::with_capacity(n * 2);
    let mut max_lanes = 1usize;

    for i in 0..n as u32 {
        let upper_at = segs.len() as u32;
        let existing = lanes.iter().position(|l| l.target == i);
        for (j, l) in lanes.iter().enumerate() {
            if l.target != FREE {
                segs.push(Seg { from: j as u16, to: j as u16, color: l.color });
            }
        }
        let (lane, color) = match existing {
            Some(j) => (j, lanes[j].color),
            None => (alloc(&mut lanes), color_of(i)),
        };
        for l in lanes.iter_mut().filter(|l| l.target == i) {
            l.target = FREE;
        }

        let lower_at = segs.len() as u32;
        let mut claimed: Vec<u16> = Vec::new();
        let (a, b) = (parent_off[i as usize] as usize, parent_off[i as usize + 1] as usize);
        let mut first = true;
        for pid in &parent_ids[a..b] {
            let Some(&p) = index.get(pid) else { continue };
            let found = lanes.iter().position(|l| l.target == p);
            let (to, seg_color) = match found {
                Some(j) => {
                    // Trunk identity wins when a trunk commit reaches a lane first claimed by a side branch.
                    if first && color == 0 {
                        lanes[j].color = 0;
                    }
                    (j, if first { color } else { lanes[j].color })
                }
                None if first => {
                    lanes[lane] = Lane { target: p, color };
                    (lane, color)
                }
                None => {
                    let m = alloc(&mut lanes);
                    let c = color_of(p);
                    lanes[m] = Lane { target: p, color: c };
                    (m, c)
                }
            };
            first = false;
            segs.push(Seg { from: lane as u16, to: to as u16, color: seg_color });
            claimed.push(to as u16);
        }
        for (j, l) in lanes.iter().enumerate() {
            if l.target != FREE && !claimed.contains(&(j as u16)) {
                segs.push(Seg { from: j as u16, to: j as u16, color: l.color });
            }
        }
        max_lanes = max_lanes.max(lanes.len());
        while lanes.last().is_some_and(|l| l.target == FREE) {
            lanes.pop();
        }
        geom.push(Geom { lane: lane as u16, color, upper_at, lower_at, end: segs.len() as u32 });
    }
    (geom, segs, max_lanes.min(u16::MAX as usize) as u16)
}

/// Lowest free column, growing the lane list when none is free.
fn alloc(lanes: &mut Vec<Lane>) -> usize {
    match lanes.iter().position(|l| l.target == FREE) {
        Some(j) => j,
        None => {
            lanes.push(Lane { target: FREE, color: 0 });
            lanes.len() - 1
        }
    }
}

fn build_mine(repo: &Repo, oids: Vec<ObjectId>, mut refs: RefSet) -> Result<Layout> {
    let g = repo.local();
    let email = repo.git().run_raw(&["config", "user.email"])?.stdout.trim().to_lowercase();
    if email.is_empty() {
        return Err(Error::Invalid("user.email is not set; run `git config user.email you@example.com`".into()));
    }
    let mut keep = Vec::new();
    for oid in oids {
        let c = g.find_commit(oid).map_err(gix_err)?;
        let author = c.author().map_err(gix_err)?;
        if author.email.to_string().to_lowercase() == email {
            keep.push(oid);
        }
    }
    let n = keep.len();
    let mut segs = Vec::with_capacity(n * 2);
    let mut geom = Vec::with_capacity(n);
    for i in 0..n {
        let upper_at = segs.len() as u32;
        if i > 0 {
            segs.push(Seg { from: 0, to: 0, color: 0 });
        }
        let lower_at = segs.len() as u32;
        if i + 1 < n {
            segs.push(Seg { from: 0, to: 0, color: 0 });
        }
        geom.push(Geom { lane: 0, color: 0, upper_at, lower_at, end: segs.len() as u32 });
    }
    let index = keep.iter().enumerate().map(|(i, o)| (*o, i as u32)).collect();
    // One chain of commits from many branches: naming it after any of them would be wrong.
    refs.branches.clear();
    let parent_off = (0..=n as u32).collect();
    let parent_rows = (1..=n as u32).map(|p| if p == n as u32 { NONE } else { p }).collect();
    Ok(Layout { oids: keep, index, geom, segs, max_lanes: 1, refs, parent_off, parent_rows, lines: OnceLock::new(), search: OnceLock::new() })
}
