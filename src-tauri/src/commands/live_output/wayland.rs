//! What an app can't do for itself on Wayland: put its windows on a display,
//! and take the keys from one of them for another.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use gtk::glib::{self, Propagation};
use gtk::prelude::*;
use tauri::{Runtime, WebviewWindow};
use webkit2gtk::glib::Cast;

/// Cover the display at `index` in the list with the window, once it shows.
/// Wayland has no call that moves a window: the desktop drops the move and
/// opens the window where it likes, over the operator's own display. Asking
/// for full screen on one display is what it does take. False on X11, where
/// nothing is asked and the window is moved instead.
pub(super) fn cover<R: Runtime>(win: &WebviewWindow<R>, index: usize) -> bool {
    let Ok(index) = i32::try_from(index) else {
        return false;
    };
    on_wayland(win, move |window| {
        window.fullscreen_on_monitor(&window.display().default_screen(), index);
    })
}

/// Take the keys back for the window. Wayland refuses a window that asks for
/// them, unless the operator's last click or key was in the window that has
/// them now, and a screen that just opened has had neither. What a desktop
/// does do is give a new window the keys, and give them to its parent once it
/// closes. So this opens a child nobody can see and closes it when it has them.
/// False on X11, where asking works.
pub(super) fn take_keys<R: Runtime>(win: &WebviewWindow<R>) -> bool {
    on_wayland(win, |parent| {
        if !ROUNDS.another() {
            return;
        }
        let child = gtk::Window::new(gtk::WindowType::Toplevel);
        child.set_transient_for(Some(parent));
        child.set_decorated(false);
        child.set_default_size(1, 1);
        child.set_app_paintable(true);
        child.set_visual(WidgetExt::screen(&child).and_then(|s| s.rgba_visual()).as_ref());
        child.connect_focus_in_event(|child, _| {
            child.close();
            Propagation::Proceed
        });
        child.show();
        // A desktop may not give it the keys. It closes all the same.
        glib::timeout_add_local_once(Duration::from_secs(1), move || child.close());
    })
}

/// The main window has the keys.
pub(super) fn keys_taken() {
    ROUNDS.start_over();
}

/// Run `ask` on the window if it is on Wayland, and say whether it is. The
/// windows are GTK's, so this waits for the main thread.
fn on_wayland<R: Runtime>(
    win: &WebviewWindow<R>,
    ask: impl FnOnce(&gtk::Window) + Send + 'static,
) -> bool {
    let (tell, told) = mpsc::channel();
    let asked = win.with_webview(move |webview| {
        let window = webview
            .inner()
            .toplevel()
            .and_then(|top| top.downcast::<gtk::Window>().ok())
            .filter(|window| window.display().backend().is_wayland());
        if let Some(window) = &window {
            ask(window);
        }
        let _ = tell.send(window.is_some());
    });
    asked.is_ok() && told.recv().unwrap_or(false)
}

static ROUNDS: Rounds = Rounds(AtomicU32::new(0));

/// How often the keys were asked for since the main window last had them. A
/// desktop that gives them back to the screen instead would go round for ever.
pub(super) struct Rounds(pub(super) AtomicU32);

impl Rounds {
    const MOST: u32 = 3;

    pub(super) fn another(&self) -> bool {
        self.0.fetch_add(1, Ordering::Relaxed) < Self::MOST
    }

    pub(super) fn start_over(&self) {
        self.0.store(0, Ordering::Relaxed);
    }
}
