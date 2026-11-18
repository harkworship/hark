use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, State};

use hark_api::{
    CommandError, CommandSink, HttpConfig, HttpHandle, OscConfig, OscHandle, SharedStatus,
    StatusSnapshot, new_shared_status, start_http_server, start_osc_listener,
};

/// Which server a remote command came through.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Transport {
    Http,
    Osc,
}

/// A remote command's payload with the server run it came from. Tauri can
/// still deliver an event after that server stopped, so the frontend acts
/// only on events from the run it started last and has not turned off.
#[derive(Clone, serde::Serialize)]
struct RemoteEvent {
    transport: Transport,
    generation: u64,
    data: String,
}

/// What a server start returns: the port it listens on, and the number that
/// tags its events.
#[derive(serde::Serialize)]
pub struct RemoteStart {
    port: u16,
    generation: u64,
}

/// Tauri-aware implementation of `CommandSink`.
///
/// Sends frontend-bound commands as Tauri events with `app.emit()`, tagged
/// with the server run they came through. Backend-bound commands run as
/// Tauri command invocations.
struct TauriSink {
    app: AppHandle,
    transport: Transport,
    generation: u64,
}

impl TauriSink {
    fn tag(&self, payload: &str) -> RemoteEvent {
        RemoteEvent {
            transport: self.transport,
            generation: self.generation,
            data: payload.to_string(),
        }
    }

    fn send(&self, event: &str, payload: &str) -> Result<(), CommandError> {
        self.app
            .emit(event, self.tag(payload))
            .map_err(|e| CommandError::DispatchFailed(format!("Tauri emit failed: {e}")))
    }
}

impl CommandSink for TauriSink {
    fn emit_event(&self, event: &str, payload: &str) -> Result<(), CommandError> {
        self.send(event, payload)
    }

    fn invoke_backend(&self, action: &str, args: &str) -> Result<(), CommandError> {
        match action {
            "show_broadcast" => {
                log::info!("Remote control: show broadcast");
                self.send("remote:show", "{}")
            }
            "hide_broadcast" => {
                log::info!("Remote control: hide broadcast");
                self.send("remote:hide", "{}")
            }
            "set_confidence" => self.send("remote:confidence", args),
            _ => Err(CommandError::DispatchFailed(format!(
                "Unknown backend action: {action}"
            ))),
        }
    }
}

// --- OSC Runtime ---

/// Managed state for the OSC runtime.
pub struct OscRuntime {
    handle: Option<OscHandle>,
    bound_port: Option<u16>,
    /// How many starts there have been, to tag each run's events.
    starts: u64,
}

impl OscRuntime {
    pub fn new() -> Self {
        Self {
            handle: None,
            bound_port: None,
            starts: 0,
        }
    }
}

