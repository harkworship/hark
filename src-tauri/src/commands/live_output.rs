#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Live output and stage display windows.
//!
//! Rust holds the current content. The control window pushes it with
//! [`set_live_output`], and every window gets `live-output-changed`. A window
//! that opens later pulls the current value with [`get_live_output`], so it
//! renders at once without a handshake.
//!
//! Both windows are declared in `tauri.conf.json` and load their own small
//! entries, `output.html` and `stage.html`. [`show_live_output`] covers the
//! chosen monitor with a borderless window, and [`hide_live_output`] hides it
//! but keeps it alive so showing it again is instant.

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Monitor};

/// Tauri window label for the operator window (tauri.conf.json).
const MAIN_LABEL: &str = "main";

/// Tauri window label for the main live output window.
const LIVE_LABEL: &str = "live-output";

/// Event broadcast to all windows whenever the live content changes.
const LIVE_CHANGED_EVENT: &str = "live-output-changed";

/// Tauri window label for the stage display, the confidence monitor.
const STAGE_LABEL: &str = "stage-display";

/// Event broadcast to all windows whenever the stage data changes. That data is
/// the next slide and the operator message.
const STAGE_CHANGED_EVENT: &str = "stage-data-changed";

/// What the live output should render. The backend holds the source of truth.
#[derive(Default)]
pub struct LiveOutputState {
    payload: Option<Value>,
}

/// Store the current live payload, `{ theme, verse }`, and broadcast it to all
/// windows so the output window updates.
#[tauri::command]
pub fn set_live_output(
    app: AppHandle,
    state: tauri::State<'_, Mutex<LiveOutputState>>,
    payload: Value,
) -> Result<(), String> {
    {
        let mut s = state.lock().map_err(|e| e.to_string())?;
        s.payload = Some(payload.clone());
    }
    app.emit(LIVE_CHANGED_EVENT, payload)
        .map_err(|e| e.to_string())
}

/// Return the current live payload, or null, so a newly opened output window can
/// render right away instead of waiting for the next change.
#[tauri::command]
pub fn get_live_output(
    state: tauri::State<'_, Mutex<LiveOutputState>>,
) -> Result<Option<Value>, String> {
    let s = state.lock().map_err(|e| e.to_string())?;
    Ok(s.payload.clone())
}

/// The stage display's extras, the next slide preview and the operator message.
/// It works like the live payload. The backend stores and broadcasts it, so a
/// newly opened stage window pulls the current data with no race.
#[derive(Default)]
pub struct StageDataState {
    payload: Option<Value>,
}

/// Store the current stage data, `{ next, message }`, and broadcast it.
#[tauri::command]
pub fn set_stage_data(
    app: AppHandle,
    state: tauri::State<'_, Mutex<StageDataState>>,
    payload: Value,
) -> Result<(), String> {
    {
        let mut s = state.lock().map_err(|e| e.to_string())?;
        s.payload = Some(payload.clone());
    }
    app.emit(STAGE_CHANGED_EVENT, payload)
        .map_err(|e| e.to_string())
}

/// Return the current stage data, or null, for a newly opened stage window.
#[tauri::command]
pub fn get_stage_data(
    state: tauri::State<'_, Mutex<StageDataState>>,
) -> Result<Option<Value>, String> {
    let s = state.lock().map_err(|e| e.to_string())?;
    Ok(s.payload.clone())
}

/// A display, in the shape the frontend's `availableMonitors` gives. A pick
/// names its display this way, since an index can point at another display
/// once the list changes.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub struct Display {
    name: Option<String>,
    position: Point,
    size: Extent,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
struct Extent {
    width: u32,
    height: u32,
}

impl From<&Monitor> for Display {
    fn from(m: &Monitor) -> Self {
        Self {
            name: m.name().cloned(),
            position: Point {
                x: m.position().x,
                y: m.position().y,
            },
            size: Extent {
                width: m.size().width,
                height: m.size().height,
            },
        }
    }
}

/// Where a shown screen window went, so the frontend can check it before it
/// says a screen is back.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    /// The requested display existed. When false, the window went to the
    /// primary or first display instead.
    chosen: bool,
    /// The display the window was put on.
    display: Option<Display>,
    /// Where that display is in the list now.
    index: Option<usize>,
    /// The display the window reports it is on after the move, read back.
    on: Option<Display>,
}

/// Where `want` is in `list`. A display that is gone, or that two displays
/// now match, is refused, so a window never goes to a display that only took
/// the chosen one's place in the list.
fn match_display(list: &[Display], want: &Display) -> Result<usize, String> {
    let mut found = list
        .iter()
        .enumerate()
        .filter(|(_, d)| *d == want)
        .map(|(i, _)| i);
    match (found.next(), found.next()) {
        (Some(i), None) => Ok(i),
        (None, _) => Err("That display isn't connected now. Choose the screen again.".into()),
        (Some(_), Some(_)) => {
            Err("Two displays match that choice. Choose the screen again.".into())
        }
    }
}

