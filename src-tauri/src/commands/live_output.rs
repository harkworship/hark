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

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Monitor, WebviewWindow};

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

/// The live payload and the stage data as text, so a sweep of unused deck
/// pictures keeps what the outputs still show.
pub fn shown_text(app: &AppHandle) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(s) = app.state::<Mutex<LiveOutputState>>().lock() {
        out.extend(s.payload.iter().map(Value::to_string));
    }
    if let Ok(s) = app.state::<Mutex<StageDataState>>().lock() {
        out.extend(s.payload.iter().map(Value::to_string));
    }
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

/// A saved pick: the display, and whether its name was its own when the
/// operator picked it. Only then may the name find it after it moves.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    #[serde(flatten)]
    display: Display,
    /// No other display had its name at the pick, and the name is one the
    /// display gives itself. Settings saved before this was kept read false.
    #[serde(default)]
    name_unique: bool,
}

/// Whether `name` belongs to the display rather than to the output it is
/// plugged into. On Windows tao 0.34 names a display by its adapter output,
/// `\\.\DISPLAY2`. On Linux it gives the GDK model, which on X11 is the
/// output's name, such as `HDMI-1`, or `screen` when the X server can't
/// say. Any monitor on that output gets those. On Wayland the GDK model and
/// on macOS "Monitor #" and the model number come from the display, so two
/// of the same model share one. The frontend's `isOwnName` uses the same
/// rule.
fn is_own_name(name: &str) -> bool {
    let slot = name
        .get(..SLOT_PREFIX.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(SLOT_PREFIX));
    !slot && !name.eq_ignore_ascii_case("screen") && !is_connector(name)
}

/// How Windows names a display output.
const SLOT_PREFIX: &str = r"\\.\DISPLAY";

/// Whether `name` is an X11 output name: words of letters joined by `-`,
/// maybe a `-`, then numbers joined by `.` or `-`, as in `HDMI-1`, `eDP1`,
/// `HDMI-A-0`, `USB-C-0`, `DP-1.2` or `DUMMY0`. Or `default`. A model name
/// such as `DELL U2415` has a space, so it is not one. The frontend's
/// `CONNECTOR` uses the same rule.
fn is_connector(name: &str) -> bool {
    if name.eq_ignore_ascii_case("default") {
        return true;
    }
    let b = name.as_bytes();
    let run =
        |from: usize, is: fn(&u8) -> bool| from + b[from..].iter().take_while(|c| is(c)).count();
    // Words of letters, joined by `-`.
    let mut i = 0;
    loop {
        let end = run(i, u8::is_ascii_alphabetic);
        if end == i {
            return false;
        }
        i = end;
        if b.get(i) == Some(&b'-') && b.get(i + 1).is_some_and(u8::is_ascii_alphabetic) {
            i += 1;
        } else {
            break;
        }
    }
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    // Numbers, joined by `.` or `-`.
    loop {
        let end = run(i, u8::is_ascii_digit);
        if end == i {
            return false;
        }
        match b.get(end) {
            None => return true,
            Some(b'.' | b'-') => i = end + 1,
            Some(_) => return false,
        }
    }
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
    /// A hide came in while this show ran, so the window stays hidden.
    hidden: bool,
}

/// Where the last show put a screen window, for a control window that
/// reloads while the screen stays up. The display the show asked for and the
/// one the window reported are kept apart, so a move the system ignored is
/// still known after the reload.
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Shown {
    /// The display the show sent the window to.
    display: Display,
    /// It was the screen's choice, not the display a show falls back to.
    chosen: bool,
    /// The show read the window's display back. False until the read-back
    /// ends, so a control window that reloads during it isn't warned.
    checked: bool,
    /// The read-back is still running. A control window that reloads then
    /// asks again once it ends, rather than take the show as unchecked.
    pending: bool,
    /// The display the window reported after the move. None until the
    /// read-back ends, when there was none, or when the system never says.
    on: Option<Display>,
}

