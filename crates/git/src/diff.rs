use similar::{ChangeTag, TextDiff};
use gitmur_model::cli::Output;
use gitmur_model::patch::parse_unified;
use gitmur_model::model::{ChangeStatus, DiffSource, FileDiff, LineKind};
use gitmur_model::{Result};

use crate::repo::Repo;

const MAX_BYTES: usize = 5 * 1024 * 1024;
const MAX_LINES: usize = 20_000;
const MAX_EMPHASIS_LINE: usize = 2_000;
const MIN_SIMILARITY: f32 = 0.3;

pub fn working_diff(repo: &Repo, path: &str, source: DiffSource, context: u32) -> Result<FileDiff> {
    let git = repo.git();
    let u = format!("-U{context}");
    let base = ["--no-optional-locks", "--literal-pathspecs", "diff", "--no-color", "--no-ext-diff"];
    let run = |extra: &[&str]| -> Result<Output> {
        let mut args: Vec<&str> = base.to_vec();
        args.extend_from_slice(extra);
        args.push(&u);
        args.extend(["--", path]);
        git.run_raw(&args)
    };
    let out = match source {
        DiffSource::Staged => run(&["--cached"])?,
        DiffSource::Unstaged => run(&[])?,
    };
    if out.stdout.starts_with("diff --cc") || out.stdout.starts_with("diff --combined") {
        return Ok(empty(path, ChangeStatus::Conflicted));
    }
    if out.ok() && !out.stdout.trim().is_empty() {
        return Ok(finish(&out.stdout, path, None));
    }

    if source == DiffSource::Unstaged {
        let others = git.run(&["--no-optional-locks", "--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "--", path])?;
        if !others.trim().is_empty() {
            // `--no-index` exits 1 when the files differ, which is the expected case here.
            let out = git.run_raw(&["--literal-pathspecs", "diff", "--no-index", "--no-color", "--no-ext-diff", &u, "--", "/dev/null", path])?;
            return Ok(finish(&out.stdout, path, Some(ChangeStatus::Untracked)));
        }
    }
    let unmerged = git.run(&["--no-optional-locks", "--literal-pathspecs", "ls-files", "-u", "--", path])?;
    let status = if unmerged.trim().is_empty() { ChangeStatus::Modified } else { ChangeStatus::Conflicted };
    Ok(empty(path, status))
}

pub(crate) fn empty(path: &str, status: ChangeStatus) -> FileDiff {
    FileDiff { path: path.to_string(), old_path: None, status, binary: false, too_large: false, hunks: Vec::new() }
}

/// Parses git output for one file, enforcing the size budget and adding word emphasis.
pub(crate) fn finish(text: &str, path: &str, force_status: Option<ChangeStatus>) -> FileDiff {
    let too_large = text.len() > MAX_BYTES || text.bytes().filter(|b| *b == b'\n').count() > MAX_LINES;
    let slice = if too_large {
        match text.find("\n@@ ") {
            Some(i) => &text[..i + 1],
            None => text,
        }
    } else {
        text
    };
    let mut diff = parse_unified(slice).into_iter().next().unwrap_or_else(|| empty(path, ChangeStatus::Modified));
    if let Some(s) = force_status {
        diff.status = s;
    }
    if too_large {
        diff.too_large = true;
        diff.hunks.clear();
    } else {
        add_emphasis(&mut diff);
    }
    diff
}

/// Pairs adjacent deleted/added runs line by line and marks the changed words.
pub fn add_emphasis(diff: &mut FileDiff) {
    for hunk in &mut diff.hunks {
        let lines = &mut hunk.lines;
        let mut i = 0;
        while i < lines.len() {
            if lines[i].kind != LineKind::Del {
                i += 1;
                continue;
            }
            let del_start = i;
            while i < lines.len() && lines[i].kind == LineKind::Del {
                i += 1;
            }
            let add_start = i;
            while i < lines.len() && lines[i].kind == LineKind::Add {
                i += 1;
            }
            for k in 0..(add_start - del_start).min(i - add_start) {
                let (d, a) = (del_start + k, add_start + k);
                if let Some((old, new)) = word_ranges(&lines[d].text, &lines[a].text) {
                    lines[d].emphasis = old;
                    lines[a].emphasis = new;
                }
            }
        }
    }
}

type Ranges = Vec<(u32, u32)>;

fn word_ranges(old: &str, new: &str) -> Option<(Ranges, Ranges)> {
    if old.len() > MAX_EMPHASIS_LINE || new.len() > MAX_EMPHASIS_LINE {
        return None;
    }
    let diff = TextDiff::configure().diff_unicode_words(old, new);
    let mut equal = 0usize;
    let (mut o, mut n) = (0usize, 0usize);
    let (mut old_r, mut new_r): (Ranges, Ranges) = (Vec::new(), Vec::new());
    for change in diff.iter_all_changes() {
        let len = change.value().len();
        match change.tag() {
            ChangeTag::Equal => {
                if !change.value().trim().is_empty() {
                    equal += len;
                }
                o += len;
                n += len;
            }
            ChangeTag::Delete => {
                push(&mut old_r, o, o + len);
                o += len;
            }
            ChangeTag::Insert => {
                push(&mut new_r, n, n + len);
                n += len;
            }
        }
    }
    let total: usize = old.split_whitespace().chain(new.split_whitespace()).map(str::len).sum();
    if total == 0 || (2 * equal) as f32 / (total as f32) < MIN_SIMILARITY {
        return None;
    }
    Some((old_r, new_r))
}

fn push(r: &mut Ranges, start: usize, end: usize) {
    if let Some(last) = r.last_mut()
        && last.1 as usize == start
    {
        last.1 = end as u32;
        return;
    }
    r.push((start as u32, end as u32));
}

#[cfg(test)]
mod tests {
    use super::*;
    use gitmur_model::model::{DiffLine, Hunk};

    fn line(kind: LineKind, text: &str) -> DiffLine {
        DiffLine { kind, old_no: None, new_no: None, text: text.into(), emphasis: vec![] }
    }

    #[test]
    fn marks_changed_words() {
        let mut d = empty("f", ChangeStatus::Modified);
        d.hunks.push(Hunk {
            header: String::new(),
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines: vec![line(LineKind::Del, "let value = foo(1);"), line(LineKind::Add, "let value = bar(1);")],
        });
        add_emphasis(&mut d);
        let l = &d.hunks[0].lines;
        assert!(!l[0].emphasis.is_empty());
        let (s, e) = l[1].emphasis[0];
        assert_eq!(&l[1].text[s as usize..e as usize], "bar");
    }

    #[test]
    fn unrelated_lines_get_none() {
        assert!(word_ranges("aaaa bbbb cccc", "xxxx yyyy zzzz").is_none());
    }
}
