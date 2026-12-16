use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use gix::ThreadSafeRepository;
use gitmur_model::cli::Git;
use gitmur_model::{Error, Result};


#[derive(Clone)]
pub struct Repo {
    inner: Arc<Inner>,
}

struct Inner {
    gix: ThreadSafeRepository,
    workdir: PathBuf,
    git_dir: PathBuf,
    /// (ref fingerprint, commit count)
    pub(crate) count: Mutex<Option<(u64, u32)>>,
}

impl Repo {
    pub fn open(path: &Path) -> Result<Repo> {
        let ts = ThreadSafeRepository::discover(path)
            .map_err(|e| Error::NotARepo(format!("{}: {e}", path.display())))?;
        Self::from_gix(ts)
    }

    pub fn init(path: &Path) -> Result<Repo> {
        std::fs::create_dir_all(path)?;
        Git::new(path).run(&["init", "-q"])?;
        Self::open(path)
    }

    /// Clones with the git CLI so credential helpers and hooks behave as in a terminal.
    pub fn clone_url(url: &str, dest: &Path, progress: &mut dyn FnMut(&str)) -> Result<Repo> {
        let mut child = Command::new("git")
            .args(["clone", "--progress", "--", url])
            .arg(dest)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Git(format!("cannot run git: {e}")))?;
        let mut stderr = child.stderr.take().expect("piped stderr");
        let mut buf = [0u8; 4096];
        let mut line = Vec::new();
        let mut tail = Vec::new();
        loop {
            let n = stderr.read(&mut buf)?;
            if n == 0 {
                break;
            }
            for &b in &buf[..n] {
                if b == b'\n' || b == b'\r' {
                    if !line.is_empty() {
                        let text = String::from_utf8_lossy(&line).into_owned();
                        progress(&text);
                        tail.push(text);
                        line.clear();
                    }
                } else {
                    line.push(b);
                }
            }
        }
        let status = child.wait()?;
        if !status.success() {
            let msg = tail.iter().rev().find(|l| l.starts_with("fatal") || l.starts_with("error")).cloned().unwrap_or_else(|| "clone failed".into());
            if msg.contains("resolve host") || msg.contains("unable to access") || msg.contains("Connection") {
                return Err(Error::Network(msg));
            }
            return Err(Error::Git(msg));
        }
        Self::open(dest)
    }

    fn from_gix(ts: ThreadSafeRepository) -> Result<Repo> {
        let local = ts.to_thread_local();
        let workdir = local
            .workdir()
            .ok_or_else(|| Error::Invalid("bare repositories are not supported; open a working copy".into()))?
            .to_path_buf();
        let git_dir = local.git_dir().to_path_buf();
        let workdir = workdir.canonicalize().unwrap_or(workdir);
        let git_dir = git_dir.canonicalize().unwrap_or(git_dir);
        Ok(Repo { inner: Arc::new(Inner { gix: ts, workdir, git_dir, count: Mutex::new(None) }) })
    }

    pub fn workdir(&self) -> &Path {
        &self.inner.workdir
    }

    pub fn git_dir(&self) -> &Path {
        &self.inner.git_dir
    }

    pub fn git(&self) -> Git {
        Git::new(&self.inner.workdir)
    }

    pub(crate) fn local(&self) -> gix::Repository {
        let mut r = self.inner.gix.to_thread_local();
        r.object_cache_size_if_unset(32 * 1024 * 1024);
        r
    }

    pub(crate) fn count_cache(&self) -> &Mutex<Option<(u64, u32)>> {
        &self.inner.count
    }
}
