//! Starts the room screen's page again once it has stopped answering.

use tauri::{AppHandle, Manager, Runtime};

use super::LIVE_LABEL;

/// Load the room screen's page again, in the window it is in. It asks for what
/// is on screen as it starts, so the room sees black for a moment and then the
/// same item.
#[tauri::command]
pub fn restart_live_output<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let window = app
        .get_webview_window(LIVE_LABEL)
        .ok_or("The room screen's window is gone. Close Hark and open it again.")?;
    // A page that is locked up never gets to a reload. On Linux it has a
    // process of its own, which goes first.
    #[cfg(target_os = "linux")]
    window
        .with_webview(|webview| {
            webkit2gtk::WebViewExt::terminate_web_process(&webview.inner());
        })
        .map_err(|e| e.to_string())?;
    window.reload().map_err(|e| e.to_string())
}
