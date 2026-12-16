//! Builds minimal patches from a selection of diff lines. Works on raw bytes so
//! non-UTF-8 content survives, and indexes lines exactly like
//! `gitmur_model::patch::parse_unified` so selections from the UI line up.

use gitmur_model::model::LineKind;
use gitmur_model::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawLine {
    pub kind: LineKind,
    pub text: Vec<u8>,
    /// Followed by `\ No newline at end of file`.
    pub noeol: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct RawHunk {
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<RawLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileKind {
    Modified,
    Added,
    Deleted,
}

#[derive(Debug, Clone)]
pub(crate) struct RawFile {
    pub kind: FileKind,
    pub mode: Option<String>,
    pub binary: bool,
    pub hunks: Vec<RawHunk>,
}

fn parse_range(s: &str) -> Option<u32> {
    s.split(',').next()?.parse().ok()
}

fn parse_header(line: &str) -> Option<(u32, u32)> {
    let rest = line.strip_prefix("@@ ")?;
    let end = rest.find(" @@")?;
    let mut parts = rest[..end].split(' ');
    let old = parse_range(parts.next()?.strip_prefix('-')?)?;
    let new = parse_range(parts.next()?.strip_prefix('+')?)?;
    Some((old, new))
}

/// Parses the first file of a unified diff.
pub(crate) fn parse(diff: &[u8]) -> Option<RawFile> {
    let mut file: Option<RawFile> = None;
    let mut raw_lines: Vec<&[u8]> = diff.split(|&b| b == b'\n').collect();
    if raw_lines.last().is_some_and(|l| l.is_empty()) {
        raw_lines.pop();
    }
    for line in raw_lines {
        if line.starts_with(b"diff --git ") {
            if file.is_some() {
                break;
            }
            file = Some(RawFile {
                kind: FileKind::Modified,
                mode: None,
                binary: false,
                hunks: Vec::new(),
            });
            continue;
        }
        let Some(f) = file.as_mut() else { continue };
        if line.starts_with(b"@@ ") {
            if let Some((old_start, new_start)) = parse_header(&String::from_utf8_lossy(line)) {
                f.hunks.push(RawHunk {
                    old_start,
                    new_start,
                    lines: Vec::new(),
                });
            }
            continue;
        }
        if let Some(h) = f.hunks.last_mut() {
            let (kind, body): (LineKind, &[u8]) = match line.first() {
                Some(b' ') => (LineKind::Context, &line[1..]),
                Some(b'+') => (LineKind::Add, &line[1..]),
                Some(b'-') => (LineKind::Del, &line[1..]),
                Some(b'\\') => {
                    if let Some(last) = h.lines.last_mut() {
                        last.noeol = true;
                    }
                    continue;
                }
                None => (LineKind::Context, &[][..]),
                _ => (LineKind::Context, line),
            };
            h.lines.push(RawLine {
                kind,
                text: body.to_vec(),
                noeol: false,
            });
            continue;
        }
        let text = String::from_utf8_lossy(line);
        if let Some(m) = text.strip_prefix("new file mode ") {
            f.kind = FileKind::Added;
            f.mode = Some(m.trim().to_string());
        } else if let Some(m) = text.strip_prefix("deleted file mode ") {
            f.kind = FileKind::Deleted;
            f.mode = Some(m.trim().to_string());
        } else if text.starts_with("Binary files ") || text.starts_with("GIT binary patch") {
            f.binary = true;
        } else if text == "--- /dev/null" {
            f.kind = FileKind::Added;
        } else if text == "+++ /dev/null" {
            f.kind = FileKind::Deleted;
        }
    }
    file
}

/// Quotes a path the way git does when it contains special characters.
fn quote(prefix: &str, path: &str) -> String {
    let needs = path
        .chars()
        .any(|c| matches!(c, '"' | '\\' | '\t' | '\n' | ' ') || c.is_control());
    if !needs {
        return format!("{prefix}{path}");
    }
    let mut s = String::from("\"");
    s.push_str(prefix);
    for c in path.chars() {
        match c {
            '"' => s.push_str("\\\""),
            '\\' => s.push_str("\\\\"),
            '\t' => s.push_str("\\t"),
            '\n' => s.push_str("\\n"),
            c if c.is_control() => s.push_str(&format!("\\{:03o}", c as u32)),
            c => s.push(c),
        }
    }
    s.push('"');
    s
}

fn derived_start(anchor_start: u32, anchor_count: u32, other_count: u32) -> u32 {
    let base = if anchor_count > 0 {
        anchor_start
    } else {
        anchor_start + 1
    };
    if other_count > 0 {
        base
    } else {
        base.saturating_sub(1)
    }
}

/// Builds a one-hunk patch containing only the selected changes of `hunk`.
///
/// Forward patches are applied as-is to the diff's old side (staging from the
/// unstaged diff). Reverse patches are applied with `--reverse` to the diff's
/// new side (unstaging from the staged diff, discarding from the unstaged one).
pub(crate) fn build_patch(
    file: &RawFile,
    path: &str,
    hunk: usize,
    selected: &[u32],
    reverse: bool,
) -> Result<Vec<u8>> {
    if file.binary {
        return Err(Error::Invalid(format!(
            "{path} is binary; it can only be staged as a whole file"
        )));
    }
    let h = file.hunks.get(hunk).ok_or_else(|| {
        Error::Invalid(format!(
            "{path} has no hunk {hunk}; the diff changed, reload it"
        ))
    })?;
    if let Some(bad) = selected.iter().find(|&&i| i as usize >= h.lines.len()) {
        return Err(Error::Invalid(format!(
            "line {bad} is outside hunk {hunk} of {path}; reload the diff"
        )));
    }
    let is_sel = |i: usize| selected.is_empty() || selected.contains(&(i as u32));

    // (kind, text, noeol, converted to context)
    let mut out: Vec<(LineKind, &[u8], bool, bool)> = Vec::new();
    for (i, l) in h.lines.iter().enumerate() {
        let sel = is_sel(i);
        match (l.kind, reverse, sel) {
            (LineKind::Context, _, _) => out.push((LineKind::Context, &l.text, l.noeol, false)),
            (kind, _, true) => out.push((kind, &l.text, l.noeol, false)),
            (LineKind::Del, false, false) | (LineKind::Add, true, false) => {
                out.push((LineKind::Context, &l.text, l.noeol, true))
            }
            (LineKind::Add, false, false) | (LineKind::Del, true, false) => {}
        }
    }
    if !out.iter().any(|l| l.0 != LineKind::Context) {
        return Err(Error::Invalid(
            "the selection contains no added or removed lines".into(),
        ));
    }

    // A line marked "no newline" must stay last on each side it belongs to.
    let mut fixed: Vec<(LineKind, &[u8], bool)> = Vec::with_capacity(out.len() + 1);
    for (i, &(kind, text, noeol, converted)) in out.iter().enumerate() {
        let later = &out[i + 1..];
        if noeol && !reverse && converted && later.iter().any(|l| l.0 == LineKind::Add) {
            // The old last line gains a newline so selected lines can follow it.
            fixed.push((LineKind::Del, text, true));
            fixed.push((LineKind::Add, text, false));
        } else if noeol
            && reverse
            && kind == LineKind::Del
            && later.iter().any(|l| l.0 != LineKind::Add)
        {
            fixed.push((LineKind::Del, text, false));
        } else {
            fixed.push((kind, text, noeol));
        }
    }

    let old_count = fixed.iter().filter(|l| l.0 != LineKind::Add).count() as u32;
    let new_count = fixed.iter().filter(|l| l.0 != LineKind::Del).count() as u32;
    let (old_start, new_start) = if reverse {
        let ns = if new_count > 0 {
            h.new_start.max(1)
        } else {
            h.new_start
        };
        (derived_start(ns, new_count, old_count), ns)
    } else {
        let os = if old_count > 0 {
            h.old_start.max(1)
        } else {
            h.old_start
        };
        (os, derived_start(os, old_count, new_count))
    };

    let mode = file.mode.clone().unwrap_or_else(|| "100644".into());
    let a = quote("a/", path);
    let b = quote("b/", path);
    let mut patch = format!("diff --git {a} {b}\n").into_bytes();
    let header_kind = match file.kind {
        FileKind::Added if !reverse || old_count == 0 => FileKind::Added,
        FileKind::Deleted if reverse || new_count == 0 => FileKind::Deleted,
        _ => FileKind::Modified,
    };
    match header_kind {
        FileKind::Added => {
            patch.extend(format!("new file mode {mode}\n--- /dev/null\n+++ {b}\n").bytes())
        }
        FileKind::Deleted => {
            patch.extend(format!("deleted file mode {mode}\n--- {a}\n+++ /dev/null\n").bytes())
        }
        FileKind::Modified => patch.extend(format!("--- {a}\n+++ {b}\n").bytes()),
    }
    patch.extend(format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@\n").bytes());
    for (kind, text, noeol) in fixed {
        patch.push(match kind {
            LineKind::Context => b' ',
            LineKind::Add => b'+',
            LineKind::Del => b'-',
        });
        patch.extend_from_slice(text);
        patch.push(b'\n');
        if noeol {
            patch.extend_from_slice(b"\\ No newline at end of file\n");
        }
    }
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "diff --git a/f b/f
index 1..2 100644
--- a/f
+++ b/f
@@ -1,3 +1,3 @@
 a
-b
+B
 c
@@ -10,2 +10,3 @@
 x
-y
\\ No newline at end of file
+y
+z
";

    #[test]
    fn indexes_like_the_model_parser() {
        let raw = parse(DIFF.as_bytes()).expect("file");
        let model = gitmur_model::patch::parse_unified(DIFF);
        assert_eq!(raw.hunks.len(), model[0].hunks.len());
        for (r, m) in raw.hunks.iter().zip(&model[0].hunks) {
            assert_eq!(r.lines.len(), m.lines.len());
        }
        assert!(raw.hunks[1].lines[1].noeol);
    }

    #[test]
    fn partial_forward_selection_converts_and_drops() {
        let raw = parse(DIFF.as_bytes()).expect("file");
        let p = String::from_utf8(build_patch(&raw, "f", 0, &[2], false).expect("patch"))
            .expect("utf8");
        assert!(p.contains("@@ -1,3 +1,4 @@\n a\n b\n+B\n c\n"), "{p}");
    }

    #[test]
    fn unselected_noeol_line_gains_newline_when_adds_follow() {
        let raw = parse(DIFF.as_bytes()).expect("file");
        let p = String::from_utf8(build_patch(&raw, "f", 1, &[3], false).expect("patch"))
            .expect("utf8");
        assert!(
            p.contains(" x\n-y\n\\ No newline at end of file\n+y\n+z\n"),
            "{p}"
        );
    }
}
