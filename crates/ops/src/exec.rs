//! Command runner for writes. `gitmur_model::cli::Git` covers plain reads; writes
//! here also need extra environment, raw bytes on stdin/stdout and streamed
//! progress, so they build their own `Command` with the same baseline flags.

use std::io::{Read, Write};
use std::process::{Command, Stdio};

use gitmur_model::cli::Git;
use gitmur_model::{Error, Result};

#[derive(Debug, Clone)]
pub(crate) struct RawOutput {
    pub status: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

impl RawOutput {
    pub fn ok(&self) -> bool {
        self.status == 0
    }

    pub fn stdout_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn into_result(self, args: &[&str]) -> Result<RawOutput> {
        if self.ok() {
            Ok(self)
        } else {
            Err(git_error(args, &self.stderr, &self.stdout_str()))
        }
    }
}

pub(crate) fn git_error(args: &[&str], stderr: &str, stdout: &str) -> Error {
    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    let verb = args
        .iter()
        .find(|a| !a.starts_with('-'))
        .copied()
        .unwrap_or("git");
    Error::Git(format!("git {verb} failed: {detail}"))
}

fn base_command(git: &Git, args: &[&str], env: &[(&str, &str)]) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(git.workdir())
        .args([
            "-c",
            "color.ui=false",
            "-c",
            "core.quotepath=false",
            "-c",
            "advice.detachedHead=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        // No write may ever wait on an interactive editor.
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no");
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd
}

/// Runs to completion with optional stdin, returning raw output whatever the exit code.
pub(crate) fn output(
    git: &Git,
    args: &[&str],
    env: &[(&str, &str)],
    input: Option<&[u8]>,
) -> Result<RawOutput> {
    let mut cmd = base_command(git, args, env);
    cmd.stdin(if input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Git(format!("cannot run git: {e}")))?;
    if let (Some(data), Some(mut stdin)) = (input, child.stdin.take()) {
        let data = data.to_vec();
        // Written from a thread so a large patch cannot deadlock against a full stdout pipe.
        let writer = std::thread::spawn(move || stdin.write_all(&data));
        let out = child.wait_with_output()?;
        writer
            .join()
            .map_err(|_| Error::Git("stdin writer panicked".into()))??;
        return Ok(to_raw(out));
    }
    Ok(to_raw(child.wait_with_output()?))
}

fn to_raw(out: std::process::Output) -> RawOutput {
    RawOutput {
        status: out.status.code().unwrap_or(-1),
        stdout: out.stdout,
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    }
}

/// Runs and fails with git's message on a non-zero exit.
pub(crate) fn run(git: &Git, args: &[&str]) -> Result<String> {
    run_env(git, args, &[])
}

pub(crate) fn run_env(git: &Git, args: &[&str], env: &[(&str, &str)]) -> Result<String> {
    Ok(output(git, args, env, None)?
        .into_result(args)?
        .stdout_str())
}

pub(crate) fn run_input(
    git: &Git,
    args: &[&str],
    env: &[(&str, &str)],
    input: &[u8],
) -> Result<String> {
    Ok(output(git, args, env, Some(input))?
        .into_result(args)?
        .stdout_str())
}

/// Runs while forwarding every stderr line (split on `\r` and `\n`, as git
/// redraws progress in place) to `progress`.
pub(crate) fn stream(
    git: &Git,
    args: &[&str],
    env: &[(&str, &str)],
    progress: &mut dyn FnMut(&str),
) -> Result<RawOutput> {
    let mut cmd = base_command(git, args, env);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Git(format!("cannot run git: {e}")))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| Error::Git("no stdout pipe".into()))?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        stdout.read_to_end(&mut buf).map(|_| buf)
    });

    let mut stderr_all = Vec::new();
    if let Some(mut stderr) = child.stderr.take() {
        let mut line = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let n = stderr.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            for &b in &chunk[..n] {
                stderr_all.push(b);
                if b == b'\n' || b == b'\r' {
                    emit(&mut line, progress);
                } else {
                    line.push(b);
                }
            }
        }
        emit(&mut line, progress);
    }
    let status = child.wait()?;
    let stdout = reader
        .join()
        .map_err(|_| Error::Git("stdout reader panicked".into()))??;
    Ok(RawOutput {
        status: status.code().unwrap_or(-1),
        stdout,
        stderr: String::from_utf8_lossy(&stderr_all).into_owned(),
    })
}

fn emit(line: &mut Vec<u8>, progress: &mut dyn FnMut(&str)) {
    let text = String::from_utf8_lossy(line);
    let text = text.trim();
    if !text.is_empty() {
        progress(text);
    }
    line.clear();
}
