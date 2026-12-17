//! Opens a script in the user's own terminal program, apart from this app.

use std::path::Path;
use std::process::{Command, Stdio};

#[cfg(not(target_os = "macos"))]
use gitmur_model::Error;
use gitmur_model::Result;

fn spawn(program: &str, args: &[&str], script: &Path) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new(program);
    cmd.args(args).arg(script).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe; the terminal must outlive this app.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        })
    };
    let mut child = cmd.spawn()?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// macOS opens a `.command` file in the terminal chosen for them.
#[cfg(target_os = "macos")]
pub fn open_terminal(script: &Path) -> Result<()> {
    Ok(spawn("open", &[], script)?)
}

#[cfg(not(target_os = "macos"))]
pub fn open_terminal(script: &Path) -> Result<()> {
    let chosen = std::env::var("TERMINAL").unwrap_or_default();
    let known: [(&str, &[&str]); 10] = [
        (&chosen, &["-e"]),
        ("x-terminal-emulator", &["-e"]),
        ("ptyxis", &["--"]),
        ("gnome-terminal", &["--"]),
        ("konsole", &["-e"]),
        ("ghostty", &["-e"]),
        ("kitty", &[]),
        ("alacritty", &["-e"]),
        ("xfce4-terminal", &["-x"]),
        ("xterm", &["-e"]),
    ];
    for (program, args) in known.into_iter().filter(|(p, _)| !p.is_empty()) {
        match spawn(program, args, script) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::NotFound("a terminal to open; set TERMINAL to the one you use".into()))
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    #[test]
    fn runs_the_script_in_the_chosen_terminal() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("out");
        let script = dir.path().join("s");
        std::fs::write(&script, format!("#!/bin/sh\necho ran > '{}'\n", out.display())).unwrap();
        let fake = dir.path().join("term");
        std::fs::write(&fake, "#!/bin/sh\n[ \"$1\" = -e ] && exec sh \"$2\"\n").unwrap();
        for f in [&script, &fake] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(f, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        super::spawn(&fake.to_string_lossy(), &["-e"], &script).unwrap();
        for _ in 0..100 {
            if std::fs::read_to_string(&out).is_ok_and(|t| t == "ran\n") {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        panic!("the script did not run");
    }
}
