//! The outbound link to the relay, so a phone on mobile data can reach Hark.
//!
//! Hark opens one WebSocket to the relay and the relay forwards what phones
//! send. Pairing and control go through the same `Hub` functions the LAN
//! server uses, so policy, pairing limits and logging don't differ.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

use crate::command::{RemoteCommand, Role};
use crate::error::CommandError;
use crate::hub::{sha256_hex, unix_ms, ClientCounts, Gate, Hub, Notice, RelayState, Reply, Via};
use crate::pairing::CodeInfo;
use crate::status::StatusSnapshot;

/// Where the relay lives. `HARK_RELAY_URL` overrides it, for `wrangler dev`.
pub const RELAY_URL: &str = "https://remote.hark.app";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(25);
/// Nothing at all from the relay for this long, with two pings unanswered
/// and a little slack, means the link is dead even if TCP hasn't noticed.
const SILENT_AFTER: Duration = Duration::from_secs(2 * 25 + 5);
/// How long a stop waits for the link to close politely before it cuts it.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// Numbers the relay links of this process, so a late notice from an old one
/// can be told from the newest. The first run is 1.
static RUNS: AtomicU64 = AtomicU64::new(1);

/// How often the link pings and how long it waits to hear anything back.
#[derive(Clone, Copy)]
struct Timing {
    ping_every: Duration,
    silent_after: Duration,
}

const TIMING: Timing = Timing { ping_every: PING_EVERY, silent_after: SILENT_AFTER };

const BACKOFF_SECS: [u64; 5] = [1, 2, 5, 10, 30];
/// Longest client address kept for the pairing limits.
const MAX_CLIENT: usize = 64;

/// The relay's base address: the environment's, or the built-in one. No
/// trailing slash.
pub fn relay_base() -> String {
    base_from(std::env::var("HARK_RELAY_URL").ok().as_deref())
}

fn base_from(env: Option<&str>) -> String {
    let url = env.map(str::trim).filter(|u| !u.is_empty()).unwrap_or(RELAY_URL);
    url.trim_end_matches('/').to_string()
}

/// The link a phone opens to reach this run through the relay.
pub fn relay_link(base: &str, host: &str, key: &str) -> String {
    format!("{base}/#host={host}&key={key}")
}

/// The WebSocket address Hark connects to.
fn host_url(base: &str, host: &str) -> Result<String, CommandError> {
    let ws = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return Err(CommandError::Server("The relay address isn't a web address.".into()));
    };
    Ok(format!("{}/host?host={host}", ws.trim_end_matches('/')))
}

/// Wait before try number `tries` (from 0): 1, 2, 5, 10, then 30 seconds.
fn backoff(tries: usize) -> Duration {
    Duration::from_secs(BACKOFF_SECS[tries.min(BACKOFF_SECS.len() - 1)])
}

