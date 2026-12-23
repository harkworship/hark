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
//! change to the store at once (src/desks/persist.ts), and Hark saves every open
//! store on `RunEvent::Exit` (`saved_files.rs`), so those exits keep the change.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind};
use tauri::{AppHandle, Manager, Runtime, State};

/// The id of Hark's own Quit item.
pub const QUIT_ID: &str = "hark-quit";

/// Quit ends the app this long after asking, so a page that never answers can
/// not keep Hark open. The page answers (`close_heard`) before it saves. If that
/// answer is lost, its 2 s wait on the desks still fits (`CLOSE_WAIT_MS` in
/// src/components/studio/save-on-close.ts).
pub const QUIT_WAIT: Duration = Duration::from_secs(5);

/// The last Quit the page hasn't answered yet, by number. 0 once it has.
#[derive(Default)]
pub struct Quitting {
    asked: AtomicU64,
    unanswered: AtomicU64,
}

impl Quitting {
    fn ask(&self) -> u64 {
        let quit = self.asked.fetch_add(1, Ordering::SeqCst) + 1;
        self.unanswered.store(quit, Ordering::SeqCst);
        quit
    }

    fn is_unanswered(&self, quit: u64) -> bool {
        self.unanswered.load(Ordering::SeqCst) == quit
    }
}

/// The page has the close and will see it through. It may be asking the operator whether
/// to quit, which can take longer than `QUIT_WAIT`, and they may say no.
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn close_heard(quitting: State<'_, Quitting>) {
    quitting.unanswered.store(0, Ordering::SeqCst);
}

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
/// window, or if the page does not answer in time, end the app directly.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let asked = app.state::<Quitting>().ask();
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
        if app.state::<Quitting>().is_unanswered(asked) {
            log::warn!("[quit] the main window did not answer in time");
            app.exit(0);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quit_the_page_answered_is_not_forced() {
        let app = crate::test_app::hark();
        app.manage(Quitting::default());
        let quitting = app.state::<Quitting>();
        let first = quitting.ask();
        assert!(quitting.is_unanswered(first));
        // The page asks "Quit without saving?", and the operator says no.
        close_heard(app.state());
        assert!(!quitting.is_unanswered(first));

        // The page has since stopped answering. The next Quit still works.
        let second = quitting.ask();
        assert!(quitting.is_unanswered(second));
        assert!(!quitting.is_unanswered(first));
    }

    #[test]
    fn quit_waits_longer_than_the_page_waits_for_the_desks() {
        let page = include_str!("../../src/components/studio/save-on-close.ts");
        let ms: u64 = page
            .lines()
            .find_map(|l| l.strip_prefix("const CLOSE_WAIT_MS = "))
            .expect("CLOSE_WAIT_MS in src/components/studio/save-on-close.ts")
            .trim()
            .parse()
            .unwrap();
        // A second to spare for the close itself.
        assert!(QUIT_WAIT >= Duration::from_millis(ms) + Duration::from_secs(1), "{ms} ms");
    }
}
