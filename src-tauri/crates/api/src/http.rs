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
/// Sent with the phone page. The relay sends the same ones with its copy
/// (`relay/src/index.ts`), so change them in both. The page is one file that
/// talks only to the server it came from.
const PAGE_HEADERS: [(HeaderName, &str); 4] = [
    (header::CACHE_CONTROL, "no-store"),
    (header::REFERRER_POLICY, "no-referrer"),
    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    (
        header::CONTENT_SECURITY_POLICY,
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
         img-src 'self' data: blob:; font-src data:; connect-src 'self'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ),
];
/// How often an idle event stream sends a comment, so proxies keep it open.
pub(crate) const PING_EVERY: Duration = Duration::from_secs(15);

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
        .map_err(|e| CommandError::no_server(format_args!("HTTP has no address to listen on: {e}")))?;

    let hub = Hub::new(config.key, sink, status, notify, config.search);

    let app = router(hub.clone());

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .map_err(|e| CommandError::no_server(format_args!("HTTP can't listen on {bind_addr}: {e}")))?;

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

pub(crate) fn router(hub: Arc<Hub>) -> Router {
    Router::new()
        .route("/", get(remote_page_handler))
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/pair", post(pair_handler))
        .route("/api/v1/status", get(status_handler))
        .route("/api/v1/events", get(events_handler))
        .route("/api/v1/picture", get(picture_handler))
        .route("/api/v1/control", post(control_handler))
        .route("/api/v1/search", get(search_handler))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(hub)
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
    #[allow(clippy::unused_async_trait_impl, reason = "axum's trait is async")]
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
    (PAGE_HEADERS, axum::response::Html(include_str!("remote.html")))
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
mod tests;