impl Default for OscRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// Start the OSC listener on the given port, or on a free port the OS picks
/// when that one is taken. Returns the port it listens on and the run's number.
#[tauri::command]
pub async fn start_osc(
    app: AppHandle,
    state: State<'_, Mutex<OscRuntime>>,
    port: Option<u16>,
) -> Result<RemoteStart, String> {
    let mut runtime = state.lock().map_err(|e| e.to_string())?;

    if runtime.handle.is_some() {
        return Err("OSC listener is already running".into());
    }

    let config = OscConfig {
        port: port.unwrap_or(8000),
        host: "0.0.0.0".into(),
    };

    runtime.starts += 1;
    let generation = runtime.starts;
    let sink = Arc::new(TauriSink { app, transport: Transport::Osc, generation });
    let result = match start_osc_listener(config.clone(), sink.clone()) {
        Ok(result) => result,
        Err(e) if config.port != 0 => {
            log::warn!("{e}. Trying a free port instead.");
            start_osc_listener(OscConfig { port: 0, ..config }, sink).map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };

    let bound_port = result.bound_port;
    runtime.handle = Some(result.handle);
    runtime.bound_port = Some(bound_port);

    log::info!("OSC listener started on port {bound_port}");
    Ok(RemoteStart { port: bound_port, generation })
}

/// Stop the OSC listener.
#[tauri::command]
pub async fn stop_osc(state: State<'_, Mutex<OscRuntime>>) -> Result<(), String> {
    let mut runtime = state.lock().map_err(|e| e.to_string())?;

    match runtime.handle.take() {
        Some(mut handle) => {
            handle.stop();
            runtime.bound_port = None;
            log::info!("OSC listener stopped");
            Ok(())
        }
        None => Err("OSC listener is not running".into()),
    }
}

/// Get the current OSC listener status.
#[tauri::command]
pub async fn get_osc_status(
    state: State<'_, Mutex<OscRuntime>>,
) -> Result<OscStatus, String> {
    let runtime = state.lock().map_err(|e| e.to_string())?;

    Ok(OscStatus {
        running: runtime.handle.as_ref().is_some_and(hark_api::OscHandle::is_active),
        port: runtime.bound_port,
    })
}

#[derive(serde::Serialize)]
pub struct OscStatus {
    pub running: bool,
    pub port: Option<u16>,
}

// --- HTTP Runtime ---

/// Managed state for the HTTP API runtime.
pub struct HttpRuntime {
    handle: Option<HttpHandle>,
    bound_port: Option<u16>,
    /// The key phones send to control Hark. A new one each time the server
    /// starts, so a phone from an earlier run has to scan the code again.
    key: Option<String>,
    status: SharedStatus,
    /// The start under way, by number. Claimed together with the running
    /// check, so two starts can't both get past it while the first is still
    /// binding. A stop clears it, which cancels that start.
    starting: Option<u64>,
    /// How many starts there have been, to number them.
    starts: u64,
}

impl HttpRuntime {
    pub fn new() -> Self {
        Self {
            handle: None,
            bound_port: None,
            key: None,
            status: new_shared_status(),
            starting: None,
            starts: 0,
        }
    }

    /// Claim the server for one start and return its number. Fails while it
    /// runs or another start is out. The start ends with `finish`.
    fn reserve(&mut self) -> Result<(u64, SharedStatus), String> {
        if self.handle.is_some() || self.starting.is_some() {
            return Err("HTTP API server is already running".into());
        }
        self.starts += 1;
        self.starting = Some(self.starts);
        Ok((self.starts, self.shared_status()))
    }

    /// The bind for start `start` finished. Returns true when the server
    /// should run. False means a stop came while it was binding, or a newer
    /// start has the claim, so the caller stops the server it got.
    fn finish(&mut self, start: u64) -> bool {
        if self.starting != Some(start) {
            return false;
        }
        self.starting = None;
        true
    }

    /// Cancel a start that is still binding. Returns true if there was one.
    fn cancel(&mut self) -> bool {
        self.starting.take().is_some()
    }

    pub fn shared_status(&self) -> SharedStatus {
        self.status.clone()
    }
}

impl Default for HttpRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// A fresh random key: two v4 UUIDs, 244 random bits, as 64 hex characters.
fn new_key() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Start the HTTP API server on the given port, or on a free port the OS
/// picks when that one is taken. Each start makes a new key, which the phone
/// link carries. Returns the port it listens on and the run's number.
#[tauri::command]
pub async fn start_http(
    app: AppHandle,
    state: State<'_, Mutex<HttpRuntime>>,
    port: Option<u16>,
) -> Result<RemoteStart, String> {
    let (start, status) = state.lock().map_err(|e| e.to_string())?.reserve()?;

    let key = new_key();
    let config = HttpConfig {
        port: port.unwrap_or(8080),
        host: "0.0.0.0".into(),
        key: key.clone(),
    };

    let sink = Arc::new(TauriSink { app, transport: Transport::Http, generation: start });
    let started = match start_http_server(config.clone(), sink.clone(), status.clone()).await {
        Ok(result) => Ok(result),
        Err(e) if config.port != 0 => {
            log::warn!("{e}. Trying a free port instead.");
            start_http_server(HttpConfig { port: 0, ..config }, sink, status)
                .await
                .map_err(|e| e.to_string())
        }
        Err(e) => Err(e.to_string()),
    };

    let bound_port = {
        let mut runtime = state.lock().map_err(|e| e.to_string())?;
        let wanted = runtime.finish(start);
        let mut result = started?;
        if !wanted {
            // Stopped while binding, maybe from a webview that reloaded since.
            // The switch is off, so this server must not run.
            result.handle.stop();
            log::info!("HTTP API server stopped before it finished starting");
            return Err("HTTP API server was stopped while starting".into());
        }
        let bound_port = result.bound_port;
        runtime.handle = Some(result.handle);
        runtime.bound_port = Some(bound_port);
        runtime.key = Some(key);
        bound_port
    };

    log::info!("HTTP API server started on port {bound_port}");
    Ok(RemoteStart { port: bound_port, generation: start })
}

/// Stop the HTTP API server.
#[tauri::command]
pub async fn stop_http(state: State<'_, Mutex<HttpRuntime>>) -> Result<(), String> {
    let mut runtime = state.lock().map_err(|e| e.to_string())?;

    match runtime.handle.take() {
        Some(mut handle) => {
            handle.stop();
            runtime.bound_port = None;
            runtime.key = None;
            log::info!("HTTP API server stopped");
            Ok(())
        }
        // The start still binding sees this when it finishes and drops its server.
        None if runtime.cancel() => Ok(()),
        None => Err("HTTP API server is not running".into()),
    }
}

/// Get the current HTTP API server status.
#[tauri::command]
pub async fn get_http_status(
    state: State<'_, Mutex<HttpRuntime>>,
) -> Result<HttpStatus, String> {
    let runtime = state.lock().map_err(|e| e.to_string())?;

    Ok(HttpStatus {
        running: runtime.handle.as_ref().is_some_and(hark_api::HttpHandle::is_active),
        port: runtime.bound_port,
    })
}

/// Replace the status snapshot with the one the frontend sends. Every field is
/// sent each time, so a cleared verse reads as `null` instead of keeping the
/// last one.
#[tauri::command]
pub async fn update_remote_status(
    state: State<'_, Mutex<HttpRuntime>>,
    on_air: bool,
    active_theme: Option<String>,
    live_verse: Option<String>,
    queue_length: usize,
    confidence_threshold: f32,
) -> Result<(), String> {
    let status = {
        let runtime = state.lock().map_err(|e| e.to_string())?;
        runtime.shared_status()
    };

    *status.write().await = StatusSnapshot {
        on_air,
        active_theme,
        live_verse,
        queue_length,
        confidence_threshold,
    };

    Ok(())
}

#[derive(serde::Serialize)]
pub struct HttpStatus {
    pub running: bool,
    pub port: Option<u16>,
}

/// Where phones and control pads on this network reach Hark.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAddress {
    /// This computer's address on the local network, if it has one.
    pub ip: Option<String>,
    /// The phone remote page, served by the HTTP server, with the key in it.
    pub phone_url: Option<String>,
    /// A QR code for `phone_url` as an SVG document.
    pub qr_svg: Option<String>,
}

