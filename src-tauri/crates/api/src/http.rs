use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Query, State as AxumState},
    http::{header, request::Parts, HeaderName, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    serve::ListenerExt,
    Json, Router,
};
use futures_util::stream;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::command::{Asked, ByRole, CommandSink, RemoteCommand, Role};
use crate::door::Door;
use crate::error::CommandError;
use crate::hub::{Hub, Notify, PictureInfo, Reply, Via};
use crate::search::Searcher;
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
    /// The operator's session key, which a caller sends in `X-Hark-Key`. The
    /// phone page, the health check and pairing need no key. An empty key lets
    /// nobody in. The preacher's key is made when the server starts.
    pub key: String,
    /// Where Search looks things up. Without one, Search answers 503.
    pub search: Option<Searcher>,
}

impl Default for HttpConfig {
    fn default() -> Self {
        Self {
            port: 8080,
            host: "0.0.0.0".into(),
            key: String::new(),
            search: None,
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

    let hub = Hub::new(config.key, sink, status, notify, config.search);

    let app = Router::new()
        .route("/", get(remote_page_handler))
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/pair", post(pair_handler))
        .route("/api/v1/status", get(status_handler))
        .route("/api/v1/events", get(events_handler))
        .route("/api/v1/picture", get(picture_handler))
        .route("/api/v1/control", post(control_handler))
        .route("/api/v1/search", get(search_handler))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(hub.clone());

    let listener = tokio::net::TcpListener::bind(bind_addr).await.map_err(|e| {
        CommandError::Server(format!("Failed to bind HTTP on {bind_addr}: {e}"))
    })?;

    let bound_port = listener.local_addr().map_or(config.port, |a| a.port());

    let mut stopped = hub.watch_stopped();

    tokio::spawn(async move {
        log::info!("HTTP API server started on {bind_addr} (port {bound_port})");

        // axum passes a caller's address on from its own listeners only. `tap_io` is one.
        let door = Door::new(listener).tap_io(|_| {});
        axum::serve(door, app.into_make_service_with_connect_info::<SocketAddr>())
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

/// A caller that passed the key check: the key it matched, whose key that is,
/// and the role it acts as. The key sets the role. A preacher key is always a
/// preacher. The operator key with no role header is a script (`None`), with
/// `operator` an operator phone, and with `preacher` a preacher, which only
/// lowers what it may do.
struct Authed {
    key: Arc<str>,
    key_role: Role,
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
        let Some((key_role, key)) =
            parts.headers.get(KEY_HEADER).and_then(|given| hub.key_role(given.as_bytes()))
        else {
            return Err(error_body(StatusCode::UNAUTHORIZED, "wrong_key"));
        };
        let claimed = match parts.headers.get(ROLE_HEADER) {
            None => None,
            Some(given) => match given.to_str().ok().and_then(Role::parse) {
                Some(role) => Some(role),
                None => return Err(error_body(StatusCode::BAD_REQUEST, "wrong_role")),
            },
        };
        let role = match (key_role, claimed) {
            (Role::Preacher, None | Some(Role::Preacher)) => Some(Role::Preacher),
            (Role::Preacher, Some(Role::Operator)) => {
                return Err(error_body(StatusCode::FORBIDDEN, "wrong_role"));
            }
            (Role::Operator, claimed) => claimed,
        };
        #[cfg(test)]
        hub.admitted.notify_one();
        Ok(Self { key, key_role, role })
    }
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
    Json(body): Json<serde_json::Value>,
) -> Response {
    let asked = Asked::of(&body);
    let Ok(command) = serde_json::from_value::<RemoteCommand>(body) else {
        return error_body(StatusCode::UNPROCESSABLE_ENTITY, "bad_command");
    };
    // The body can take a while to arrive. If Disconnect all changed the key
    // meanwhile, this phone is no longer signed in and its command must not run.
    if !Arc::ptr_eq(&auth.key, &hub.key_now(auth.key_role)) {
        return error_body(StatusCode::UNAUTHORIZED, "wrong_key");
    }
    respond(hub.control(auth.role, &command, &asked))
}

#[derive(Deserialize)]
struct SearchParams {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    q: String,
}

/// Find songs, hymns or verses for an operator phone or a script. The lookup
/// runs off the async runtime, inside the hub.
async fn search_handler(
    AxumState(hub): AxumState<Arc<Hub>>,
    auth: Authed,
    Query(params): Query<SearchParams>,
) -> Response {
    respond(hub.search(auth.role, &params.kind, &params.q).await)
}

/// What one open event stream keeps between events.
struct Stream {
    role: Role,
    status: tokio::sync::watch::Receiver<crate::status::StatusSnapshot>,
    key: tokio::sync::watch::Receiver<ByRole<Arc<str>>>,
    /// The key this stream was opened with, and whose it is.
    own: Arc<str>,
    key_role: Role,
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
        // about 7 and got 8 does not fetch 8 again. The rev says which screen
        // it shows, so a phone never takes it for a later one.
        Some((info, Some(bytes))) => (
            [
                (header::CONTENT_TYPE, "image/jpeg".to_string()),
                (header::CACHE_CONTROL, "no-store".to_string()),
                (HeaderName::from_static("x-hark-picture"), info.seq.to_string()),
                (HeaderName::from_static("x-hark-picture-rev"), info.rev.unwrap_or_default().to_string()),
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
    if !Arc::ptr_eq(&auth.key, key.borrow().get(auth.key_role)) {
        return error_body(StatusCode::UNAUTHORIZED, "wrong_key");
    }
    let role = auth.role.unwrap_or(Role::Operator);
    let state = Stream {
        status: hub.watch_status(),
        key,
        own: auth.key,
        key_role: auth.key_role,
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
            if *s.stopped.borrow() || !Arc::ptr_eq(&s.own, s.key.borrow().get(s.key_role)) {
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
    use crate::search::{Found, Hit, HitKind, SearchError, SearchKind, SearchProvider, QUERY_MAX};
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
        HttpConfig { port, host: "127.0.0.1".into(), key: KEY.into(), search: None }
    }

    /// Answers every search with one song and remembers what it was asked.
    struct MockSearch {
        asked: Mutex<Vec<(SearchKind, String)>>,
        fail: bool,
    }

    impl SearchProvider for MockSearch {
        fn search(&self, kind: SearchKind, query: &str) -> Result<Found, SearchError> {
            self.asked.lock().unwrap().push((kind, query.to_string()));
            if self.fail {
                return Err(SearchError("database is locked".into()));
            }
            Ok(Found {
                results: vec![Hit {
                    id: "sda:100".into(),
                    kind: HitKind::Hymn,
                    title: "Great Is Thy Faithfulness".into(),
                    detail: "SDA Hymnal 100".into(),
                    text: None,
                }],
                ..Found::default()
            })
        }
    }

    async fn start_searching(search: Arc<MockSearch>) -> HttpStartResult {
        let config = HttpConfig { search: Some(Searcher(search)), ..local_config(0) };
        start_http_server(config, Arc::new(MockSink::new()), new_shared_status(), quiet())
            .await
            .expect("should bind")
    }

    fn mock_search(fail: bool) -> Arc<MockSearch> {
        Arc::new(MockSearch { asked: Mutex::new(Vec::new()), fail })
    }

    fn quiet() -> Notify {
        Arc::new(|_| {})
    }

    async fn start(sink: Arc<MockSink>, status: SharedStatus) -> HttpStartResult {
        start_http_server(local_config(0), sink, status, quiet()).await.expect("should bind")
    }

    #[tokio::test]
    async fn one_device_cannot_hold_every_connection() {
        let server = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let mut held = Vec::new();
        for _ in 0..crate::door::PER_DEVICE {
            held.push(TcpStream::connect(("127.0.0.1", server.bound_port)).await.unwrap());
        }
        let mut extra = TcpStream::connect(("127.0.0.1", server.bound_port)).await.unwrap();
        // Hark may close it before this is sent, and then the write or the read fails.
        let _ = extra.write_all(b"GET /api/v1/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").await;
        let mut answer = Vec::new();
        let _ = extra.read_to_end(&mut answer).await;
        assert!(answer.is_empty(), "{}", String::from_utf8_lossy(&answer));
    }

    #[tokio::test(start_paused = true)]
    async fn phones_that_left_without_a_word_give_their_places_back() {
        let server = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let mut gone = Vec::new();
        for _ in 0..crate::door::PER_DEVICE {
            gone.push(TcpStream::connect(("127.0.0.1", server.bound_port)).await.unwrap());
        }
        // One had asked for something first, and kept its connection for the next.
        gone[0].write_all(b"GET /api/v1/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        read_until(&mut gone[0], &mut String::new(), "200 OK").await;
        for connection in &mut gone {
            let ended = tokio::time::timeout(crate::door::IDLE * 2, connection.read_to_end(&mut Vec::new())).await;
            assert!(ended.is_ok(), "a connection nothing uses stays open");
        }
        let answer = raw_http_request(server.bound_port, "GET", "/api/v1/health", None).await;
        assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    }

    #[tokio::test(start_paused = true)]
    async fn an_event_stream_nothing_happens_on_stays_open() {
        let server = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let mut events = connect(server.bound_port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY)]).await;
        let quiet = tokio::time::Instant::now() + crate::door::IDLE * 3;
        let mut seen = String::new();
        let mut buf = [0u8; 4096];
        while tokio::time::Instant::now() < quiet {
            let n = tokio::time::timeout(PING_EVERY * 2, events.read(&mut buf)).await.expect("a ping").unwrap();
            assert!(n > 0, "the stream was closed after {seen:?}");
            seen.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        assert!(seen.matches(": ping").count() > 8, "{seen}");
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
        assert!(!result.handle.hub.is_stopped());
        result.handle.stop();
        assert!(result.handle.hub.is_stopped());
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
    async fn the_preacher_key_is_a_preacher_and_cannot_claim_to_be_an_operator() {
        let sink = Arc::new(MockSink::new());
        let notices = Arc::new(Mutex::new(Vec::new()));
        let seen = notices.clone();
        let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
        let result = start_http_server(local_config(0), sink.clone(), new_shared_status(), notify)
            .await
            .expect("should bind");
        let port = result.bound_port;
        let hub = result.handle.hub();
        let key = hub.key_for(Role::Preacher);
        assert_ne!(key, KEY);

        // With no header, or its own role, the key is a preacher's.
        let status = request(port, "GET", "/api/v1/status", None, &[("X-Hark-Key", &key)]).await;
        assert!(status.contains("\"role\":\"preacher\""), "{status}");
        let blank = request(port, "POST", "/api/v1/control", Some(r#"{"command":"blank"}"#), &[("X-Hark-Key", &key)]).await;
        assert!(blank.starts_with("HTTP/1.1 403 ") && blank.contains("not_allowed"), "{blank}");
        let step = request(port, "POST", "/api/v1/control", Some(r#"{"command":"next"}"#), &[("X-Hark-Key", &key), ("X-Hark-Role", "preacher")]).await;
        assert!(step.contains("200 OK"), "{step}");
        assert_eq!(*sink.commands.lock().unwrap(), [("remote:next".to_string(), Source::Preacher)]);

        // Claiming to be an operator is refused, for every call.
        let claim = [("X-Hark-Key", key.as_str()), ("X-Hark-Role", "operator")];
        for (method, path, body) in [
            ("POST", "/api/v1/control", Some(r#"{"command":"show"}"#)),
            ("GET", "/api/v1/status", None),
            ("GET", "/api/v1/events", None),
        ] {
            let refused = request(port, method, path, body, &claim).await;
            assert!(refused.starts_with("HTTP/1.1 403 "), "{path}: {refused}");
            assert!(refused.contains(r#""error":"wrong_role""#), "{path}: {refused}");
        }
        assert_eq!(sink.command_count(), 1, "the refused Show must not run");

        // A stream with the preacher key counts as a preacher phone.
        let mut stream = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", &key)]).await;
        let mut got = String::new();
        read_until(&mut stream, &mut got, "event: status").await;
        assert!(got.contains("\"role\":\"preacher\""), "{got}");
        assert_eq!(hub.clients(), ClientCounts { preacher: 1, operator: 0 });
        assert_eq!(*notices.lock().unwrap(), [Notice::Clients(ClientCounts { preacher: 1, operator: 0 })]);
    }

    #[tokio::test]
    async fn the_operator_key_is_a_script_without_a_role_and_may_choose_a_lower_one() {
        let sink = Arc::new(MockSink::new());
        let result = start(sink.clone(), new_shared_status()).await;
        let port = result.bound_port;

        let bare = raw_http_request(port, "POST", "/api/v1/control", Some(r#"{"command":"show"}"#)).await;
        assert!(bare.contains("200 OK"), "{bare}");
        let low = request(port, "POST", "/api/v1/control", Some(r#"{"command":"show"}"#), &[("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")]).await;
        assert!(low.starts_with("HTTP/1.1 403 "), "an operator key acting as a preacher has a preacher's rights: {low}");
        assert_eq!(*sink.commands.lock().unwrap(), [("remote:show".to_string(), Source::Api)]);
    }

    #[tokio::test]
    async fn search_answers_an_operator_and_a_script() {
        let search = mock_search(false);
        let result = start_searching(search.clone()).await;
        let port = result.bound_port;

        let script = raw_http_request(port, "GET", "/api/v1/search?kind=songs&q=100", None).await;
        assert!(script.contains("200 OK"), "Expected 200, got: {script}");
        assert!(script.contains("\"title\":\"Great Is Thy Faithfulness\""));
        assert!(script.contains("\"kind\":\"songs\"") && script.contains("\"query\":\"100\""));

        let headers = [("X-Hark-Key", KEY), ("X-Hark-Role", "operator")];
        let operator = request(port, "GET", "/api/v1/search?kind=bible&q=John%203%3A16", None, &headers).await;
        assert!(operator.contains("200 OK"), "Expected 200, got: {operator}");
        assert_eq!(
            *search.asked.lock().unwrap(),
            vec![(SearchKind::Songs, "100".to_string()), (SearchKind::Bible, "John 3:16".to_string())]
        );
    }

    #[tokio::test]
    async fn search_refuses_a_preacher_and_never_looks() {
        let search = mock_search(false);
        let result = start_searching(search.clone()).await;
        let headers = [("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")];
        let resp = request(result.bound_port, "GET", "/api/v1/search?kind=songs&q=amazing", None, &headers).await;
        assert!(resp.contains("403"), "Expected 403, got: {resp}");
        assert!(resp.contains("\"error\":\"not_allowed\""));
        assert!(search.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn search_needs_the_key() {
        let search = mock_search(false);
        let result = start_searching(search.clone()).await;
        let port = result.bound_port;
        let none = request(port, "GET", "/api/v1/search?kind=songs&q=a", None, &[]).await;
        assert!(none.contains("401"), "Expected 401, got: {none}");
        let wrong = request(port, "GET", "/api/v1/search?kind=songs&q=a", None, &[("X-Hark-Key", "nope")]).await;
        assert!(wrong.contains("401"), "Expected 401, got: {wrong}");
        assert!(search.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn search_cuts_a_long_query_and_skips_an_empty_one() {
        let search = mock_search(false);
        let result = start_searching(search.clone()).await;
        let port = result.bound_port;

        let long = "a".repeat(QUERY_MAX * 5);
        let resp = raw_http_request(port, "GET", &format!("/api/v1/search?kind=songs&q=%20{long}"), None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        let blank = raw_http_request(port, "GET", "/api/v1/search?kind=songs&q=%20%20", None).await;
        assert!(blank.contains("200 OK") && blank.contains("\"results\":[]"), "got: {blank}");
        let missing = raw_http_request(port, "GET", "/api/v1/search?kind=bible", None).await;
        assert!(missing.contains("\"results\":[]"), "got: {missing}");

        let asked = search.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "an empty query is answered without a lookup");
        assert_eq!(asked[0].1.chars().count(), QUERY_MAX);
    }

    #[tokio::test]
    async fn search_refuses_a_kind_it_does_not_know() {
        let result = start_searching(mock_search(false)).await;
        let port = result.bound_port;
        for path in ["/api/v1/search?q=a", "/api/v1/search?kind=hymns&q=a", "/api/v1/search?kind=&q=a"] {
            let resp = raw_http_request(port, "GET", path, None).await;
            assert!(resp.contains("400") && resp.contains("bad_kind"), "{path}: {resp}");
        }
    }

    #[tokio::test]
    async fn a_failed_lookup_says_so_without_the_reason() {
        let result = start_searching(mock_search(true)).await;
        let resp = raw_http_request(result.bound_port, "GET", "/api/v1/search?kind=songs&q=amazing", None).await;
        assert!(resp.contains("500") && resp.contains("search_failed"), "got: {resp}");
        assert!(!resp.contains("locked"), "the reason belongs in the log: {resp}");
    }

    #[tokio::test]
    async fn search_without_a_provider_says_unavailable() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let resp = raw_http_request(result.bound_port, "GET", "/api/v1/search?kind=songs&q=a", None).await;
        assert!(resp.contains("503") && resp.contains("search_unavailable"), "got: {resp}");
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

        let info = hub.new_code(Role::Operator).unwrap();
        let code = info.code.clone();
        let ok = pair(&code).await;
        assert!(ok.starts_with("HTTP/1.1 200 "), "{ok}");
        assert!(ok.contains(&format!(r#"{{"key":"{KEY}","role":"operator"}}"#)), "{ok}");
        assert_eq!(
            *notices.lock().unwrap(),
            [Notice::Code(Role::Operator, Some(info)), Notice::Paired(Via::Lan, Role::Operator)]
        );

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

        hub.set_picture(PictureUpdate::Frame(JPEG.to_vec(), 5));
        for headers in [&operator[..], &key[..]] {
            let got = request_bytes(port, "/api/v1/picture", headers).await;
            let split = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
            let head = String::from_utf8_lossy(&got[..split]).to_lowercase();
            assert!(head.starts_with("http/1.1 200 "), "{head}");
            assert!(head.contains("content-type: image/jpeg"), "{head}");
            assert!(head.contains("cache-control: no-store"), "{head}");
            assert!(head.contains("x-hark-picture: 1\r\n"), "{head}");
            assert!(head.contains("x-hark-picture-rev: 5\r\n"), "the screen it shows: {head}");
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
        hub.set_picture(PictureUpdate::Frame(JPEG.to_vec(), 0));

        let mut op = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        let mut preacher = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "preacher")]).await;
        let (mut a, mut b) = (String::new(), String::new());
        // The status is first, then the picture that is already there.
        read_until(&mut op, &mut a, "event: picture").await;
        assert!(a.find("event: status").unwrap() < a.find("event: picture").unwrap(), "{a}");
        assert!(a.contains(r#"data: {"seq":1,"state":"ok","rev":0}"#), "{a}");
        read_until(&mut preacher, &mut b, "event: status").await;

        // A new picture is one event. A status change is not a picture.
        hub.set_picture(PictureUpdate::Frame(vec![9], 0));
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
    async fn disconnect_all_ends_streams_of_both_keys_and_the_old_keys_stop_working() {
        let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
        let port = result.bound_port;
        let hub = result.handle.hub();
        let preacher_key = hub.key_for(Role::Preacher);
        let mut stream = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", KEY), ("X-Hark-Role", "operator")]).await;
        let mut preacher = connect(port, "GET", "/api/v1/events", None, &[("X-Hark-Key", &preacher_key)]).await;
        let (mut seen, mut seen_preacher) = (String::new(), String::new());
        read_until(&mut stream, &mut seen, "event: status").await;
        read_until(&mut preacher, &mut seen_preacher, "event: status").await;

        let new = hub.disconnect_all();
        assert!(ends(&mut stream).await, "the stream outlived the old key");
        assert!(ends(&mut preacher).await, "the preacher's stream outlived its old key");
        let old = raw_http_request(port, "GET", "/api/v1/status", None).await;
        assert!(old.starts_with("HTTP/1.1 401 "), "{old}");
        let old_preacher = request(port, "GET", "/api/v1/status", None, &[("X-Hark-Key", &preacher_key)]).await;
        assert!(old_preacher.starts_with("HTTP/1.1 401 "), "{old_preacher}");
        let new_preacher = hub.key_for(Role::Preacher);
        assert_ne!(new_preacher, preacher_key);
        let fresh_preacher = request(port, "GET", "/api/v1/status", None, &[("X-Hark-Key", &new_preacher)]).await;
        assert!(fresh_preacher.contains("\"role\":\"preacher\""), "{fresh_preacher}");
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
