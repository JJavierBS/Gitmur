//! Terminals shown inside the window: each is a program on its own pseudo-terminal whose output is
//! streamed to the UI untouched.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use gitmur_model::{Error, Result};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    /// The shell, which leads its own process group.
    shell: Option<u32>,
    ended: Arc<AtomicBool>,
}

impl Session {
    /// Ends whatever runs in the foreground and its shell, as closing a terminal window does. A
    /// shell that is just starting a program misses the first signal, so this insists for a while.
    fn hang_up(self) {
        let shell = self.shell.and_then(|p| libc::pid_t::try_from(p).ok());
        for attempt in 0..30 {
            if self.ended.load(Ordering::Acquire) {
                return;
            }
            let signal = if attempt < 25 { libc::SIGHUP } else { libc::SIGKILL };
            for group in [self.master.process_group_leader(), shell].into_iter().flatten().filter(|g| *g > 1) {
                // SAFETY: killpg only takes plain integers; a group that is already gone is an error we ignore.
                unsafe { libc::killpg(group, signal) };
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

pub enum Output {
    Bytes(Vec<u8>),
    /// The program ended with this status.
    Ended(u32),
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    sessions: Mutex<HashMap<u32, Session>>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(2), pixel_width: 0, pixel_height: 0 }
}

fn failed(e: impl std::fmt::Display) -> Error {
    Error::Invalid(format!("terminal: {e}"))
}

impl Terminals {
    fn sessions(&self) -> MutexGuard<'_, HashMap<u32, Session>> {
        self.sessions.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Runs `command` in the user's login shell inside `dir`; `on_output` gets everything it prints.
    pub fn open(&self, dir: &Path, command: &str, cols: u16, rows: u16, on_output: impl Fn(Output) + Send + 'static) -> Result<u32> {
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
        let mut cmd = CommandBuilder::new(shell);
        cmd.args(["-l", "-i", "-c", command]);
        cmd.cwd(dir);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        // When the app itself was started from an agent, its terminals are not part of that session.
        cmd.env_remove("CLAUDECODE");
        cmd.env_remove(crate::customize::launch::BASE);

        let pair = native_pty_system().openpty(size(cols, rows)).map_err(failed)?;
        let mut child = pair.slave.spawn_command(cmd).map_err(failed)?;
        // The read below only ends when every handle to the program's side is closed.
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(failed)?;
        let ended = Arc::new(AtomicBool::new(false));
        let session = Session { ended: ended.clone(), writer: pair.master.take_writer().map_err(failed)?, shell: child.process_id(), master: pair.master };
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.sessions().insert(id, session);

        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                on_output(Output::Bytes(buf[..n].to_vec()));
            }
            let code = child.wait().map_or(1, |s| s.exit_code());
            ended.store(true, Ordering::Release);
            on_output(Output::Ended(code));
        });
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> Result<()> {
        // A program that already ended has nobody to type to.
        let mut sessions = self.sessions();
        let Some(s) = sessions.get_mut(&id) else { return Ok(()) };
        s.writer.write_all(data.as_bytes())?;
        Ok(s.writer.flush()?)
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<()> {
        match self.sessions().get(&id) {
            Some(s) => s.master.resize(size(cols, rows)).map_err(failed),
            None => Ok(()),
        }
    }

    pub fn close(&self, id: u32) {
        if let Some(s) = self.sessions().remove(&id) {
            std::thread::spawn(move || s.hang_up());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    /// Collects output until the program ends or `until` shows up.
    fn read(rx: &mpsc::Receiver<Output>, until: &str) -> (String, Option<u32>) {
        let mut text = Vec::new();
        loop {
            match rx.recv_timeout(Duration::from_secs(20)).expect("the program went quiet") {
                Output::Bytes(b) => text.extend(b),
                Output::Ended(code) => return (String::from_utf8_lossy(&text).into_owned(), Some(code)),
            }
            let so_far = String::from_utf8_lossy(&text);
            if !until.is_empty() && so_far.contains(until) {
                return (so_far.into_owned(), None);
            }
        }
    }

    #[test]
    fn hostile_questions_reach_the_agent_as_plain_text() {
        let dir = tempfile::tempdir().unwrap();
        let prompt = "why 'this'? $(touch pwned) `id` \"x\" ;";
        let line = crate::agent::command_line(dir.path(), "printf [%s] {prompt}", prompt).unwrap();
        let (tx, rx) = mpsc::channel();
        Terminals::default().open(dir.path(), &line, 200, 24, move |o| drop(tx.send(o))).unwrap();
        let (text, code) = read(&rx, "");
        assert!(text.contains(&format!("[{prompt}]")), "{text}");
        assert_eq!(code, Some(0));
        assert!(!dir.path().join("pwned").exists());
    }

    #[test]
    fn types_resizes_and_closes() {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::default();
        let (tx, rx) = mpsc::channel();
        let id = terminals.open(dir.path(), "echo ready; read x; stty size; echo got-$x; sleep 60", 80, 24, move |o| drop(tx.send(o))).unwrap();
        read(&rx, "ready");
        terminals.resize(id, 101, 33).unwrap();
        terminals.write(id, "hi\n").unwrap();
        let (text, _) = read(&rx, "got-hi");
        assert!(text.contains("33 101"), "{text}");
        terminals.close(id);
        assert!(read(&rx, "").1.is_some(), "closing ends the program");
        terminals.write(id, "late").unwrap();
    }
}
