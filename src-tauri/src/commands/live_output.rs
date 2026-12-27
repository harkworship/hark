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

mod displays;
pub mod restart;
mod showing;
#[cfg(target_os = "linux")]
mod wayland;

use std::future::Future;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{AppHandle, Emitter, Manager, Monitor, Runtime, WebviewWindow};

use crate::state::lock_or_recover;
use displays::{choose_display, Display, Pick};
use showing::{
    confirm_shown, guard, look_where_it_landed, read_back_unless_hidden, show_unless_hidden, Shown,
    READ_BACK_TRIES, READ_BACK_WAIT,
};

/// Tauri window label for the operator window (tauri.conf.json).
const MAIN_LABEL: &str = "main";

/// Tauri window label for the main live output window.
pub(crate) const LIVE_LABEL: &str = "live-output";

/// Event broadcast to all windows whenever the live content changes.
const LIVE_CHANGED_EVENT: &str = "live-output-changed";

/// Tauri window label for the stage display, the confidence monitor.
const STAGE_LABEL: &str = "stage-display";

/// Event broadcast to all windows whenever the stage data changes. That data is
/// the next slide and the operator message.
const STAGE_CHANGED_EVENT: &str = "stage-data-changed";
const ALERT_CHANGED_EVENT: &str = "alert-changed";

/// What the live output should render. The backend holds the source of truth.
#[derive(Default)]
pub struct LiveOutputState {
    payload: Option<Value>,
}

/// Store the current live payload, `{ theme, verse }`, and broadcast it to all
/// windows so the output window updates.
#[tauri::command]
pub fn set_live_output<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, Mutex<LiveOutputState>>,
    payload: Value,
) -> Result<(), String> {
    lock_or_recover(&state).payload = Some(payload.clone());
    app.emit(LIVE_CHANGED_EVENT, payload)
        .map_err(|e| e.to_string())
}

/// Return the current live payload, or null, so a newly opened output window can
/// render right away instead of waiting for the next change.
#[tauri::command]
pub fn get_live_output(state: tauri::State<'_, Mutex<LiveOutputState>>) -> Option<Value> {
    lock_or_recover(&state).payload.clone()
}

/// The live payload and the stage data as text, so a sweep of unused deck
/// pictures keeps what the outputs still show.
pub fn shown_text<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    let mut out = Vec::new();
    let live = app.state::<Mutex<LiveOutputState>>();
    out.extend(lock_or_recover(&live).payload.iter().map(Value::to_string));
    let stage = app.state::<Mutex<StageDataState>>();
    out.extend(lock_or_recover(&stage).payload.iter().map(Value::to_string));
    out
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
pub fn set_stage_data<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, Mutex<StageDataState>>,
    payload: Value,
) -> Result<(), String> {
    lock_or_recover(&state).payload = Some(payload.clone());
    app.emit(STAGE_CHANGED_EVENT, payload)
        .map_err(|e| e.to_string())
}

/// Return the current stage data, or null, for a newly opened stage window.
#[tauri::command]
pub fn get_stage_data(state: tauri::State<'_, Mutex<StageDataState>>) -> Option<Value> {
    lock_or_recover(&state).payload.clone()
}

/// The words over the room's screen, or none. Kept here like the stage data, so a room
/// window or a main window that loads again finds the alert that is still up.
#[derive(Default)]
pub struct AlertState {
    alert: Option<Value>,
}

/// Put up an alert, or take it down with null.
#[tauri::command]
pub fn set_alert<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, Mutex<AlertState>>,
    alert: Option<Value>,
) -> Result<(), String> {
    lock_or_recover(&state).alert.clone_from(&alert);
    app.emit(ALERT_CHANGED_EVENT, alert)
        .map_err(|e| e.to_string())
}

/// Return the alert that is up, or null.
#[tauri::command]
pub fn get_alert(state: tauri::State<'_, Mutex<AlertState>>) -> Option<Value> {
    lock_or_recover(&state).alert.clone()
}

/// Where a shown screen window went, so the frontend can check it before it
/// says a screen is back. `display` is the display as it is now, which a
/// pick that moved since may no longer match field for field.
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
    /// The window is still being read back, as after a plain Show. What it
    /// reported is asked for afterwards, with the `shown_on` commands.
    checking: bool,
    /// A hide came in while this show ran, so the window stays hidden.
    hidden: bool,
}

