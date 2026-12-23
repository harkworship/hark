//! Hark with its real permissions and plugins but no real windows, for tests that ask as
//! a page does.

use serde_json::Value;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};

/// Nothing else of Hark runs, and there is no way to reach the operator's folder.
pub fn hark() -> App<MockRuntime> {
    let mut context = tauri::generate_context!(test = true);
    context.config_mut().identifier = "hark.test".into();
    context.config_mut().app.windows.clear();
    mock_builder()
        .plugin(crate::saved_files::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .build(context)
        .unwrap()
}

pub fn window(app: &App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::default()).build().unwrap()
}

/// Ask as the window's page does, through the same permissions.
pub fn ask(window: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> Result<Value, Value> {
    let request = InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: window.url().unwrap(),
        body: InvokeBody::Json(body),
        headers: tauri::http::HeaderMap::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };
    get_ipc_response(window, request).map(|answer| answer.deserialize().unwrap())
}

mod tests {
    use serde_json::json;

    use super::*;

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
            ] {
                assert!(refused(&screen, command), "{label} {command}");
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
    }
}
