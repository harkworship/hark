//! Closing Hark: the main window's close button, and Quit in the macOS app menu.
//!
//! The page saves before the main window goes, so Tauri leaves the window open until the
//! page says so. A page that has crashed never does, and the close button then did
//! nothing. So the page has a few seconds to say it heard, and Hark ends without it if it
//! doesn't.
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

/// Hark ends this long after a close is asked for, so a page that never answers can
/// not keep it open. The page answers (`close_heard`) before it saves. If that
/// answer is lost, its 2 s wait on the desks still fits (`CLOSE_WAIT_MS` in
/// src/components/studio/save-on-close.ts).
pub const QUIT_WAIT: Duration = Duration::from_secs(5);

/// How many closes were asked for, and which was the last the page answered.
#[derive(Default)]
pub struct Quitting {
    asked: AtomicU64,
    answered: AtomicU64,
}

impl Quitting {
    fn ask(&self) -> u64 {
        self.asked.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Pressing the button again doesn't start the wait over.
    fn is_unanswered(&self, close: u64) -> bool {
        self.answered.load(Ordering::SeqCst) < close
    }
}

/// The page has the close and will see it through. It may be asking the operator whether
/// to quit, which can take longer than `QUIT_WAIT`, and they may say no.
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn close_heard(quitting: State<'_, Quitting>) {
    quitting.answered.store(quitting.asked.load(Ordering::SeqCst), Ordering::SeqCst);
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
/// window, end the app directly.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let closing = app
        .get_webview_window("main")
        .is_some_and(|main| main.close().inspect_err(|e| log::warn!("[quit] {e}")).is_ok());
    if !closing {
        app.exit(0);
    }
}

/// The main window was asked to close. End Hark if its page does not answer in time.
pub fn close_asked<R: Runtime>(app: &AppHandle<R>) {
    let asked = app.state::<Quitting>().ask();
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

        // Pressing again and again doesn't put the end off.
        quitting.ask();
        assert!(quitting.is_unanswered(second));
    }

    #[test]
    fn the_close_button_does_not_wait_for_a_page_that_has_crashed() {
        let app = crate::test_app::hark();
        app.manage(Quitting::default());
        let main = crate::test_app::window(&app, "main");
        let hark = app.handle().clone();
        app.run(move |_, event| match event {
            tauri::RunEvent::Ready => main.close().unwrap(),
            // Tauri's stand-in windows only tell the app, so tell the handler from here.
            tauri::RunEvent::WindowEvent { event, .. } => {
                crate::commands::live_output::on_window_event(&main.as_ref().window(), &event);
            }
            _ => {}
        });
        let quitting = hark.state::<Quitting>();
        assert_eq!(quitting.asked.load(Ordering::SeqCst), 1);
        assert!(quitting.is_unanswered(1));
        // Answered now, so the wait this started has nothing to end.
        close_heard(hark.state());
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
