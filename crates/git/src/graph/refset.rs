use std::collections::HashMap;
use std::hash::{Hash, Hasher};

use gix::ObjectId;
use gitmur_model::Result;

use crate::forge::BranchColors;
use crate::util::gix_err;

pub(crate) struct BranchTip {
    pub id: ObjectId,
    /// Without the remote prefix.
    pub name: String,
    pub short: String,
    pub remote: bool,
}

pub(crate) struct RefSet {
    pub branches: Vec<BranchTip>,
    /// Commit tips of branches, remotes and tags (HEAD excluded).
    pub tips: Vec<ObjectId>,
    pub head: Option<ObjectId>,
    /// Short ref names per commit, `HEAD` first, then locals, remotes, tags.
    pub labels: HashMap<ObjectId, Vec<String>>,
    /// Branch color for commits that are tips of named branches.
    pub colors: HashMap<ObjectId, u16>,
    pub palette: BranchColors,
}

/// Cheap hash over every ref and HEAD; changes whenever a ref moves.
pub(crate) fn fingerprint(g: &gix::Repository) -> Result<u64> {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let platform = g.references().map_err(gix_err)?;
    for r in platform.all().map_err(gix_err)? {
        let r = r.map_err(gix_err)?;
        r.name().as_bstr().hash(&mut h);
        hash_target(r.target(), &mut h);
    }
    if let Ok(head) = g.find_reference("HEAD") {
        hash_target(head.target(), &mut h);
    }
    Ok(h.finish())
}

fn hash_target(t: gix::refs::TargetRef<'_>, h: &mut impl Hasher) {
    match t {
        gix::refs::TargetRef::Object(id) => id.as_bytes().hash(h),
        gix::refs::TargetRef::Symbolic(n) => n.as_bstr().hash(h),
    }
}

pub(crate) fn collect(g: &gix::Repository) -> Result<RefSet> {
    let head = g.head_id().ok().map(|i| i.detach());
    let mut ranked: HashMap<ObjectId, Vec<(u8, String)>> = HashMap::new();
    let mut named: HashMap<ObjectId, Vec<(u8, String)>> = HashMap::new();
    let mut locals: Vec<String> = Vec::new();
    let mut branches: Vec<BranchTip> = Vec::new();
    let platform = g.references().map_err(gix_err)?;
    for r in platform.all().map_err(gix_err)? {
        let mut r = r.map_err(gix_err)?;
        let full = r.name().as_bstr().to_string();
        let (rank, short, branch) = if let Some(s) = full.strip_prefix("refs/heads/") {
            (1u8, s.to_string(), Some(s.to_string()))
        } else if let Some(s) = full.strip_prefix("refs/remotes/") {
            if s.ends_with("/HEAD") {
                continue;
            }
            (2, s.to_string(), Some(s.split_once('/').map_or(s, |(_, b)| b).to_string()))
        } else if let Some(s) = full.strip_prefix("refs/tags/") {
            (3, s.to_string(), None)
        } else {
            continue;
        };
        let Ok(id) = r.peel_to_id() else { continue };
        let id = id.detach();
        if !g.find_header(id).map(|h| h.kind().is_commit()).unwrap_or(false) {
            continue;
        }
        if let Some(b) = branch {
            if rank == 1 {
                locals.push(b.clone());
            }
            branches.push(BranchTip { id, name: b.clone(), short: short.clone(), remote: rank == 2 });
            named.entry(id).or_default().push((rank, b));
        }
        ranked.entry(id).or_default().push((rank, short));
    }
    if let Some(h) = head {
        ranked.entry(h).or_default().push((0, "HEAD".into()));
    }
    let tips: Vec<ObjectId> = ranked.iter().filter(|(_, v)| v.iter().any(|(r, _)| *r != 0)).map(|(k, _)| *k).collect();
    let labels = ranked
        .into_iter()
        .map(|(id, mut v)| {
            v.sort();
            (id, v.into_iter().map(|(_, n)| n).collect())
        })
        .collect();
    let head_branch = g.head_name().ok().flatten().map(|n| n.shorten().to_string());
    let palette = BranchColors::new(locals.iter().map(String::as_str), head_branch.as_deref());
    let colors = named
        .into_iter()
        .filter_map(|(id, v)| v.into_iter().map(|(rank, name)| (rank, palette.of(&name) != 0, name)).min().map(|(_, _, name)| (id, palette.of(&name))))
        .collect();
    Ok(RefSet { branches, tips, head, labels, colors, palette })
}
