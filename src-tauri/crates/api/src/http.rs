use std::net::SocketAddr;
use std::sync::{Arc, PoisonError, RwLock};

use axum::{
    extract::{Request, State as AxumState},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::command::{CommandSink, RemoteCommand};
use crate::error::CommandError;

/// The header that carries the key on `/api/v1/status` and `/api/v1/control`.
const KEY_HEADER: &str = "x-hark-key";

/// Configuration for the HTTP API server.
#[derive(Debug, Clone)]
pub struct HttpConfig {
    pub port: u16,
    pub host: String,
    /// The secret a caller sends in `X-Hark-Key` to read the status or send
    /// commands. The phone page and the health check need no key. An empty
    /// key lets nobody in.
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

/// Whether the server may still act on requests. Graceful shutdown lets
/// requests already in flight finish, so a stop closes this first. A request
/// that got past the key check before the stop is then refused, not run.
#[derive(Clone)]
struct Gate(Arc<RwLock<bool>>);

impl Gate {
    fn new() -> Self {
        Self(Arc::new(RwLock::new(true)))
    }

    /// Refuse every request from now on. Waits for a command being
    /// dispatched right now, so none runs after this returns.
    fn close(&self) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = false;
    }

    /// Run `act` only while the gate is open. Holds the gate while it runs.
    fn run<T>(&self, act: impl FnOnce() -> T) -> Option<T> {
        let open = self.0.read().unwrap_or_else(PoisonError::into_inner);
        open.then(act)
    }
}

/// Handle to a running HTTP server. Call `stop()` to shut it down.
pub struct HttpHandle {
    shutdown_tx: Option<watch::Sender<bool>>,
    gate: Gate,
    /// Tests wait on it for a request to get past the key check.
    #[cfg(test)]
    admitted: Arc<tokio::sync::Notify>,
}

impl HttpHandle {
    /// Refuse requests from now on, including ones already in flight, and
    /// signal the HTTP server to stop gracefully.
    pub fn stop(&mut self) {
        self.gate.close();
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
    }

    /// Whether the handle still holds a shutdown sender, meaning the server hasn't stopped.
    pub fn is_active(&self) -> bool {
        self.shutdown_tx.is_some()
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

/// Shared state for axum route handlers.
struct AppState<S: CommandSink> {
    sink: Arc<S>,
    status: Arc<tokio::sync::RwLock<StatusSnapshot>>,
    gate: Gate,
}

/// Snapshot of the current application state, served by `GET /api/v1/status`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatusSnapshot {
    pub on_air: bool,
    pub active_theme: Option<String>,
    pub live_verse: Option<String>,
    pub queue_length: usize,
    pub confidence_threshold: f32,
}

/// Shared, thread-safe status snapshot that the frontend pushes updates to.
pub type SharedStatus = Arc<tokio::sync::RwLock<StatusSnapshot>>;

/// Create a new shared status snapshot with default values.
pub fn new_shared_status() -> SharedStatus {
    Arc::new(tokio::sync::RwLock::new(StatusSnapshot::default()))
}

/// Start the HTTP API server.
///
/// Binds to `config.host:config.port` and serves the `/api/v1/` endpoints.
/// Status and control need `config.key`. No CORS headers are sent, so pages
/// on other sites cannot call it from a browser.
/// Run it on the Tokio runtime that Tauri manages, for example with
/// `tauri::async_runtime::spawn`.
///
/// # Errors
///
/// Returns `CommandError::Server` if the TCP listener cannot bind.
pub async fn start_http_server<S>(
    config: HttpConfig,
    sink: Arc<S>,
    status: SharedStatus,
) -> Result<HttpStartResult, CommandError>
where
    S: CommandSink + 'static,
{
    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .map_err(|e| CommandError::Server(format!("Invalid bind address: {e}")))?;

    let gate = Gate::new();
    let state = Arc::new(AppState {
        sink,
        status,
        gate: gate.clone(),
    });

    #[cfg(test)]
    let admitted = Arc::new(tokio::sync::Notify::new());
    let key = Key {
        secret: config.key.into(),
        gate: gate.clone(),
        #[cfg(test)]
        admitted: admitted.clone(),
    };
    let guarded = Router::new()
        .route("/api/v1/status", get(status_handler::<S>))
        .route("/api/v1/control", post(control_handler::<S>))
        .route_layer(middleware::from_fn_with_state(key, require_key));

    let app = Router::new()
        .route("/", get(remote_page_handler))
        .route("/api/v1/health", get(health_handler))
        .merge(guarded)
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(bind_addr).await.map_err(|e| {
        CommandError::Server(format!("Failed to bind HTTP on {bind_addr}: {e}"))
    })?;

    let bound_port = listener.local_addr().map_or(config.port, |a| a.port());

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    tokio::spawn(async move {
        log::info!("HTTP API server started on {bind_addr} (port {bound_port})");

        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                while !*shutdown_rx.borrow_and_update() {
                    if shutdown_rx.changed().await.is_err() {
                        break;
                    }
                }
                log::info!("HTTP API server shutting down");
            })
            .await
            .unwrap_or_else(|e| log::error!("HTTP server error: {e}"));

        log::info!("HTTP API server stopped");
    });

    Ok(HttpStartResult {
        handle: HttpHandle {
            shutdown_tx: Some(shutdown_tx),
            gate,
            #[cfg(test)]
            admitted,
        },
        bound_port,
    })
}

