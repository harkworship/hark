//! Quit from the macOS app menu.
//!
//! The menu Tauri gives macOS has the system Quit item, which ends the app
//! at once. The main window's close handler never runs, so a change the page
//! has not saved yet, such as a desk edit still in its debounce, is lost.
//! Here Quit is a plain item that closes the main window instead. The page
//! saves on close, as it does for the close button, and the main window going
//! away ends the app (see `live_output::on_window_event`).
//!
//! Quit from the Dock, a logout or a shutdown never comes here, and Hark can
//! not hold them up: with Tauri 2.10 and tao 0.34, the system's `terminate:` goes
//! straight to `applicationWillTerminate`, which ends the event loop. Tauri
//! sends `RunEvent::Exit` then, not `ExitRequested`. The page hands each desk
//! change to the store at once (src/desks/persist.ts), and the store plugin
//! saves its open stores on `RunEvent::Exit`, so those exits keep the change.

use std::time::Duration;

use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind};
use tauri::{AppHandle, Manager, Runtime};

/// The id of Hark's own Quit item.
pub const QUIT_ID: &str = "hark-quit";

/// The page waits up to 2 s for its saves when the window closes
/// (`CLOSE_WAIT_MS` in src/desks/persist.ts). Quit ends the app this long after
/// asking, so a page that never answers can not keep Hark open.
pub const QUIT_WAIT: Duration = Duration::from_secs(5);

/// Tauri's default menu, with its Quit item swapped for Hark's own.
#[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only macOS has an app menu"))]
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    // On macOS the first submenu is the app menu, and Quit is its last item.
    let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() else {
        log::warn!("[quit] no app menu, so Quit stays the system one");
        return Ok(menu);
    };
    let items = app_menu.items()?;
    if !matches!(items.last(), Some(MenuItemKind::Predefined(_))) {
        log::warn!("[quit] the app menu does not end in Quit, so Quit stays the system one");
        return Ok(menu);
    }
    app_menu.remove_at(items.len() - 1)?;
    let name = &app.package_info().name;
    app_menu.append(&MenuItem::with_id(
        app,
        QUIT_ID,
        format!("Quit {name}"),
        true,
        Some("CmdOrCtrl+Q"),
    )?)?;
    Ok(menu)
}

#[expect(clippy::needless_pass_by_value, reason = "Tauri passes menu events by value")]
pub fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id() == QUIT_ID {
        quit(app);
    }
}

/// Close the main window, which saves and then ends the app. With no main
/// window, or if it does not close in time, end the app directly.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let closing = app
        .get_webview_window("main")
        .is_some_and(|main| main.close().inspect_err(|e| log::warn!("[quit] {e}")).is_ok());
    if !closing {
        app.exit(0);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        log::warn!("[quit] the main window did not close in time");
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quit_waits_longer_than_the_page_waits_for_its_saves() {
        let store = include_str!("../../src/desks/persist.ts");
        let ms: u64 = store
            .lines()
            .find_map(|l| l.strip_prefix("const CLOSE_WAIT_MS = "))
            .expect("CLOSE_WAIT_MS in src/desks/persist.ts")
            .trim()
            .parse()
            .unwrap();
        // A second to spare for the close itself.
        assert!(QUIT_WAIT >= Duration::from_millis(ms) + Duration::from_secs(1), "{ms} ms");
    }
}
