//! Thin runner around the system `git` binary. Writes go through here so the
//! user's hooks, config, signing and credential helpers behave as in a terminal.

use crate::error::{Error, Result};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::io::Write;

#[derive(Debug, Clone)]
pub struct Git {
    workdir: PathBuf,
}

#[derive(Debug, Clone)]
pub struct Output {
    pub status: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.status == 0
    }
}

impl Git {
    pub fn new(workdir: impl Into<PathBuf>) -> Self {
        Self { workdir: workdir.into() }
    }

    pub fn workdir(&self) -> &Path {
        &self.workdir
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new("git");
        cmd.current_dir(&self.workdir)
            .args(["-c", "color.ui=false", "-c", "core.quotepath=false"])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null());
        cmd
    }

    /// Runs and returns the output whatever the exit code.
    pub fn run_raw(&self, args: &[&str]) -> Result<Output> {
        self.run_raw_with_env(args, &[])
    }

    pub fn run_raw_with_env(&self, args: &[&str], env: &[(&str, &str)]) -> Result<Output> {
        let mut cmd = self.command(args);
        for (k, v) in env {
            cmd.env(k, v);
        }
        let out = cmd.output().map_err(|e| Error::Git(format!("cannot run git: {e}")))?;
        Ok(Output {
            status: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    }

    /// Runs and fails with stderr when the exit code is non-zero.
    pub fn run(&self, args: &[&str]) -> Result<String> {
        let out = self.run_raw(args)?;
        if out.ok() {
            Ok(out.stdout)
        } else {
            Err(Error::Git(format!("git {}: {}", args.join(" "), out.stderr.trim())))
        }
    }

    /// Runs with `input` on stdin (patches for `git apply`, messages for `commit -F -`).
    pub fn run_with_input(&self, args: &[&str], input: &[u8]) -> Result<Output> {
        let mut cmd = self.command(args);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| Error::Git(format!("cannot run git: {e}")))?;
        child.stdin.take().expect("piped stdin").write_all(input)?;
        let out = child.wait_with_output()?;
        Ok(Output {
            status: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    }
}
