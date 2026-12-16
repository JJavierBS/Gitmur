//! Conflict files: parsing markers (merge, diff3 and zdiff3 styles), picking a
//! side per hunk, and marking a file resolved. Works on bytes so line endings
//! and non-UTF-8 content are preserved; each write is journaled.

use gitmur_model::cli::Git;
use gitmur_model::model::{ConflictFile, ConflictHunk, ConflictPick};
use gitmur_model::{Error, Result};

use crate::ExecResult;
use crate::exec;
use crate::journal::{self, FileRestore, Outcome, Spec};
use crate::repo;

const MARKER_LEN: usize = 7;

fn strip_eol(line: &[u8]) -> &[u8] {
    let l = line.strip_suffix(b"\n").unwrap_or(line);
    l.strip_suffix(b"\r").unwrap_or(l)
}

/// Returns the label when `line` is `marker` (7 chars) followed by a space or end of line.
fn marker(line: &[u8], ch: u8) -> Option<&[u8]> {
    let l = strip_eol(line);
    if l.len() < MARKER_LEN || !l[..MARKER_LEN].iter().all(|&b| b == ch) {
        return None;
    }
    match l.get(MARKER_LEN) {
        None => Some(&[]),
        Some(b' ') => Some(&l[MARKER_LEN + 1..]),
        _ => None,
    }
}

struct Span<'a> {
    start: usize,
    end: usize,
    ours: Vec<&'a [u8]>,
    base: Option<Vec<&'a [u8]>>,
    theirs: Vec<&'a [u8]>,
    ours_label: String,
    theirs_label: String,
}

fn parse_spans<'a>(lines: &[&'a [u8]]) -> Vec<Span<'a>> {
    #[derive(PartialEq)]
    enum In {
        Out,
        Ours,
        Base,
        Theirs,
    }
    let mut spans = Vec::new();
    let mut state = In::Out;
    let mut cur: Option<Span<'a>> = None;
    for (i, &line) in lines.iter().enumerate() {
        match state {
            In::Out => {
                if let Some(label) = marker(line, b'<') {
                    cur = Some(Span {
                        start: i,
                        end: i,
                        ours: Vec::new(),
                        base: None,
                        theirs: Vec::new(),
                        ours_label: String::from_utf8_lossy(label).into_owned(),
                        theirs_label: String::new(),
                    });
                    state = In::Ours;
                }
            }
            In::Ours | In::Base => {
                let Some(c) = cur.as_mut() else { continue };
                if marker(line, b'|').is_some() && state == In::Ours {
                    c.base = Some(Vec::new());
                    state = In::Base;
                } else if strip_eol(line) == b"=======" {
                    state = In::Theirs;
                } else if state == In::Ours {
                    c.ours.push(line);
                } else if let Some(b) = c.base.as_mut() {
                    b.push(line);
                }
            }
            In::Theirs => {
                let Some(c) = cur.as_mut() else { continue };
                if let Some(label) = marker(line, b'>') {
                    c.end = i;
                    c.theirs_label = String::from_utf8_lossy(label).into_owned();
                    spans.extend(cur.take());
                    state = In::Out;
                } else {
                    c.theirs.push(line);
                }
            }
        }
    }
    spans
}

fn text(lines: &[&[u8]]) -> Vec<String> {
    lines
        .iter()
        .map(|l| String::from_utf8_lossy(strip_eol(l)).into_owned())
        .collect()
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8000)].contains(&0)
}

fn read(git: &Git, path: &str) -> Result<Option<Vec<u8>>> {
    repo::check_path(path)?;
    match std::fs::read(git.workdir().join(path)) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn index_says_binary(git: &Git, path: &str) -> Result<bool> {
    let out = exec::run(git, &["diff", "--numstat", "--", path])?;
    Ok(out.lines().any(|l| l.starts_with("-\t-\t")))
}

/// Parses the working-tree file of a conflicted path.
pub fn file(git: &Git, path: &str) -> Result<ConflictFile> {
    let bytes = read(git, path)?.unwrap_or_default();
    let binary = is_binary(&bytes) || index_says_binary(git, path)?;
    if binary {
        return Ok(ConflictFile {
            path: path.to_string(),
            ours_label: "ours".into(),
            theirs_label: "theirs".into(),
            merged: String::new(),
            hunks: Vec::new(),
            binary: true,
        });
    }
    let lines: Vec<&[u8]> = bytes.split_inclusive(|&b| b == b'\n').collect();
    let spans = parse_spans(&lines);
    let ours_label = spans
        .first()
        .map(|s| s.ours_label.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "ours".into());
    let theirs_label = spans
        .first()
        .map(|s| s.theirs_label.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "theirs".into());
    let hunks = spans
        .iter()
        .enumerate()
        .map(|(i, s)| ConflictHunk {
            index: i as u32,
            start_line: s.start as u32,
            ours: text(&s.ours),
            base: s.base.as_ref().map(|b| text(b)),
            theirs: text(&s.theirs),
        })
        .collect();
    Ok(ConflictFile {
        path: path.to_string(),
        ours_label,
        theirs_label,
        merged: String::from_utf8_lossy(&bytes).into_owned(),
        hunks,
        binary: false,
    })
}

fn store_blob(git: &Git, bytes: &[u8]) -> Result<String> {
    Ok(
        exec::run_input(git, &["hash-object", "-w", "--stdin"], &[], bytes)?
            .trim()
            .to_string(),
    )
}

fn pick_word(pick: ConflictPick) -> &'static str {
    match pick {
        ConflictPick::Ours => "OURS",
        ConflictPick::Theirs => "THEIRS",
        ConflictPick::BothOursFirst => "BOTH (OURS FIRST)",
        ConflictPick::BothTheirsFirst => "BOTH (THEIRS FIRST)",
    }
}