// --- Route handlers ---

/// The key check's state: the secret, and the gate a stop closes.
#[derive(Clone)]
struct Key {
    secret: Arc<str>,
    gate: Gate,
    #[cfg(test)]
    admitted: Arc<tokio::sync::Notify>,
}

/// Let a request through only when it carries the server's key, and only
/// while the server has not been stopped.
async fn require_key(AxumState(key): AxumState<Key>, request: Request, next: Next) -> Response {
    if key.gate.run(|| ()).is_none() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if key_matches(request.headers(), &key.secret) {
        #[cfg(test)]
        key.admitted.notify_one();
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

fn key_matches(headers: &HeaderMap, key: &str) -> bool {
    headers
        .get(KEY_HEADER)
        .is_some_and(|given| same_secret(given.as_bytes(), key.as_bytes()))
}

/// Compare two secrets in time that does not depend on where they differ.
/// An empty secret never matches.
fn same_secret(given: &[u8], key: &[u8]) -> bool {
    if key.is_empty() || given.len() != key.len() {
        return false;
    }
    given
        .iter()
        .zip(key)
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
}

/// The phone remote: a single page with Previous, Next, Blank screen and Show
/// that calls `/api/v1/control`. The settings QR code points here.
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

async fn status_handler<S: CommandSink + 'static>(
    AxumState(state): AxumState<Arc<AppState<S>>>,
) -> Response {
    let snapshot = state.status.read().await.clone();
    // The snapshot lock can be held for a while. Remote may have been turned
    // off since the key check, and then nothing may go back to the phone.
    match state.gate.run(|| snapshot) {
        Some(snapshot) => Json(snapshot).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[derive(Deserialize)]
struct ControlRequest {
    #[serde(flatten)]
    command: RemoteCommand,
}

#[derive(Serialize)]
struct ControlResponse {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

async fn control_handler<S: CommandSink + 'static>(
    AxumState(state): AxumState<Arc<AppState<S>>>,
    Json(request): Json<ControlRequest>,
) -> impl IntoResponse {
    // The body can take a while to arrive. Remote may have been turned off
    // since the key check, and then the command must not run.
    let Some(result) = state
        .gate
        .run(|| state.sink.send(&request.command))
    else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(ControlResponse {
                success: false,
                error: Some("Remote is off".into()),
            }),
        );
    };
    match result {
        Ok(()) => (
            StatusCode::OK,
            Json(ControlResponse {
                success: true,
                error: None,
            }),
        ),
        // A bad value, such as a confidence of 1e39, is the caller's mistake.
        // Anything else is Hark's.
        Err(e) => (
            match e {
                CommandError::OutOfRange { .. } => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            },
            Json(ControlResponse {
                success: false,
                error: Some(e.to_string()),
            }),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MockSink {
        commands: Mutex<Vec<String>>,
    }

    impl MockSink {
        fn new() -> Self {
            Self {
                commands: Mutex::new(Vec::new()),
            }
        }

        fn command_count(&self) -> usize {
            self.commands.lock().unwrap().len()
        }
    }

    impl CommandSink for MockSink {
        fn emit(&self, event: &str, _payload: &str) -> Result<(), CommandError> {
            self.commands.lock().unwrap().push(event.to_string());
            Ok(())
        }
    }

    const KEY: &str = "0123456789abcdef0123456789abcdef";

    fn local_config(port: u16) -> HttpConfig {
        HttpConfig {
            port,
            host: "127.0.0.1".into(),
            key: KEY.into(),
        }
    }

    #[tokio::test]
    async fn http_server_binds_and_stops() {
        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();
        let config = local_config(0);

        let mut result = start_http_server(config, sink, status)
            .await
            .expect("should bind");
        assert!(result.bound_port > 0);
        assert!(result.handle.is_active());

        // `stop` takes the shutdown sender before it returns.
        result.handle.stop();
        assert!(!result.handle.is_active());
    }

    /// Send a raw HTTP request with the right key and return the response as a string.
    async fn raw_http_request(port: u16, method: &str, path: &str, body: Option<&str>) -> String {
        request_with_key(port, method, path, body, Some(KEY)).await
    }

    /// Send a raw HTTP request, with `key` in `X-Hark-Key` when given.
    async fn request_with_key(
        port: u16,
        method: &str,
        path: &str,
        body: Option<&str>,
        key: Option<&str>,
    ) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let mut stream = tokio::net::TcpStream::connect(format!("127.0.0.1:{port}"))
            .await
            .expect("connect");

        let key_line = key
            .map(|k| format!("X-Hark-Key: {k}\r\n"))
            .unwrap_or_default();
        let body_str = body.unwrap_or("");
        let request = if body.is_some() {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{key_line}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_str}",
                body_str.len()
            )
        } else {
            format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{key_line}Connection: close\r\n\r\n")
        };

        stream.write_all(request.as_bytes()).await.expect("write");

        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");
        response
    }

    #[tokio::test]
    async fn health_endpoint_returns_ok() {
        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();
        let config = local_config(0);

        let result = start_http_server(config, sink, status)
            .await
            .expect("should bind");
        let port = result.bound_port;

        // Give server a moment to start accepting
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let resp = raw_http_request(port, "GET", "/api/v1/health", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"status\":\"ok\""));
        assert!(resp.contains("\"service\":\"hark\""));

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn root_serves_the_phone_remote() {
        let config = local_config(0);
        let result = start_http_server(config, Arc::new(MockSink::new()), new_shared_status())
            .await
            .expect("should bind");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let resp = raw_http_request(result.bound_port, "GET", "/", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("text/html"));
        assert!(resp.contains("/api/v1/control"));

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn status_endpoint_returns_snapshot() {
        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();

        // Pre-populate status
        {
            let mut s = status.write().await;
            s.on_air = true;
            s.confidence_threshold = 0.75;
        }

        let config = local_config(0);

        let result = start_http_server(config, sink, status)
            .await
            .expect("should bind");
        let port = result.bound_port;

        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let resp = raw_http_request(port, "GET", "/api/v1/status", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"on_air\":true"));
        assert!(resp.contains("\"confidence_threshold\":0.75"));

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn control_endpoint_dispatches_command() {
        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();
        let config = local_config(0);

        let result = start_http_server(config, sink.clone(), status)
            .await
            .expect("should bind");
        let port = result.bound_port;

        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let body = r#"{"command":"next"}"#;
        let resp = raw_http_request(port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(resp.contains("\"success\":true"));

        // Give dispatch a moment
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(sink.command_count() > 0, "Sink should have received command");

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn control_refuses_opacity() {
        let sink = Arc::new(MockSink::new());
        let result = start_http_server(local_config(0), sink.clone(), new_shared_status())
            .await
            .expect("should bind");
        let port = result.bound_port;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let body = r#"{"command":"opacity","value":0.5}"#;
        let resp = raw_http_request(port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.contains("422"), "Expected 422, got: {resp}");
        assert_eq!(sink.command_count(), 0);

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn control_refuses_a_confidence_too_large_for_a_float() {
        let sink = Arc::new(MockSink::new());
        let result = start_http_server(local_config(0), sink.clone(), new_shared_status())
            .await
            .expect("should bind");
        let port = result.bound_port;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let body = r#"{"command":"confidence","value":1e39}"#;
        let resp = raw_http_request(port, "POST", "/api/v1/control", Some(body)).await;
        assert!(resp.starts_with("HTTP/1.1 400 "), "Expected 400, got: {resp}");
        assert!(resp.contains(r#""error":"Value out of range"#), "No reason: {resp}");
        assert_eq!(sink.command_count(), 0);

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn control_needs_the_key() {
        let sink = Arc::new(MockSink::new());
        let result = start_http_server(local_config(0), sink.clone(), new_shared_status())
            .await
            .expect("should bind");
        let port = result.bound_port;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let body = Some(r#"{"command":"next"}"#);
        let missing = request_with_key(port, "POST", "/api/v1/control", body, None).await;
        assert!(missing.contains("401"), "Expected 401, got: {missing}");
        let wrong = "f".repeat(KEY.len());
        let wrong = request_with_key(port, "POST", "/api/v1/control", body, Some(&wrong)).await;
        assert!(wrong.contains("401"), "Expected 401, got: {wrong}");
        assert_eq!(
            sink.command_count(),
            0,
            "No command may get through without the key"
        );

        let right = request_with_key(port, "POST", "/api/v1/control", body, Some(KEY)).await;
        assert!(right.contains("200 OK"), "Expected 200, got: {right}");
        assert_eq!(sink.command_count(), 1);

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn status_needs_the_key_and_health_does_not() {
        let result = start_http_server(
            local_config(0),
            Arc::new(MockSink::new()),
            new_shared_status(),
        )
        .await
        .expect("should bind");
        let port = result.bound_port;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let status = request_with_key(port, "GET", "/api/v1/status", None, None).await;
        assert!(status.contains("401"), "Expected 401, got: {status}");
        let health = request_with_key(port, "GET", "/api/v1/health", None, None).await;
        assert!(health.contains("200 OK"), "Expected 200, got: {health}");
        let page = request_with_key(port, "GET", "/", None, None).await;
        assert!(page.contains("200 OK"), "Expected 200, got: {page}");

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn sends_no_cors_headers() {
        let result = start_http_server(
            local_config(0),
            Arc::new(MockSink::new()),
            new_shared_status(),
        )
        .await
        .expect("should bind");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let resp = raw_http_request(result.bound_port, "GET", "/api/v1/status", None).await;
        assert!(resp.contains("200 OK"), "Expected 200, got: {resp}");
        assert!(!resp
            .to_ascii_lowercase()
            .contains("access-control-allow-origin"));

        let mut handle = result.handle;
        handle.stop();
    }

    #[tokio::test]
    async fn a_command_in_flight_when_remote_turns_off_does_not_run() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let sink = Arc::new(MockSink::new());
        let mut result = start_http_server(local_config(0), sink.clone(), new_shared_status())
            .await
            .expect("should bind");
        let port = result.bound_port;

        // A phone with the right key sends Show, but the body is still on its way.
        let body = r#"{"command":"show"}"#;
        let (head, tail) = body.split_at(5);
        let mut stream = tokio::net::TcpStream::connect(format!("127.0.0.1:{port}"))
            .await
            .expect("connect");
        let request = format!(
            "POST /api/v1/control HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Hark-Key: {KEY}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{head}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.expect("write");
        // The request is past the key check. The test runtime has one thread,
        // so this runs once the handler is waiting for the body.
        result.handle.admitted.notified().await;

        // Remote turns off. Then the rest of the body arrives.
        result.handle.stop();
        stream.write_all(tail.as_bytes()).await.expect("write");
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");

        assert!(response.contains("503"), "Expected 503, got: {response}");
        assert_eq!(sink.command_count(), 0, "Show must not run after Remote is off");
    }

    #[tokio::test]
    async fn a_status_request_waiting_when_remote_turns_off_gets_nothing() {
        let status = new_shared_status();
        status.write().await.live_verse = Some("John 3:16".into());
        let mut result =
            start_http_server(local_config(0), Arc::new(MockSink::new()), status.clone())
                .await
                .expect("should bind");
        let port = result.bound_port;

        // The frontend is writing the snapshot, so the request passes the key
        // check and waits for the lock. The test runtime has one thread, so
        // this goes on once the handler is waiting for the lock.
        let writing = status.write().await;
        let request =
            tokio::spawn(async move { raw_http_request(port, "GET", "/api/v1/status", None).await });
        result.handle.admitted.notified().await;

        // Remote turns off. Then the write finishes.
        result.handle.stop();
        drop(writing);
        let response = request.await.expect("request");

        assert!(response.contains("503"), "Expected 503, got: {response}");
        assert!(!response.contains("John 3:16"), "No status after Remote is off: {response}");
    }

    #[test]
    fn an_empty_key_lets_nobody_in() {
        assert!(!same_secret(b"", b""));
        assert!(!same_secret(b"abc", b""));
        assert!(!same_secret(b"abd", b"abc"));
        assert!(!same_secret(b"ab", b"abc"));
        assert!(same_secret(b"abc", b"abc"));
    }

    #[tokio::test]
    async fn port_conflict_returns_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();

        let sink = Arc::new(MockSink::new());
        let status = new_shared_status();
        let config = local_config(port);

        let result = start_http_server(config, sink, status).await;
        assert!(result.is_err());
    }
}