/// Find the local network address and, while the HTTP server runs, build the
/// phone link with its port and key, and its QR code. Control pads need only
/// the address, so it comes back with the phone server off too.
#[tauri::command]
pub fn get_remote_address(state: State<'_, Mutex<HttpRuntime>>) -> Result<RemoteAddress, String> {
    let server = {
        let runtime = state.lock().map_err(|e| e.to_string())?;
        runtime.bound_port.zip(runtime.key.clone())
    };
    let ip = local_ip();
    let phone_url = ip
        .as_deref()
        .zip(server)
        .map(|(ip, (port, key))| phone_url(ip, port, &key));
    let qr_svg = phone_url.as_deref().and_then(qr_svg);
    Ok(RemoteAddress { ip, phone_url, qr_svg })
}

/// The phone page link. The key goes after the `#`, so loading the page does
/// not send it. The page moves it into the tab's storage, takes it out of
/// the address and sends it back only in the `X-Hark-Key` header.
fn phone_url(ip: &str, port: u16, key: &str) -> String {
    format!("http://{ip}:{port}/#key={key}")
}

/// The address the OS would send from to reach another network. Connecting a
/// UDP socket only picks a route. No packet leaves the computer.
fn local_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then(|| ip.to_string())
}

fn qr_svg(url: &str) -> Option<String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(url.as_bytes()).ok()?;
    Some(
        code.render::<svg::Color<'_>>()
            .quiet_zone(false)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
    )
}

#[cfg(test)]
mod start_tests {
    use super::{HttpRuntime, RemoteEvent, RemoteStart, Transport};

    #[test]
    fn remote_events_carry_their_server_run() {
        let json = serde_json::to_value(RemoteEvent {
            transport: Transport::Http,
            generation: 3,
            data: "{}".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "transport": "http", "generation": 3, "data": "{}" })
        );
        let osc = serde_json::to_value(RemoteEvent {
            transport: Transport::Osc,
            generation: 1,
            data: "{}".into(),
        })
        .unwrap();
        assert_eq!(osc["transport"], "osc");
    }

    #[test]
    fn a_start_reports_its_port_and_run() {
        let json = serde_json::to_value(RemoteStart { port: 8080, generation: 2 }).unwrap();
        assert_eq!(json, serde_json::json!({ "port": 8080, "generation": 2 }));
    }

    #[test]
    fn a_second_start_cannot_pass_while_the_first_is_binding() {
        let mut runtime = HttpRuntime::new();
        let (first, _) = runtime.reserve().unwrap();
        assert!(runtime.reserve().is_err());
        // The first start failed, so the next one may go.
        assert!(runtime.finish(first));
        assert!(runtime.reserve().is_ok());
    }

    #[test]
    fn a_stop_while_binding_drops_the_server_that_start_gets() {
        let mut runtime = HttpRuntime::new();
        let (first, _) = runtime.reserve().unwrap();
        assert!(runtime.cancel());
        // The switch can turn on again before the first bind ends.
        let (second, _) = runtime.reserve().unwrap();
        assert!(!runtime.finish(first), "a cancelled start must not install its server");
        assert!(runtime.reserve().is_err(), "the second start still holds the claim");
        assert!(runtime.finish(second));
    }

    #[test]
    fn a_stop_with_nothing_starting_cancels_nothing() {
        let mut runtime = HttpRuntime::new();
        assert!(!runtime.cancel());
    }
}

#[cfg(test)]
mod address_tests {
    use super::{new_key, phone_url, qr_svg};

    #[test]
    fn phone_link_carries_the_key() {
        assert_eq!(
            phone_url("192.168.1.42", 8080, "abc123"),
            "http://192.168.1.42:8080/#key=abc123"
        );
    }

    #[test]
    fn each_key_is_new_and_long_enough() {
        let (a, b) = (new_key(), new_key());
        assert_ne!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn qr_code_holds_a_link_with_a_key() {
        let url = phone_url("192.168.1.42", 8080, &new_key());
        assert!(qr_svg(&url).is_some());
    }

    #[test]
    fn qr_code_is_an_svg() {
        let svg = qr_svg("http://192.168.1.42:8080").expect("short urls always encode");
        assert!(svg.starts_with("<?xml") || svg.starts_with("<svg"));
        assert!(svg.contains("#000000"));
    }
}
