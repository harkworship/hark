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

use serde::Serialize;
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

/// A display, in the shape the frontend's `availableMonitors` gives.
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Display {
    name: Option<String>,
    position: Point,
    size: Extent,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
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
    /// The display the window reports it is on after the move, read back.
    on: Option<Display>,
}

/// Show a fullscreen window from `tauri.conf.json` on the chosen monitor.
///
/// The windows are declared hidden and borderless in tauri.conf.json, so Tauri
/// creates them the same way as the main window. They load from the dev server
/// in dev and the asset protocol in prod, and get the IPC bridge. Secondary
/// windows created at runtime render white under `tauri dev`, so this only
/// positions and shows the declared one.
///
/// The window covers the requested monitor, or the primary one, or the first
/// one, using physical geometry. It stays a borderless window instead of
/// exclusive fullscreen because Windows minimizes exclusive fullscreen windows
/// when they lose focus.
///
/// A failed move or resize is an error. The returned [`Placement`] says which
/// display was used and which one the window reports after the move.
fn show_fullscreen_window(
    app: &AppHandle,
    label: &str,
    monitor_index: Option<usize>,
) -> Result<Placement, String> {
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("'{label}' window not found"))?;

    let monitors = app.available_monitors().unwrap_or_default();
    let requested = monitor_index.and_then(|i| monitors.get(i).cloned());
    let chosen = requested.is_some();
    let monitor = requested
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned());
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
    let placement = Placement {
        chosen,
        display: monitor.as_ref().map(Display::from),
        on: win
            .current_monitor()
            .ok()
            .flatten()
            .as_ref()
            .map(Display::from),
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
/// unless `monitor_index` picks another display.
#[tauri::command]
pub fn show_live_output(app: AppHandle, monitor_index: Option<usize>) -> Result<Placement, String> {
    show_fullscreen_window(&app, LIVE_LABEL, monitor_index)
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
pub fn show_stage_display(
    app: AppHandle,
    monitor_index: Option<usize>,
) -> Result<Placement, String> {
    show_fullscreen_window(&app, STAGE_LABEL, monitor_index)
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