/// How many times the window's display is read back after a move.
const READ_BACK_TRIES: u32 = 10;

/// The wait between read-backs, so about a second in all.
const READ_BACK_WAIT: Duration = Duration::from_millis(100);

/// Read the window's display until it reports `target`, at most `tries` times,
/// calling `pause` between reads. On macOS and Linux a move is only queued, so
/// the first read can still give the old display. Returns the last answer:
/// `target` once it lands, or what the window reported last, or None when the
/// system never says (Wayland).
fn read_back(
    target: Option<&Display>,
    tries: u32,
    mut read: impl FnMut() -> Option<Display>,
    mut pause: impl FnMut(),
) -> Option<Display> {
    let mut last = None;
    for i in 0..tries {
        if i > 0 {
            pause();
        }
        last = read();
        if target.is_none() || last.as_ref() == target {
            break;
        }
    }
    last
}

/// Show a fullscreen window from `tauri.conf.json` on the chosen monitor.
///
/// The windows are declared hidden and borderless in tauri.conf.json, so Tauri
/// creates them the same way as the main window. They load from the dev server
/// in dev and the asset protocol in prod, and get the IPC bridge. Secondary
/// windows created at runtime render white under `tauri dev`, so this only
/// positions and shows the declared one.
///
/// With `display`, the window goes to that display wherever it now is in the
/// list, and is refused before anything moves when it is gone or ambiguous.
/// Otherwise it covers the monitor at `monitor_index`, or the primary one, or
/// the first one, using physical geometry. It stays a borderless window instead of
/// exclusive fullscreen because Windows minimizes exclusive fullscreen windows
/// when they lose focus.
///
/// A failed move or resize is an error. The returned [`Placement`] says which
/// display was used and which one the window reports after the move. The
/// commands that call this are async, so the event loop runs the queued move
/// while the read-back waits.
fn show_fullscreen_window(
    app: &AppHandle,
    label: &str,
    monitor_index: Option<usize>,
    display: Option<&Display>,
) -> Result<Placement, String> {
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("'{label}' window not found"))?;

    let monitors = app.available_monitors().unwrap_or_default();
    let listed: Vec<Display> = monitors.iter().map(Display::from).collect();
    let at = match display {
        Some(want) => Some(match_display(&listed, want)?),
        None => monitor_index.filter(|i| *i < monitors.len()),
    };
    let chosen = at.is_some();
    let monitor = at
        .map(|i| monitors[i].clone())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned());
    let index = monitor.as_ref().and_then(|m| {
        let d = Display::from(m);
        listed.iter().position(|o| *o == d)
    });
    if let Some(m) = &monitor {
        let pos = m.position();
        let size = m.size();
        win.set_position(tauri::PhysicalPosition { x: pos.x, y: pos.y })
            .map_err(|e| format!("Couldn't move the window: {e}"))?;
        win.set_size(tauri::PhysicalSize {
            width: size.width,
            height: size.height,
        })
        .map_err(|e| format!("Couldn't size the window: {e}"))?;
    }

    let _ = win.unminimize();
    win.show().map_err(|e| e.to_string())?;
    let target = monitor.as_ref().map(Display::from);
    let on = read_back(
        target.as_ref(),
        READ_BACK_TRIES,
        || {
            win.current_monitor()
                .ok()
                .flatten()
                .as_ref()
                .map(Display::from)
        },
        || std::thread::sleep(READ_BACK_WAIT),
    );
    let placement = Placement {
        chosen,
        display: target,
        index,
        on,
    };
    // Operator keys live in the main window. A screen on its own display
    // hands focus straight back; one covering the operator's display keeps
    // it, so Esc can hide it.
    let main = app.get_webview_window(MAIN_LABEL);
    let shares_display = match (&main, &monitor) {
        (Some(main), Some(m)) => main
            .current_monitor()
            .ok()
            .flatten()
            .is_some_and(|cur| cur.position() == m.position()),
        _ => true,
    };
    if shares_display {
        let _ = win.set_focus();
    } else if let Some(main) = main {
        let _ = main.set_focus();
    }
    Ok(placement)
}

/// Show the fullscreen live output window. It goes on the primary monitor
/// unless `display` or `monitor_index` picks another one.
#[tauri::command]
pub async fn show_live_output(
    app: AppHandle,
    monitor_index: Option<usize>,
    display: Option<Display>,
) -> Result<Placement, String> {
    show_off_loop(app, LIVE_LABEL, monitor_index, display).await
}