/// Why a screen can't go on the display the other screen window covers. The
/// one shown last would hide the other, and the room would see the stage.
fn share_refusal(label: &str, displays: usize) -> &'static str {
    if displays < 2 {
        "Main and Stage each need a display of their own, and only one is connected. Connect another display to use both."
    } else if label == STAGE_LABEL {
        "Main is already on that display. Main and Stage each need a display of their own, so pick another one for Stage in Set up screens."
    } else {
        "Stage is already on that display. Main and Stage each need a display of their own, so pick another one for Main in Set up screens, or turn Stage off."
    }
}

/// Where a display is, which no two that are on share.
fn place(monitor: Option<&Monitor>) -> Option<(i32, i32)> {
    monitor.map(|m| (m.position().x, m.position().y))
}

/// Whether a screen is on a display apart from the operator's. When it can't
/// be told, the screen may cover the operator's display.
fn apart(desk: Option<(i32, i32)>, screen: Option<(i32, i32)>) -> bool {
    desk.is_some() && screen.is_some() && desk != screen
}

/// Give the keys back when a click or Alt+Tab lands on a screen window on a
/// display of its own. There the operator's next Esc would turn the room's
/// screen off, and no other key would do anything.
fn hand_back_focus<R: Runtime>(screen: &tauri::Window<R>) {
    let Some(main) = screen.app_handle().get_webview_window(MAIN_LABEL) else {
        return;
    };
    if main.is_minimized().unwrap_or(true) {
        return;
    }
    let desk = main.current_monitor().ok().flatten();
    let on = screen.current_monitor().ok().flatten();
    if apart(place(desk.as_ref()), place(on.as_ref())) {
        take_keys(&main);
    }
}

/// Give the main window the keys that one of Hark's other windows has.
fn take_keys<R: Runtime>(main: &WebviewWindow<R>) {
    #[cfg(target_os = "linux")]
    if wayland::take_keys(main) {
        return;
    }
    let _ = main.set_focus();
}

/// Give focus to the window that needs the keys once a screen is shown.
/// Operator keys live in the main window, so a screen on its own display hands
/// focus straight back. One covering the operator's display keeps it, so Esc
/// can hide it.
fn settle_focus<R: Runtime>(app: &AppHandle<R>, win: &WebviewWindow<R>, monitor: Option<&Monitor>) {
    let main = app.get_webview_window(MAIN_LABEL);
    let desk = main
        .as_ref()
        .and_then(|main| main.current_monitor().ok().flatten());
    if !apart(place(desk.as_ref()), place(monitor)) {
        let _ = win.set_focus();
        return;
    }
    // Shown behind the app in front when Hark isn't it, so the room would see
    // that app. Raised without taking focus: on top, then not.
    let _ = win.set_always_on_top(true);
    let _ = win.set_always_on_top(false);
    if let Some(main) = main {
        let _ = main.set_focus();
    }
}

/// The display a window reports it is on.
fn reported<R: Runtime>(win: &WebviewWindow<R>) -> Option<Display> {
    win.current_monitor()
        .ok()
        .flatten()
        .as_ref()
        .map(Display::from)
}

