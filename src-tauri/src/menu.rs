//! Native menus. Custom items emit the `menu` event with their id as a string payload.
//!
//! Ids: `file.open`, `file.clone`, `file.recent:<path>`, `app.settings`,
//! `view.bay.1` .. `view.bay.6`, `help.shortcuts`.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};
use gitmur_model::model::RecentRepo;

const PREFIXES: &[&str] = &["file.", "app.", "view.", "help."];
const MAX_RECENT: usize = 10;

pub fn is_action(id: &str) -> bool {
    PREFIXES.iter().any(|p| id.starts_with(p))
}

/// Cmd shortcuts are free on macOS. Elsewhere the menu would take Ctrl+O, Ctrl+C and friends away
/// from the terminal, so the UI handles those keys itself.
fn menu_key(key: &'static str) -> Option<&'static str> {
    cfg!(target_os = "macos").then_some(key)
}

pub fn build<R: Runtime>(app: &AppHandle<R>, recents: &[RecentRepo]) -> tauri::Result<Menu<R>> {
    let item = |id: &str, text: &str, accel: Option<&str>| MenuItem::with_id(app, id, text, true, accel);

    let recent = Submenu::new(app, "Open Recent", !recents.is_empty())?;
    for r in recents.iter().take(MAX_RECENT) {
        let label = if r.name.is_empty() { r.path.as_str() } else { r.name.as_str() };
        recent.append(&MenuItem::with_id(app, format!("file.recent:{}", r.path), label, true, None::<&str>)?)?;
    }

    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("file.open", "Open Repository...", menu_key("CmdOrCtrl+O"))?,
            &item("file.clone", "Clone Repository...", menu_key("CmdOrCtrl+Shift+O"))?,
            &recent,
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::separator(app)?,
            #[cfg(not(target_os = "macos"))]
            &item("app.settings", "Settings", menu_key("CmdOrCtrl+,"))?,
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::quit(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let bays = [
        ("view.bay.1", "History", "CmdOrCtrl+1"),
        ("view.bay.2", "Changes", "CmdOrCtrl+2"),
        ("view.bay.3", "Pull Requests", "CmdOrCtrl+3"),
        ("view.bay.4", "Issues", "CmdOrCtrl+4"),
        ("view.bay.5", "Stash", "CmdOrCtrl+5"),
        ("view.bay.6", "Branches", "CmdOrCtrl+6"),
    ];
    let view = Submenu::new(app, "View", true)?;
    for (id, text, accel) in bays {
        view.append(&item(id, text, menu_key(accel))?)?;
    }
    view.append(&PredefinedMenuItem::separator(app)?)?;
    view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;

    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?],
    )?;

    let help = Submenu::with_items(app, "Help", true, &[&item("help.shortcuts", "Keyboard Shortcuts", None)?])?;

    #[cfg(target_os = "macos")]
    let app_menu = {
        let name = app.package_info().name.clone();
        Submenu::with_items(
            app,
            name,
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &PredefinedMenuItem::separator(app)?,
                &item("app.settings", "Settings...", Some("CmdOrCtrl+,"))?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::services(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?
    };
    Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &app_menu,
            &file,
            #[cfg(target_os = "macos")]
            &edit,
            &view,
            &window,
            &help,
        ],
    )
}
