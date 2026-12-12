use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, State as AxumState},
    http::{header, request::Parts, HeaderMap, HeaderName, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::command::{CommandSink, RemoteCommand, Role};
use crate::error::CommandError;
use crate::hub::{same_secret, Hub, Notify, PictureInfo, Reply, Via};
use crate::status::SharedStatus;

/// The header that carries the key on every call except pairing and health.
const KEY_HEADER: &str = "x-hark-key";
/// The header a phone sends to say who it is.
const ROLE_HEADER: &str = "x-hark-role";
/// Pair and control bodies are a few dozen bytes.
const BODY_LIMIT: usize = 16 * 1024;
/// How often an idle event stream sends a comment, so proxies keep it open.
const PING_EVERY: Duration = Duration::from_secs(15);

/// Configuration for the HTTP API server.
#[derive(Debug, Clone)]
pub struct HttpConfig {
    pub port: u16,
    pub host: String,
    /// The session key a caller sends in `X-Hark-Key`. The phone page, the
    /// health check and pairing need no key. An empty key lets nobody in.
    pub key: String,
}

impl Default for HttpConfig {
    fn default() -> Self {
        Self {
            port: 8080,
            host: "0.0.0.0".into(),
            key: String::new(),
        }
    }
}

/// Handle to a running HTTP server. Call `stop()` to shut it down.
pub struct HttpHandle {
    hub: Arc<Hub>,
}

impl HttpHandle {
    /// Refuse requests from now on, including ones already in flight, end
    /// every event stream, and signal the HTTP server to stop gracefully.
    pub fn stop(&mut self) {
        self.hub.shut_down();
    }

    /// Whether the server is still running.
    pub fn is_active(&self) -> bool {
        !self.hub.is_stopped()
    }

    /// The key, code, phones and relay of this run.
    pub fn hub(&self) -> Arc<Hub> {
        self.hub.clone()
    }
}

impl Drop for HttpHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Result of starting the HTTP server.
pub struct HttpStartResult {
    pub handle: HttpHandle,
    pub bound_port: u16,
}

/// Start the HTTP API server.
///
/// Binds to `config.host:config.port` and serves the `/api/v1/` endpoints.
/// Everything but the page, health and pairing needs the session key. No CORS
/// headers are sent, so pages on other sites cannot call it from a browser.
/// `notify` hears about phones, the code and the relay. Run it on the Tokio
/// runtime that Tauri manages, for example with `tauri::async_runtime::spawn`.
///
/// # Errors
///
/// Returns `CommandError::Server` if the TCP listener cannot bind.
pub async fn start_http_server<S>(
    config: HttpConfig,
    sink: Arc<S>,
    status: SharedStatus,
    notify: Notify,
) -> Result<HttpStartResult, CommandError>
where
    S: CommandSink + 'static,
{
    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .map_err(|e| CommandError::Server(format!("Invalid bind address: {e}")))?;

    let hub = Hub::new(config.key, sink, status, notify);

    let app = Router::new()
        .route("/", get(remote_page_handler))
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/pair", post(pair_handler))
        .route("/api/v1/status", get(status_handler))
        .route("/api/v1/events", get(events_handler))
        .route("/api/v1/picture", get(picture_handler))
        .route("/api/v1/control", post(control_handler))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(hub.clone());

    let listener = tokio::net::TcpListener::bind(bind_addr).await.map_err(|e| {
        CommandError::Server(format!("Failed to bind HTTP on {bind_addr}: {e}"))
    })?;

    let bound_port = listener.local_addr().map_or(config.port, |a| a.port());

    let mut stopped = hub.watch_stopped();

    tokio::spawn(async move {
        log::info!("HTTP API server started on {bind_addr} (port {bound_port})");

        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
            .with_graceful_shutdown(async move {
                while !*stopped.borrow_and_update() {
                    if stopped.changed().await.is_err() {
                        break;
                    }
                }
                log::info!("HTTP API server shutting down");
            })
            .await
            .unwrap_or_else(|e| log::error!("HTTP server error: {e}"));

        log::info!("HTTP API server stopped");
    });

    Ok(HttpStartResult { handle: HttpHandle { hub }, bound_port })
}

// --- Route handlers ---

/// A caller that passed the key check: the key it matched, and its role, if
/// it sent one.
struct Authed {
    key: Arc<str>,
    role: Option<Role>,
}

fn error_body(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

fn respond(reply: Reply) -> Response {
    let status = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(reply.body)).into_response()
}

impl FromRequestParts<Arc<Hub>> for Authed {
    type Rejection = Response;

    /// Let a request through only when it carries the session key, and only
    /// while the server has not been stopped.
    #[allow(clippy::unused_async_trait_impl)]
    async fn from_request_parts(parts: &mut Parts, hub: &Arc<Hub>) -> Result<Self, Response> {
        if hub.gate.run(|| ()).is_none() {
            return Err(error_body(StatusCode::SERVICE_UNAVAILABLE, "Remote is off"));
        }
        let key = hub.key_now();
        if !key_matches(&parts.headers, &key) {
            return Err(error_body(StatusCode::UNAUTHORIZED, "wrong_key"));
        }
        let role = match parts.headers.get(ROLE_HEADER) {
            None => None,
            Some(given) => match given.to_str().ok().and_then(Role::parse) {
                Some(role) => Some(role),
                None => return Err(error_body(StatusCode::BAD_REQUEST, "wrong_role")),
            },
        };
        #[cfg(test)]
        hub.admitted.notify_one();
        Ok(Self { key, role })
    }
}

fn key_matches(headers: &HeaderMap, key: &str) -> bool {
    headers
        .get(KEY_HEADER)
        .is_some_and(|given| same_secret(given.as_bytes(), key.as_bytes()))
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
}

/// The phone remote, a single page that pairs and then calls `/api/v1/*`.
/// The settings QR code points here.
async fn remote_page_handler() -> impl IntoResponse {
    axum::response::Html(include_str!("remote.html"))
}

async fn health_handler() -> impl IntoResponse {
    Json(HealthResponse {
        status: "ok",
        service: "hark",
        version: env!("CARGO_PKG_VERSION"),
    })
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
}

async fn pair_handler(
    AxumState(hub): AxumState<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(request): Json<PairRequest>,
) -> Response {
    respond(hub.pair(&request.code, &peer.ip().to_string(), Via::Lan))
}

async fn status_handler(AxumState(hub): AxumState<Arc<Hub>>, auth: Authed) -> Response {
    // Remote may have been turned off since the key check, and then nothing
    // may go back to the phone.
    match hub.gate.run(|| hub.snapshot_for(auth.role)) {
        Some(snapshot) => Json(snapshot).into_response(),
        None => error_body(StatusCode::SERVICE_UNAVAILABLE, "Remote is off"),
    }
}

async fn control_handler(
    AxumState(hub): AxumState<Arc<Hub>>,
    auth: Authed,
    Json(command): Json<RemoteCommand>,
) -> Response {
    // The body can take a while to arrive. If Disconnect all changed the key
    // meanwhile, this phone is no longer signed in and its command must not run.
    if !Arc::ptr_eq(&auth.key, &hub.key_now()) {
        return error_body(StatusCode::UNAUTHORIZED, "wrong_key");
    }
    respond(hub.control(auth.role, &command))
}

/// What one open event stream keeps between events.
struct Stream {
    role: Role,
    status: tokio::sync::watch::Receiver<crate::status::StatusSnapshot>,
    key: tokio::sync::watch::Receiver<Arc<str>>,
    /// The key this stream was opened with.
    own: Arc<str>,
    stopped: tokio::sync::watch::Receiver<bool>,
    last: String,
    first: bool,
    /// Only operators and scripts get picture events. A preacher never does.
    picture: Option<tokio::sync::watch::Receiver<Option<PictureInfo>>>,
    /// The picture last announced on this stream.
    told: Option<PictureInfo>,
    /// A picture change or a new stream, not yet looked at.
    check_picture: bool,
    _guard: Option<crate::hub::ClientGuard>,
}

/// The latest picture of the main screen, as a JPEG. A preacher gets 403, and
/// 204 means there is none: nobody is watching yet, or the capture has not
/// made one.
async fn picture_handler(AxumState(hub): AxumState<Arc<Hub>>, auth: Authed) -> Response {
    if auth.role == Some(Role::Preacher) {
        return error_body(StatusCode::FORBIDDEN, "not_allowed");
    }
    let Some(picture) = hub.gate.run(|| hub.picture()) else {
        return error_body(StatusCode::SERVICE_UNAVAILABLE, "Remote is off");
    };
    match picture {
        // The number says which picture this is, so a phone that was told
        // about 7 and got 8 does not fetch 8 again.
        Some((info, Some(bytes))) => (
            [
                (header::CONTENT_TYPE, "image/jpeg".to_string()),
                (header::CACHE_CONTROL, "no-store".to_string()),
                (HeaderName::from_static("x-hark-picture"), info.seq.to_string()),
            ],
            bytes.to_vec(),
        )
            .into_response(),
        _ => StatusCode::NO_CONTENT.into_response(),
    }
}

/// The status now and on every change, until the server stops or the key
/// changes. A phone with a role counts as connected while this is open.
async fn events_handler(AxumState(hub): AxumState<Arc<Hub>>, auth: Authed) -> Response {
    let key = hub.watch_key();
    // The key may have changed between the check and the subscription.
    if !Arc::ptr_eq(&auth.key, &key.borrow()) {
        return error_body(StatusCode::UNAUTHORIZED, "wrong_key");
    }
    let role = auth.role.unwrap_or(Role::Operator);
    let state = Stream {
        status: hub.watch_status(),
        key,
        own: auth.key,
        stopped: hub.watch_stopped(),
        last: String::new(),
        first: true,
        picture: (role == Role::Operator).then(|| hub.watch_picture()),
        told: None,
        check_picture: true,
        _guard: auth.role.map(|role| hub.open_stream(role)),
        role,
    };
    let events = stream::unfold(state, |mut s| async move {
        loop {
            // The status comes first on a new stream, then any picture.
            let first = std::mem::take(&mut s.first);
            if !first && !s.check_picture {
                tokio::select! {
                    biased;
                    _ = s.stopped.changed() => {}
                    _ = s.key.changed() => {}
                    _ = s.status.changed() => {}
                    heard = async { s.picture.as_mut()?.changed().await.ok() }, if s.picture.is_some() => {
                        // Its sender is gone, so there is nothing more to hear.
                        if heard.is_none() {
                            s.picture = None;
                        }
                        s.check_picture = true;
                    }
                }
            }
            if *s.stopped.borrow() || !Arc::ptr_eq(&s.own, &s.key.borrow()) {
                return None;
            }
            if !first && std::mem::take(&mut s.check_picture) {
                let now = s.picture.as_mut().and_then(|p| *p.borrow_and_update());
                // Only a change is news. Going back to nothing is not sent:
                // a phone keeps its last picture until a new one comes.
                if let Some(info) = now.filter(|info| s.told != Some(*info)) {
                    s.told = Some(info);
                    let Ok(json) = serde_json::to_string(&info) else { return None };
                    return Some((Ok::<_, Infallible>(Event::default().event("picture").data(json)), s));
                }
            }
            let snapshot = s.status.borrow_and_update().for_role(s.role);
            let Ok(json) = serde_json::to_string(&snapshot) else { return None };
            // A change this role can't see sends nothing.
            if json == s.last {
                continue;
            }
            s.last = json;
            let event = Event::default().event("status").data(&s.last);
            return Some((Ok::<_, Infallible>(event), s));
        }
    });
    Sse::new(events)
        .keep_alive(KeepAlive::new().interval(PING_EVERY).text("ping"))
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{Policy, Source};
    use crate::hub::{ClientCounts, Notice, PictureUpdate};
    use crate::status::{new_shared_status, push_status, Item, StatusSnapshot};
    use std::fmt::Write as _;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    struct MockSink {
        commands: Mutex<Vec<(String, Source)>>,
    }

    impl MockSink {
        fn new() -> Self {
            Self { commands: Mutex::new(Vec::new()) }
        }

        fn command_count(&self) -> usize {
            self.commands.lock().unwrap().len()
        }
    }

    impl CommandSink for MockSink {
        fn emit(&self, event: &str, _payload: &str, source: Source) -> Result<(), CommandError> {
            self.commands.lock().unwrap().push((event.to_string(), source));
            Ok(())
        }
    }

    const KEY: &str = "0123456789abcdef0123456789abcdef";

    fn local_config(port: u16) -> HttpConfig {
        HttpConfig { port, host: "127.0.0.1".into(), key: KEY.into() }
    }

    fn quiet() -> Notify {
        Arc::new(|_| {})
    }

    async fn start(sink: Arc<MockSink>, status: SharedStatus) -> HttpStartResult {
        let result = start_http_server(local_config(0), sink, status, quiet()).await.expect("should bind");
        tokio::time::sleep(Duration::from_millis(50)).await;
        result
    }

    /// Send a raw HTTP request with the right key and return the response as a string.
    async fn raw_http_request(port: u16, method: &str, path: &str, body: Option<&str>) -> String {
        request(port, method, path, body, &[("X-Hark-Key", KEY)]).await
    }

    /// Send a raw HTTP request with `headers` and read the whole response.
    async fn request(port: u16, method: &str, path: &str, body: Option<&str>, headers: &[(&str, &str)]) -> String {
        let mut stream = connect(port, method, path, body, headers).await;
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");
        response
    }

    async fn connect(port: u16, method: &str, path: &str, body: Option<&str>, headers: &[(&str, &str)]) -> TcpStream {
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).await.expect("connect");
        let mut extra = String::new();
        for (k, v) in headers {
            let _ = write!(extra, "{k}: {v}\r\n");
        }
        let body_str = body.unwrap_or("");
        let request = if body.is_some() {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_str}",
                body_str.len()
            )
        } else {
            format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n")
        };
        stream.write_all(request.as_bytes()).await.expect("write");
        stream
    }

    /// Read from an open stream until `needle` shows up, or fail after 5 s.
    async fn read_until(stream: &mut TcpStream, seen: &mut String, needle: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut buf = [0u8; 4096];
        while !seen.contains(needle) {
            let n = tokio::time::timeout_at(deadline, stream.read(&mut buf))
                .await
                .unwrap_or_else(|_| panic!("timed out waiting for {needle:?} in {seen:?}"))
                .expect("read");
            assert!(n > 0, "stream ended while waiting for {needle:?} in {seen:?}");
            seen.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
    }

    /// Whether the server ends the stream within 5 s.
    async fn ends(stream: &mut TcpStream) -> bool {
        let mut buf = [0u8; 4096];
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            match tokio::time::timeout_at(deadline, stream.read(&mut buf)).await {
                Ok(Ok(0) | Err(_)) => return true,
                Ok(Ok(_)) => {}
                Err(_) => return false,
            }
        }
    }

    #[tokio::test]
    async fn http_server_binds_and_stops() {
        let mut result = start_http_server(local_config(0), Arc::new(MockSink::new()), new_shared_status(), quiet())
            .await
            .expect("should bind");
        assert!(result.bound_port > 0);
        assert!(result.handle.is_active());
        result.handle.stop();
        assert!(!result.handle.is_active());
    }

    #[tokio::test]
    async fn health_endpoint_returns_ok() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let resp = request(result.bound_port, "GET", "/api/v1/health", None, &[]).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"status\":\"ok\""));
        assert!(resp.contains("\"service\":\"hark\""));
    }

    #[tokio::test]
    async fn root_serves_the_phone_remote() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let resp = raw_http_request(result.bound_port, "GET", "/", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("text/html"));
        assert!(resp.contains("/api/v1/control"));
    }

    #[tokio::test]
    async fn status_endpoint_returns_the_snapshot_for_the_callers_role() {
        let status = new_shared_status();
        push_status(
            &status,
            StatusSnapshot {
                on_air: true,
                confidence_threshold: 0.75,
                preview: Some(Item { title: "Psalm 23".into(), ..Item::default() }),
                ..StatusSnapshot::default()
            },
        );
        let result = start(Arc::new(MockSink::new()), status).await;
        let port = result.bound_port;

        let resp = raw_http_request(port, "GET", "/api/v1/status", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"on_air\":true"));
        assert!(resp.contains("\"confidence_threshold\":0.75"));
        assert!(resp.contains("Psalm 23"));
        assert!(resp.contains("\"role\":\"operator\""), "a script reads the operator copy: {resp}");

        let preacher = request(port, "GET", "/api/v1/status", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")]).await;
        assert!(preacher.contains("\"role\":\"preacher\""));
        assert!(!preacher.contains("Psalm 23"), "a preacher never sees Preview: {preacher}");
    }

    #[tokio::test]
    async fn control_endpoint_sends_command_and_names_its_source() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;
        let port = result.bound_port;

        let body = r#"{"command":"next"}"#;
        let resp = raw_http_request(port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"success\":true"));

        let operator = request(port, "POST", "/api/v1/control", Some(r#"{"command":"blank"}"#), &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        assert!(operator.contains("200 OK"), "{operator}");
        let toggle = r#"{"command":"blank","value":null}"#;
        let again = request(port, "POST", "/api/v1/control", Some(toggle), &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        assert!(again.contains("200 OK"), "{again}");
        assert_eq!(
            *sink.commands.lock().unwrap(),
            [
                ("remote:next".to_string(), Source::Api),
                ("remote:blank".to_string(), Source::Operator),
                ("remote:blank".to_string(), Source::Operator),
            ]
        );
    }

    #[tokio::test]
    async fn a_preacher_is_held_to_the_policy_on_control() {
        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();
        let result = start(sink.clone(), status.clone()).await;
        let port = result.bound_port;
        let preacher = [("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")];

        let refused = request(port, "POST", "/api/v1/control", Some(r#"{"command":"blank"}"#), &preacher).await;
        assert!(refused.starts_with("HTTP/1.1 403 "), "{refused}");
        assert!(refused.contains(r#""error":"not_allowed""#) && refused.contains(r#""success":false"#), "{refused}");
        let show = request(port, "POST", "/api/v1/control", Some(r#"{"command":"show"}"#), &preacher).await;
        assert!(show.starts_with("HTTP/1.1 403 "), "{show}");
        assert_eq!(sink.command_count(), 0);

        let step = request(port, "POST", "/api/v1/control", Some(r#"{"command":"next"}"#), &preacher).await;
        assert!(step.contains("200 OK"), "{step}");

        push_status(&status, StatusSnapshot { policy: Policy { preacher_blank: true, preacher_heard: false }, ..StatusSnapshot::default() });
        let allowed = request(port, "POST", "/api/v1/control", Some(r#"{"command":"blank"}"#), &preacher).await;
        assert!(allowed.contains("200 OK"), "{allowed}");
        assert_eq!(sink.command_count(), 2);
    }

    #[tokio::test]
    async fn control_refuses_opacity_and_unknown_roles() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;
        let port = result.bound_port;

        let body = r#"{"command":"opacity","value":0.5}"#;
        let resp = raw_http_request(port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.contains("422"), "Expected 422, got: {resp}");
        let odd = request(port, "POST", "/api/v1/control", Some(r#"{"command":"next"}"#), &[("X-Hark-Key", KEY), ("X-Hark-Role", "admin")]).await;
        assert!(odd.starts_with("HTTP/1.1 400 "), "{odd}");
        assert_eq!(sink.command_count(), 0);
    }

    #[tokio::test]
    async fn control_refuses_a_confidence_too_large_for_a_float() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;

        let body = r#"{"command":"confidence","value":1e39}"#;
        let resp = raw_http_request(result.bound_port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.starts_with("HTTP/1.1 400 "), "Expected 400, got: {resp}");
        assert!(resp.contains(r#""error":"Value out of range"#), "No reason: {resp}");
        assert_eq!(sink.command_count(), 0);
    }

    #[tokio::test]
    async fn keyed_calls_need_the_key_and_the_open_ones_do_not() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;
        let port = result.bound_port;

        let body = Some(r#"{"command":"next"}"#);
        let missing = request(port, "POST", "/api/v1/control", body, &[]).await;
        assert!(missing.starts_with("HTTP/1.1 401 "), "Expected 401, got: {missing}");
        assert!(missing.contains(r#"{"error":"wrong_key"}"#), "{missing}");
        let wrong = "f".repeat(KEY.len());
        let wrong = request(port, "POST", "/api/v1/control", body, &[("X-Hark-Key", &wrong)]).await;
        assert!(wrong.contains("401"), "Expected 401, got: {wrong}");
        assert_eq!(sink.command_count(), 0, "No command may get through without the key");

        for path in ["/api/v1/status", "/api/v1/events"] {
            let resp = request(port, "GET", path, None, &[]).await;
            assert!(resp.contains("401"), "{path}: {resp}");
        }
        let right = raw_http_request(port, "POST", "/api/v1/control", body).await;
        assert!(right.contains("200 OK"), "Expected 200, got: {right}");
        assert_eq!(sink.command_count(), 1);

        let health = request(port, "GET", "/api/v1/health", None, &[]).await;
        assert!(health.contains("200 OK"), "Expected 200, got: {health}");
        let page = request(port, "GET", "/", None, &[]).await;
        assert!(page.contains("200 OK"), "Expected 200, got: {page}");
    }

    #[tokio::test]
    async fn sends_no_cors_headers() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let resp = raw_http_request(result.bound_port, "GET", "/api/v1/status", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(!resp.to_ascii_lowercase().contains("access-control-allow-origin"));
    }

    #[tokio::test]
    async fn pairing_trades_the_code_for_the_key_and_limits_wrong_tries() {
        let notices = Arc::new(Mutex::new(Vec::new()));
        let seen = notices.clone();
        let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
        let result = start_http_server(local_config(0), Arc::new(MockSink::new()), new_shared_status(), notify)
            .await
            .expect("should bind");
        let port = result.bound_port;
        let hub = result.handle.hub();
        let pair = |code: &str| {
            let body = format!(r#"{{"code":"{code}"}}"#);
            async move { request(port, "POST", "/api/v1/pair", Some(&body), &[]).await }
        };

        // No code yet, so anything is wrong.
        let none = pair("123456").await;
        assert!(none.starts_with("HTTP/1.1 401 "), "{none}");
        assert!(none.contains(r#"{"error":"wrong_code"}"#), "{none}");

        let info = hub.new_code().unwrap();
        let code = info.code.clone();
        let ok = pair(&code).await;
        assert!(ok.starts_with("HTTP/1.1 200 "), "{ok}");
        assert!(ok.contains(&format!(r#"{{"key":"{KEY}"}}"#)), "{ok}");
        assert_eq!(*notices.lock().unwrap(), [Notice::Code(Some(info)), Notice::Paired(Via::Lan)]);

        // A good code clears the address's misses. Five wrong ones lock it.
        for _ in 0..5 {
            let wrong = pair("000000x").await;
            assert!(wrong.starts_with("HTTP/1.1 401 "), "{wrong}");
        }
        let limited = pair(&code).await;
        assert!(limited.starts_with("HTTP/1.1 429 "), "{limited}");
        assert!(limited.contains(r#""error":"too_many""#) && limited.contains("retry_after"), "{limited}");
    }

    #[tokio::test]
    async fn events_send_the_status_at_once_and_on_every_change_for_the_role() {
        let status = new_shared_status();
        let result = start(Arc::new(MockSink::new()), status.clone()).await;
        let port = result.bound_port;

        let mut stream = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")]).await;
        let mut seen = String::new();
        read_until(&mut stream, &mut seen, "\"role\":\"preacher\"").await;
        assert!(seen.contains("text/event-stream"), "{seen}");
        assert!(seen.contains("event: status"), "{seen}");

        push_status(&status, StatusSnapshot { stage_message: Some("Two minutes".into()), ..StatusSnapshot::default() });
        read_until(&mut stream, &mut seen, "Two minutes").await;

        // A change a preacher can't see sends nothing at all.
        let after = seen.len();
        push_status(
            &status,
            StatusSnapshot {
                stage_message: Some("Two minutes".into()),
                preview: Some(Item { title: "Hidden".into(), ..Item::default() }),
                ..StatusSnapshot::default()
            },
        );
        push_status(
            &status,
            StatusSnapshot { stage_message: Some("One minute".into()), ..StatusSnapshot::default() },
        );
        read_until(&mut stream, &mut seen, "One minute").await;
        assert!(!seen[after..].contains("Hidden"), "{seen}");
        assert_eq!(seen[after..].matches("event: status").count(), 1, "{seen}");
    }

    /// Like `request`, but keeps the bytes, for a body that is not text.
    async fn request_bytes(port: u16, path: &str, headers: &[(&str, &str)]) -> Vec<u8> {
        let mut stream = connect(port, "GET", path, None, headers).await;
        let mut response = Vec::new();
        stream.read_to_end(&mut response).await.expect("read");
        response
    }

    const JPEG: [u8; 6] = [0xFF, 0xD8, 0xFF, 0xE0, 0x80, 0xFF];

    #[tokio::test]
    async fn the_picture_goes_to_operators_and_scripts_and_never_to_a_preacher() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let port = result.bound_port;
        let hub = result.handle.hub();
        let key = [("X-Hark-Key", KEY)];
        let operator = [("X-Hark-Key", KEY), ("X-Hark-Role", "operator")];
        let preacher = [("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")];

        // Nothing yet: 204, for every role that may ask.
        assert!(request(port, "GET", "/api/v1/picture", None, &operator).await.starts_with("HTTP/1.1 204 "));
        assert!(request(port, "GET", "/api/v1/picture", None, &preacher).await.starts_with("HTTP/1.1 403 "));

        hub.set_picture(PictureUpdate::Frame(JPEG.to_vec()));
        for headers in [&operator[..], &key[..]] {
            let got = request_bytes(port, "/api/v1/picture", headers).await;
            let split = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
            let head = String::from_utf8_lossy(&got[..split]).to_lowercase();
            assert!(head.starts_with("http/1.1 200 "), "{head}");
            assert!(head.contains("content-type: image/jpeg"), "{head}");
            assert!(head.contains("cache-control: no-store"), "{head}");
            assert!(head.contains("x-hark-picture: "), "{head}");
            assert_eq!(got[split..], JPEG);
        }
        let forbidden = request(port, "GET", "/api/v1/picture", None, &preacher).await;
        assert!(forbidden.starts_with("HTTP/1.1 403 "), "{forbidden}");
        assert!(forbidden.contains("not_allowed"), "{forbidden}");
        assert!(!forbidden.contains("image/jpeg"), "{forbidden}");

        // A state with no JPEG is 204 again, and a wrong key is still 401.
        hub.set_picture(PictureUpdate::Closed);
        assert!(request(port, "GET", "/api/v1/picture", None, &operator).await.starts_with("HTTP/1.1 204 "));
        assert!(request(port, "GET", "/api/v1/picture", None, &[]).await.starts_with("HTTP/1.1 401 "));
    }

    #[tokio::test]
    async fn the_picture_event_goes_to_operator_streams_only_when_it_changes() {
        let status = new_shared_status();
        let result = start(Arc::new(MockSink::new()), status.clone()).await;
        let port = result.bound_port;
        let hub = result.handle.hub();
        hub.set_picture(PictureUpdate::Frame(JPEG.to_vec()));

        let mut op = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        let mut preacher = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")]).await;
        let (mut a, mut b) = (String::new(), String::new());
        // The status is first, then the picture that is already there.
        read_until(&mut op, &mut a, "event: picture").await;
        assert!(a.find("event: status").unwrap() < a.find("event: picture").unwrap(), "{a}");
        assert!(a.contains(r#"data: {"seq":1,"state":"ok"}"#), "{a}");
        read_until(&mut preacher, &mut b, "event: status").await;

        // A new picture is one event. A status change is not a picture.
        hub.set_picture(PictureUpdate::Frame(vec![9]));
        read_until(&mut op, &mut a, r#""seq":2"#).await;
        push_status(&status, StatusSnapshot { stage_message: Some("Marker".into()), ..StatusSnapshot::default() });
        read_until(&mut op, &mut a, "Marker").await;
        hub.set_picture(PictureUpdate::Closed);
        read_until(&mut op, &mut a, r#"{"seq":3,"state":"closed"}"#).await;
        // The repeat of closed makes no event, so the next one is seq 4.
        hub.set_picture(PictureUpdate::Closed);
        hub.set_picture(PictureUpdate::Failed);
        read_until(&mut op, &mut a, r#"{"seq":4,"state":"failed"}"#).await;
        assert_eq!(a.matches("event: picture").count(), 4, "{a}");

        // The preacher heard of none of it.
        push_status(&status, StatusSnapshot { stage_message: Some("Marker".into()), ..StatusSnapshot::default() });
        read_until(&mut preacher, &mut b, "Marker").await;
        assert!(!b.contains("event: picture"), "{b}");
    }

    #[tokio::test]
    async fn open_streams_with_a_role_count_as_phones() {
        let notices = Arc::new(Mutex::new(Vec::new()));
        let seen = notices.clone();
        let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
        let result = start_http_server(local_config(0), Arc::new(MockSink::new()), new_shared_status(), notify)
            .await
            .expect("should bind");
        let port = result.bound_port;
        let hub = result.handle.hub();

        let mut op = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        let mut script = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY)]).await;
        let (mut a, mut b) = (String::new(), String::new());
        read_until(&mut op, &mut a, "event: status").await;
        read_until(&mut script, &mut b, "event: status").await;
        assert_eq!(hub.clients(), ClientCounts { preacher: 0, operator: 1 }, "a stream with no role isn't a phone");
        assert_eq!(*notices.lock().unwrap(), [Notice::Clients(ClientCounts { preacher: 0, operator: 1 })]);

        drop(op);
        for _ in 0..100 {
            if hub.clients() == ClientCounts::default() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(hub.clients(), ClientCounts::default());
    }

    #[tokio::test]
    async fn disconnect_all_ends_streams_and_the_old_key_stops_working() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let port = result.bound_port;
        let hub = result.handle.hub();
        let mut stream = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        let mut seen = String::new();
        read_until(&mut stream, &mut seen, "event: status").await;

        let new = hub.disconnect_all();
        assert!(ends(&mut stream).await, "the stream outlived the old key");
        let old = raw_http_request(port, "GET", "/api/v1/status", None).await;
        assert!(old.starts_with("HTTP/1.1 401 "), "{old}");
        let fresh = request(port, "GET", "/api/v1/status", None, &[("X-Hark-Key", &new)]).await;
        assert!(fresh.contains("200 OK"), "{fresh}");
    }

    #[tokio::test]
    async fn stopping_the_server_ends_open_streams() {
        let mut result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let mut stream = connect(result.bound_port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY)]).await;
        let mut seen = String::new();
        read_until(&mut stream, &mut seen, "event: status").await;
        result.handle.stop();
        assert!(ends(&mut stream).await, "the stream outlived the server");
    }

    #[tokio::test]
    async fn a_command_in_flight_when_remote_turns_off_does_not_run() {
        let sink = Arc::new(MockSink::new());
        let mut result = start_http_server(local_config(0), sink.clone(), new_shared_status(), quiet())
            .await
            .expect("should bind");
        let port = result.bound_port;
        let hub = result.handle.hub();

        // A phone with the right key sends Show, but the body is still on its way.
        let body = r#"{"command":"show"}"#;
        let (head, tail) = body.split_at(5);
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).await.expect("connect");
        let request = format!(
            "POST /api/v1/control HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Hark-Key: {KEY}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{head}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.expect("write");
        // The request is past the key check. The test runtime has one thread,
        // so this runs once the handler is waiting for the body.
        hub.admitted.notified().await;

        // Remote turns off. Then the rest of the body arrives.
        result.handle.stop();
        stream.write_all(tail.as_bytes()).await.expect("write");
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");

        assert!(response.contains("503"), "Expected 503, got: {response}");
        assert_eq!(sink.command_count(), 0, "Show must not run after Remote is off");
    }

    #[tokio::test]
    async fn a_command_in_flight_when_disconnect_all_runs_is_refused_as_wrong_key() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;
        let port = result.bound_port;
        let hub = result.handle.hub();

        // A phone with the old key sends Show, but the body is still on its way.
        let body = r#"{"command":"show"}"#;
        let (head, tail) = body.split_at(5);
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).await.expect("connect");
        let request = format!(
            "POST /api/v1/control HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Hark-Key: {KEY}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{head}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.expect("write");
        hub.admitted.notified().await;

        // Disconnect all changes the key. Then the rest of the body arrives.
        hub.disconnect_all();
        stream.write_all(tail.as_bytes()).await.expect("write");
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");

        assert!(response.starts_with("HTTP/1.1 401 "), "Expected 401, got: {response}");
        assert!(response.contains(r#"{"error":"wrong_key"}"#), "{response}");
        assert_eq!(sink.command_count(), 0, "the old key's command must not run");
    }

    #[tokio::test]
    async fn port_conflict_returns_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let result = start_http_server(local_config(port), Arc::new(MockSink::new()), new_shared_status(), quiet()).await;
        assert!(result.is_err());
    }
}
