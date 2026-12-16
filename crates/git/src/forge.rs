use gitmur_model::model::{ForgeKind, ForgeRepo};

/// Recognizes github.com and bitbucket.org remotes in https, scp-like ssh and ssh:// forms.
pub fn parse_forge_remote(url: &str) -> Option<ForgeRepo> {
    let url = url.trim();
    let (host, path) = if let Some((_, rest)) = url.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
        (host_port.split(':').next()?, path)
    } else {
        let (authority, path) = url.split_once(':')?;
        (authority.rsplit_once('@').map_or(authority, |(_, h)| h), path)
    };
    let kind = match host.to_ascii_lowercase().as_str() {
        "github.com" | "www.github.com" => ForgeKind::Github,
        "bitbucket.org" | "www.bitbucket.org" => ForgeKind::Bitbucket,
        _ => return None,
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let owner = parts.next().filter(|s| !s.is_empty())?;
    let repo = parts.next().filter(|s| !s.is_empty())?;
    if parts.next().is_some() {
        return None;
    }
    Some(ForgeRepo { kind, owner: owner.to_string(), repo: repo.to_string() })
}

const SLOTS: u16 = 11;

fn is_trunk(name: &str) -> bool {
    matches!(name, "main" | "master" | "trunk")
}

/// Line colors for one repository. Local branches get distinct colors while there are free slots,
/// starting from the one their name hashes to; every other line avoids the colors locals hold.
/// Once slots run out colors repeat, but never the one of the checked-out branch.
#[derive(Debug, Default)]
pub struct BranchColors {
    locals: std::collections::BTreeMap<String, u16>,
    free: Vec<u16>,
    head: Option<(String, u16)>,
}

impl BranchColors {
    pub fn new<'a>(local_names: impl IntoIterator<Item = &'a str>, head: Option<&str>) -> Self {
        let mut names: Vec<&str> = local_names.into_iter().filter(|n| !is_trunk(n)).collect();
        names.sort_unstable();
        names.dedup();
        let mut taken = [false; SLOTS as usize + 1];
        let mut locals = std::collections::BTreeMap::new();
        for name in names {
            let wanted = branch_color(name);
            let slot = (0..SLOTS).map(|i| 1 + (wanted - 1 + i) % SLOTS).find(|s| !taken[*s as usize]).unwrap_or(wanted);
            taken[slot as usize] = true;
            locals.insert(name.to_string(), slot);
        }
        let free = (1..=SLOTS).filter(|s| !taken[*s as usize]).collect();
        let head = head.and_then(|h| locals.get_key_value(h)).map(|(name, slot)| (name.clone(), *slot));
        Self { locals, free, head }
    }

    /// Color of a branch name without its remote prefix.
    pub fn of(&self, name: &str) -> u16 {
        if is_trunk(name) {
            return 0;
        }
        match self.locals.get(name) {
            Some(slot) if self.head.as_ref().is_some_and(|(h, _)| h == name) => *slot,
            Some(slot) => self.off_head(*slot),
            None => self.of_unnamed(name.as_bytes()),
        }
    }

    /// Stable color for a line known only by some bytes, such as the id of its newest commit.
    pub fn of_unnamed(&self, bytes: &[u8]) -> u16 {
        let hash = fnv(bytes);
        match self.free.len() as u64 {
            0 => self.off_head(1 + (hash % u64::from(SLOTS)) as u16),
            n => self.free[(hash % n) as usize],
        }
    }

    fn off_head(&self, slot: u16) -> u16 {
        match self.head {
            Some((_, h)) if h == slot => 1 + slot % SLOTS,
            _ => slot,
        }
    }
}

/// 0 for the trunk branches; a stable hash into 1..=11 for everything else.
pub fn branch_color(name: &str) -> u16 {
    if is_trunk(name) {
        return 0;
    }
    1 + (fnv(name.as_bytes()) % u64::from(SLOTS)) as u16
}

pub(crate) fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gh(owner: &str, repo: &str) -> Option<ForgeRepo> {
        Some(ForgeRepo { kind: ForgeKind::Github, owner: owner.into(), repo: repo.into() })
    }

    #[test]
    fn parses_all_forms() {
        assert_eq!(parse_forge_remote("https://github.com/acme/widget.git"), gh("acme", "widget"));
        assert_eq!(parse_forge_remote("https://user@github.com/acme/widget"), gh("acme", "widget"));
        assert_eq!(parse_forge_remote("git@github.com:acme/widget.git"), gh("acme", "widget"));
        assert_eq!(parse_forge_remote("ssh://git@github.com/acme/widget.git"), gh("acme", "widget"));
        assert_eq!(parse_forge_remote("ssh://git@github.com:22/acme/widget.git"), gh("acme", "widget"));
        let bb = parse_forge_remote("git@bitbucket.org:team/app.git").unwrap();
        assert_eq!(bb.kind, ForgeKind::Bitbucket);
        assert_eq!(parse_forge_remote("https://bitbucket.org/team/app/").unwrap().repo, "app");
    }

    #[test]
    fn rejects_others() {
        assert_eq!(parse_forge_remote("https://gitlab.com/a/b.git"), None);
        assert_eq!(parse_forge_remote("/local/path/repo"), None);
        assert_eq!(parse_forge_remote("https://github.com/onlyowner"), None);
    }

    #[test]
    fn colors() {
        assert_eq!(branch_color("main"), 0);
        assert_eq!(branch_color("trunk"), 0);
        let c = branch_color("feature/x");
        assert!((1..=11).contains(&c));
        assert_eq!(c, branch_color("feature/x"));
    }

    #[test]
    fn local_branches_never_share_a_color_while_slots_last() {
        let names: Vec<String> = (0..11).map(|i| format!("feature/{i}")).collect();
        let colors = BranchColors::new(names.iter().map(String::as_str).chain(["main"]), None);
        let mut seen: Vec<u16> = names.iter().map(|n| colors.of(n)).collect();
        seen.sort_unstable();
        assert_eq!(seen, (1..=11).collect::<Vec<u16>>());
        assert_eq!(colors.of("main"), 0);
    }

    #[test]
    fn other_lines_avoid_local_colors() {
        let colors = BranchColors::new(["dev", "feature/x"], None);
        let held = [colors.of("dev"), colors.of("feature/x")];
        for i in 0..200 {
            assert!(!held.contains(&colors.of(&format!("old/{i}"))));
            assert!(!held.contains(&colors.of_unnamed(&[i as u8, 7])));
        }
    }

    #[test]
    fn head_color_stays_unique_after_slots_run_out() {
        let names: Vec<String> = (0..30).map(|i| format!("feature/{i}")).collect();
        for head in &names {
            let colors = BranchColors::new(names.iter().map(String::as_str), Some(head));
            let own = colors.of(head);
            assert!(names.iter().filter(|n| *n != head).all(|n| colors.of(n) != own));
            assert!((0..200u8).all(|i| colors.of_unnamed(&[i]) != own));
        }
    }

    #[test]
    fn matches_the_frontend_port() {
        let colors = BranchColors::new(["feature/graph-virtualization", "fix/keychain-tokens", "release/0.4"], None);
        assert_eq!(colors.of("feature/graph-virtualization"), 11);
        assert_eq!(colors.of("fix/keychain-tokens"), 4);
        assert_eq!(colors.of("release/0.4"), 8);
        assert_eq!(colors.of("feat/diff-themes"), 9);
    }
}
