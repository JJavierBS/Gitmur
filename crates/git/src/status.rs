use std::collections::HashMap;

use gitmur_model::model::{ChangeStatus, FileChange, WorkingStatus};
use gitmur_model::{Result};

use crate::changes::{numstat, status_from_letter};
use crate::repo::Repo;
use crate::util::read_git;

const UNTRACKED_COUNT_LIMIT: u64 = 1024 * 1024;

pub fn working_status(repo: &Repo) -> Result<WorkingStatus> {
    let git = repo.git();
    let out = read_git(&git, &["status", "--porcelain=v2", "-z", "-uall"])?;
    let mut st = WorkingStatus::default();
    let mut toks = out.split('\0');
    while let Some(tok) = toks.next() {
        let mut kind = tok.chars();
        match kind.next() {
            Some('1') => {
                let f: Vec<&str> = tok.splitn(9, ' ').collect();
                if f.len() == 9 {
                    place(&mut st, f[1], f[8], None);
                }
            }
            Some('2') => {
                let f: Vec<&str> = tok.splitn(10, ' ').collect();
                let orig = toks.next().unwrap_or("");
                if f.len() == 10 {
                    place(&mut st, f[1], f[9], Some(orig));
                }
            }
            Some('u') => {
                let f: Vec<&str> = tok.splitn(11, ' ').collect();
                if f.len() == 11 {
                    st.conflicted.push(change(f[10], None, ChangeStatus::Conflicted));
                }
            }
            Some('?') => {
                let path = &tok[2..];
                let mut c = change(path, None, ChangeStatus::Untracked);
                count_untracked(repo, &mut c);
                st.unstaged.push(c);
            }
            _ => {}
        }
    }
    if !st.staged.is_empty() {
        let counts = numstat(&git, &["--no-optional-locks", "diff", "--cached", "-M"])?;
        apply(&mut st.staged, &counts);
    }
    if st.unstaged.iter().any(|f| f.status != ChangeStatus::Untracked) {
        let counts = numstat(&git, &["--no-optional-locks", "diff"])?;
        apply(&mut st.unstaged, &counts);
    }
    for list in [&mut st.staged, &mut st.unstaged, &mut st.conflicted] {
        list.sort_by(|a, b| a.path.cmp(&b.path));
    }
    Ok(st)
}

fn change(path: &str, old: Option<&str>, status: ChangeStatus) -> FileChange {
    FileChange { path: path.to_string(), old_path: old.map(str::to_string), status, additions: 0, deletions: 0, binary: false }
}

fn place(st: &mut WorkingStatus, xy: &str, path: &str, orig: Option<&str>) {
    let mut c = xy.chars();
    let (x, y) = (c.next().unwrap_or('.'), c.next().unwrap_or('.'));
    if x != '.' {
        st.staged.push(change(path, orig, status_from_letter(x)));
    }
    if y != '.' {
        st.unstaged.push(change(path, None, status_from_letter(y)));
    }
}

fn apply(files: &mut [FileChange], counts: &HashMap<String, (u32, u32, bool)>) {
    for f in files {
        if let Some((a, d, b)) = counts.get(&f.path) {
            (f.additions, f.deletions, f.binary) = (*a, *d, *b);
        }
    }
}

fn count_untracked(repo: &Repo, c: &mut FileChange) {
    let path = repo.workdir().join(&c.path);
    let Ok(meta) = std::fs::metadata(&path) else { return };
    if !meta.is_file() || meta.len() > UNTRACKED_COUNT_LIMIT {
        return;
    }
    let Ok(bytes) = std::fs::read(&path) else { return };
    if bytes[..bytes.len().min(8000)].contains(&0) {
        c.binary = true;
        return;
    }
    let newlines = bytes.iter().filter(|b| **b == b'\n').count() as u32;
    c.additions = newlines + u32::from(!bytes.is_empty() && bytes.last() != Some(&b'\n'));
}
