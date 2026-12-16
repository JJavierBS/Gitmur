//! Parser for `git diff` unified output (with `--no-color --no-ext-diff`).
//! Word-level `emphasis` is left empty; gitmur-git fills it in.

use crate::model::{ChangeStatus, DiffLine, FileDiff, Hunk, LineKind};

/// Parses a multi-file unified diff.
pub fn parse_unified(text: &str) -> Vec<FileDiff> {
    let mut files = Vec::new();
    let mut cur: Option<FileDiff> = None;
    let mut old_no = 0u32;
    let mut new_no = 0u32;

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(f) = cur.take() {
                files.push(f);
            }
            let (a, b) = split_git_header(rest);
            cur = Some(FileDiff {
                path: b.clone(),
                old_path: if a != b { Some(a) } else { None },
                status: ChangeStatus::Modified,
                binary: false,
                too_large: false,
                hunks: Vec::new(),
            });
            continue;
        }
        let Some(f) = cur.as_mut() else { continue };

        if let Some(h) = line.strip_prefix("@@ ") {
            if let Some(hunk) = parse_hunk_header(h) {
                old_no = hunk.old_start;
                new_no = hunk.new_start;
                f.hunks.push(hunk);
            }
            continue;
        }

        if let Some(hunk) = f.hunks.last_mut() {
            let (kind, body) = match line.as_bytes().first() {
                Some(b' ') => (LineKind::Context, &line[1..]),
                Some(b'+') => (LineKind::Add, &line[1..]),
                Some(b'-') => (LineKind::Del, &line[1..]),
                Some(b'\\') => continue,
                None => (LineKind::Context, ""),
                _ => {
                    // A header line of the next section cannot appear inside a hunk; treat as context.
                    (LineKind::Context, line)
                }
            };
            let (o, n) = match kind {
                LineKind::Context => {
                    let r = (Some(old_no), Some(new_no));
                    old_no += 1;
                    new_no += 1;
                    r
                }
                LineKind::Add => {
                    let r = (None, Some(new_no));
                    new_no += 1;
                    r
                }
                LineKind::Del => {
                    let r = (Some(old_no), None);
                    old_no += 1;
                    r
                }
            };
            hunk.lines.push(DiffLine { kind, old_no: o, new_no: n, text: body.to_string(), emphasis: Vec::new() });
            continue;
        }

        if line.starts_with("new file mode") {
            f.status = ChangeStatus::Added;
        } else if line.starts_with("deleted file mode") {
            f.status = ChangeStatus::Deleted;
        } else if let Some(p) = line.strip_prefix("rename from ") {
            f.status = ChangeStatus::Renamed;
            f.old_path = Some(unquote(p));
        } else if let Some(p) = line.strip_prefix("rename to ") {
            f.path = unquote(p);
        } else if let Some(p) = line.strip_prefix("copy from ") {
            f.status = ChangeStatus::Copied;
            f.old_path = Some(unquote(p));
        } else if let Some(p) = line.strip_prefix("copy to ") {
            f.path = unquote(p);
        } else if line.starts_with("old mode") || line.starts_with("new mode") {
            if f.status == ChangeStatus::Modified {
                f.status = ChangeStatus::TypeChange;
            }
        } else if line.starts_with("Binary files ") || line.starts_with("GIT binary patch") {
            f.binary = true;
        } else if let Some(p) = line.strip_prefix("+++ ") {
            if p != "/dev/null" {
                f.path = strip_ab(&unquote(p));
            }
        } else if let Some(p) = line.strip_prefix("--- ")
            && p == "/dev/null" {
                f.status = ChangeStatus::Added;
                f.old_path = None;
            }
    }
    if let Some(f) = cur.take() {
        files.push(f);
    }
    for f in &mut files {
        if (f.status == ChangeStatus::Added || f.status == ChangeStatus::Modified || f.status == ChangeStatus::TypeChange)
            && f.old_path.as_deref() == Some(f.path.as_str()) {
                f.old_path = None;
            }
        if f.status == ChangeStatus::Modified && !f.hunks.is_empty() && f.hunks.iter().all(|h| h.old_lines == 0 && h.old_start == 0) {
            f.status = ChangeStatus::Added;
        }
    }
    files
}

fn parse_hunk_header(h: &str) -> Option<Hunk> {
    // "-a,b +c,d @@ context"
    let end = h.find(" @@")?;
    let ranges = &h[..end];
    let context = h[end + 3..].trim_start();
    let mut parts = ranges.split(' ');
    let (old_start, old_lines) = parse_range(parts.next()?.strip_prefix('-')?)?;
    let (new_start, new_lines) = parse_range(parts.next()?.strip_prefix('+')?)?;
    Some(Hunk {
        header: if context.is_empty() {
            format!("@@ -{old_start},{old_lines} +{new_start},{new_lines} @@")
        } else {
            format!("@@ -{old_start},{old_lines} +{new_start},{new_lines} @@ {context}")
        },
        old_start,
        old_lines,
        new_start,
        new_lines,
        lines: Vec::new(),
    })
}

