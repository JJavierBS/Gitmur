use std::collections::HashMap;

use gitmur_model::cli::Git;
use gitmur_model::model::{ChangeStatus, FileChange};
use gitmur_model::{Result};

use crate::util::read_git;

pub(crate) fn status_from_letter(c: char) -> ChangeStatus {
    match c {
        'A' => ChangeStatus::Added,
        'D' => ChangeStatus::Deleted,
        'R' => ChangeStatus::Renamed,
        'C' => ChangeStatus::Copied,
        'T' => ChangeStatus::TypeChange,
        'U' => ChangeStatus::Conflicted,
        _ => ChangeStatus::Modified,
    }
}

/// Runs `git <cmd> -r -M -z --raw --numstat <operands>` and merges both sections per file.
pub(crate) fn changes(git: &Git, cmd: &[&str], operands: &[&str]) -> Result<Vec<FileChange>> {
    let mut args: Vec<&str> = cmd.to_vec();
    args.extend(["-r", "-M", "-z", "--raw", "--numstat"]);
    args.extend_from_slice(operands);
    let out = read_git(git, &args)?;
    Ok(parse(&out))
}

fn parse(out: &str) -> Vec<FileChange> {
    let mut toks = out.split('\0').peekable();
    let mut files: Vec<FileChange> = Vec::new();
    let mut counts: HashMap<String, (u32, u32, bool)> = HashMap::new();
    while let Some(tok) = toks.next() {
        if let Some(meta) = tok.strip_prefix(':') {
            let letter = meta.split(' ').next_back().unwrap_or("M");
            let status = status_from_letter(letter.chars().next().unwrap_or('M'));
            let first = toks.next().unwrap_or("").to_string();
            let (old_path, path) = if matches!(status, ChangeStatus::Renamed | ChangeStatus::Copied) {
                (Some(first), toks.next().unwrap_or("").to_string())
            } else {
                (None, first)
            };
            files.push(FileChange { path, old_path, status, additions: 0, deletions: 0, binary: false });
        } else if let Some(((a, d), path)) = split_numstat(tok) {
            let path = match path {
                Some(p) => p.to_string(),
                None => {
                    toks.next();
                    toks.next().unwrap_or("").to_string()
                }
            };
            let binary = a == "-";
            counts.insert(path, (a.parse().unwrap_or(0), d.parse().unwrap_or(0), binary));
        }
    }
    for f in &mut files {
        if let Some((a, d, b)) = counts.get(&f.path) {
            (f.additions, f.deletions, f.binary) = (*a, *d, *b);
        }
    }
    files
}

type NumstatHead<'a> = ((&'a str, &'a str), Option<&'a str>);

fn split_numstat(tok: &str) -> Option<NumstatHead<'_>> {
    let mut it = tok.splitn(3, '\t');
    let a = it.next()?;
    let d = it.next()?;
    let p = it.next()?;
    Some(((a, d), (!p.is_empty()).then_some(p)))
}

/// `--numstat -z` only: path -> (additions, deletions, binary).
pub(crate) fn numstat(git: &Git, cmd: &[&str]) -> Result<HashMap<String, (u32, u32, bool)>> {
    let mut args: Vec<&str> = cmd.to_vec();
    args.extend(["--numstat", "-z"]);
    let out = read_git(git, &args)?;
    let mut map = HashMap::new();
    let mut toks = out.split('\0');
    while let Some(tok) = toks.next() {
        if let Some(((a, d), path)) = split_numstat(tok) {
            let path = match path {
                Some(p) => p.to_string(),
                None => {
                    toks.next();
                    toks.next().unwrap_or("").to_string()
                }
            };
            map.insert(path, (a.parse().unwrap_or(0), d.parse().unwrap_or(0), a == "-"));
        }
    }
    Ok(map)
}