/// Have a window cover a display, which it does once it shows.
fn cover<R: Runtime>(
    win: &WebviewWindow<R>,
    monitor: &Monitor,
    index: Option<usize>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if index.is_some_and(|index| wayland::cover(win, index)) {
        return Ok(());
    }
    #[cfg(not(target_os = "linux"))]
    let _ = index;
    win.set_position(*monitor.position())
        .map_err(|e| format!("Couldn't move the window: {e}"))?;
    win.set_size(*monitor.size())
        .map_err(|e| format!("Couldn't size the window: {e}"))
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
/// when they lose focus. On Wayland the desktop itself puts it there (see
/// `wayland.rs`).
///
/// A failed move or resize is an error. The returned [`Placement`] says which
/// display was used and, with `confirm`, which one the window reports after
/// the move. The commands that call this are async, so the event loop runs
/// the queued move while the read-back waits. Without `confirm` the answer
/// comes at once and the window is read back afterwards, so a desktop that
/// ignored the move is still found out.
///
/// This runs on the blocking pool, so displays are read through the window,
/// which asks the main thread. The app handle's reads would run here, off the
/// main thread, which GTK doesn't allow.
fn show_fullscreen_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &'static str,
    args: &ShowArgs,
    asked: u64,
) -> Result<Placement, String> {
    let confirm = args.confirm.unwrap_or(false);
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("'{label}' window not found"))?;

    let monitors = win.available_monitors().unwrap_or_default();
    let listed: Vec<Display> = monitors.iter().map(Display::from).collect();
    let at = choose_display(&listed, args.monitor_index, args.display.as_ref())?;
    let chosen = at.is_some();
    let monitor = at
        .map(|i| monitors[i].clone())
        .or_else(|| win.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned());
    let index = monitor.as_ref().and_then(|m| {
        let d = Display::from(m);
        listed.iter().position(|o| *o == d)
    });
    if let Some(m) = &monitor {
        let other = if label == STAGE_LABEL { LIVE_LABEL } else { STAGE_LABEL };
        let other_on = app
            .get_webview_window(other)
            .filter(|o| o.is_visible().unwrap_or(false))
            .and_then(|o| o.current_monitor().ok().flatten());
        if other_on.is_some_and(|o| o.position() == m.position()) {
            return Err(share_refusal(label, monitors.len()).to_string());
        }
        cover(&win, m, index)?;
    }

    let _ = win.unminimize();
    let target = monitor.as_ref().map(Display::from);
    let placed = |display| Placement {
        chosen,
        display,
        index,
        on: None,
        checking: false,
        hidden: false,
    };
    let hidden = |display| Placement {
        hidden: true,
        ..placed(display)
    };
    let shown = show_unless_hidden(
        &guard(label).hides,
        asked,
        || win.show().map_err(|e| e.to_string()),
        || {
            let _ = win.hide();
        },
    )?;
    if !shown {
        return Ok(hidden(target));
    }
    // GTK on X11 opens a window that was moved the last time it was up where it
    // likes, whatever it was told while hidden. So say it again. Wayland drops it.
    #[cfg(target_os = "linux")]
    if let Some(m) = &monitor {
        let _ = win.set_position(*m.position());
    }
    *lock_or_recover(&guard(label).shown_on) = target.clone().map(|display| Shown {
        display,
        chosen,
        checked: false,
        pending: true,
        on: None,
    });
    // Before any read-back, so no key lands on the screen window while it waits.
    settle_focus(app, &win, monitor.as_ref());
    if !confirm {
        if let Some(sent) = target.clone() {
            tauri::async_runtime::spawn_blocking(move || {
                look_where_it_landed(
                    guard(label),
                    asked,
                    &sent,
                    || reported(&win),
                    || std::thread::sleep(READ_BACK_WAIT),
                );
            });
        }
        return Ok(Placement {
            checking: target.is_some(),
            ..placed(target)
        });
    }
    let Ok(on) = read_back_unless_hidden(
        &guard(label).hides,
        asked,
        target.as_ref(),
        READ_BACK_TRIES,
        || reported(&win),
        || std::thread::sleep(READ_BACK_WAIT),
    ) else {
        return Ok(hidden(target));
    };
    if let Some(sent) = &target {
        confirm_shown(&mut lock_or_recover(&guard(label).shown_on), sent, on.clone(), true);
    }
    Ok(Placement {
        on,
        ..placed(target)
    })
}

/// How a screen is asked to show. It goes on the primary monitor unless
/// `display` or `monitor_index` picks another one.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ShowArgs {
    monitor_index: Option<usize>,
    display: Option<Pick>,
    /// Wait until the window reports the display it was sent to.
    confirm: Option<bool>,
}

/// Show the fullscreen live output window, for `show_live_output`.
pub fn show_live_output<R: Runtime>(invoke: Invoke<R>) -> bool {
    answer_show(invoke, LIVE_LABEL)
}

/// Answer a show. The invoke handler calls it as the request arrives (see
/// `route_on_arrival`), so a hide sent after it is one the show has to heed.
fn answer_show<R: Runtime>(invoke: Invoke<R>, label: &'static str) -> bool {
    let Invoke {
        message, resolver, ..
    } = invoke;
    let args = match message.payload() {
        InvokeBody::Json(args) => ShowArgs::deserialize(args).map_err(|e| e.to_string()),
        InvokeBody::Raw(_) => Ok(ShowArgs::default()),
    };
    match args {
        Ok(args) => {
            let shown = show_off_loop(message.webview().app_handle().clone(), label, args);
            resolver.respond_async(async move { shown.await.map_err(InvokeError::from) });
        }
        Err(why) => resolver.reject(why),
    }
    true
}