/// Keep what the read-back gave as where the window is, and whether the show
/// asked for one, while `slot` still holds the show that sent it to `sent`.
fn confirm_shown(slot: &mut Option<Shown>, sent: &Display, on: Option<Display>, checked: bool) {
    if let Some(shown) = slot.as_mut().filter(|s| &s.display == sent) {
        shown.on = on;
        shown.checked = checked;
        shown.pending = false;
    }
}

/// Keeps a hide ahead of any show that started before it.
struct ShowGuard {
    /// Bumped by every hide.
    hides: AtomicU64,
    /// Shows run one at a time, so an older show can't hide a newer one.
    shows: Mutex<()>,
    /// Where the window was last shown. A control window that reloads
    /// while the screen stays up reads it to know what to watch.
    shown_on: Mutex<Option<Shown>>,
}

impl ShowGuard {
    const fn new() -> Self {
        Self {
            hides: AtomicU64::new(0),
            shows: Mutex::new(()),
            shown_on: Mutex::new(None),
        }
    }
}

static LIVE_GUARD: ShowGuard = ShowGuard::new();
static STAGE_GUARD: ShowGuard = ShowGuard::new();

fn guard(label: &str) -> &'static ShowGuard {
    if label == STAGE_LABEL {
        &STAGE_GUARD
    } else {
        &LIVE_GUARD
    }
}

/// Show the window unless a hide came after `asked`, the hide count when the
/// show was asked for. A hide that lands while the window shows is undone
/// right after, so the hide wins either way. True when the window is left
/// showing.
fn show_unless_hidden(
    hides: &AtomicU64,
    asked: u64,
    show: impl FnOnce() -> Result<(), String>,
    hide: impl FnOnce(),
) -> Result<bool, String> {
    if hides.load(Ordering::SeqCst) != asked {
        return Ok(false);
    }
    show()?;
    if hides.load(Ordering::SeqCst) != asked {
        hide();
        return Ok(false);
    }
    Ok(true)
}

/// The one display in `list` that `is` picks, or None when no display does.
/// Two that do are refused.
fn only_one(list: &[Display], is: impl Fn(&Display) -> bool) -> Result<Option<usize>, String> {
    let mut found = list
        .iter()
        .enumerate()
        .filter(|(_, d)| is(d))
        .map(|(i, _)| i);
    match (found.next(), found.next()) {
        (Some(_), Some(_)) => {
            Err("Two displays match that choice. Choose the screen again.".into())
        }
        (first, _) => Ok(first),
    }
}

/// Where `want` is in `list`. The display with its name, place and size
/// counts first. Failing that, a pick whose name was its own when it was made
/// is found by that name and its size, so a projector that moved to another
/// port is still found. Its mode stays the same, so a display of another size
/// is not it. A name shared at the pick, or a Windows slot name, never finds
/// a display that moved: another display can have that name now. A display
/// that is gone, or that two displays now match, is refused, so a window
/// never goes to a display that only took the chosen one's place. The
/// frontend's `matchDisplay` uses the same rule.
fn match_display(list: &[Display], want: &Pick) -> Result<usize, String> {
    let d = &want.display;
    let by_name = want.name_unique && d.name.as_deref().is_some_and(is_own_name);
    let found = match only_one(list, |o| o == d)? {
        Some(i) => Some(i),
        None if by_name => only_one(list, |o| o.name == d.name && o.size == d.size)?,
        None => None,
    };
    found.ok_or_else(|| "That display isn't connected now. Choose the screen again.".into())
}

/// Which display in `list` a show uses. A named `display` wins over the
/// index and is refused when it is gone or ambiguous, so a list that changed
/// since the pick never sends the window to whatever now sits at that index.
/// Without one, as in settings saved before displays were named, the index
/// is used when it is in the list. None means fall back to the primary.
fn choose_display(
    list: &[Display],
    monitor_index: Option<usize>,
    display: Option<&Pick>,
) -> Result<Option<usize>, String> {
    match display {
        Some(want) => match_display(list, want).map(Some),
        None => Ok(monitor_index.filter(|i| *i < list.len())),
    }
}

