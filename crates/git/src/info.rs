
use gitmur_model::model::{HeadInfo, RemoteInfo, RepoInfo};
use gitmur_model::{Result};

use crate::forge::parse_forge_remote;
use crate::graph::refset;
use crate::refs::read_refs;
use crate::repo::Repo;
use crate::util::gix_err;

impl Repo {
    pub fn info(&self) -> Result<RepoInfo> {
        let g = self.local();
        let head = g.head().map_err(gix_err)?;
        let branch = head.referent_name().map(|n| n.shorten().to_string());
        let unborn = head.is_unborn();
        let detached = head.is_detached();
        let oid = g.head_id().ok().map(|i| i.to_string());

        let (mut upstream, mut ahead, mut behind) = (None, 0, 0);
        if let Some(name) = &branch {
            let full = format!("refs/heads/{name}");
            if let Some(r) = read_refs(self, &[&full])?.into_iter().next() {
                upstream = r.upstream;
                ahead = r.ahead.unwrap_or(0);
                behind = r.behind.unwrap_or(0);
            }
        }

        let remotes = self.remotes()?;

        let name = self.workdir().file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok(RepoInfo {
            path: self.workdir().to_string_lossy().into_owned(),
            name,
            head: HeadInfo { branch, detached, oid, unborn },
            state: self.state()?,
            upstream,
            ahead,
            behind,
            remotes,
            commit_count: self.commit_count(&g)?,
        })
    }

    /// Read through git, not gix: the gix config snapshot is fixed when the repo is opened.
    fn remotes(&self) -> Result<Vec<RemoteInfo>> {
        let out = self.git().run_raw(&["config", "--null", "--get-regexp", r"^remote\..*\.url$"])?;
        let mut remotes: Vec<RemoteInfo> = out
            .stdout
            .split('\0')
            .filter_map(|entry| {
                let (key, url) = entry.split_once('\n')?;
                let name = key.strip_prefix("remote.")?.strip_suffix(".url")?.to_string();
                Some(RemoteInfo { forge: parse_forge_remote(url), name, url: url.to_string() })
            })
            .collect();
        remotes.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(remotes)
    }

    fn commit_count(&self, g: &gix::Repository) -> Result<u32> {
        let fp = refset::fingerprint(g)?;
        if let Some((cached, n)) = *self.count_cache().lock().unwrap_or_else(|e| e.into_inner())
            && cached == fp
        {
            return Ok(n);
        }
        let set = refset::collect(g)?;
        let mut tips = set.tips.clone();
        tips.extend(set.head);
        let n = if tips.is_empty() {
            0
        } else {
            let walk = g.rev_walk(tips).all().map_err(gix_err)?;
            let mut n = 0u32;
            for c in walk {
                c.map_err(gix_err)?;
                n += 1;
            }
            n
        };
        *self.count_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((fp, n));
        Ok(n)
    }
}

