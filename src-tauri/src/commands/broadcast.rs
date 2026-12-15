#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::Mutex;

use serde::Serialize;
use tauri::State;
use hark_broadcast::ndi::{NdiAlphaMode, NdiRuntime, NdiSessionInfo, NdiStartRequest};

#[derive(Serialize)]
pub struct MonitorInfo {
    pub name: String,
    pub width: u32,
    pub height: u32,
}

#[tauri::command]
pub fn list_monitors(app: tauri::AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    Ok(monitors
        .iter()
        .map(|m| {
            let size = m.size();
            MonitorInfo {
                name: m.name().cloned().unwrap_or_else(|| "Unknown".to_string()),
                width: size.width,
                height: size.height,
            }
        })
        .collect())
}

#[tauri::command]
pub fn start_ndi(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
    request: NdiStartRequest,
) -> Result<NdiSessionInfo, String> {
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime
        .start(output_id, request)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stop_ndi(output_id: String, runtime: State<'_, Mutex<NdiRuntime>>) -> Result<(), String> {
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime.stop(&output_id);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NdiStatusResponse {
    pub active: bool,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// Whether the feed carries alpha, so the window leaves out the background.
    pub see_through: bool,
}

#[tauri::command]
pub fn get_ndi_status(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<Option<NdiStatusResponse>, String> {
    let runtime = runtime.lock().map_err(|e| e.to_string())?;
    match runtime.current_info(&output_id) {
        Some(info) => Ok(Some(NdiStatusResponse {
            active: true,
            width: info.width,
            height: info.height,
            fps: info.fps,
            see_through: info.alpha_mode != NdiAlphaMode::NoneOpaque,
        })),
        None => Ok(None),
    }
}

/// Push one RGBA frame to an NDI output. The pixels arrive as a raw IPC body,
/// a `Uint8Array` from JS, instead of base64 JSON so 1080p frames don't choke
/// the bridge. `outputId`, `width` and `height` come in request headers.
///
/// Async so Tauri runs it on its worker pool. NDI compresses the frame inside
/// the send call, and on the main thread that held up the windows and capped
/// the feed near 22 fps.
#[tauri::command]
pub async fn push_ndi_frame(
    request: tauri::ipc::Request<'_>,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<(), String> {
    let headers = request.headers();
    let header = |name: &str| -> Result<&str, String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("push_ndi_frame: missing header {name}"))
    };
    let output_id = header("outputId")?.to_string();
    let width: u32 = header("width")?
        .parse()
        .map_err(|_| "push_ndi_frame: invalid width".to_string())?;
    let height: u32 = header("height")?
        .parse()
        .map_err(|_| "push_ndi_frame: invalid height".to_string())?;

    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("push_ndi_frame: expected a raw byte frame body".to_string());
    };

    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime
        .send_frame_rgba(&output_id, width, height, bytes)
        .map_err(|e| e.to_string())
}

/// Send an output's last frame again, for a picture that hasn't changed.
#[tauri::command]
pub async fn repeat_ndi_frame(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<(), String> {
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime.repeat_frame(&output_id).map_err(|e| e.to_string())
}

/// Open NDI's site in the default browser. The URL is fixed here so the
/// webview can't open arbitrary links through this command.
#[tauri::command]
pub fn open_ndi_site() -> Result<(), String> {
    open::that_detached("https://ndi.video/").map_err(|e| e.to_string())
}