/// Hark to relay.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Out<'a> {
    Hello { host: &'a str, token: &'a str, key_hash: &'a str },
    Status { preacher: &'a StatusSnapshot, operator: &'a StatusSnapshot },
    /// `ttl_ms` is the time the code has left, since this computer's clock
    /// may not agree with the relay's.
    Code {
        code: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ttl_ms: Option<u64>,
    },
    Ping,
    /// Hark is leaving on purpose, so the relay can stop answering for it.
    Bye,
    Key { key_hash: &'a str },
    Reply { id: u64, status: u16, body: &'a Value },
}

/// Relay to Hark. A message of a type this Hark doesn't know is `Unknown`.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
enum In {
    Ready,
    CodeTaken,
    Pair { id: u64, code: String, client: String },
    Control { id: u64, role: Option<Role>, body: Value },
    Clients { preacher: u32, operator: u32 },
    Pong,
    #[serde(other)]
    Unknown,
}

fn parse_in(text: &str) -> Option<In> {
    serde_json::from_str(text).ok()
}

fn encode(message: &Out<'_>) -> Option<String> {
    serde_json::to_string(message).ok()
}

fn status_message(snapshot: &StatusSnapshot) -> Option<String> {
    let preacher = snapshot.for_role(Role::Preacher);
    let operator = snapshot.for_role(Role::Operator);
    encode(&Out::Status { preacher: &preacher, operator: &operator })
}

fn code_message(code: Option<&CodeInfo>) -> Option<String> {
    code_message_at(code, unix_ms())
}

fn code_message_at(code: Option<&CodeInfo>, now: u64) -> Option<String> {
    encode(&Out::Code {
        code: code.map(|c| c.code.as_str()),
        ttl_ms: code.map(|c| c.expires_at.saturating_sub(now)),
    })
}

/// The answer to a control request from the relay.
fn control_reply(hub: &Hub, gate: &Gate, role: Option<Role>, body: Value) -> Reply {
    let Ok(command) = serde_json::from_value::<RemoteCommand>(body) else {
        return Reply { status: 422, body: json!({ "success": false, "error": "bad_command" }) };
    };
    gate.run(|| hub.control(role, &command)).unwrap_or_else(|| Reply {
        status: 503,
        body: json!({ "success": false, "error": "Remote is off" }),
    })
}

fn pair_reply(hub: &Hub, gate: &Gate, code: &str, client: &str) -> Reply {
    let client = client.get(..MAX_CLIENT).unwrap_or(client);
    gate.run(|| hub.pair(code, client, Via::Relay)).unwrap_or_else(|| Reply {
        status: 503,
        body: json!({ "error": "Remote is off" }),
    })
}

/// Handle to the running relay link. Call `stop()` to close it.
pub struct RelayHandle {
    hub: Arc<Hub>,
    run: u64,
    gate: Gate,
    stop: watch::Sender<bool>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl RelayHandle {
    /// Close the link. No command from the relay runs after this returns:
    /// the gate shuts first and waits for a command in hand, then the link
    /// task is ended. The task has finished by then, so the Off written here
    /// is the last word from this run.
    pub async fn stop(&mut self) {
        self.gate.close();
        self.stop.send_replace(true);
        if let Some(mut task) = self.task.take() {
            if tokio::time::timeout(STOP_GRACE, &mut task).await.is_err() {
                task.abort();
                let _ = task.await;
            }
        }
        self.hub.set_relay_state(self.run, RelayState::Off);
    }

    /// Whether the link is meant to be on.
    pub fn is_active(&self) -> bool {
        self.task.is_some() && !*self.stop.borrow()
    }
}

impl Drop for RelayHandle {
    fn drop(&mut self) {
        self.gate.close();
        // The task sees the stop, says bye and ends by itself.
        self.stop.send_replace(true);
    }
}

/// Open the link to the relay at `base` for this run of the phone server.
/// It connects in the background and keeps reconnecting until stopped, and
/// the hub's relay state says how it is going.
///
/// # Errors
///
/// The phone server has stopped, or `base` isn't a web address.
pub fn start_relay(hub: Arc<Hub>, base: &str) -> Result<RelayHandle, CommandError> {
    start_with(hub, base, TIMING)
}

fn start_with(hub: Arc<Hub>, base: &str, timing: Timing) -> Result<RelayHandle, CommandError> {
    if hub.is_stopped() {
        return Err(CommandError::Server("Remote is off".into()));
    }
    let url = host_url(base, hub.host())?;
    let base = base.to_string();
    let gate = Gate::new();
    let (stop, stop_rx) = watch::channel(false);
    let run_id = RUNS.fetch_add(1, Ordering::Relaxed);
    hub.set_relay_state(run_id, RelayState::Connecting);
    let task = tokio::spawn(run(hub.clone(), run_id, base, url, gate.clone(), stop_rx, timing));
    Ok(RelayHandle { hub, run: run_id, gate, stop, task: Some(task) })
}

/// Why a session ended.
enum End {
    Stopped,
    Lost { ready: bool, error: &'static str },
}

const UNREACHABLE: &str = "Hark couldn't reach the relay. Check the internet connection.";
// The relay, or something in front of it such as a bot check, answered with
// an HTTP error, so the internet works and the operator can't fix it.
const REFUSED: &str = "The relay turned Hark away. Phones on the same Wi-Fi still work.";
const DROPPED: &str = "The relay closed the link. Hark will try again.";

async fn run(
    hub: Arc<Hub>,
    run_id: u64,
    base: String,
    url: String,
    gate: Gate,
    stop: watch::Receiver<bool>,
    timing: Timing,
) {
    let mut halt = Halt { stop, hub: hub.watch_stopped() };
    let mut tries = 0;
    let mut failed = false;
    loop {
        if halt.is_set() {
            break;
        }
        // After a failure the state stays Failed until a connection works, so
        // the operator doesn't see it flicker on every try.
        if !failed {
            hub.set_relay_state(run_id, RelayState::Connecting);
        }
        let end = session(&hub, run_id, &base, &url, &gate, &mut halt, timing).await;
        hub.set_relay_clients(ClientCounts::default());
        match end {
            End::Stopped => break,
            End::Lost { ready, error } => {
                if ready {
                    tries = 0;
                }
                failed = true;
                hub.set_relay_state(run_id, RelayState::Failed { error: error.into() });
                let wait = backoff(tries);
                tries += 1;
                let wait = wait + Duration::from_millis(fastrand::u64(0..=u64::try_from(wait.as_millis()).unwrap_or(0) / 5));
                tokio::select! {
                    () = tokio::time::sleep(wait) => {}
                    () = halt.wait() => break,
                }
            }
        }
    }
    hub.set_relay_state(run_id, RelayState::Off);
}

/// Resolves when the link is told to stop or the phone server stops.
struct Halt {
    stop: watch::Receiver<bool>,
    hub: watch::Receiver<bool>,
}

impl Halt {
    fn is_set(&self) -> bool {
        *self.stop.borrow() || *self.hub.borrow()
    }

    async fn wait(&mut self) {
        async fn until_true(rx: &mut watch::Receiver<bool>) {
            while !*rx.borrow_and_update() {
                if rx.changed().await.is_err() {
                    return;
                }
            }
        }
        tokio::select! {
            () = until_true(&mut self.stop) => {}
            () = until_true(&mut self.hub) => {}
        }
    }
}

async fn send<W>(write: &mut W, text: Option<String>) -> bool
where
    W: Sink<Message> + Unpin,
{
    let Some(text) = text else { return true };
    matches!(tokio::time::timeout(SEND_TIMEOUT, write.send(Message::Text(text.into()))).await, Ok(Ok(())))
}

async fn session(
    hub: &Arc<Hub>,
    run_id: u64,
    base: &str,
    url: &str,
    gate: &Gate,
    halt: &mut Halt,
    timing: Timing,
) -> End {
    let connect = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(url));
    let socket = tokio::select! {
        () = halt.wait() => return End::Stopped,
        connected = connect => match connected {
            Ok(Ok((socket, _))) => socket,
            Ok(Err(e)) => {
                log::info!("Relay connect failed: {e}");
                let error = match e {
                    tokio_tungstenite::tungstenite::Error::Http(_) => REFUSED,
                    _ => UNREACHABLE,
                };
                return End::Lost { ready: false, error };
            }
            Err(_) => return End::Lost { ready: false, error: UNREACHABLE },
        },
    };
    let (mut write, read) = socket.split();
    let end = talk(hub, run_id, base, gate, halt, &mut write, read, timing).await;
    // Best effort. After a stop on purpose the relay is told to forget this
    // run, so phones that still hold its link are sent to pair again.
    let leave = async {
        if matches!(end, End::Stopped) {
            if let Some(bye) = encode(&Out::Bye) {
                let _ = write.send(Message::Text(bye.into())).await;
            }
        }
        let _ = write.send(Message::Close(None)).await;
    };
    let _ = tokio::time::timeout(Duration::from_secs(1), leave).await;
    end
}

#[allow(clippy::too_many_arguments)]
async fn talk<W, R>(
    hub: &Arc<Hub>,
    run_id: u64,
    base: &str,
    gate: &Gate,
    halt: &mut Halt,
    write: &mut W,
    mut read: R,
    timing: Timing,
) -> End
where
    W: Sink<Message> + Unpin,
    R: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let mut key_hash = sha256_hex(&hub.key());
    let mut status_rx = hub.watch_status();
    let mut code_rx = hub.watch_code();
    let mut key_rx = hub.watch_key();
    // The hello carries the key as it is now, so a change after this one is seen.
    key_rx.borrow_and_update();
    let hello = encode(&Out::Hello { host: hub.host(), token: hub.token(), key_hash: &key_hash });
    if !send(write, hello).await {
        return End::Lost { ready: false, error: UNREACHABLE };
    }
    let mut ping = tokio::time::interval(timing.ping_every);
    ping.tick().await;
    let mut ready = false;
    // Anything from the relay, a pong included, moves this on.
    let mut deadline = tokio::time::Instant::now() + timing.silent_after;

    macro_rules! send_or_lost {
        ($text:expr) => {
            if !send(write, $text).await {
                return End::Lost { ready, error: DROPPED };
            }
        };
    }

    loop {
        tokio::select! {
            biased;
            () = halt.wait() => return End::Stopped,
            incoming = read.next() => {
                deadline = tokio::time::Instant::now() + timing.silent_after;
                match incoming {
                Some(Ok(Message::Text(text))) => match parse_in(text.as_str()) {
                    Some(In::Ready) => {
                        ready = true;
                        hub.set_relay_state(run_id, RelayState::Connected {
                            url: relay_link(base, hub.host(), &hub.key()),
                        });
                        let text = status_message(&status_rx.borrow_and_update());
                        send_or_lost!(text);
                        let text = code_message(code_rx.borrow_and_update().as_ref());
                        send_or_lost!(text);
                        let now = sha256_hex(&hub.key());
                        key_rx.borrow_and_update();
                        if now != key_hash {
                            send_or_lost!(encode(&Out::Key { key_hash: &now }));
                            key_hash = now;
                        }
                    }
                    Some(In::CodeTaken) => {
                        // The relay hears the new code through the code watch.
                        if let Ok(info) = hub.new_code() {
                            hub.notify(Notice::Code(Some(info)));
                        }
                    }
                    Some(In::Pair { id, code, client }) => {
                        let reply = pair_reply(hub, gate, &code, &client);
                        send_or_lost!(encode(&Out::Reply { id, status: reply.status, body: &reply.body }));
                    }
                    Some(In::Control { id, role, body }) => {
                        let reply = control_reply(hub, gate, role, body);
                        send_or_lost!(encode(&Out::Reply { id, status: reply.status, body: &reply.body }));
                    }
                    Some(In::Clients { preacher, operator }) => {
                        hub.set_relay_clients(ClientCounts { preacher, operator });
                    }
                    Some(In::Pong | In::Unknown) | None => {}
                },
                Some(Ok(Message::Close(_))) | None => return End::Lost { ready, error: DROPPED },
                Some(Err(e)) => {
                    log::info!("Relay link error: {e}");
                    return End::Lost { ready, error: DROPPED };
                }
                Some(Ok(_)) => {}
                }
            }
            Ok(()) = status_rx.changed(), if ready => {
                let text = status_message(&status_rx.borrow_and_update());
                send_or_lost!(text);
            }
            Ok(()) = code_rx.changed(), if ready => {
                let text = code_message(code_rx.borrow_and_update().as_ref());
                send_or_lost!(text);
            }
            Ok(()) = key_rx.changed(), if ready => {
                key_rx.borrow_and_update();
                key_hash = sha256_hex(&hub.key());
                send_or_lost!(encode(&Out::Key { key_hash: &key_hash }));
            }
            _ = ping.tick() => {
                // A text message, since the relay's code can't see protocol pings.
                send_or_lost!(encode(&Out::Ping));
            }
            () = tokio::time::sleep_until(deadline) => {
                log::info!("The relay link went silent");
                return End::Lost { ready, error: DROPPED };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{CommandSink, Source};
    use crate::hub::Notify;
    use crate::status::new_shared_status;
    use std::sync::Mutex;
    use tokio::net::TcpListener;
    use tokio_tungstenite::WebSocketStream;

    #[test]
    fn the_relay_base_comes_from_the_environment_or_the_built_in_address() {
        assert_eq!(base_from(None), "https://remote.hark.app");
        assert_eq!(base_from(Some("  ")), "https://remote.hark.app");
        assert_eq!(base_from(Some("http://127.0.0.1:8787/")), "http://127.0.0.1:8787");
    }

    #[test]
    fn the_host_address_is_a_websocket_with_the_host_id() {
        assert_eq!(host_url("https://remote.hark.app", "abc").unwrap(), "wss://remote.hark.app/host?host=abc");
        assert_eq!(host_url("http://127.0.0.1:8787", "abc").unwrap(), "ws://127.0.0.1:8787/host?host=abc");
        assert!(host_url("ftp://x", "abc").is_err());
        assert_eq!(relay_link("https://r.app", "H", "K"), "https://r.app/#host=H&key=K");
    }

    #[test]
    fn the_wait_between_tries_grows_and_stops_at_thirty_seconds() {
        let waits: Vec<u64> = (0..8).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 5, 10, 30, 30, 30, 30]);
    }

    #[test]
    fn messages_to_the_relay_have_the_contracts_shape() {
        let hello = encode(&Out::Hello { host: "H", token: "T", key_hash: "KH" }).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&hello).unwrap(),
            json!({ "type": "hello", "host": "H", "token": "T", "key_hash": "KH" })
        );
        let code = CodeInfo { code: "000123".into(), expires_at: 9 };
        assert_eq!(
            serde_json::from_str::<Value>(&code_message_at(Some(&code), 4).unwrap()).unwrap(),
            json!({ "type": "code", "code": "000123", "ttl_ms": 5 })
        );
        // A code already past its time says so with a zero, not a wrap.
        assert_eq!(
            serde_json::from_str::<Value>(&code_message_at(Some(&code), 99).unwrap()).unwrap()["ttl_ms"],
            0
        );
        assert_eq!(serde_json::from_str::<Value>(&encode(&Out::Bye).unwrap()).unwrap(), json!({ "type": "bye" }));
        assert_eq!(serde_json::from_str::<Value>(&encode(&Out::Ping).unwrap()).unwrap(), json!({ "type": "ping" }));
        assert_eq!(
            serde_json::from_str::<Value>(&code_message(None).unwrap()).unwrap(),
            json!({ "type": "code", "code": null })
        );
        assert_eq!(
            serde_json::from_str::<Value>(&encode(&Out::Key { key_hash: "x" }).unwrap()).unwrap(),
            json!({ "type": "key", "key_hash": "x" })
        );
        let body = json!({ "key": "K" });
        assert_eq!(
            serde_json::from_str::<Value>(&encode(&Out::Reply { id: 4, status: 200, body: &body }).unwrap()).unwrap(),
            json!({ "type": "reply", "id": 4, "status": 200, "body": { "key": "K" } })
        );
    }

    #[test]
    fn a_status_message_carries_both_roles_already_filtered() {
        let mut snapshot = StatusSnapshot { on_air: true, ..StatusSnapshot::default() };
        snapshot.preview = Some(crate::status::Item { title: "Psalm 23".into(), ..Default::default() });
        let wire: Value = serde_json::from_str(&status_message(&snapshot).unwrap()).unwrap();
        assert_eq!(wire["type"], "status");
        assert_eq!(wire["preacher"]["role"], "preacher");
        assert_eq!(wire["preacher"]["preview"], Value::Null);
        assert_eq!(wire["operator"]["role"], "operator");
        assert_eq!(wire["operator"]["preview"]["title"], "Psalm 23");
    }

    #[test]
    fn messages_from_the_relay_parse() {
        assert_eq!(parse_in(r#"{"type":"ready"}"#), Some(In::Ready));
        assert_eq!(parse_in(r#"{"type":"code_taken"}"#), Some(In::CodeTaken));
        assert_eq!(
            parse_in(r#"{"type":"pair","id":3,"code":"000123","client":"1.2.3.4"}"#),
            Some(In::Pair { id: 3, code: "000123".into(), client: "1.2.3.4".into() })
        );
        assert_eq!(
            parse_in(r#"{"type":"control","id":5,"role":"preacher","body":{"command":"next"}}"#),
            Some(In::Control { id: 5, role: Some(Role::Preacher), body: json!({ "command": "next" }) })
        );
        assert_eq!(
            parse_in(r#"{"type":"control","id":6,"role":null,"body":{"command":"hide"}}"#),
            Some(In::Control { id: 6, role: None, body: json!({ "command": "hide" }) })
        );
        assert_eq!(parse_in(r#"{"type":"clients","preacher":1,"operator":2}"#), Some(In::Clients { preacher: 1, operator: 2 }));
        assert_eq!(parse_in(r#"{"type":"from_the_future"}"#), Some(In::Unknown));
        assert_eq!(parse_in("not json"), None);
        assert_eq!(parse_in(r#"{"type":"pair","id":"x"}"#), None);
    }

    // --- With a relay on this computer ---

    #[derive(Default)]
    struct Count(Mutex<Vec<(String, Source)>>);

    impl CommandSink for Count {
        fn emit(&self, event: &str, _: &str, source: Source) -> Result<(), CommandError> {
            self.0.lock().unwrap().push((event.to_string(), source));
            Ok(())
        }
    }

    type Notices = Arc<Mutex<Vec<Notice>>>;

    fn hub() -> (Arc<Hub>, Arc<Count>, Notices) {
        let sink = Arc::new(Count::default());
        let notices: Notices = Arc::default();
        let seen = notices.clone();
        let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
        (Hub::new("k".repeat(64), sink.clone(), new_shared_status(), notify), sink, notices)
    }

    async fn relay_listener() -> (TcpListener, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        (listener, base)
    }

    type Ws = WebSocketStream<tokio::net::TcpStream>;

    async fn accept(listener: &TcpListener) -> Ws {
        let (tcp, _) = listener.accept().await.unwrap();
        tokio_tungstenite::accept_async(tcp).await.unwrap()
    }

    async fn next_json(ws: &mut Ws) -> Value {
        loop {
            let message = tokio::time::timeout(Duration::from_secs(5), ws.next())
                .await
                .expect("a message in time")
                .expect("open")
                .expect("no error");
            if let Message::Text(text) = message {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    async fn say(ws: &mut Ws, value: Value) {
        ws.send(Message::Text(value.to_string().into())).await.unwrap();
    }

    async fn until(what: &str, mut ok: impl FnMut() -> bool) {
        for _ in 0..200 {
            if ok() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("timed out waiting for {what}");
    }

    /// Connect, say hello, get ready. Returns the server side of the link.
    async fn connected(listener: &TcpListener, hub: &Hub) -> Ws {
        let mut ws = accept(listener).await;
        let hello = next_json(&mut ws).await;
        assert_eq!(hello["type"], "hello");
        assert_eq!(hello["host"], hub.host());
        assert_eq!(hello["token"], hub.token());
        assert_eq!(hello["key_hash"], sha256_hex(&hub.key()));
        say(&mut ws, json!({ "type": "ready" })).await;
        ws
    }

    #[tokio::test]
    async fn the_link_says_hello_sends_status_and_answers_pair_and_control() {
        let (hub, sink, notices) = hub();
        let code = hub.new_code().unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        assert!(link.is_active());

        let mut ws = connected(&listener, &hub).await;
        let status = next_json(&mut ws).await;
        assert_eq!(status["type"], "status");
        assert_eq!(status["preacher"]["role"], "preacher");
        let sent_code = next_json(&mut ws).await;
        assert_eq!((sent_code["type"].clone(), sent_code["code"].clone()), (json!("code"), json!(code.code)));
        let ttl = sent_code["ttl_ms"].as_u64().unwrap();
        assert!(ttl > 0 && ttl <= 300_000, "{ttl}");
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        let RelayState::Connected { url } = hub.relay_state() else { unreachable!() };
        assert_eq!(url, format!("{base}/#host={}&key={}", hub.host(), hub.key()));

        // A status change goes out for both roles.
        hub.status.send_modify(|s| s.blanked = true);
        let changed = next_json(&mut ws).await;
        assert_eq!(changed["operator"]["blanked"], true);

        // Pairing: wrong, then right.
        say(&mut ws, json!({ "type": "pair", "id": 1, "code": "x", "client": "5.5.5.5" })).await;
        let reply = next_json(&mut ws).await;
        assert_eq!((reply["type"].clone(), reply["id"].clone(), reply["status"].clone()), (json!("reply"), json!(1), json!(401)));
        assert_eq!(reply["body"], json!({ "error": "wrong_code" }));
        say(&mut ws, json!({ "type": "pair", "id": 2, "code": code.code, "client": "5.5.5.5" })).await;
        let reply = next_json(&mut ws).await;
        assert_eq!(reply["status"], 200);
        assert_eq!(reply["body"]["key"], hub.key());
        assert!(notices.lock().unwrap().contains(&Notice::Paired(Via::Relay)));

        // Control: the preacher's policy applies here as on the LAN.
        say(&mut ws, json!({ "type": "control", "id": 3, "role": "preacher", "body": { "command": "blank" } })).await;
        let reply = next_json(&mut ws).await;
        assert_eq!(reply["status"], 403);
        assert_eq!(reply["body"], json!({ "success": false, "error": "not_allowed" }));
        say(&mut ws, json!({ "type": "control", "id": 4, "role": "preacher", "body": { "command": "next" } })).await;
        assert_eq!(next_json(&mut ws).await["status"], 200);
        say(&mut ws, json!({ "type": "control", "id": 5, "role": null, "body": { "command": "opacity" } })).await;
        assert_eq!(next_json(&mut ws).await["status"], 422);
        assert_eq!(*sink.0.lock().unwrap(), [("remote:next".to_string(), Source::Preacher)]);

        // Phones on the relay count with the LAN's.
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 2 })).await;
        until("the relay's phones", || hub.clients() == ClientCounts { preacher: 1, operator: 2 }).await;

        link.stop().await;
        assert!(!link.is_active());
        assert_eq!(hub.relay_state(), RelayState::Off);
        assert_eq!(hub.clients(), ClientCounts::default());
    }

    #[tokio::test]
    async fn a_code_the_relay_says_is_taken_is_replaced_and_resent() {
        let (hub, _, notices) = hub();
        let old = hub.new_code().unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        next_json(&mut ws).await;

        say(&mut ws, json!({ "type": "code_taken" })).await;
        let resent = next_json(&mut ws).await;
        assert_eq!(resent["type"], "code");
        assert_ne!(resent["code"], json!(old.code));
        assert!(notices.lock().unwrap().iter().any(|n| matches!(n, Notice::Code(Some(_)))));
        link.stop().await;
    }

    #[tokio::test]
    async fn disconnect_all_sends_the_new_key_and_drops_the_code() {
        let (hub, _, _) = hub();
        hub.new_code().unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        next_json(&mut ws).await;

        let new = hub.disconnect_all();
        let first = next_json(&mut ws).await;
        let second = next_json(&mut ws).await;
        let kinds = [first["type"].clone(), second["type"].clone()];
        assert!(kinds.contains(&json!("code")) && kinds.contains(&json!("key")), "{first} {second}");
        let key = [first, second].into_iter().find(|m| m["type"] == "key").unwrap();
        assert_eq!(key["key_hash"], sha256_hex(&new));
        link.stop().await;
    }

    #[tokio::test]
    async fn a_lost_link_is_retried_and_reported() {
        let (hub, _, notices) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let ws = connected(&listener, &hub).await;
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        drop(ws);
        until("failed", || matches!(hub.relay_state(), RelayState::Failed { .. })).await;
        // It comes back by itself, after the first wait of about a second.
        let mut ws = tokio::time::timeout(Duration::from_secs(5), connected(&listener, &hub)).await.expect("a retry");
        assert_eq!(next_json(&mut ws).await["type"], "status");
        until("connected again", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        let states: Vec<String> = notices
            .lock()
            .unwrap()
            .iter()
            .filter_map(|n| match n {
                Notice::Relay { .. } => Some(n.event().1["state"].as_str().unwrap().to_string()),
                _ => None,
            })
            .collect();
        assert_eq!(states[..4], ["connecting", "connected", "failed", "connected"]);
        link.stop().await;
    }

    #[tokio::test]
    async fn a_link_that_goes_silent_is_dropped_reported_and_retried() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let timing = Timing { ping_every: Duration::from_millis(100), silent_after: Duration::from_millis(500) };
        let mut link = start_with(hub.clone(), &base, timing).unwrap();
        // The fake relay is never read again, so nothing comes back, not even a pong.
        let _silent = connected(&listener, &hub).await;
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        until("failed", || matches!(hub.relay_state(), RelayState::Failed { .. })).await;
        let RelayState::Failed { error } = hub.relay_state() else { unreachable!() };
        assert!(error.contains("closed the link"), "{error}");
        let mut again = tokio::time::timeout(Duration::from_secs(5), connected(&listener, &hub)).await.expect("a retry");
        // The pings go out as text, which the relay can see and answer.
        assert_eq!(next_json(&mut again).await["type"], "status");
        let mut ping = next_json(&mut again).await;
        while ping["type"] != "ping" {
            ping = next_json(&mut again).await;
        }
        say(&mut again, json!({ "type": "pong" })).await;
        link.stop().await;
    }

    #[tokio::test]
    async fn a_link_that_keeps_answering_is_not_dropped() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let timing = Timing { ping_every: Duration::from_millis(100), silent_after: Duration::from_millis(500) };
        let mut link = start_with(hub.clone(), &base, timing).unwrap();
        let mut ws = connected(&listener, &hub).await;
        for _ in 0..12 {
            let message = next_json(&mut ws).await;
            if message["type"] == "ping" {
                say(&mut ws, json!({ "type": "pong" })).await;
            }
        }
        assert!(matches!(hub.relay_state(), RelayState::Connected { .. }));
        link.stop().await;
    }

    #[tokio::test]
    async fn stopping_on_purpose_says_bye_before_it_closes() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        next_json(&mut ws).await;
        link.stop().await;
        assert_eq!(next_json(&mut ws).await, json!({ "type": "bye" }));
    }

    #[tokio::test]
    async fn a_lost_link_does_not_say_bye() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        // The relay hangs up. Hark may only be reconnecting, so it keeps the room.
        ws.close(None).await.unwrap();
        until("failed", || matches!(hub.relay_state(), RelayState::Failed { .. })).await;
        link.stop().await;
    }

    #[tokio::test]
    async fn every_run_has_its_own_number_and_a_stopped_run_cannot_undo_the_next() {
        let (hub, _, notices) = hub();
        let (listener, base) = relay_listener().await;
        let mut first = start_relay(hub.clone(), &base).unwrap();
        let _ws = connected(&listener, &hub).await;
        let mut second = start_relay(hub.clone(), &base).unwrap();
        assert!(second.run > first.run);
        // The old run finishes after the new one began.
        first.stop().await;
        assert_eq!(hub.relay_state(), RelayState::Connecting);
        let offs = notices
            .lock()
            .unwrap()
            .iter()
            .filter(|n| matches!(n, Notice::Relay { run, state: RelayState::Off } if *run == first.run))
            .count();
        assert!(offs <= 1);
        second.stop().await;
        assert_eq!(hub.relay_state(), RelayState::Off);
    }

    #[tokio::test]
    async fn a_relay_that_answers_with_an_http_error_says_it_turned_hark_away() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        tokio::spawn(async move {
            loop {
                let (mut tcp, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = tokio::io::AsyncReadExt::read(&mut tcp, &mut buf).await;
                let _ = tokio::io::AsyncWriteExt::write_all(
                    &mut tcp,
                    b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n",
                )
                .await;
            }
        });
        let mut link = start_relay(hub.clone(), &base).unwrap();
        until("failed", || matches!(hub.relay_state(), RelayState::Failed { .. })).await;
        let RelayState::Failed { error } = hub.relay_state() else { unreachable!() };
        assert!(error.contains("turned Hark away"), "{error}");
        link.stop().await;
    }

    #[tokio::test]
    async fn a_relay_that_is_not_there_fails_in_words_and_keeps_trying() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        drop(listener);
        let mut link = start_relay(hub.clone(), &base).unwrap();
        until("failed", || matches!(hub.relay_state(), RelayState::Failed { .. })).await;
        let RelayState::Failed { error } = hub.relay_state() else { unreachable!() };
        assert!(error.contains("couldn't reach the relay"), "{error}");
        assert!(link.is_active());
        link.stop().await;
        assert_eq!(hub.relay_state(), RelayState::Off);
    }

    #[tokio::test]
    async fn no_command_runs_once_stop_has_returned() {
        let (hub, sink, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        next_json(&mut ws).await;

        // A command is already on its way when stop is called.
        say(&mut ws, json!({ "type": "control", "id": 1, "role": null, "body": { "command": "next" } })).await;
        link.stop().await;
        let ran = sink.0.lock().unwrap().len();
        assert!(ran <= 1);
        let _ = ws
            .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } }).to_string().into()))
            .await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(sink.0.lock().unwrap().len(), ran, "a command ran after stop");
    }

    #[tokio::test]
    async fn stopping_the_phone_server_ends_the_link_too() {
        let (hub, sink, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        next_json(&mut ws).await;
        hub.shut_down();
        until("the link to end", || hub.relay_state() == RelayState::Off).await;
        let _ = ws
            .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } }).to_string().into()))
            .await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(sink.0.lock().unwrap().is_empty());
        link.stop().await;
        assert!(start_relay(hub, &base).is_err(), "a stopped server can't open a link");
    }

    #[tokio::test]
    async fn a_bad_relay_address_is_refused_at_once() {
        let (hub, _, _) = hub();
        assert!(start_relay(hub, "ftp://relay").is_err());
    }
}