fn file_spec(kind: &'static str, path: &str, blob: Option<String>, unmerge: bool) -> Spec {
    let mut s = Spec::new(kind);
    s.restore.file = Some(FileRestore {
        path: path.to_string(),
        blob,
        unmerge,
    });
    s
}

/// Replaces one conflict hunk in the working-tree file with the chosen side(s).
/// For binary files, `Ours`/`Theirs` take that whole version of the file.
pub fn pick(git: &Git, path: &str, hunk: u32, choice: ConflictPick) -> Result<ConflictFile> {
    let current = file(git, path)?;
    let bytes = read(git, path)?;
    let blob = match &bytes {
        Some(b) => Some(store_blob(git, b)?),
        None => None,
    };
    let title = format!("PICK {} IN {path}", pick_word(choice));
    let path_owned = path.to_string();
    if current.binary {
        let side = match choice {
            ConflictPick::Ours => "--ours",
            ConflictPick::Theirs => "--theirs",
            _ => {
                return Err(Error::Invalid(
                    "a binary file cannot keep both sides; pick ours or theirs".into(),
                ));
            }
        };
        journal::journaled(
            git,
            &title,
            file_spec("conflictPick", path, blob, false),
            Box::new(move |git, _| {
                exec::run(git, &["checkout", side, "--", &path_owned])?;
                Ok(Outcome::done(format!(
                    "took {} version of {path_owned}",
                    &side[2..]
                )))
            }),
            &mut |_| {},
        )?;
        let mut f = file(git, path)?;
        f.binary = true;
        return Ok(f);
    }

    let bytes =
        bytes.ok_or_else(|| Error::NotFound(format!("{path} is not in the working tree")))?;
    let lines: Vec<&[u8]> = bytes.split_inclusive(|&b| b == b'\n').collect();
    let spans = parse_spans(&lines);
    let span = spans.get(hunk as usize).ok_or_else(|| {
        Error::Invalid(format!(
            "{path} has no conflict hunk {hunk}; reload the file"
        ))
    })?;
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    for l in &lines[..span.start] {
        out.extend_from_slice(l);
    }
    let push_all = |out: &mut Vec<u8>, side: &[&[u8]]| {
        for l in side {
            out.extend_from_slice(l);
        }
    };
    match choice {
        ConflictPick::Ours => push_all(&mut out, &span.ours),
        ConflictPick::Theirs => push_all(&mut out, &span.theirs),
        ConflictPick::BothOursFirst => {
            push_all(&mut out, &span.ours);
            push_all(&mut out, &span.theirs);
        }
        ConflictPick::BothTheirsFirst => {
            push_all(&mut out, &span.theirs);
            push_all(&mut out, &span.ours);
        }
    }
    for l in &lines[span.end + 1..] {
        out.extend_from_slice(l);
    }
    journal::journaled(
        git,
        &format!("{title} (HUNK {})", hunk + 1),
        file_spec("conflictPick", path, blob, false),
        Box::new(move |git, _| {
            std::fs::write(git.workdir().join(&path_owned), &out)?;
            Ok(Outcome::done(format!("updated {path_owned}")))
        }),
        &mut |_| {},
    )?;
    file(git, path)
}

/// Writes the final content and stages the file, marking it resolved.
pub fn resolve(git: &Git, path: &str, content: &str) -> Result<ExecResult> {
    let bytes = read(git, path)?;
    let blob = match &bytes {
        Some(b) => Some(store_blob(git, b)?),
        None => None,
    };
    let unmerge = repo::unmerged_paths(git)?.iter().any(|p| p == path);
    let path_owned = path.to_string();
    let content = content.as_bytes().to_vec();
    journal::journaled(
        git,
        &format!("RESOLVE {path}"),
        file_spec("conflictResolve", path, blob, unmerge),
        Box::new(move |git, _| {
            std::fs::write(git.workdir().join(&path_owned), &content)?;
            exec::run(git, &["add", "--", &path_owned])?;
            Ok(Outcome::done(format!("resolved {path_owned}")))
        }),
        &mut |_| {},
    )
}
