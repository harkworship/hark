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

impl From<NdiSessionInfo> for NdiStatusResponse {
    fn from(info: NdiSessionInfo) -> Self {
        Self {
            active: true,
            width: info.width,
            height: info.height,
            fps: info.fps,
            see_through: info.alpha_mode != NdiAlphaMode::NoneOpaque,
        }
    }
}

#[tauri::command(async)]
pub fn get_ndi_status(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Option<NdiStatusResponse> {
    with_ndi(&runtime, |ndi| ndi.current_info(&output_id)).map(Into::into)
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

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tauri::http::HeaderMap;
    use tauri::ipc::InvokeBody;

    use super::*;
    use crate::test_app::{send, Hark};

    /// Send a two by two picture to the main feed with these named values.
    fn push(hark: &Hark, named: &[(&'static str, &str)], body: InvokeBody) -> String {
        let mut headers = HeaderMap::new();
        for (name, value) in named {
            headers.insert(*name, value.parse().unwrap());
        }
        let why = send(&hark.main, "push_ndi_frame", body, headers).unwrap_err();
        why.as_str().unwrap().to_owned()
    }

    #[test]
    fn a_feed_that_is_off_says_so_and_takes_no_picture() {
        let hark = Hark::new();
        for feed in ["main", "alt"] {
            let named = json!({ "outputId": feed });
            assert_eq!(hark.ask("get_ndi_status", named.clone()).unwrap(), json!(null));
            assert_eq!(hark.ask("repeat_ndi_frame", named.clone()).unwrap_err(), "NDI session is not active");
            hark.ask("stop_ndi", named).unwrap();
        }
        let whole = [("outputId", "main"), ("width", "2"), ("height", "2")];
        assert_eq!(push(&hark, &whole, InvokeBody::Raw(vec![0; 16])), "NDI session is not active");
    }

    #[test]
    fn a_running_feed_says_its_size_and_whether_it_is_see_through() {
        for (alpha_mode, see_through) in [
            (NdiAlphaMode::NoneOpaque, false),
            (NdiAlphaMode::StraightAlpha, true),
            (NdiAlphaMode::PremultipliedAlpha, true),
        ] {
            let running = NdiSessionInfo {
                source_name: "Hark".into(),
                resolution: hark_broadcast::ndi::NdiResolution::R1080p,
                frame_rate: hark_broadcast::ndi::NdiFrameRate::Fps30,
                alpha_mode,
                width: 1920,
                height: 1080,
                fps: 30.0,
            };
            assert_eq!(
                json!(NdiStatusResponse::from(running)),
                json!({ "active": true, "width": 1920, "height": 1080, "fps": 30.0, "seeThrough": see_through })
            );
        }
    }

    #[test]
    fn a_picture_that_does_not_say_what_it_is_is_refused() {
        let hark = Hark::new();
        let picture = || InvokeBody::Raw(vec![0; 16]);
        let whole = [("outputId", "main"), ("width", "2"), ("height", "2")];
        for left_out in 0..whole.len() {
            let mut named = whole.to_vec();
            let (name, _) = named.remove(left_out);
            assert_eq!(push(&hark, &named, picture()), format!("push_ndi_frame: missing header {name}"));
        }
        let mut odd = whole;
        odd[2].1 = "-2";
        assert_eq!(push(&hark, &odd, picture()), "push_ndi_frame: invalid height");
        let named = InvokeBody::Json(json!({}));
        assert_eq!(push(&hark, &whole, named), "push_ndi_frame: expected a raw byte frame body");
    }
}
