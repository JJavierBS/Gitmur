//! Editing a working-tree file from the app. Saving refuses to overwrite a file that changed on
//! disk since it was opened, keeps its line endings and mode, and is journaled like any write.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Component, Path, PathBuf};

use gitmur_model::cli::Git;
use gitmur_model::model::{DiffSource, EditableFile};
use gitmur_model::{Error, Result};

use crate::exec;
use crate::journal::{self, FileRestore, Outcome, Spec};
use crate::repo;

const MAX_BYTES: u64 = 2 * 1024 * 1024;

fn version_of(bytes: &[u8]) -> String {
    let mut h = DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{:x}-{:016x}", bytes.len(), h.finish())
}

/// Full path of a regular file that really lives inside the working tree.
fn locate(git: &Git, path: &str) -> Result<PathBuf> {
    repo::check_path(path)?;
    let in_git_dir = |c: Component<'_>| c.as_os_str().eq_ignore_ascii_case(".git");
    if Path::new(path).components().any(in_git_dir) {
        return Err(Error::Invalid(format!("{path} belongs to git and cannot be edited here")));
    }
    let full = git.workdir().join(path);
    let meta = match std::fs::symlink_metadata(&full) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(Error::NotFound(format!("{path} is not in the working tree")));
        }
        Err(e) => return Err(e.into()),
    };
    if !meta.is_file() {
        return Err(Error::Invalid(format!("{path} is a link or a folder, not a file to edit")));
    }
    if !full.canonicalize()?.starts_with(git.workdir().canonicalize()?) {
        return Err(Error::Invalid(format!("{path} is outside the repository")));
    }
    if meta.len() > MAX_BYTES {
        return Err(Error::Invalid(format!("{path} is over 2 MB; open it in your editor")));
    }
    Ok(full)
}

/// Splits a file into its text with plain `\n` endings and whether it uses `\r\n`.
fn decode(path: &str, bytes: &[u8]) -> Result<(String, bool)> {
    let unsupported = |why: &str| Error::Invalid(format!("{path} {why}; open it in your editor"));
    if bytes.contains(&0) {
        return Err(unsupported("is binary"));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| unsupported("is not UTF-8 text"))?;
    let crlf = text.matches("\r\n").count();
    if crlf == 0 && !text.contains('\r') {
        return Ok((text.to_string(), false));
    }
    if crlf != text.matches('\n').count() || crlf != text.matches('\r').count() {
        return Err(unsupported("mixes line endings"));
    }
    Ok((text.replace("\r\n", "\n"), true))
}

/// What a diff from `source` compares the file with: the index for unstaged changes, the last
/// commit for staged ones. A path the index does not hold cleanly falls back to the commit.
fn base(git: &Git, path: &str, source: DiffSource) -> Result<Option<String>> {
    let specs = match source {
        DiffSource::Unstaged => vec![format!(":{path}"), format!("HEAD:{path}")],
        DiffSource::Staged => vec![format!("HEAD:{path}")],
    };
    for spec in specs {
        let out = exec::output(git, &["cat-file", "--filters", &spec], &[], None)?;
        if out.ok() {
            return Ok(String::from_utf8(out.stdout).ok().map(|t| t.replace("\r\n", "\n")));
        }
    }
    Ok(None)
}

pub fn open(git: &Git, path: &str, source: DiffSource) -> Result<EditableFile> {
    let bytes = std::fs::read(locate(git, path)?)?;
    let (text, crlf) = decode(path, &bytes)?;
    Ok(EditableFile { path: path.to_string(), text, base: base(git, path, source)?, version: version_of(&bytes), crlf })
}

/// Writes `text` if the file still has the content `version` was read from; returns the new state.
pub fn save(git: &Git, path: &str, text: &str, version: &str, source: DiffSource) -> Result<EditableFile> {
    let full = locate(git, path)?;
    let before = std::fs::read(&full)?;
    if version_of(&before) != version {
        return Err(Error::Blocked(format!("{path} changed on disk since you opened it")));
    }
    let (_, crlf) = decode(path, &before)?;
    let after = if crlf { text.replace('\n', "\r\n") } else { text.to_string() }.into_bytes();
    if after != before {
        let blob = exec::run_input(git, &["hash-object", "-w", "--stdin"], &[], &before)?.trim().to_string();
        let mut spec = Spec::new("editFile");
        spec.restore.file = Some(FileRestore { path: path.to_string(), blob: Some(blob), unmerge: false });
        let message = format!("saved {path}");
        journal::journaled(
            git,
            &format!("EDIT {path}"),
            spec,
            Box::new(move |_, _| {
                std::fs::write(&full, &after)?;
                Ok(Outcome::done(message))
            }),
            &mut |_| {},
        )?;
    }
    open(git, path, source)
}
