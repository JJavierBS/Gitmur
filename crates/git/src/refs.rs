use gitmur_model::model::{RefInfo, RefKind};
use gitmur_model::{Result};

use crate::forge::BranchColors;
use crate::repo::Repo;
use crate::util::read_git;

const FORMAT: &str = "%(refname)%00%(objectname)%00%(*objectname)%00%(committerdate:unix)%00%(*committerdate:unix)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)";

impl Repo {
    pub fn refs(&self) -> Result<Vec<RefInfo>> {
        let mut refs = read_refs(self, &["refs/heads", "refs/remotes", "refs/tags", "refs/stash"])?;
        let head = refs.iter().find(|r| r.is_head).map(|r| r.short.as_str());
        let colors = BranchColors::new(refs.iter().filter(|r| r.kind == RefKind::Local).map(|r| r.short.as_str()), head);
        for r in &mut refs {
            r.color = match r.kind {
                RefKind::Local => colors.of(&r.short),
                RefKind::Remote => colors.of(r.short.split_once('/').map_or(&r.short, |(_, b)| b)),
                _ => 0,
            };
        }
        Ok(refs)
    }
}

/// Refs matching `patterns`, without colors: those depend on the full set of local branches.
pub(crate) fn read_refs(repo: &Repo, patterns: &[&str]) -> Result<Vec<RefInfo>> {
    let format = format!("--format={FORMAT}");
    let mut args = vec!["for-each-ref", format.as_str()];
    args.extend_from_slice(patterns);
    let out = read_git(&repo.git(), &args)?;
    Ok(out.lines().filter_map(parse_line).collect())
}

fn parse_line(line: &str) -> Option<RefInfo> {
    let f: Vec<&str> = line.split('\0').collect();
    if f.len() < 8 {
        return None;
    }
    let name = f[0];
    let (kind, short) = if let Some(s) = name.strip_prefix("refs/heads/") {
        (RefKind::Local, s)
    } else if let Some(s) = name.strip_prefix("refs/remotes/") {
        if s.ends_with("/HEAD") {
            return None;
        }
        (RefKind::Remote, s)
    } else if let Some(s) = name.strip_prefix("refs/tags/") {
        (RefKind::Tag, s)
    } else if name == "refs/stash" {
        (RefKind::Stash, "stash")
    } else {
        return None;
    };
    let peeled = f[2];
    let target = if peeled.is_empty() { f[1] } else { peeled };
    let time = [f[4], f[3]].iter().find(|s| !s.is_empty()).and_then(|s| s.parse().ok());
    let upstream = (!f[5].is_empty()).then(|| f[5].to_string());
    let (mut ahead, mut behind) = (None, None);
    if kind == RefKind::Local && upstream.is_some() && f[6] != "gone" {
        let (mut a, mut b) = (0, 0);
        for part in f[6].split(',') {
            let part = part.trim();
            if let Some(n) = part.strip_prefix("ahead ") {
                a = n.parse().unwrap_or(0);
            } else if let Some(n) = part.strip_prefix("behind ") {
                b = n.parse().unwrap_or(0);
            }
        }
        (ahead, behind) = (Some(a), Some(b));
    }
    Some(RefInfo {
        name: name.to_string(),
        short: short.to_string(),
        kind,
        target: target.to_string(),
        upstream,
        ahead,
        behind,
        is_head: f[7] == "*",
        color: 0,
        last_commit_time: time,
    })
}
