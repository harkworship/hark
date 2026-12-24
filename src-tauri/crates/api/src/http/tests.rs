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

/// The ones the relay puts on the same page, in `relay/src/index.ts`.
#[tokio::test]
async fn the_phone_page_is_kept_to_itself_as_on_the_relay() {
    let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
    let resp = raw_http_request(result.bound_port, "GET", "/", None).await;
    let head = resp.split("\r\n\r\n").next().unwrap_or_default();
    for line in [
        "content-type: text/html; charset=utf-8",
        "cache-control: no-store",
        "referrer-policy: no-referrer",
        "x-content-type-options: nosniff",
        "content-security-policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
         img-src 'self' data: blob:; font-src data:; connect-src 'self'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ] {
        assert!(head.lines().any(|sent| sent == line), "{line} is missing from {head}");
    }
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
        ("GET", "/api/v1/picture", None),
        ("GET", "/api/v1/search?kind=songs&q=a", None),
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
async fn a_phone_let_in_just_before_disconnect_all_gets_no_events() {
    let result = start(Arc::new(MockSink::new()), new_shared_status()).await;
    let hub = result.handle.hub();
    let let_in = || Authed {
        key: Arc::clone(hub.watch_key().borrow().get(Role::Operator)),
        key_role: Role::Operator,
        role: Some(Role::Operator),
    };
    let phone = let_in();
    assert_eq!(events_handler(AxumState(Arc::clone(&hub)), let_in()).await.status(), StatusCode::OK);
    hub.disconnect_all();
    assert_eq!(events_handler(AxumState(hub), phone).await.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn port_conflict_returns_error() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let result = start_http_server(local_config(port), Arc::new(MockSink::new()), new_shared_status(), quiet()).await;
    let said = result.err().expect("the port is taken").to_string();
    assert!(said.starts_with("This computer didn't let Hark use the network."), "{said}");
}
