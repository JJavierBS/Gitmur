//! Resolving which forge repository a local repo talks to.

use gitmur_model::model::{Cached, ForgeKind, ForgeRepo, RemoteInfo};
use gitmur_model::{Error, Result};

pub fn kind_name(kind: ForgeKind) -> &'static str {
    match kind {
        ForgeKind::Github => "GitHub",
        ForgeKind::Bitbucket => "Bitbucket",
    }
}

/// `origin` wins; otherwise the first remote whose URL points at that forge.
pub fn pick(remotes: &[RemoteInfo], kind: ForgeKind) -> Option<ForgeRepo> {
    let matching = |r: &&RemoteInfo| r.forge.as_ref().is_some_and(|f| f.kind == kind);
    remotes
        .iter()
        .filter(matching)
        .find(|r| r.name == "origin")
        .or_else(|| remotes.iter().find(matching))
        .and_then(|r| r.forge.clone())
}

pub fn require(remotes: &[RemoteInfo], kind: ForgeKind) -> Result<ForgeRepo> {
    pick(remotes, kind)
        .ok_or_else(|| Error::NotFound(format!("this repository has no {} remote", kind_name(kind))))
}

/// One forge repo per kind present, GitHub first.
pub fn all(remotes: &[RemoteInfo]) -> Vec<ForgeRepo> {
    [ForgeKind::Github, ForgeKind::Bitbucket].into_iter().filter_map(|k| pick(remotes, k)).collect()
}

/// Combines per-forge list results. Fails only when every forge failed.
pub fn merge_cached<T>(parts: Vec<Result<Cached<Vec<T>>>>) -> Result<Cached<Vec<T>>> {
    let mut items = Vec::new();
    let mut fetched_at = i64::MAX;
    let mut stale = false;
    let mut notes: Vec<String> = Vec::new();
    let mut first_err: Option<Error> = None;
    let mut ok = 0;
    for part in parts {
        match part {
            Ok(c) => {
                ok += 1;
                items.extend(c.items);
                fetched_at = fetched_at.min(c.fetched_at);
                stale |= c.stale;
                notes.extend(c.error);
            }
            Err(e) => {
                notes.push(e.to_string());
                first_err.get_or_insert(e);
            }
        }
    }
    if ok == 0 {
        return match first_err {
            Some(e) => Err(e),
            None => Ok(Cached {
                items,
                fetched_at: now(),
                stale: false,
                error: Some("this repository has no GitHub or Bitbucket remote".into()),
            }),
        };
    }
    notes.dedup();
    Ok(Cached { items, fetched_at, stale, error: (!notes.is_empty()).then(|| notes.join("; ")) })
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn remote(name: &str, kind: Option<ForgeKind>, repo: &str) -> RemoteInfo {
        RemoteInfo {
            name: name.into(),
            url: String::new(),
            forge: kind.map(|kind| ForgeRepo { kind, owner: "o".into(), repo: repo.into() }),
        }
    }

    #[test]
    fn prefers_origin_then_first_match() {
        let rs = vec![
            remote("up", Some(ForgeKind::Github), "up"),
            remote("origin", Some(ForgeKind::Github), "mine"),
            remote("bb", Some(ForgeKind::Bitbucket), "bb"),
        ];
        assert_eq!(pick(&rs, ForgeKind::Github).unwrap().repo, "mine");
        assert_eq!(pick(&rs, ForgeKind::Bitbucket).unwrap().repo, "bb");
        assert_eq!(all(&rs).len(), 2);
        let rs = vec![remote("a", None, ""), remote("up", Some(ForgeKind::Github), "up")];
        assert_eq!(pick(&rs, ForgeKind::Github).unwrap().repo, "up");
        assert!(pick(&rs, ForgeKind::Bitbucket).is_none());
    }

    #[test]
    fn merges_and_degrades() {
        let a = Cached { items: vec![1], fetched_at: 10, stale: false, error: None };
        let b = Cached { items: vec![2], fetched_at: 5, stale: true, error: Some("offline".into()) };
        let m = merge_cached(vec![Ok(a.clone()), Ok(b)]).unwrap();
        assert_eq!(m.items, vec![1, 2]);
        assert_eq!(m.fetched_at, 5);
        assert!(m.stale);
        let m = merge_cached(vec![Ok(a), Err(Error::NoAccount("Bitbucket".into()))]).unwrap();
        assert!(m.error.is_some());
        assert!(merge_cached::<u8>(vec![Err(Error::NoAccount("x".into()))]).is_err());
    }
}