fn parse_range(s: &str) -> Option<(u32, u32)> {
    match s.split_once(',') {
        Some((a, b)) => Some((a.parse().ok()?, b.parse().ok()?)),
        None => Some((s.parse().ok()?, 1)),
    }
}

fn split_git_header(rest: &str) -> (String, String) {
    // `a/path b/path`, possibly quoted. Paths with " b/" inside are resolved by the
    // later `+++`/`rename to` lines, so a best-effort split is enough here.
    if rest.starts_with('"')
        && let Some(end) = find_closing_quote(rest) {
            let a = unquote(&rest[..=end]);
            let b = unquote(rest[end + 1..].trim_start());
            return (strip_ab(&a), strip_ab(&b));
        }
    if let Some(idx) = rest.find(" b/") {
        let a = &rest[..idx];
        let b = &rest[idx + 1..];
        return (strip_ab(a), strip_ab(&unquote(b)));
    }
    let s = strip_ab(rest);
    (s.clone(), s)
}

fn find_closing_quote(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'"' => return Some(i),
            _ => i += 1,
        }
    }
    None
}

fn strip_ab(p: &str) -> String {
    p.strip_prefix("a/").or_else(|| p.strip_prefix("b/")).unwrap_or(p).to_string()
}

/// Undoes git's C-style path quoting.
pub fn unquote(p: &str) -> String {
    let p = p.trim_end_matches('\t');
    if !(p.starts_with('"') && p.ends_with('"') && p.len() >= 2) {
        return p.to_string();
    }
    let inner = &p[1..p.len() - 1];
    let mut out: Vec<u8> = Vec::with_capacity(inner.len());
    let b = inner.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' && i + 1 < b.len() {
            let c = b[i + 1];
            match c {
                b'n' => { out.push(b'\n'); i += 2; }
                b't' => { out.push(b'\t'); i += 2; }
                b'"' => { out.push(b'"'); i += 2; }
                b'\\' => { out.push(b'\\'); i += 2; }
                b'0'..=b'7' if i + 3 < b.len() => {
                    let oct = std::str::from_utf8(&b[i + 1..(i + 4).min(b.len())]).unwrap_or("0");
                    out.push(u8::from_str_radix(oct, 8).unwrap_or(b'?'));
                    i += 4;
                }
                _ => { out.push(c); i += 2; }
            }
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "diff --git a/src/a.rs b/src/a.rs
index 1111111..2222222 100644
--- a/src/a.rs
+++ b/src/a.rs
@@ -1,3 +1,4 @@ fn main() {
 one
-two
+deux
+trois
 three
diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.txt
@@ -0,0 +1 @@
+hello
\\ No newline at end of file
diff --git a/old.txt b/renamed.txt
similarity index 90%
rename from old.txt
rename to renamed.txt
diff --git a/img.png b/img.png
index 4444444..5555555 100644
Binary files a/img.png and b/img.png differ
";

    #[test]
    fn parses_files_hunks_and_line_numbers() {
        let files = parse_unified(SAMPLE);
        assert_eq!(files.len(), 4);
        let a = &files[0];
        assert_eq!(a.path, "src/a.rs");
        assert_eq!(a.status, ChangeStatus::Modified);
        assert_eq!(a.hunks.len(), 1);
        let h = &a.hunks[0];
        assert_eq!((h.old_start, h.old_lines, h.new_start, h.new_lines), (1, 3, 1, 4));
        assert_eq!(h.header, "@@ -1,3 +1,4 @@ fn main() {");
        let kinds: Vec<_> = h.lines.iter().map(|l| l.kind).collect();
        assert_eq!(kinds, vec![LineKind::Context, LineKind::Del, LineKind::Add, LineKind::Add, LineKind::Context]);
        assert_eq!(h.lines[1].old_no, Some(2));
        assert_eq!(h.lines[2].new_no, Some(2));
        assert_eq!(h.lines[4].old_no, Some(3));
        assert_eq!(h.lines[4].new_no, Some(4));

        assert_eq!(files[1].status, ChangeStatus::Added);
        assert_eq!(files[1].hunks[0].lines.len(), 1);
        assert_eq!(files[2].status, ChangeStatus::Renamed);
        assert_eq!(files[2].path, "renamed.txt");
        assert_eq!(files[2].old_path.as_deref(), Some("old.txt"));
        assert!(files[3].binary);
    }

    #[test]
    fn unquotes_paths() {
        assert_eq!(unquote("\"a\\tb\""), "a\tb");
        assert_eq!(unquote("\"caf\\303\\251\""), "café");
        assert_eq!(unquote("plain"), "plain");
    }
}
