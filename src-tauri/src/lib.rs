//! Tauri shell for Gitmur: IPC commands, filesystem watcher, native menus.

mod agent;
mod commands;
mod forge_ctx;
mod menu;
mod merge;
mod state;
mod terminal;
mod watcher;

use tauri::{Emitter, Manager};

/// Apps opened from Finder get only the system PATH, without the git, gh, git-lfs and hook tools
/// that Homebrew and MacPorts install. Adds their folders in front, as a terminal would have them.
#[cfg(any(target_os = "macos", test))]
fn with_tool_dirs(path: &str, home: &str, exists: impl Fn(&str) -> bool) -> String {
    let local = format!("{home}/.local/bin");
    let wanted = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", local.as_str()];
    let present: Vec<&str> = path.split(':').filter(|d| !d.is_empty()).collect();
    let mut dirs: Vec<&str> = wanted.into_iter().filter(|d| !present.contains(d) && exists(d)).collect();
    dirs.extend(present);
    dirs.join(":")
}

/// Brings over what the window remembers (zoom, last repository, unsaved edits) from the folder
/// used under the app's former name.
fn adopt_former_webview(old: &std::path::Path, new: &std::path::Path) {
    let (from, to) = (old.join("localstorage"), new.join("localstorage"));
    if new.exists() || !from.is_dir() || std::fs::create_dir_all(&to).is_err() {
        return;
    }
    for entry in std::fs::read_dir(from).into_iter().flatten().flatten() {
        let _ = std::fs::copy(entry.path(), to.join(entry.file_name()));
    }
}

pub fn run() {
    #[cfg(target_os = "macos")]
    {
        let path = with_tool_dirs(&std::env::var("PATH").unwrap_or_default(), &std::env::var("HOME").unwrap_or_default(), |d| std::path::Path::new(d).is_dir());
        // SAFETY: nothing else has started yet, so no other thread can be reading the environment.
        unsafe { std::env::set_var("PATH", path) };
    }

    if let Some(data) = directories::BaseDirs::new().map(|d| d.data_local_dir().to_path_buf()) {
        adopt_former_webview(&data.join("dev.visor.app"), &data.join("dev.gitmur.app"));
    }

    let store = match gitmur_forge::Store::open_default() {
        Ok(s) => std::sync::Arc::new(s),
        Err(e) => {
            eprintln!("gitmur: cannot open the local store: {e}");
            std::process::exit(1);
        }
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state::AppState::new(store))
        .setup(|app| {
            let state = app.state::<state::AppState>();
            let recents = state.store.recent_repos().unwrap_or_default();
            app.set_menu(menu::build(app.handle(), &recents)?)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if menu::is_action(id) {
                let _ = app.emit("menu", id);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_repo,
            commands::init_repo,
            commands::clone_repo,
            commands::close_repo,
            commands::repo_info,
            commands::list_refs,
            commands::graph_chunk,
            commands::search_commits,
            commands::row_of_commit,
            commands::commit_detail,
            commands::commit_file_diff,
            commands::working_status,
            commands::working_diff,
            commands::ask_agent,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::open_file,
            commands::save_file,
            commands::stage,
            commands::unstage,
            commands::stage_lines,
            commands::unstage_lines,
            commands::commit,
            commands::last_commit_message,
            commands::list_stashes,
            commands::stash_file_diff,
            commands::conflict_file,
            commands::pick_conflict,
            commands::resolve_conflict,
            commands::rebase_todo,
            commands::plan,
            commands::execute,
            commands::journal,
            commands::accounts,
            commands::set_token,
            commands::remove_account,
            commands::import_gh_cli,
            commands::list_prs,
            commands::pr_detail,
            commands::pr_diff,
            commands::mark_pr_seen,
            commands::submit_review,
            commands::pr_comment,
            commands::list_issues,
            commands::issue_detail,
            commands::issue_comment,
            commands::set_issue_state,
            commands::launch_repo,
            commands::recent_repos,
            commands::get_settings,
            commands::save_settings,
            commands::pick_directory,
            commands::open_external,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gitmur");
}

#[cfg(test)]
mod tests {
    use super::with_tool_dirs;

    #[test]
    fn adds_missing_tool_dirs_once_and_only_if_they_exist() {
        let got = with_tool_dirs("/usr/bin:/usr/local/bin", "/Users/me", |d| d != "/opt/local/bin");
        assert_eq!(got, "/opt/homebrew/bin:/Users/me/.local/bin:/usr/bin:/usr/local/bin");
    }
}