/// Show a screen window on the blocking pool. The move is only queued on the
/// event loop, so the read-back waits between tries, and that wait must
/// neither hold the event loop nor an async worker. The hide count is read by
/// the call and not by the future, so a hide sent after this show keeps the
/// window hidden even when it runs first.
fn show_off_loop<R: Runtime>(
    app: AppHandle<R>,
    label: &'static str,
    args: ShowArgs,
) -> impl Future<Output = Result<Placement, String>> + Send {
    let asked = guard(label).hides.load(Ordering::SeqCst);
    async move {
        tauri::async_runtime::spawn_blocking(move || {
            let _one_at_a_time = lock_or_recover(guard(label).shows);
            show_fullscreen_window(&app, label, &args, asked)
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

/// Hide the live output window. It stays alive so showing it again is instant.
#[tauri::command]
pub fn hide_live_output<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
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
/// A show still running when this comes in leaves the window hidden.
fn hide_screen<R: Runtime>(app: &AppHandle<R>, label: &str) -> Result<(), String> {
    guard(label).hides.fetch_add(1, Ordering::SeqCst);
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
/// never outlive the operator's window. The keys stay with the main window.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } if screen_name(window.label()).is_some() => {
            api.prevent_close();
            let _ = hide_screen(window.app_handle(), window.label());
        }
        tauri::WindowEvent::Focused(true) if screen_name(window.label()).is_some() => {
            hand_back_focus(window);
        }
        #[cfg(target_os = "linux")]
        tauri::WindowEvent::Focused(true) if window.label() == MAIN_LABEL => wayland::keys_taken(),
        tauri::WindowEvent::CloseRequested { .. } if window.label() == MAIN_LABEL => {
            crate::quit::close_asked(window.app_handle());
        }
        tauri::WindowEvent::Destroyed if window.label() == MAIN_LABEL => {
            window.app_handle().exit(0);
        }
        _ => {}
    }
}

/// Whether the live output window exists and is visible.
#[tauri::command]
pub fn live_output_is_open<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_webview_window(LIVE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Where a visible screen window was last shown, or None when it is hidden or
/// was never shown.
fn shown_on<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<Shown> {
    let visible = app
        .get_webview_window(label)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if !visible {
        return None;
    }
    lock_or_recover(&guard(label).shown_on).clone()
}

/// Where the visible live output window was last shown, so a control window
/// that reloaded watches that display and not whatever now has its index.
#[tauri::command]
pub fn live_output_shown_on<R: Runtime>(app: AppHandle<R>) -> Option<Shown> {
    shown_on(&app, LIVE_LABEL)
}

/// Where the visible stage display was last shown, as for
/// [`live_output_shown_on`].
#[tauri::command]
pub fn stage_display_shown_on<R: Runtime>(app: AppHandle<R>) -> Option<Shown> {
    shown_on(&app, STAGE_LABEL)
}

/// Keep `to` as the display a screen window is on, but only while `slot`
/// still holds `from`. A newer show has replaced `from`, and wins. A
/// read-back that found the window on `from` moves with it. True when it was
/// kept.
fn follow_move(slot: &mut Option<Shown>, from: &Display, to: Display) -> bool {
    let Some(shown) = slot.as_mut().filter(|s| &s.display == from) else {
        return false;
    };
    if shown.on.as_ref() == Some(from) {
        shown.on = Some(to.clone());
    }
    shown.display = to;
    true
}

/// The control window's screen watch saw the shown display move in the
/// layout, and the window with it. Keep where it is now, so a control
/// window that reloads finds it there.
fn follow(label: &str, from: &Display, to: Display) {
    follow_move(&mut lock_or_recover(&guard(label).shown_on), from, to);
}

/// The live output's display moved from `from` to `to`, as for [`follow`].
#[tauri::command]
pub fn live_output_follow(from: Display, to: Display) {
    follow(LIVE_LABEL, &from, to);
}

/// The stage display's display moved from `from` to `to`, as for [`follow`].
#[tauri::command]
pub fn stage_display_follow(from: Display, to: Display) {
    follow(STAGE_LABEL, &from, to);
}

/// Show the stage display window, the confidence monitor, for
/// `show_stage_display`.
pub fn show_stage_display<R: Runtime>(invoke: Invoke<R>) -> bool {
    answer_show(invoke, STAGE_LABEL)
}

/// Hide the stage display window. It stays alive so showing it again is instant.
#[tauri::command]
pub fn hide_stage_display<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    hide_screen(&app, STAGE_LABEL)
}

/// Whether the stage display window exists and is visible.
#[tauri::command]
pub fn stage_display_is_open<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_webview_window(STAGE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests;