/// How many times the window's display is read back after a move.
const READ_BACK_TRIES: u32 = 10;

/// The wait between read-backs, so about a second in all.
const READ_BACK_WAIT: Duration = Duration::from_millis(100);

/// How many times a show reads the window's display back. Only a caller that
/// checks where the window went, as a move back or a pick does, waits for it.
/// A plain Show from a button doesn't look at it, so it reads nothing and
/// returns at once.
const fn read_back_tries(confirm: bool) -> u32 {
    if confirm {
        READ_BACK_TRIES
    } else {
        0
    }
}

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

/// The window was hidden while its display was read back.
#[derive(Debug, PartialEq)]
struct HiddenMeanwhile;

/// Read the window's display back as [`read_back`] does, then look at the
/// hide count again. Esc or Alt+F4 on a screen that shares the operator's
/// display can hide it during the wait. That is an error here, so the show
/// reports the window hidden rather than open.
fn read_back_unless_hidden(
    hides: &AtomicU64,
    asked: u64,
    target: Option<&Display>,
    tries: u32,
    read: impl FnMut() -> Option<Display>,
    pause: impl FnMut(),
) -> Result<Option<Display>, HiddenMeanwhile> {
    let on = read_back(target, tries, read, pause);
    if hides.load(Ordering::SeqCst) == asked {
        Ok(on)
    } else {
        Err(HiddenMeanwhile)
    }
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

/// Give focus to the window that needs the keys once a screen is shown.
/// Operator keys live in the main window, so a screen on its own display hands
/// focus straight back. One covering the operator's display keeps it, so Esc
/// can hide it.
fn settle_focus(app: &AppHandle, win: &WebviewWindow, monitor: Option<&Monitor>) {
    let main = app.get_webview_window(MAIN_LABEL);
    let shares_display = match (&main, monitor) {
        (Some(main), Some(m)) => main
            .current_monitor()
            .ok()
            .flatten()
            .is_some_and(|cur| cur.position() == m.position()),
        _ => true,
    };
    if shares_display {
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
/// display was used and, with `confirm`, which one the window reports after
/// the move. The commands that call this are async, so the event loop runs
/// the queued move while the read-back waits.
///
/// This runs on the blocking pool, so displays are read through the window,
/// which asks the main thread. The app handle's reads would run here, off the
/// main thread, which GTK doesn't allow.
fn show_fullscreen_window(
    app: &AppHandle,
    label: &str,
    monitor_index: Option<usize>,
    display: Option<&Pick>,
    asked: u64,
    confirm: bool,
) -> Result<Placement, String> {
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("'{label}' window not found"))?;

    let monitors = win.available_monitors().unwrap_or_default();
    let listed: Vec<Display> = monitors.iter().map(Display::from).collect();
    let at = choose_display(&listed, monitor_index, display)?;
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
    let target = monitor.as_ref().map(Display::from);
    let hidden = |display| Placement {
        chosen,
        display,
        index,
        on: None,
        hidden: true,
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
    if let Ok(mut slot) = guard(label).shown_on.lock() {
        *slot = target.clone().map(|display| Shown {
            display,
            chosen,
            checked: false,
            pending: confirm,
            on: None,
        });
    }
    // Before any read-back, so no key lands on the screen window while it waits.
    settle_focus(app, &win, monitor.as_ref());
    let Ok(on) = read_back_unless_hidden(
        &guard(label).hides,
        asked,
        target.as_ref(),
        read_back_tries(confirm),
        || {
            win.current_monitor()
                .ok()
                .flatten()
                .as_ref()
                .map(Display::from)
        },
        || std::thread::sleep(READ_BACK_WAIT),
    ) else {
        return Ok(hidden(target));
    };
    if let (Some(sent), Ok(mut slot)) = (&target, guard(label).shown_on.lock()) {
        confirm_shown(&mut slot, sent, on.clone(), confirm);
    }
    Ok(Placement {
        chosen,
        display: target,
        index,
        on,
        hidden: false,
    })
}

/// Show the fullscreen live output window. It goes on the primary monitor
/// unless `display` or `monitor_index` picks another one. With `confirm`, it
/// waits until the window reports the display it was sent to.
#[tauri::command]
pub async fn show_live_output(
    app: AppHandle,
    monitor_index: Option<usize>,
    display: Option<Pick>,
    confirm: Option<bool>,
) -> Result<Placement, String> {
    show_off_loop(
        app,
        LIVE_LABEL,
        monitor_index,
        display,
        confirm.unwrap_or(false),
    )
    .await
}

/// Show a screen window on the blocking pool. The move is only queued on the
/// event loop, so the read-back waits between tries, and that wait must
/// neither hold the event loop nor an async worker. The hide count is read
/// here, in the order the commands came in, so a hide sent after this show
/// keeps the window hidden.
async fn show_off_loop(
    app: AppHandle,
    label: &'static str,
    monitor_index: Option<usize>,
    display: Option<Pick>,
    confirm: bool,
) -> Result<Placement, String> {
    let asked = guard(label).hides.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let _one_at_a_time = guard(label)
            .shows
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        show_fullscreen_window(&app, label, monitor_index, display.as_ref(), asked, confirm)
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
/// A show still running when this comes in leaves the window hidden.
fn hide_screen(app: &AppHandle, label: &str) -> Result<(), String> {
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

/// Where a visible screen window was last shown, or None when it is hidden or
/// was never shown.
fn shown_on(app: &AppHandle, label: &str) -> Option<Shown> {
    let visible = app
        .get_webview_window(label)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if !visible {
        return None;
    }
    guard(label).shown_on.lock().ok()?.clone()
}

/// Where the visible live output window was last shown, so a control window
/// that reloaded watches that display and not whatever now has its index.
#[tauri::command]
pub fn live_output_shown_on(app: AppHandle) -> Option<Shown> {
    shown_on(&app, LIVE_LABEL)
}

/// Where the visible stage display was last shown, as for
/// [`live_output_shown_on`].
#[tauri::command]
pub fn stage_display_shown_on(app: AppHandle) -> Option<Shown> {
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
    if let Ok(mut on) = guard(label).shown_on.lock() {
        follow_move(&mut on, from, to);
    }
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

/// Show the stage display window, the confidence monitor. `confirm` works as
/// for [`show_live_output`].
#[tauri::command]
pub async fn show_stage_display(
    app: AppHandle,
    monitor_index: Option<usize>,
    display: Option<Pick>,
    confirm: Option<bool>,
) -> Result<Placement, String> {
    show_off_loop(
        app,
        STAGE_LABEL,
        monitor_index,
        display,
        confirm.unwrap_or(false),
    )
    .await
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

    /// A pick as the Screens dialog saves it.
    fn pick(d: &Display, name_unique: bool) -> Pick {
        Pick {
            display: d.clone(),
            name_unique,
        }
    }

    #[test]
    fn a_pick_is_found_where_it_is_now() {
        let projector = display(Some("Epson"), 1920);
        let list = [display(Some("Built-in"), 0), projector.clone()];
        assert_eq!(match_display(&list, &pick(&projector, false)), Ok(1));
        // The laptop panel went: the projector is first in the list now.
        assert_eq!(match_display(&list[1..], &pick(&projector, false)), Ok(0));
    }

    #[test]
    fn a_gone_display_is_refused() {
        let list = [display(Some("Built-in"), 0), display(Some("Samsung"), 1920)];
        let err = match_display(&list, &pick(&display(Some("Epson"), 1920), true)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    #[test]
    fn two_matching_displays_are_refused() {
        let twin = display(None, 0);
        let list = [twin.clone(), twin.clone()];
        let err = match_display(&list, &pick(&twin, false)).unwrap_err();
        assert!(err.contains("Two displays"), "{err}");
    }

    #[test]
    fn a_display_with_a_name_of_its_own_is_found_after_it_moves_ports() {
        let laptop = display(Some("Built-in"), 0);
        let picked = display(Some("Epson"), 1920);
        // It came back on another port, further right, in the same mode.
        let moved = display(Some("Epson"), 3840);
        let list = [laptop, display(Some("Samsung"), 1920), moved];
        assert_eq!(match_display(&list, &pick(&picked, true)), Ok(2));
    }

    #[test]
    fn a_moved_display_of_another_size_is_refused() {
        let picked = display(Some("Epson"), 1920);
        let mut moved = display(Some("Epson"), 3840);
        moved.size = Extent {
            width: 1280,
            height: 720,
        };
        let list = [display(Some("Built-in"), 0), moved];
        let err = match_display(&list, &pick(&picked, true)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    #[test]
    fn a_twin_left_after_the_picked_one_goes_is_refused() {
        // Two projectors of one model were connected at the pick, so its
        // name was not its own. The picked one is unplugged before Show.
        let picked = display(Some("Epson"), 1920);
        let other = display(Some("Epson"), 3840);
        let list = [display(Some("Built-in"), 0), other];
        let err = match_display(&list, &pick(&picked, false)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
        let err = choose_display(&list, Some(1), Some(&pick(&picked, false))).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    /// The same table as the frontend's, in `screens.test.ts`.
    const SLOT_NAMES: [&str; 22] = [
        "HDMI-1",
        "HDMI-A-0",
        "DP-2",
        "DP-1-1",
        "DP-1.2",
        "eDP-1",
        "eDP1",
        "DVI-I-1",
        "VGA-1",
        "LVDS1",
        "DisplayPort-0",
        "Virtual-1",
        "XWAYLAND0",
        "USB-C-0",
        "Composite-1",
        "SVIDEO-1",
        "HEADLESS-1",
        "DUMMY0",
        "Unknown-1",
        "None-1",
        "default",
        "screen",
    ];

    /// Names a display gives itself, as in the frontend's table.
    const OWN_NAMES: [&str; 11] = [
        "Epson Projector",
        "DELL U2415",
        "LG HDR 4K",
        "Built-in Retina Display",
        "Monitor #41001",
        "S24F350",
        "0x08e2",
        "HDMI",
        "DP-",
        "DP-1.",
        "TV One",
    ];

    #[test]
    fn x11_output_names_are_not_a_displays_own() {
        for name in SLOT_NAMES {
            assert!(!is_own_name(name), "{name}");
        }
        for name in OWN_NAMES {
            assert!(is_own_name(name), "{name}");
        }
    }

    #[test]
    fn an_x11_output_name_never_finds_a_moved_display() {
        let was = display(Some("HDMI-1"), 1920);
        let now = display(Some("HDMI-1"), 3840);
        assert!(match_display(&[display(Some("eDP-1"), 0), now], &pick(&was, true)).is_err());
    }

    /// A checked show to `d` whose window was read back on `on`.
    fn shown(d: &Display, on: Option<Display>) -> Shown {
        Shown {
            display: d.clone(),
            chosen: true,
            checked: true,
            pending: false,
            on,
        }
    }

    #[test]
    fn a_followed_move_is_kept() {
        let was = display(Some("Epson"), 1920);
        let now = display(Some("Epson"), 3840);
        let mut slot = Some(shown(&was, Some(was.clone())));
        assert!(follow_move(&mut slot, &was, now.clone()));
        assert_eq!(slot, Some(shown(&now, Some(now.clone()))));
    }

    #[test]
    fn a_follow_from_an_older_display_loses_to_a_newer_show() {
        let older = display(Some("Epson"), 1920);
        let newer = shown(&display(Some("Samsung"), 3840), None);
        let mut slot = Some(newer.clone());
        assert!(!follow_move(&mut slot, &older, display(Some("Epson"), 0)));
        assert_eq!(slot, Some(newer));
        let mut none = None;
        assert!(!follow_move(&mut none, &older, display(Some("Epson"), 0)));
        assert_eq!(none, None);
    }

    #[test]
    fn a_failed_read_back_keeps_the_asked_display_apart_from_the_reported_one() {
        // A move back to the projector that the system ignored: the window
        // still reports the laptop.
        let laptop = display(Some("Built-in"), 0);
        let projector = display(Some("Epson"), 1920);
        // While the read-back runs, the show isn't checked yet, and says
        // the check is still to come.
        let mut slot = Some(Shown {
            checked: false,
            pending: true,
            ..shown(&projector, None)
        });
        assert_eq!(serde_json::to_value(&slot).unwrap()["pending"], true);
        confirm_shown(&mut slot, &projector, Some(laptop.clone()), true);
        assert_eq!(slot, Some(shown(&projector, Some(laptop))));
        // The control window reads both, under these names.
        let sent = serde_json::to_value(slot).unwrap();
        assert_eq!(sent["display"]["name"], "Epson");
        assert_eq!(sent["on"]["name"], "Built-in");
        assert_eq!(
            (sent["chosen"].clone(), sent["checked"].clone()),
            (true.into(), true.into())
        );
    }

    #[test]
    fn a_read_back_for_an_older_show_is_not_kept() {
        let older = display(Some("Epson"), 1920);
        let newer = shown(&display(Some("Samsung"), 3840), None);
        let mut slot = Some(newer.clone());
        confirm_shown(&mut slot, &older, Some(older.clone()), true);
        assert_eq!(slot, Some(newer));
    }

    #[test]
    fn a_windows_slot_name_never_finds_a_moved_display() {
        // Another monitor took the slot after the picked one was unplugged.
        let picked = display(Some(r"\\.\DISPLAY2"), 1920);
        let other = display(Some(r"\\.\DISPLAY2"), 3840);
        let list = [display(Some(r"\\.\DISPLAY1"), 0), other];
        let err = match_display(&list, &pick(&picked, true)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
        assert!(!is_own_name(r"\\.\display2"));
        assert!(is_own_name("Monitor #41001"));
    }

    #[test]
    fn a_moved_display_is_refused_when_two_share_its_name() {
        let list = [
            display(Some("Built-in"), 0),
            display(Some("Epson"), 3840),
            display(Some("Epson"), 5760),
        ];
        let err = match_display(&list, &pick(&display(Some("Epson"), 1920), true)).unwrap_err();
        assert!(err.contains("Two displays"), "{err}");
    }

    #[test]
    fn the_exact_display_wins_over_another_with_its_name() {
        let picked = display(Some("Epson"), 1920);
        let list = [display(Some("Epson"), 3840), picked.clone()];
        assert_eq!(match_display(&list, &pick(&picked, false)), Ok(1));
    }

    #[test]
    fn a_nameless_display_that_moved_is_refused() {
        let list = [display(Some("Built-in"), 0), display(None, 3840)];
        let err = match_display(&list, &pick(&display(None, 1920), true)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    #[test]
    fn a_pick_reads_the_flag_the_frontend_saves() {
        let saved = serde_json::json!({
            "name": "Epson",
            "position": { "x": 1920, "y": 0 },
            "size": { "width": 1920, "height": 1080 },
            "nameUnique": true,
        });
        let p: Pick = serde_json::from_value(saved).unwrap();
        assert!(p.name_unique);
        assert_eq!(p.display, display(Some("Epson"), 1920));
        // Settings saved before the flag was kept.
        let old: Pick = serde_json::to_value(display(Some("Epson"), 1920))
            .and_then(serde_json::from_value)
            .unwrap();
        assert!(!old.name_unique);
    }

    #[test]
    fn a_named_display_wins_over_its_old_index() {
        let laptop = display(Some("Built-in"), 0);
        let projector = display(Some("Epson"), 1920);
        let tv = display(Some("Samsung"), 3840);
        // Picked at index 1. The TV came in ahead of it since.
        let list = [laptop, tv, projector.clone()];
        assert_eq!(
            choose_display(&list, Some(1), Some(&pick(&projector, true))),
            Ok(Some(2))
        );
    }

    #[test]
    fn a_named_display_that_is_gone_is_refused_not_replaced_by_its_index() {
        let list = [display(Some("Built-in"), 0), display(Some("Samsung"), 1920)];
        let gone = pick(&display(Some("Epson"), 1920), true);
        let err = choose_display(&list, Some(1), Some(&gone)).unwrap_err();
        assert!(err.contains("isn't connected"), "{err}");
    }

    #[test]
    fn settings_with_only_an_index_still_use_it() {
        let list = [display(Some("Built-in"), 0), display(Some("Epson"), 1920)];
        assert_eq!(choose_display(&list, Some(1), None), Ok(Some(1)));
        assert_eq!(choose_display(&list, Some(5), None), Ok(None));
    }

    #[test]
    fn a_show_asked_before_a_hide_does_not_show() {
        let hides = AtomicU64::new(0);
        let asked = hides.load(Ordering::SeqCst);
        hides.fetch_add(1, Ordering::SeqCst);
        let mut showed = false;
        let left = show_unless_hidden(
            &hides,
            asked,
            || {
                showed = true;
                Ok(())
            },
            || {},
        );
        assert_eq!(left, Ok(false));
        assert!(!showed);
    }

    #[test]
    fn a_hide_during_the_show_wins() {
        let hides = AtomicU64::new(0);
        let visible = std::cell::Cell::new(false);
        let left = show_unless_hidden(
            &hides,
            0,
            || {
                visible.set(true);
                // The hide comes in while the window is being shown.
                hides.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            || visible.set(false),
        );
        assert_eq!(left, Ok(false));
        assert!(!visible.get());
    }

    #[test]
    fn a_show_with_no_hide_shows() {
        let hides = AtomicU64::new(3);
        let mut showed = false;
        let left = show_unless_hidden(
            &hides,
            3,
            || {
                showed = true;
                Ok(())
            },
            || {},
        );
        assert_eq!(left, Ok(true));
        assert!(showed);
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
    fn a_plain_show_reads_nothing_and_never_waits() {
        // A compositor that ignores the move never reports the new display.
        let old = display(Some("Built-in"), 0);
        let new = display(Some("Epson"), 1920);
        let (mut reads, mut waits) = (0, 0);
        let on = read_back(
            Some(&new),
            read_back_tries(false),
            || {
                reads += 1;
                Some(old.clone())
            },
            || waits += 1,
        );
        assert_eq!((on, reads, waits), (None, 0, 0));
    }

    #[test]
    fn a_show_that_is_checked_waits_for_the_read_back() {
        let old = display(Some("Built-in"), 0);
        let new = display(Some("Epson"), 1920);
        let mut waits = 0;
        let on = read_back(
            Some(&new),
            read_back_tries(true),
            || Some(old.clone()),
            || waits += 1,
        );
        assert_eq!(on, Some(old));
        assert_eq!(waits, READ_BACK_TRIES - 1);
    }

    #[test]
    fn a_hide_during_the_read_back_reports_the_window_hidden() {
        let old = display(Some("Built-in"), 0);
        let new = display(Some("Epson"), 1920);
        let hides = AtomicU64::new(4);
        let mut reads = 0;
        // Esc on the screen hides it while the read-back waits.
        let on = read_back_unless_hidden(
            &hides,
            4,
            Some(&new),
            3,
            || {
                reads += 1;
                if reads == 2 {
                    hides.fetch_add(1, Ordering::SeqCst);
                }
                Some(old.clone())
            },
            || {},
        );
        assert_eq!(on, Err(HiddenMeanwhile));
    }

    #[test]
    fn a_read_back_with_no_hide_gives_the_display() {
        let new = display(Some("Epson"), 1920);
        let hides = AtomicU64::new(4);
        let on = read_back_unless_hidden(&hides, 4, Some(&new), 3, || Some(new.clone()), || {});
        assert_eq!(on, Ok(Some(new)));
    }

    #[test]
    fn the_read_back_keeps_none_when_the_system_never_says() {
        let new = display(Some("Epson"), 1920);
        assert_eq!(read_back(Some(&new), 3, || None, || {}), None);
    }
}
