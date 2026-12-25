//! Hark with its real permissions and plugins but no real windows, for tests that ask as
//! a page does.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::Value;
use tauri::http::HeaderMap;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
};
use tauri::webview::InvokeRequest;
use tauri::{App, Context, Listener, Manager, WebviewWindow, WebviewWindowBuilder};

const THROUGH: &str = "through";

/// Hark's settings and permissions, without its windows. `identifier` names its data folder.
fn context(identifier: &str) -> Context<MockRuntime> {
    let mut hark: Context<MockRuntime> = tauri::generate_context!(test = true);
    hark.config_mut().identifier = identifier.into();
    hark.config_mut().app.windows.clear();
    // Moved into Tauri's own stand-in, which has no icon. A development build on a Mac puts
    // the icon in the dock as it starts, and that crashes off the main thread, where tests run.
    let mut context = mock_context(noop_assets());
    std::mem::swap(context.config_mut(), hark.config_mut());
    std::mem::swap(context.runtime_authority_mut(), hark.runtime_authority_mut());
    context
}

/// Nothing else of Hark runs, and there is no way to reach the operator's folder. Hark's own
/// commands only answer that they were let through, but for the ones handled on arrival.
pub fn hark() -> App<MockRuntime> {
    mock_builder()
        .plugin(crate::saved_files::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(crate::keep_screens_to_their_own(crate::route_on_arrival(|invoke| {
            invoke.resolver.resolve(THROUGH);
            true
        })))
        .build(context("hark.test"))
        .unwrap()
}

/// A folder for one test, gone when the test ends.
pub struct Folder(PathBuf);

impl Folder {
    pub fn new() -> Self {
        static MADE: AtomicU32 = AtomicU32::new(0);
        let n = MADE.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl std::ops::Deref for Folder {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Hark with its own commands, as its main window sees it. Its files are in `folder`. No
/// library is open, no microphone is on, and nothing in it goes online unasked.
pub struct Hark {
    pub app: App<MockRuntime>,
    pub main: WebviewWindow<MockRuntime>,
    // Last, so whatever holds a file in it is gone first.
    pub folder: Folder,
}

impl Hark {
    pub fn new() -> Self {
        let folder = Folder::new();
        // Tauri joins this to the operator's data folder. Joining a whole path gives that path.
        let app = crate::with_state(mock_builder())
            .plugin(crate::saved_files::plugin())
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_fs::init())
            .invoke_handler(crate::keep_screens_to_their_own(crate::commands_for_the_windows()))
            .on_window_event(crate::commands::live_output::on_window_event)
            .build(context(folder.to_str().unwrap()))
            .unwrap();
        assert_eq!(app.path().app_local_data_dir().unwrap(), *folder);
        app.manage(crate::commands::cloud::CloudState::new(folder.join("cloud")));
        let main = window(&app, "main");
        Self { app, main, folder }
    }

    pub fn ask(&self, command: &str, body: Value) -> Result<Value, Value> {
        ask(&self.main, command, body)
    }

    /// Drop a file on the window, as its page sends one (`sendFile`).
    pub fn drop_file(&self, command: &str, name: &str, bytes: &[u8]) -> Result<Value, Value> {
        let name = utf8_percent_encode(name, NON_ALPHANUMERIC).to_string();
        let headers = HeaderMap::from_iter([("name".parse().unwrap(), name.parse().unwrap())]);
        send(&self.main, command, InvokeBody::Raw(bytes.to_vec()), headers)
    }

    /// Every `event` from here on, as the page gets it.
    pub fn listen(&self, event: &str) -> Events {
        let (tx, rx) = channel();
        self.app.listen_any(event, move |event| {
            let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
        });
        Events(rx)
    }
}

impl Drop for Hark {
    /// Closes the open files, so a save still to come has nothing to write and nowhere to.
    fn drop(&mut self) {
        self.app.cleanup_before_exit();
    }
}

pub struct Events(Receiver<Value>);

impl Events {
    /// The next one. It may still be on its way from another thread.
    pub fn next(&self) -> Value {
        self.0.recv_timeout(Duration::from_secs(20)).expect("no such event came")
    }

    /// The ones that are here now.
    pub fn so_far(&self) -> Vec<Value> {
        self.0.try_iter().collect()
    }
}

pub fn window(app: &App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::default()).build().unwrap()
}

/// Ask as the window's page does, through the same permissions.
pub fn ask(window: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> Result<Value, Value> {
    send(window, command, InvokeBody::Json(body), HeaderMap::default())
}

/// Ask with a file's bytes in place of named values.
pub fn send(
    window: &WebviewWindow<MockRuntime>,
    command: &str,
    body: InvokeBody,
    headers: HeaderMap,
) -> Result<Value, Value> {
    let request = InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: window.url().unwrap(),
        body,
        headers,
        invoke_key: INVOKE_KEY.to_owned(),
    };
    get_ipc_response(window, request).map(|answer| answer.deserialize().unwrap())
}

mod tests {
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::state::{lock_or_recover, AppState};

    /// What the page is told when its window has no permission for a command.
    fn refused(window: &WebviewWindow<MockRuntime>, command: &str) -> bool {
        ask(window, command, json!({})).is_err_and(|why| why.to_string().contains("not allowed"))
    }

    #[test]
    fn the_screens_can_follow_hark_and_nothing_more() {
        let app = hark();
        for label in ["live-output", "stage-display"] {
            let screen = window(&app, label);
            for command in [
                "plugin:store|load",
                "plugin:fs|read_file",
                "plugin:fs|write_text_file",
                "plugin:dialog|open",
                "plugin:window|destroy",
                "delete_hymnal",
                "set_live_output",
                "start_remote",
                "get_live_output_now",
            ] {
                assert!(refused(&screen, command), "{label} {command}");
            }
            for command in crate::FOR_THE_SCREENS {
                assert_eq!(ask(&screen, command, json!({})).unwrap(), THROUGH, "{label} {command}");
            }
            let listen = json!({ "event": "live-output-changed", "target": { "kind": "Any" }, "handler": 1 });
            ask(&screen, "plugin:event|listen", listen).unwrap();
            ask(&screen, "plugin:event|emit", json!({ "event": "media-ended", "payload": {} })).unwrap();
        }
    }

    #[test]
    fn the_main_window_can_save_files_and_close() {
        let app = hark();
        let main = window(&app, "main");
        for command in ["plugin:store|load", "plugin:fs|exists", "plugin:fs|read_file", "plugin:fs|write_text_file", "plugin:window|destroy"] {
            assert!(!refused(&main, command), "{command}");
        }
        assert_eq!(ask(&main, "delete_hymnal", json!({})).unwrap(), THROUGH);
    }

    #[test]
    fn the_library_and_the_cloud_are_there_before_any_window() {
        let folder = Folder::new();
        let hark = crate::with_state(mock_builder());
        let app = crate::build(hark, context(folder.to_str().unwrap())).unwrap();

        assert!(app.try_state::<crate::commands::cloud::CloudState>().is_some());
        let state = app.state::<Mutex<AppState>>();
        let state = lock_or_recover(&state);
        // Opened or found missing, as this checkout may not hold one.
        assert!(state.bible_db.is_some() || state.library_fault.is_some());
    }
}
