#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Live output (projector) — reimagined flow.
//!
//! Design goals (replaces the old separate `broadcast-output.html` window +
//! frontend→frontend event push, which 404'd and raced):
//!
//! * **Single source of truth in Rust.** The control UI pushes the current
//!   `{ theme, verse }` JSON via [`set_live_output`]; we store it and broadcast
//!   `live-output-changed` to every window. A freshly-opened output window pulls
//!   the current value via [`get_live_output`] so it renders immediately with no
//!   handshake/timing race.
//! * **Output is a route in the main app.** The window loads `index.html?view=output`
//!   — the same proven entry the main window uses — so there is no separate HTML
//!   file whose URL can fail to resolve.
//! * **Fullscreen toggle.** [`show_live_output`] opens a borderless fullscreen
//!   window on the chosen monitor (primary by default); [`hide_live_output`] hides
//!   it (kept alive for instant re-show).

use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

/// Tauri window label for the main live-output window.
const LIVE_LABEL: &str = "live-output";

/// Event broadcast to all windows whenever the live content changes.
const LIVE_CHANGED_EVENT: &str = "live-output-changed";

/// Tauri window label for the stage-display (confidence monitor) window.
const STAGE_LABEL: &str = "stage-display";

/// Event broadcast to all windows whenever the stage data (next slide + operator
/// message) changes.
const STAGE_CHANGED_EVENT: &str = "stage-data-changed";

/// Backend-held source of truth for what the live output should render.
#[derive(Default)]
pub struct LiveOutputState {
    payload: Option<Value>,
}

/// Store the current live payload (`{ theme, verse }`) and broadcast it to all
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

/// Return the current live payload (or null) so a newly-opened output window can
/// render immediately without waiting for the next change.
#[tauri::command]
pub fn get_live_output(
    state: tauri::State<'_, Mutex<LiveOutputState>>,
) -> Result<Option<Value>, String> {
    let s = state.lock().map_err(|e| e.to_string())?;
    Ok(s.payload.clone())
}

/// Backend-held source of truth for the stage display's extras — the next slide
/// preview and the operator message. Same store-and-broadcast pattern as the live
/// payload, so a freshly-opened stage window pulls current data with no race.
#[derive(Default)]
pub struct StageDataState {
    payload: Option<Value>,
}

/// Store the current stage data (`{ next, message }`) and broadcast it.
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

/// Return the current stage data (or null) for a newly-opened stage window.
#[tauri::command]
pub fn get_stage_data(
    state: tauri::State<'_, Mutex<StageDataState>>,
) -> Result<Option<Value>, String> {
    let s = state.lock().map_err(|e| e.to_string())?;
    Ok(s.payload.clone())
}

/// Open (or reveal) a pre-declared fullscreen window on the chosen monitor.
///
/// Windows are declared in tauri.conf.json (hidden, borderless) so Tauri creates
/// them exactly like the main window — loaded from the dev server in dev / asset
/// protocol in prod, with the IPC bridge injected. Runtime-created secondary
/// windows render white under `tauri dev`, so we never create them here — we just
/// position + reveal the pre-declared one. Covers the chosen monitor (requested
/// index, else primary, else first) using physical geometry — borderless, NOT
/// exclusive fullscreen (which Windows auto-minimizes on focus loss).
fn show_fullscreen_window(
    app: &AppHandle,
    label: &str,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("'{label}' window not found"))?;

    let monitors = app.available_monitors().unwrap_or_default();
    let monitor = monitor_index
        .and_then(|i| monitors.get(i).cloned())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned());
    if let Some(m) = &monitor {
        let pos = m.position();
        let size = m.size();
        let _ = win.set_position(tauri::PhysicalPosition { x: pos.x, y: pos.y });
        let _ = win.set_size(tauri::PhysicalSize {
            width: size.width,
            height: size.height,
        });
    }

    let _ = win.unminimize();
    win.show().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

/// Open (or reveal) the fullscreen live-output window. Defaults to the primary
/// monitor; pass `monitor_index` to target a specific display.
#[tauri::command]
pub fn show_live_output(app: AppHandle, monitor_index: Option<usize>) -> Result<(), String> {
    show_fullscreen_window(&app, LIVE_LABEL, monitor_index)
}

/// Hide the live-output window (kept alive so re-showing is instant).
#[tauri::command]
pub fn hide_live_output(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LIVE_LABEL) {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Whether the live-output window currently exists and is visible.
#[tauri::command]
pub fn live_output_is_open(app: AppHandle) -> bool {
    app.get_webview_window(LIVE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Open (or reveal) the stage-display (confidence monitor) window.
#[tauri::command]
pub fn show_stage_display(app: AppHandle, monitor_index: Option<usize>) -> Result<(), String> {
    show_fullscreen_window(&app, STAGE_LABEL, monitor_index)
}

/// Hide the stage-display window (kept alive so re-showing is instant).
#[tauri::command]
pub fn hide_stage_display(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(STAGE_LABEL) {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Whether the stage-display window currently exists and is visible.
#[tauri::command]
pub fn stage_display_is_open(app: AppHandle) -> bool {
    app.get_webview_window(STAGE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}
