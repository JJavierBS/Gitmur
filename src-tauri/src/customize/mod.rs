//! Lets the user's agent change the app itself. The agent works on a separate copy of the source, in
//! a terminal of its own; the result is checked, built and kept as a version next to the others, and
//! only runs when the user chooses it. Nothing here touches the source checkout or the build that
//! is running.

pub mod launch;

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use gitmur_model::cli::Git;
use gitmur_model::{Error, Result};
use serde::Serialize;

use crate::agent::quoted;

const BUILD: &str = include_str!("build.sh");
/// Branch with the user's accepted changes, and the one being worked on.
const MINE: &str = "gitmur/mine";
const CHANGE: &str = "gitmur/change";
const KEPT_VERSIONS: usize = 5;
const LOG_TAIL: usize = 6000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub title: String,
    /// Folder the agent works in; a repository like any other.
    pub path: String,
    /// "editing", "building", "failed" or "ready".
    pub phase: String,
    pub step: String,
    pub log: String,
    /// Version the build produced, once ready.
    pub version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: String,
    pub title: String,
    pub time: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Customization {
    /// Source checkout the changes start from; `None` when this machine does not have one.
    pub source: Option<String>,
    pub change: Option<Change>,
    /// Newest first.
    pub versions: Vec<Version>,
    /// Version running now; `None` for the original build.
    pub running: Option<String>,
}

pub struct Customize {
    root: PathBuf,
}

fn read(path: impl AsRef<Path>) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    Some(text.trim_end().to_string())
}

fn run(dir: &Path, args: &[&str]) -> Result<String> {
    Git::new(dir).run(args)
}

fn exists(dir: &Path, rev: &str) -> bool {
    run(dir, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).is_ok()
}

fn is_source(dir: &Path) -> bool {
    dir.join("src-tauri/tauri.conf.json").is_file() && read(dir.join("src-tauri/Cargo.toml")).is_some_and(|t| t.contains("name = \"gitmur\"")) && dir.join(".git").exists()
}

fn login_shell() -> String {
    std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into())
}

fn write_script(path: &Path, text: &str) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, text)?;
    Ok(std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?)
}

/// First line of the request, as a commit subject.
fn title_of(request: &str) -> String {
    let line = request.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("Change Gitmur");
    if line.chars().count() <= 72 { line.to_string() } else { line.chars().take(71).collect::<String>() + "…" }
}