/// Show a screen window on the blocking pool. The move is only queued on the
/// event loop, so the read-back waits between tries, and that wait must
/// neither hold the event loop nor an async worker.
async fn show_off_loop(
    app: AppHandle,
    label: &'static str,
    monitor_index: Option<usize>,
    display: Option<Display>,
) -> Result<Placement, String> {
    tauri::async_runtime::spawn_blocking(move || {
        show_fullscreen_window(&app, label, monitor_index, display.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Hide the live output window. It stays alive so showing it again is instant.
#[tauri::command]
pub fn hide_live_output(app: AppHandle) -> Result<(), String> {
    hide_screen(&app, LIVE_LABEL)
}

/// Event the main window listens to so its open state follows a screen
/// window, whoever hid it.
const HIDDEN_EVENT: &str = "screen-hidden";

/// The name the frontend uses for a screen window.
fn screen_name(label: &str) -> Option<&'static str> {
    match label {
        LIVE_LABEL => Some("live"),
        STAGE_LABEL => Some("stage"),
        _ => None,
    }
}

/// Hide a screen window, then tell the main window. Nothing is announced when
/// the hide fails, so the main window never shows a visible screen as hidden.
fn hide_screen(app: &AppHandle, label: &str) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(label) {
        win.hide().map_err(|e| e.to_string())?;
    }
    if let Some(screen) = screen_name(label) {
        let _ = app.emit(HIDDEN_EVENT, screen);
    }
    Ok(())
}

/// Keep the screen windows alive when the OS asks to close them (Alt+F4, the
/// window menu). A destroyed window cannot be shown again, so hide it instead.
/// Closing the main window quits Hark, so hidden screens and the microphone
/// never outlive the operator's window.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } if screen_name(window.label()).is_some() => {
            api.prevent_close();
            let _ = hide_screen(window.app_handle(), window.label());
        }
        tauri::WindowEvent::Destroyed if window.label() == MAIN_LABEL => {
            window.app_handle().exit(0);
        }
        _ => {}
    }
}

/// Whether the live output window exists and is visible.
#[tauri::command]
pub fn live_output_is_open(app: AppHandle) -> bool {
    app.get_webview_window(LIVE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Show the stage display window, the confidence monitor.
#[tauri::command]
pub async fn show_stage_display(
    app: AppHandle,
    monitor_index: Option<usize>,
    display: Option<Display>,
) -> Result<Placement, String> {
    show_off_loop(app, STAGE_LABEL, monitor_index, display).await
}

/// Hide the stage display window. It stays alive so showing it again is instant.
#[tauri::command]
pub fn hide_stage_display(app: AppHandle) -> Result<(), String> {
    hide_screen(&app, STAGE_LABEL)
}

/// Whether the stage display window exists and is visible.
#[tauri::command]
pub fn stage_display_is_open(app: AppHandle) -> bool {
    app.get_webview_window(STAGE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn display(name: Option<&str>, x: i32) -> Display {
        Display {
            name: name.map(String::from),
            position: Point { x, y: 0 },
            size: Extent {
                width: 1920,
                height: 1080,
            },
        }
    }

    #[test]
    fn a_pick_is_found_where_it_is_now() {
        let projector = display(Some("Epson"), 1920);
        let list = [display(Some("Built-in"), 0), projector.clone()];
        assert_eq!(match_display(&list, &projector), Ok(1));
        // The laptop panel went: the projector is first in the list now.
        assert_eq!(match_display(&list[1..], &projector), Ok(0));
    }

    #[test]
    fn a_gone_display_is_refused() {
        let list = [display(Some("Built-in"), 0), display(Some("Samsung"), 1920)];
        let err = match_display(&list, &display(Some("Epson"), 1920)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    #[test]
    fn two_matching_displays_are_refused() {
        let twin = display(None, 0);
        let list = [twin.clone(), twin.clone()];
        let err = match_display(&list, &twin).unwrap_err();
        assert!(err.contains("Two displays"), "{err}");
    }

    #[test]
    fn the_read_back_waits_for_a_queued_move() {
        let old = display(Some("Built-in"), 0);
        let new = display(Some("Epson"), 1920);
        let mut answers = vec![Some(old.clone()), Some(new.clone())].into_iter();
        let mut waits = 0;
        let on = read_back(Some(&new), 10, || answers.next().flatten(), || waits += 1);
        assert_eq!(on, Some(new));
        assert_eq!(waits, 1);
    }

    #[test]
    fn the_read_back_gives_up_with_the_last_answer() {
        let old = display(Some("Built-in"), 0);
        let new = display(Some("Epson"), 1920);
        let mut reads = 0;
        let on = read_back(
            Some(&new),
            3,
            || {
                reads += 1;
                Some(old.clone())
            },
            || {},
        );
        assert_eq!(on, Some(old));
        assert_eq!(reads, 3);
    }

    #[test]
    fn the_read_back_keeps_none_when_the_system_never_says() {
        let new = display(Some("Epson"), 1920);
        assert_eq!(read_back(Some(&new), 3, || None, || {}), None);
    }
}
