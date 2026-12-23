#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::Mutex;

use serde::Serialize;
use tauri::State;

use crate::state::lock_or_recover;
use hark_broadcast::ndi::{NdiAlphaMode, NdiRuntime, NdiSessionInfo, NdiStartRequest};

/// Work with NDI. Starting it loads its library, sending compresses the picture, and each
/// waits for a frame that is going out. So nothing here runs on the main thread, where it held
/// every window still, and the worker it does run on passes its other tasks on first.
fn with_ndi<T>(runtime: &Mutex<NdiRuntime>, work: impl FnOnce(&mut NdiRuntime) -> T) -> T {
    tokio::task::block_in_place(|| work(&mut lock_or_recover(runtime)))
}

#[tauri::command(async)]
pub fn start_ndi(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
    request: NdiStartRequest,
) -> Result<NdiSessionInfo, String> {
    with_ndi(&runtime, |ndi| ndi.start(output_id, request)).map_err(|e| {
        log::warn!("NDI couldn't start: {e:?}");
        e.to_string()
    })
}

#[tauri::command(async)]
pub fn stop_ndi(output_id: String, runtime: State<'_, Mutex<NdiRuntime>>) {
    with_ndi(&runtime, |ndi| ndi.stop(&output_id));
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

#[tauri::command(async)]
pub fn get_ndi_status(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Option<NdiStatusResponse> {
    with_ndi(&runtime, |ndi| ndi.current_info(&output_id)).map(|info| NdiStatusResponse {
        active: true,
        width: info.width,
        height: info.height,
        fps: info.fps,
        see_through: info.alpha_mode != NdiAlphaMode::NoneOpaque,
    })
}

/// Push one RGBA frame to an NDI output. The pixels arrive as a raw IPC body,
/// a `Uint8Array` from JS, instead of base64 JSON so 1080p frames don't choke
/// the bridge. `outputId`, `width` and `height` come in request headers.
///
/// On the main thread the send held up the windows and capped the feed near 22 fps.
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

    with_ndi(&runtime, |ndi| ndi.send_frame_rgba(&output_id, width, height, bytes))
        .map_err(|e| e.to_string())
}

/// Send an output's last frame again, for a picture that hasn't changed.
#[tauri::command]
pub async fn repeat_ndi_frame(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<(), String> {
    with_ndi(&runtime, |ndi| ndi.repeat_frame(&output_id)).map_err(|e| e.to_string())
}

/// Open NDI's site in the default browser. The URL is fixed here so the
/// webview can't open arbitrary links through this command.
#[tauri::command]
pub fn open_ndi_site() -> Result<(), String> {
    open::that_detached("https://ndi.video/").map_err(|e| e.to_string())
}