impl Customize {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// `<platform data dir>/custom`.
    pub fn default_root() -> Option<PathBuf> {
        directories::ProjectDirs::from("dev", "gitmur", "Gitmur").map(|d| d.data_dir().join("custom"))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn worktree(&self) -> PathBuf {
        self.root.join("source")
    }

    fn put(&self, name: &str, text: &str) -> Result<()> {
        Ok(std::fs::write(self.root.join(name), text)?)
    }

    fn get(&self, name: &str) -> Option<String> {
        read(self.root.join(name)).filter(|t| !t.is_empty())
    }

    /// The checkout chosen by the user, or the one this build was compiled from.
    fn source(&self) -> Option<PathBuf> {
        let built_from = Path::new(env!("CARGO_MANIFEST_DIR")).parent().map(Path::to_path_buf).filter(|p| *p != self.worktree());
        self.get("checkout").map(PathBuf::from).into_iter().chain(built_from).find(|p| is_source(p))
    }

    pub fn set_source(&self, dir: &Path) -> Result<()> {
        if !is_source(dir) {
            return Err(Error::Invalid("that folder is not a clone of the Gitmur repository".into()));
        }
        std::fs::create_dir_all(&self.root)?;
        self.put("checkout", &dir.to_string_lossy())
    }

    fn building(&self) -> bool {
        let pid = self.get("pid").and_then(|p| p.parse::<libc::pid_t>().ok()).filter(|p| *p > 1);
        // SAFETY: signal 0 only asks whether the process exists.
        pid.is_some_and(|p| unsafe { libc::kill(p, 0) } == 0)
    }

    fn change(&self) -> Option<Change> {
        let title = self.get("title")?;
        if !self.worktree().is_dir() {
            return None;
        }
        let mut phase = self.get("phase").unwrap_or_else(|| "editing".into());
        if phase == "building" && !self.building() {
            // It may have finished between the two reads.
            phase = self.get("phase").filter(|p| p != "building").unwrap_or_else(|| "failed".into());
        }
        let log = if phase == "building" || phase == "failed" { read(self.root.join("build.log")).unwrap_or_default() } else { String::new() };
        let from = log.char_indices().rev().nth(LOG_TAIL).map_or(0, |(i, _)| i);
        Some(Change {
            title,
            path: self.worktree().to_string_lossy().into_owned(),
            step: self.get("step").unwrap_or_default(),
            log: log[from..].to_string(),
            version: if phase == "ready" { self.get("id") } else { None },
            phase,
        })
    }

    fn versions(&self) -> Vec<Version> {
        let mut all: Vec<Version> = std::fs::read_dir(self.root.join("versions"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let dir = e.path();
                let time = dir.join("commit").metadata().and_then(|m| m.modified()).ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
                Some(Version { id: e.file_name().to_string_lossy().into_owned(), title: read(dir.join("title"))?, time: time.as_secs() as i64 })
            })
            .collect();
        all.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| b.id.cmp(&a.id)));
        all
    }

    fn running(&self) -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        let inside = exe.strip_prefix(self.root.join("versions").canonicalize().ok()?).ok()?.to_path_buf();
        Some(inside.components().next()?.as_os_str().to_string_lossy().into_owned())
    }

    pub fn state(&self) -> Customization {
        Customization {
            source: self.source().map(|p| p.to_string_lossy().into_owned()),
            change: self.change(),
            versions: self.versions(),
            running: self.running(),
        }
    }

    /// Prepares the copy of the source with the user's earlier changes and the newest main.
    pub fn prepare(&self, request: &str) -> Result<String> {
        if self.change().is_some() {
            return Err(Error::Blocked("there is already a change in progress; finish or discard it first".into()));
        }
        let source = self.source().ok_or_else(|| Error::NotFound("the Gitmur source code; choose where you cloned it".into()))?;
        std::fs::create_dir_all(&self.root)?;
        let here = self.worktree();
        let path = here.to_string_lossy().into_owned();
        let main = if exists(&source, "main") { "main" } else { "HEAD" };
        let start = if exists(&source, MINE) { MINE } else { main };
        if here.is_dir() && run(&here, &["rev-parse", "--git-dir"]).is_ok() {
            run(&here, &["switch", "--discard-changes", "-C", CHANGE, start])?;
        } else {
            run(&source, &["worktree", "prune"])?;
            run(&source, &["worktree", "add", "--force", "-B", CHANGE, &path, start])?;
        }
        let mut note = String::new();
        if start == MINE && run(&here, &["merge", "--no-edit", main]).is_err() {
            let _ = run(&here, &["merge", "--abort"]);
            note = format!("\n\nThe branch {main} has newer work that conflicts with this copy. Run `git merge {main}` first and resolve it, keeping both sides' intent.");
        }
        self.put("base", run(&here, &["rev-parse", "HEAD"])?.trim())?;
        self.put("phase", "editing")?;
        self.put("title", &title_of(request))?;
        Ok(format!(
            "You are changing the source code of Gitmur, the desktop git client I use. This folder is a separate copy: the app that is running is not affected.\n\nWhat I want:\n{}{note}\n\nRead docs/ARCHITECTURE.md and DESIGN.md first. Change only what I asked for, add or update tests, and check your work with `pnpm typecheck`, `pnpm test` and `cargo check --workspace`. Work only in this folder and leave the changes uncommitted: when I press Build, Gitmur commits, tests and builds them.",
            request.trim()
        ))
    }

    /// What to tell the agent after a build that did not pass.
    pub fn failure_prompt(&self) -> Result<String> {
        let c = self.change().filter(|c| c.phase == "failed").ok_or_else(|| Error::Invalid("the last build did not fail".into()))?;
        self.put("phase", "editing")?;
        Ok(format!("The build of this change stopped at \"{}\". Find the cause and fix it, without dropping the checks. Leave the changes uncommitted.\n\nEnd of the log:\n{}", c.step, c.log))
    }

    /// The agent's own window: a login shell in the copy, with the packages it needs to check its work.
    pub fn agent_script(&self, command: &str) -> Result<PathBuf> {
        let shell = login_shell();
        let inner = format!("pnpm install --frozen-lockfile --prefer-offline; {command}; exec {} -i", quoted(&shell));
        let path = self.root.join("agent.command");
        write_script(
            &path,
            &format!(
                "#!/bin/sh\nunset CLAUDECODE\nexport CARGO_TARGET_DIR={}\ncd {} || exit 1\nexec {} -l -i -c {}\n",
                quoted(&self.root.join("target").to_string_lossy()),
                quoted(&self.worktree().to_string_lossy()),
                quoted(&shell),
                quoted(&inner)
            ),
        )?;
        Ok(path)
    }

    pub fn build(&self) -> Result<()> {
        use std::os::unix::process::CommandExt;
        let change = self.change().ok_or_else(|| Error::Invalid("there is no change to build".into()))?;
        if change.phase == "building" {
            return Ok(());
        }
        let here = self.worktree();
        let clean = run(&here, &["status", "--porcelain"])?.trim().is_empty();
        if clean && self.get("base").as_deref() == Some(run(&here, &["rev-parse", "HEAD"])?.trim()) {
            return Err(Error::Invalid("the agent has not changed anything yet".into()));
        }
        let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()).to_string();
        let script = self.root.join("build.sh");
        write_script(&script, BUILD)?;
        self.put("id", &id)?;
        self.put("step", "Starting")?;
        let log = std::fs::File::create(self.root.join("build.log"))?;
        let shell = login_shell();
        let mut cmd = Command::new(&shell);
        // The login shell knows where cargo and pnpm are; `exec` keeps the pid we wait for.
        cmd.args(["-l", "-i", "-c", &format!("exec {}", quoted(&script.to_string_lossy()))])
            .env("HERE", &here)
            .env("ROOT", &self.root)
            .env("ID", &id)
            .env("TITLE", &change.title)
            .env("CARGO_TARGET_DIR", self.root.join("target"))
            .env("CI", "true")
            .env_remove(launch::BASE)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log);
        // SAFETY: setsid is async-signal-safe; it frees the build from this app and its terminal.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            })
        };
        self.put("phase", "building")?;
        let mut child = cmd.spawn().inspect_err(|_| drop(self.put("phase", "editing")))?;
        self.put("pid", &child.id().to_string())?;
        std::thread::spawn(move || child.wait());
        Ok(())
    }

    fn stop_build(&self) {
        if self.building()
            && let Some(pid) = self.get("pid").and_then(|p| p.parse::<libc::pid_t>().ok())
        {
            // SAFETY: the build leads its own group, created by setsid above.
            unsafe { libc::killpg(pid, libc::SIGTERM) };
        }
    }

    fn forget_change(&self) {
        for f in ["title", "phase", "step", "id", "pid", "base", "build.log", "agent.command"] {
            let _ = std::fs::remove_file(self.root.join(f));
        }
    }

    /// Drops the change. Its work stays reachable in the reflog of the copy for a while.
    pub fn discard(&self) -> Result<()> {
        self.stop_build();
        let here = self.worktree();
        if here.is_dir() {
            if !run(&here, &["status", "--porcelain"])?.trim().is_empty() {
                run(&here, &["stash", "push", "--include-untracked", "-m", "Discarded Gitmur change"])?;
            }
            if let Some(base) = self.get("base") {
                run(&here, &["reset", "--hard", &base])?;
            }
        }
        if let Some(id) = self.get("id").filter(|id| launch::active(&self.root).as_ref() != Some(id)) {
            let _ = std::fs::remove_dir_all(self.root.join("versions").join(id));
        }
        self.forget_change();
        Ok(())
    }

    /// Makes `id` (or the original build) the one that starts, and returns the program to open.
    pub fn choose(&self, id: Option<&str>) -> Result<PathBuf> {
        let source = self.source();
        let Some(id) = id else {
            let base = launch::base_exe().ok_or_else(|| Error::NotFound("the original build".into()))?;
            let _ = std::fs::remove_file(self.root.join("active"));
            if let Some(s) = source.filter(|s| exists(s, MINE)) {
                run(&s, &["branch", "-D", MINE])?;
            }
            return Ok(base);
        };
        let program = launch::program(&self.root, id);
        if !self.versions().iter().any(|v| v.id == id) || !program.is_file() {
            return Err(Error::NotFound("that version is no longer there".into()));
        }
        // The next change starts from what this version contains.
        if let (Some(s), Some(commit)) = (source, read(self.root.join("versions").join(id).join("commit"))) {
            run(&s, &["branch", "-f", MINE, &commit])?;
        }
        self.put("active", id)?;
        let _ = std::fs::remove_file(self.root.join("trial"));
        if self.get("id").as_deref() == Some(id) {
            self.forget_change();
        }
        for old in self.versions().into_iter().filter(|v| v.id != id).skip(KEPT_VERSIONS - 1) {
            let _ = std::fs::remove_dir_all(self.root.join("versions").join(old.id));
        }
        Ok(program)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        run(dir, args).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    fn setup() -> (tempfile::TempDir, Customize, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("checkout");
        std::fs::create_dir_all(src.join("src-tauri")).unwrap();
        std::fs::write(src.join("src-tauri/tauri.conf.json"), "{}").unwrap();
        std::fs::write(src.join("src-tauri/Cargo.toml"), "name = \"gitmur\"\n").unwrap();
        std::fs::write(src.join("a.txt"), "one\n").unwrap();
        git(&src, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "T"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")] {
            git(&src, &["config", k, v]);
        }
        git(&src, &["add", "."]);
        git(&src, &["commit", "-qm", "first"]);
        let c = Customize::new(tmp.path().join("custom"));
        c.set_source(&src).unwrap();
        (tmp, c, src)
    }

    /// Stands in for a build that passed.
    fn finish(c: &Customize, id: &str) {
        let here = c.worktree();
        git(&here, &["commit", "-qam", "change"]);
        let dir = c.root.join("versions").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("gitmur"), "").unwrap();
        std::fs::write(dir.join("title"), id).unwrap();
        std::fs::write(dir.join("commit"), run(&here, &["rev-parse", "HEAD"]).unwrap()).unwrap();
        c.put("id", id).unwrap();
        c.put("phase", "ready").unwrap();
    }

    #[test]
    fn works_on_a_copy_and_builds_on_earlier_changes() {
        let (_tmp, c, src) = setup();
        let prompt = c.prepare("Make it blue\nplease").unwrap();
        assert!(prompt.contains("Make it blue\nplease"));
        assert_eq!(c.state().change.unwrap().title, "Make it blue");
        assert!(c.prepare("another").is_err(), "one change at a time");
        assert!(c.build().unwrap_err().to_string().contains("not changed anything"));

        std::fs::write(c.worktree().join("a.txt"), "blue\n").unwrap();
        assert_eq!(std::fs::read_to_string(src.join("a.txt")).unwrap(), "one\n");
        finish(&c, "1");
        assert_eq!(c.state().change.unwrap().version.as_deref(), Some("1"));
        assert_eq!(c.choose(Some("1")).unwrap(), launch::program(&c.root, "1"));
        assert!(c.state().change.is_none());

        std::fs::write(src.join("b.txt"), "new in main\n").unwrap();
        git(&src, &["add", "."]);
        git(&src, &["commit", "-qm", "second"]);
        c.prepare("More").unwrap();
        assert_eq!(std::fs::read_to_string(c.worktree().join("a.txt")).unwrap(), "blue\n");
        assert!(c.worktree().join("b.txt").exists(), "main's newer work comes along");
    }

    #[test]
    fn tells_the_agent_when_main_conflicts() {
        let (_tmp, c, src) = setup();
        c.prepare("Blue").unwrap();
        std::fs::write(c.worktree().join("a.txt"), "blue\n").unwrap();
        finish(&c, "1");
        c.choose(Some("1")).unwrap();
        std::fs::write(src.join("a.txt"), "red\n").unwrap();
        git(&src, &["commit", "-qam", "red"]);
        assert!(c.prepare("More").unwrap().contains("git merge main"));
        assert!(run(&c.worktree(), &["status", "--porcelain"]).unwrap().trim().is_empty());
    }

    #[test]
    fn discarding_and_going_back_leave_the_checkout_alone() {
        let (_tmp, c, src) = setup();
        c.prepare("Blue").unwrap();
        std::fs::write(c.worktree().join("a.txt"), "blue\n").unwrap();
        std::fs::write(c.worktree().join("new.txt"), "x\n").unwrap();
        c.discard().unwrap();
        assert!(c.state().change.is_none());
        assert!(!c.worktree().join("new.txt").exists());
        assert!(run(&src, &["stash", "list"]).unwrap().contains("Discarded Gitmur change"));

        c.prepare("Green").unwrap();
        std::fs::write(c.worktree().join("a.txt"), "green\n").unwrap();
        finish(&c, "2");
        c.choose(Some("2")).unwrap();
        assert!(exists(&src, MINE));
        c.choose(None).unwrap();
        assert!(!exists(&src, MINE) && launch::active(&c.root).is_none());
        assert_eq!(run(&src, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap().trim(), "main");
        assert!(c.choose(Some("nope")).is_err());
    }

    #[test]
    fn a_failed_build_reports_where_it_stopped() {
        let (_tmp, c, _src) = setup();
        c.prepare("Blue").unwrap();
        std::fs::write(c.worktree().join("a.txt"), "blue\n").unwrap();
        c.build().unwrap();
        for _ in 0..600 {
            if c.change().unwrap().phase != "building" {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let change = c.change().unwrap();
        assert_eq!((change.phase.as_str(), change.step.as_str()), ("failed", "Installing packages"), "{}", change.log);
        assert!(c.failure_prompt().unwrap().contains("Installing packages"));
        assert_eq!(c.change().unwrap().phase, "editing");
    }

    #[test]
    fn titles_fit_a_commit_subject() {
        assert_eq!(title_of("\n  Bigger text \nmore"), "Bigger text");
        assert_eq!(title_of(&"x".repeat(100)).chars().count(), 72);
        assert_eq!(title_of(" "), "Change Gitmur");
    }
}
