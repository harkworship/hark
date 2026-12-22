//! The outbound link to the relay, so a phone on mobile data can reach Hark.
//!
//! Hark opens one WebSocket to the relay and the relay forwards what phones
//! send. Pairing and control go through the same `Hub` functions the LAN
//! server uses, so policy, pairing limits and logging don't differ.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;

use crate::command::{Asked, ByRole, RemoteCommand, Role};
use crate::error::CommandError;
use crate::hub::{unix_ms, ClientCounts, Gate, Hub, PictureInfo, PictureState, RelayState, Reply, Via};
use crate::pairing::CodeInfo;
use crate::status::StatusSnapshot;

/// Where the relay lives. `HARK_RELAY_URL` overrides it, for `wrangler dev`.
pub const RELAY_URL: &str = "https://remote-hark.jtechinnovations.tech";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Often enough that a link a hotspot has half dropped is noticed in under half a
/// minute, so phones aren't left looking at a screen that stopped changing.
const PING_EVERY: Duration = Duration::from_secs(10);
/// Nothing at all from the relay for this long, with two pings unanswered
/// and a little slack, means the link is dead even if TCP hasn't noticed.
const SILENT_AFTER: Duration = Duration::from_secs(2 * 10 + 5);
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

/// The link a phone opens to reach this run through the relay. `key` is the
/// key of `role`, and the link says which role it is for.
pub fn relay_link(base: &str, host: &str, key: &str, role: Role) -> String {
    format!("{base}/#host={host}&key={key}&role={}", role.as_str())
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
    /// `key_hash` is the operator's key. The relay learns the preacher's from
    /// `preacher_key_hash`, and works out a phone's role from the key it sends.
    Hello { host: &'a str, token: &'a str, key_hash: &'a str, preacher_key_hash: &'a str },
    Status { preacher: &'a StatusSnapshot, operator: &'a StatusSnapshot },
    /// Ask for a code for `role`. The relay makes it, so Hark never picks one
    /// and can't use the relay to find out which codes are taken.
    NewCode { id: u64, role: Role },
    /// Hark has no code for `role` any more. `code` is always `null`.
    Code { role: Role, code: Option<&'a str> },
    Ping,
    /// Hark is leaving on purpose, so the relay can stop answering for it.
    Bye,
    Key { key_hash: &'a str, preacher_key_hash: &'a str },
    Reply { id: u64, status: u16, body: &'a Value },
    /// The main screen has no picture to send. A picture itself goes as a
    /// binary message, see `picture_frame`.
    Picture { seq: u64, state: &'a str },
}

/// Relay to Hark. A message of a type this Hark doesn't know is `Unknown`.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
enum In {
    Ready,
    /// The answer to `new_code`. `ttl_ms` is the time the code has left, since
    /// this computer's clock may not agree with the relay's. `role` is the
    /// role the relay made the code for. A relay that sends none has only the
    /// operator's code, and must not be taken for making a preacher's.
    Code { id: Option<u64>, role: Option<Role>, code: Option<String>, ttl_ms: Option<u64> },
    Pair { id: u64, code: String, client: String },
    /// `key_hash` is the hash of the key the phone sent, so Hark can refuse a
    /// command whose key Disconnect all replaced while it was on its way.
    Control {
        id: u64,
        role: Option<Role>,
        body: Value,
        #[serde(default)]
        key_hash: Option<String>,
    },
    /// A phone's search. `kind` and `q` are as the phone sent them.
    Search {
        id: u64,
        role: Option<Role>,
        #[serde(default)]
        kind: String,
        #[serde(default)]
        q: String,
        #[serde(default)]
        key_hash: Option<String>,
    },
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

/// A picture as one binary message: the sequence number and the `screen_rev`
/// it was taken at, eight big-endian bytes each, then the JPEG. Binary because
/// it saves the quarter that base64 adds on every frame, and because one
/// message is one picture, so the relay never has to match a description to
/// bytes that arrive after it.
fn picture_frame(seq: u64, rev: u64, jpeg: &[u8]) -> Message {
    let mut bytes = Vec::with_capacity(16 + jpeg.len());
    bytes.extend_from_slice(&seq.to_be_bytes());
    bytes.extend_from_slice(&rev.to_be_bytes());
    bytes.extend_from_slice(jpeg);
    Message::Binary(bytes.into())
}

/// What tells the relay about `picture`: its JPEG, or that there is none.
fn picture_message(info: PictureInfo, jpeg: Option<&[u8]>) -> Option<Message> {
    match (info.state, jpeg) {
        (PictureState::Ok, Some(jpeg)) => Some(picture_frame(info.seq, info.rev.unwrap_or_default(), jpeg)),
        (PictureState::Ok, None) => None,
        (state, _) => {
            encode(&Out::Picture { seq: info.seq, state: state.as_str() }).map(|text| Message::Text(text.into()))
        }
    }
}

fn status_message(snapshot: &StatusSnapshot) -> Option<String> {
    let preacher = snapshot.for_role(Role::Preacher);
    let operator = snapshot.for_role(Role::Operator);
    encode(&Out::Status { preacher: &preacher, operator: &operator })
}

/// Who is waiting for a code from the relay. Nobody is waiting when Hark asked
/// by itself.
type CodeReply = oneshot::Sender<Option<CodeInfo>>;

/// A person's ask for `Role`'s code, and where to send the answer.
type Ask = (Role, CodeReply);

/// How long a person waits for the relay to make a code.
const CODE_WAIT: Duration = Duration::from_secs(5);

/// Asks the running link for a code. Cheap to clone.
#[derive(Clone)]
pub struct CodeAsk(mpsc::UnboundedSender<Ask>);

impl CodeAsk {
    /// A code for `role` from the relay, already in use on Hark.
    ///
    /// # Errors
    ///
    /// The relay didn't answer in time, said no, or the link has gone.
    pub async fn ask(&self, role: Role) -> Result<CodeInfo, CommandError> {
        let (reply, answer) = oneshot::channel();
        let failed = || CommandError::Server("The relay didn't give a code. Try again in a moment.".into());
        self.0.send((role, reply)).map_err(|_| failed())?;
        match tokio::time::timeout(CODE_WAIT, answer).await {
            Ok(Ok(Some(info))) => Ok(info),
            _ => Err(failed()),
        }
    }
}

/// What one run of the link connects to. Fixed when the link starts, so a
/// link still winding down can't pick up the next run's identity.
struct Target {
    base: String,
    url: String,
    host: String,
    token: String,
}

/// The answer to a control request from the relay. The role comes from the
/// key the phone sent, which `key_hash` stands for. The relay already forwards
/// no role other than the key's, and a preacher key is held to Preacher here
/// too, whatever `role` says.
fn control_reply(hub: &Hub, gate: &Gate, key_hash: Option<&str>, role: Option<Role>, body: Value) -> Reply {
    let Some(key_role) = key_hash.and_then(|hash| hub.key_role_of_hash(hash)) else {
        return Reply { status: 401, body: json!({ "error": "wrong_key" }) };
    };
    let role = if key_role == Role::Preacher { Some(Role::Preacher) } else { role };
    let asked = Asked::of(&body);
    let Ok(command) = serde_json::from_value::<RemoteCommand>(body) else {
        return Reply { status: 422, body: json!({ "success": false, "error": "bad_command" }) };
    };
    gate.run(|| hub.control(role, &command, &asked)).unwrap_or_else(|| Reply {
        status: 503,
        body: json!({ "success": false, "error": "Remote is off" }),
    })
}

/// The answer to a search request from the relay. It runs on its own task,
/// so a slow lookup never holds up the link.
async fn search_reply(
    hub: Arc<Hub>,
    gate: Gate,
    key_hash: Option<String>,
    role: Option<Role>,
    kind: String,
    q: String,
) -> Reply {
    let Some(key_role) = key_hash.as_deref().and_then(|hash| hub.key_role_of_hash(hash)) else {
        return Reply { status: 401, body: json!({ "error": "wrong_key" }) };
    };
    let role = if key_role == Role::Preacher { Some(Role::Preacher) } else { role };
    if gate.run(|| ()).is_none() {
        return Reply { status: 503, body: json!({ "success": false, "error": "Remote is off" }) };
    }
    hub.search(role, &kind, &q).await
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
    asks: mpsc::UnboundedSender<Ask>,
}

impl RelayHandle {
    /// A way to ask the link for a relay code.
    pub fn code_ask(&self) -> CodeAsk {
        CodeAsk(self.asks.clone())
    }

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
    // The relay closes a host id for good when Hark says bye, so each start
    // gets a new id and token.
    let (host, token) = hub.rotate_relay_identity();
    let url = host_url(base, &host)?;
    let target = Target { base: base.to_string(), url, host, token };
    let (asks, asks_rx) = mpsc::unbounded_channel();
    let gate = Gate::new();
    let (stop, stop_rx) = watch::channel(false);
    let run_id = RUNS.fetch_add(1, Ordering::Relaxed);
    hub.set_relay_state(run_id, RelayState::Connecting);
    let task = tokio::spawn(run(hub.clone(), run_id, target, gate.clone(), stop_rx, asks_rx, timing));
    Ok(RelayHandle { hub, run: run_id, gate, stop, task: Some(task), asks })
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
    target: Target,
    gate: Gate,
    stop: watch::Receiver<bool>,
    mut asks: mpsc::UnboundedReceiver<Ask>,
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
        let end = session(&hub, run_id, &target, &gate, &mut halt, &mut asks, timing).await;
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
    send_message(write, Message::Text(text.into())).await
}

async fn send_message<W>(write: &mut W, message: Message) -> bool
where
    W: Sink<Message> + Unpin,
{
    matches!(tokio::time::timeout(SEND_TIMEOUT, write.send(message)).await, Ok(Ok(())))
}

async fn session(
    hub: &Arc<Hub>,
    run_id: u64,
    target: &Target,
    gate: &Gate,
    halt: &mut Halt,
    asks: &mut mpsc::UnboundedReceiver<Ask>,
    timing: Timing,
) -> End {
    let connect = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(target.url.as_str()));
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
    let (found, finished) = mpsc::unbounded_channel();
    let mut link = Link {
        hub,
        run_id,
        target,
        gate,
        write: &mut write,
        ready: false,
        status: hub.watch_status(),
        codes: hub.watch_code(),
        keys: hub.watch_key(),
        pictures: hub.watch_picture(),
        key_hash: hub.key_hashes(),
        picture_sent: None,
        waiting: HashMap::new(),
        next_id: 1,
        relay_code: ByRole::default(),
        seen: ByRole::default(),
        found,
    };
    let Err(end) = link.run(read, finished, halt, asks, timing).await;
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

/// One connection to the relay, from the hello until it ends.
struct Link<'a, W> {
    hub: &'a Arc<Hub>,
    run_id: u64,
    target: &'a Target,
    gate: &'a Gate,
    write: &'a mut W,
    /// Whether the relay has taken the hello. Nothing else is sent before.
    ready: bool,
    status: watch::Receiver<StatusSnapshot>,
    codes: watch::Receiver<ByRole<Option<CodeInfo>>>,
    keys: watch::Receiver<ByRole<Arc<str>>>,
    pictures: watch::Receiver<Option<PictureInfo>>,
    /// The keys the relay knows, hashed.
    key_hash: ByRole<String>,
    /// The picture the relay has, by sequence number. Nothing is sent while no
    /// phone on the relay is an operator, and a phone that joins later gets the
    /// current picture because this is reset when the last one leaves.
    picture_sent: Option<u64>,
    /// Codes asked for and not yet answered, by id, with the role they are for.
    /// `None` is Hark's own ask.
    waiting: HashMap<u64, (Role, Option<CodeReply>)>,
    next_id: u64,
    /// The code the relay last gave this link for each role. A code on the
    /// watch that isn't this one was made some other way and gets swapped for a
    /// relay code.
    relay_code: ByRole<Option<String>>,
    /// The codes as of the last time this link looked, so a change to one role
    /// doesn't send the other's again.
    seen: ByRole<Option<CodeInfo>>,
    /// Where a finished search goes, to be sent from the loop that owns `write`.
    found: mpsc::UnboundedSender<(u64, Reply)>,
}

impl<W> Link<'_, W>
where
    W: Sink<Message> + Unpin,
{
    /// Says hello, then answers the relay and tells it what changes on Hark,
    /// until the link ends.
    async fn run<R>(
        &mut self,
        mut read: R,
        mut finished: mpsc::UnboundedReceiver<(u64, Reply)>,
        halt: &mut Halt,
        asks: &mut mpsc::UnboundedReceiver<Ask>,
        timing: Timing,
    ) -> Result<Infallible, End>
    where
        R: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
    {
        self.hello().await?;
        let mut ping = tokio::time::interval(timing.ping_every);
        ping.tick().await;
        // Anything from the relay, a pong included, moves this on.
        let mut deadline = tokio::time::Instant::now() + timing.silent_after;
        loop {
            tokio::select! {
                biased;
                () = halt.wait() => return Err(End::Stopped),
                incoming = read.next() => {
                    deadline = tokio::time::Instant::now() + timing.silent_after;
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            if let Some(message) = parse_in(text.as_str()) {
                                self.answer(message).await?;
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => return Err(self.dropped()),
                        Some(Err(e)) => {
                            log::info!("Relay link error: {e}");
                            return Err(self.dropped());
                        }
                        Some(Ok(_)) => {}
                    }
                }
                Some((id, reply)) = finished.recv() => self.reply(id, &reply).await?,
                Ok(()) = self.status.changed(), if self.ready => self.send_status().await?,
                Ok(()) = self.pictures.changed(), if self.ready => {
                    self.pictures.borrow_and_update();
                    self.send_picture().await?;
                }
                Ok(()) = self.codes.changed(), if self.ready => self.send_changed_codes().await?,
                Some((role, reply)) = asks.recv() => {
                    if self.ready && !reply.is_closed() {
                        self.ask_for_code(role, Some(reply)).await?;
                    } else {
                        let _ = reply.send(None);
                    }
                }
                Ok(()) = self.keys.changed(), if self.ready => {
                    self.keys.borrow_and_update();
                    self.send_keys(self.hub.key_hashes()).await?;
                }
                // A text message, since the relay's code can't see protocol pings.
                _ = ping.tick() => self.send(&Out::Ping).await?,
                () = tokio::time::sleep_until(deadline) => {
                    log::info!("The relay link went silent");
                    return Err(self.dropped());
                }
            }
        }
    }

    fn dropped(&self) -> End {
        End::Lost { ready: self.ready, error: DROPPED }
    }

    async fn send(&mut self, message: &Out<'_>) -> Result<(), End> {
        self.send_text(encode(message)).await
    }

    async fn send_text(&mut self, text: Option<String>) -> Result<(), End> {
        if send(self.write, text).await {
            Ok(())
        } else {
            Err(self.dropped())
        }
    }

    async fn hello(&mut self) -> Result<(), End> {
        // The hello carries the key as it is now, so a change after this one is seen.
        self.keys.borrow_and_update();
        let hello = encode(&Out::Hello {
            host: &self.target.host,
            token: &self.target.token,
            key_hash: &self.key_hash.operator,
            preacher_key_hash: &self.key_hash.preacher,
        });
        if send(self.write, hello).await {
            Ok(())
        } else {
            Err(End::Lost { ready: false, error: UNREACHABLE })
        }
    }

    /// Does what one message from the relay asks for.
    async fn answer(&mut self, message: In) -> Result<(), End> {
        match message {
            In::Ready => self.start().await,
            In::Code { id, role, code, ttl_ms } => {
                self.take_code(id, role, code, ttl_ms);
                Ok(())
            }
            In::Pair { id, code, client } => {
                let reply = pair_reply(self.hub, self.gate, &code, &client);
                self.reply(id, &reply).await
            }
            In::Control { id, role, body, key_hash } => {
                let reply = control_reply(self.hub, self.gate, key_hash.as_deref(), role, body);
                self.reply(id, &reply).await
            }
            In::Search { id, role, kind, q, key_hash } => {
                let (hub, gate, found) = (self.hub.clone(), self.gate.clone(), self.found.clone());
                tokio::spawn(async move {
                    let reply = search_reply(hub, gate, key_hash, role, kind, q).await;
                    let _ = found.send((id, reply));
                });
                Ok(())
            }
            In::Clients { preacher, operator } => {
                self.hub.set_relay_clients(ClientCounts { preacher, operator });
                if self.ready {
                    self.send_picture().await?;
                }
                Ok(())
            }
            In::Pong | In::Unknown => Ok(()),
        }
    }

    async fn reply(&mut self, id: u64, reply: &Reply) -> Result<(), End> {
        self.send(&Out::Reply { id, status: reply.status, body: &reply.body }).await
    }

    /// The relay took the hello: tell it everything a phone needs.
    async fn start(&mut self) -> Result<(), End> {
        self.ready = true;
        self.hub.set_relay_state(
            self.run_id,
            RelayState::Connected {
                url: relay_link(&self.target.base, &self.target.host, &self.hub.key(), Role::Operator),
            },
        );
        self.send_status().await?;
        // A new link knows no picture yet.
        self.picture_sent = None;
        self.pictures.borrow_and_update();
        self.send_picture().await?;
        self.seen = self.codes.borrow_and_update().clone();
        for role in Role::BOTH {
            if self.seen.get(role).is_some() {
                self.ask_for_code(role, None).await?;
            }
        }
        let now = self.hub.key_hashes();
        self.keys.borrow_and_update();
        if now != self.key_hash {
            self.send_keys(now).await?;
        }
        Ok(())
    }

    async fn send_status(&mut self) -> Result<(), End> {
        let text = status_message(&self.status.borrow_and_update());
        self.send_text(text).await
    }

    async fn send_keys(&mut self, now: ByRole<String>) -> Result<(), End> {
        let message = encode(&Out::Key { key_hash: &now.operator, preacher_key_hash: &now.preacher });
        self.key_hash = now;
        self.send_text(message).await
    }

    /// Sends the main screen's picture, if a phone wants it and the relay
    /// doesn't have it.
    async fn send_picture(&mut self) -> Result<(), End> {
        if self.hub.relay_operators() == 0 {
            self.picture_sent = None;
            return Ok(());
        }
        let Some((info, jpeg)) = self.hub.picture().filter(|(info, _)| self.picture_sent != Some(info.seq)) else {
            return Ok(());
        };
        self.picture_sent = Some(info.seq);
        let Some(message) = picture_message(info, jpeg.as_deref().map(Vec::as_slice)) else {
            return Ok(());
        };
        if send_message(self.write, message).await {
            Ok(())
        } else {
            Err(self.dropped())
        }
    }

    async fn ask_for_code(&mut self, role: Role, reply: Option<CodeReply>) -> Result<(), End> {
        let id = self.next_id;
        self.next_id += 1;
        self.waiting.insert(id, (role, reply));
        self.send(&Out::NewCode { id, role }).await
    }

    /// Puts a code the relay made to use, and gives it to whoever asked.
    fn take_code(&mut self, id: Option<u64>, made_for: Option<Role>, code: Option<String>, ttl_ms: Option<u64>) {
        let Some((role, reply)) = id.and_then(|id| self.waiting.remove(&id)) else { return };
        // Installing it tells the frontend, so a late answer still shows in Settings.
        let installed = code.filter(|_| made_for.unwrap_or(Role::Operator) == role).and_then(|code| {
            *self.relay_code.get_mut(role) = Some(code.clone());
            self.hub.install_code(role, code, unix_ms() + ttl_ms.unwrap_or(0)).ok()
        });
        if let Some(reply) = reply {
            let _ = reply.send(installed);
        }
    }

    async fn send_changed_codes(&mut self) -> Result<(), End> {
        let now = self.codes.borrow_and_update().clone();
        for role in Role::BOTH {
            if now.get(role) == self.seen.get(role) {
                continue;
            }
            self.seen.get_mut(role).clone_from(now.get(role));
            match now.get(role) {
                None => {
                    *self.relay_code.get_mut(role) = None;
                    self.send(&Out::Code { role, code: None }).await?;
                }
                Some(info) if self.relay_code.get(role).as_deref() != Some(info.code.as_str()) => {
                    self.ask_for_code(role, None).await?;
                }
                Some(_) => {}
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{CommandSink, Source};
    use crate::hub::{sha256_hex, Notice, Notify, PictureUpdate};
    use crate::search::{Found, Hit, HitKind, SearchError, SearchKind, SearchProvider, Searcher};
    use crate::status::new_shared_status;
    use std::sync::Mutex;
    use tokio::net::TcpListener;
    use tokio_tungstenite::WebSocketStream;

    #[test]
    fn the_relay_base_comes_from_the_environment_or_the_built_in_address() {
        assert_eq!(base_from(None), "https://remote-hark.jtechinnovations.tech");
        assert_eq!(base_from(Some("  ")), "https://remote-hark.jtechinnovations.tech");
        assert_eq!(base_from(Some("http://127.0.0.1:8787/")), "http://127.0.0.1:8787");
    }

    #[test]
    fn the_host_address_is_a_websocket_with_the_host_id() {
        assert_eq!(host_url("https://remote-hark.jtechinnovations.tech", "abc").unwrap(), "wss://remote-hark.jtechinnovations.tech/host?host=abc");
        assert_eq!(host_url("http://127.0.0.1:8787", "abc").unwrap(), "ws://127.0.0.1:8787/host?host=abc");
        assert!(host_url("ftp://x", "abc").is_err());
        assert_eq!(relay_link("https://r.app", "H", "K", Role::Preacher), "https://r.app/#host=H&key=K&role=preacher");
    }

    #[test]
    fn the_wait_between_tries_grows_and_stops_at_thirty_seconds() {
        let waits: Vec<u64> = (0..8).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 5, 10, 30, 30, 30, 30]);
    }

    #[test]
    fn messages_to_the_relay_have_the_contracts_shape() {
        let hello = encode(&Out::Hello { host: "H", token: "T", key_hash: "KH", preacher_key_hash: "PH" }).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&hello).unwrap(),
            json!({ "type": "hello", "host": "H", "token": "T", "key_hash": "KH", "preacher_key_hash": "PH" })
        );
        assert_eq!(
            serde_json::from_str::<Value>(&encode(&Out::NewCode { id: 7, role: Role::Preacher }).unwrap()).unwrap(),
            json!({ "type": "new_code", "id": 7, "role": "preacher" })
        );
        assert_eq!(serde_json::from_str::<Value>(&encode(&Out::Bye).unwrap()).unwrap(), json!({ "type": "bye" }));
        assert_eq!(serde_json::from_str::<Value>(&encode(&Out::Ping).unwrap()).unwrap(), json!({ "type": "ping" }));
        assert_eq!(
            serde_json::from_str::<Value>(&encode(&Out::Code { role: Role::Operator, code: None }).unwrap()).unwrap(),
            json!({ "type": "code", "role": "operator", "code": null })
        );
        assert_eq!(
            serde_json::from_str::<Value>(&encode(&Out::Key { key_hash: "x", preacher_key_hash: "y" }).unwrap()).unwrap(),
            json!({ "type": "key", "key_hash": "x", "preacher_key_hash": "y" })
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
        assert_eq!(
            parse_in(r#"{"type":"code","id":2,"code":"000123","ttl_ms":300000}"#),
            Some(In::Code { id: Some(2), role: None, code: Some("000123".into()), ttl_ms: Some(300_000) })
        );
        assert_eq!(
            parse_in(r#"{"type":"code","id":2,"role":"preacher","code":"000124","ttl_ms":5}"#),
            Some(In::Code { id: Some(2), role: Some(Role::Preacher), code: Some("000124".into()), ttl_ms: Some(5) })
        );
        assert_eq!(
            parse_in(r#"{"type":"code","id":2,"code":null}"#),
            Some(In::Code { id: Some(2), role: None, code: None, ttl_ms: None })
        );
        // The old message is gone, so a relay that still sends it is ignored.
        assert_eq!(parse_in(r#"{"type":"code_taken"}"#), Some(In::Unknown));
        assert_eq!(
            parse_in(r#"{"type":"pair","id":3,"code":"000123","client":"1.2.3.4"}"#),
            Some(In::Pair { id: 3, code: "000123".into(), client: "1.2.3.4".into() })
        );
        assert_eq!(
            parse_in(r#"{"type":"control","id":5,"role":"preacher","body":{"command":"next"}}"#),
            Some(In::Control { id: 5, role: Some(Role::Preacher), body: json!({ "command": "next" }), key_hash: None })
        );
        assert_eq!(
            parse_in(r#"{"type":"control","id":6,"role":null,"body":{"command":"hide"},"key_hash":"ab"}"#),
            Some(In::Control { id: 6, role: None, body: json!({ "command": "hide" }), key_hash: Some("ab".into()) })
        );
        assert_eq!(parse_in(r#"{"type":"clients","preacher":1,"operator":2}"#), Some(In::Clients { preacher: 1, operator: 2 }));
        assert_eq!(
            parse_in(r#"{"type":"search","id":8,"role":"operator","kind":"songs","q":"100","key_hash":"ab"}"#),
            Some(In::Search {
                id: 8,
                role: Some(Role::Operator),
                kind: "songs".into(),
                q: "100".into(),
                key_hash: Some("ab".into())
            })
        );
        // A search with nothing but an id still parses, and is then refused as a bad kind.
        assert_eq!(
            parse_in(r#"{"type":"search","id":9,"role":null}"#),
            Some(In::Search { id: 9, role: None, kind: String::new(), q: String::new(), key_hash: None })
        );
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
        (Hub::new("k".repeat(64), sink.clone(), new_shared_status(), notify, None), sink, notices)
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

    /// The next message of any kind, binary included.
    async fn next_any(ws: &mut Ws) -> Message {
        loop {
            let message = tokio::time::timeout(Duration::from_secs(5), ws.next())
                .await
                .expect("a message in time")
                .expect("open")
                .expect("no error");
            if matches!(message, Message::Text(_) | Message::Binary(_)) {
                return message;
            }
        }
    }

    /// The seq and JPEG in a picture message.
    fn picture_in(message: &Message) -> (u64, Vec<u8>) {
        let Message::Binary(bytes) = message else { panic!("not a picture: {message:?}") };
        (u64::from_be_bytes(bytes[..8].try_into().unwrap()), bytes[16..].to_vec())
    }

    /// The next message that passes `want`, skipping the rest.
    async fn next_until(ws: &mut Ws, want: impl Fn(&Value) -> bool) -> Value {
        loop {
            let message = next_json(ws).await;
            if want(&message) {
                return message;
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
        assert_eq!(hello["preacher_key_hash"], sha256_hex(&hub.key_for(Role::Preacher)));
        assert_ne!(hello["key_hash"], hello["preacher_key_hash"]);
        say(&mut ws, json!({ "type": "ready" })).await;
        ws
    }

    #[tokio::test]
    async fn the_link_says_hello_sends_status_and_answers_pair_and_control() {
        let (hub, sink, notices) = hub();
        hub.new_code(Role::Operator).unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        assert!(link.is_active());

        let mut ws = connected(&listener, &hub).await;
        let status = next_json(&mut ws).await;
        assert_eq!(status["type"], "status");
        assert_eq!(status["preacher"]["role"], "preacher");
        // Hark has a local code, so it asks the relay for one and takes the answer.
        let ask = next_json(&mut ws).await;
        assert_eq!(ask["type"], "new_code");
        assert_eq!(ask["role"], "operator");
        say(&mut ws, json!({ "type": "code", "id": ask["id"], "code": "424242", "ttl_ms": 300_000 })).await;
        until("the relay's code", || hub.code(Role::Operator).is_some_and(|c| c.code == "424242")).await;
        assert!(notices
            .lock()
            .unwrap()
            .iter()
            .any(|n| matches!(n, Notice::Code(Role::Operator, Some(c)) if c.code == "424242")));
        let code = hub.code(Role::Operator).unwrap();
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        let RelayState::Connected { url } = hub.relay_state() else { unreachable!() };
        assert_eq!(url, format!("{base}/#host={}&key={}&role=operator", hub.host(), hub.key()));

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
        assert_eq!(reply["body"]["role"], "operator");
        assert!(notices.lock().unwrap().contains(&Notice::Paired(Via::Relay, Role::Operator)));

        // Control: the preacher's policy applies here as on the LAN.
        say(&mut ws, json!({ "type": "control", "id": 3, "role": "preacher", "body": { "command": "blank" } , "key_hash": sha256_hex(&hub.key()) })).await;
        let reply = next_json(&mut ws).await;
        assert_eq!(reply["status"], 403);
        assert_eq!(reply["body"], json!({ "success": false, "error": "not_allowed" }));
        say(&mut ws, json!({ "type": "control", "id": 4, "role": "preacher", "body": { "command": "next" } , "key_hash": sha256_hex(&hub.key()) })).await;
        assert_eq!(next_json(&mut ws).await["status"], 200);
        say(&mut ws, json!({ "type": "control", "id": 5, "role": null, "body": { "command": "opacity" } , "key_hash": sha256_hex(&hub.key()) })).await;
        assert_eq!(next_json(&mut ws).await["status"], 422);
        assert_eq!(*sink.0.lock().unwrap(), [("remote:next".to_string(), Source::Preacher)]);

        // A command signed with a key Disconnect all has since replaced is refused,
        // and so is one with no key at all.
        let old = sha256_hex(&hub.key());
        hub.disconnect_all();
        say(&mut ws, json!({ "type": "control", "id": 6, "role": "preacher", "body": { "command": "next" }, "key_hash": old })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
        assert_eq!((reply["status"].clone(), reply["body"].clone()), (json!(401), json!({ "error": "wrong_key" })));
        say(&mut ws, json!({ "type": "control", "id": 7, "role": "preacher", "body": { "command": "next" } })).await;
        assert_eq!(next_until(&mut ws, |m| m["type"] == "reply").await["status"], 401);
        assert_eq!(sink.0.lock().unwrap().len(), 1, "an old key's command ran");

        // Phones on the relay count with the LAN's.
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 2 })).await;
        until("the relay's phones", || hub.clients() == ClientCounts { preacher: 1, operator: 2 }).await;

        link.stop().await;
        assert!(!link.is_active());
        assert_eq!(hub.relay_state(), RelayState::Off);
        assert_eq!(hub.clients(), ClientCounts::default());
    }

    /// Answer the `new_code` for `role` that a connected link sends after ready, if it has a code.
    async fn give_code(ws: &mut Ws, role: Role, code: &str) {
        let ask = next_json(ws).await;
        assert_eq!(ask["type"], "new_code");
        assert_eq!(ask["role"], role.as_str());
        say(ws, json!({ "type": "code", "id": ask["id"], "role": role.as_str(), "code": code, "ttl_ms": 300_000 })).await;
    }

    #[tokio::test]
    async fn a_code_asked_for_comes_from_the_relay_and_never_from_hark() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let ask = link.code_ask();
        let mut ws = connected(&listener, &hub).await;
        assert_eq!(next_json(&mut ws).await["type"], "status");
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;

        let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
        give_code(&mut ws, Role::Operator, "000987").await;
        let info = asked.await.unwrap().unwrap();
        assert_eq!(info.code, "000987");
        assert_eq!(hub.code(Role::Operator).unwrap().code, "000987");
        // Installing it doesn't make Hark ask again.
        assert!(tokio::time::timeout(Duration::from_millis(300), next_json(&mut ws)).await.is_err());

        // A code made on this computer is swapped for one from the relay.
        let local = hub.new_code(Role::Operator).unwrap();
        give_code(&mut ws, Role::Operator, "555555").await;
        until("swap", || hub.code(Role::Operator).is_some_and(|c| c.code == "555555")).await;
        assert_ne!(local.code, "555555");

        // Retiring it tells the relay to forget it.
        hub.retire_code(Role::Operator);
        assert_eq!(next_json(&mut ws).await, json!({ "type": "code", "role": "operator", "code": null }));
        link.stop().await;
    }

    /// Answers one search, but only once the test lets it, so a lookup can be
    /// held in flight while the link does other things.
    struct Held {
        release: Mutex<std::sync::mpsc::Receiver<()>>,
        asked: Mutex<Vec<(SearchKind, String)>>,
    }

    impl SearchProvider for Held {
        fn search(&self, kind: SearchKind, query: &str) -> Result<Found, SearchError> {
            self.asked.lock().unwrap().push((kind, query.to_string()));
            if query == "slow" {
                self.release.lock().unwrap().recv().unwrap();
            }
            Ok(Found {
                results: vec![Hit {
                    id: "sda:100".into(),
                    kind: HitKind::Hymn,
                    title: query.to_string(),
                    detail: "SDA Hymnal 100".into(),
                    text: None,
                }],
                ..Found::default()
            })
        }
    }

    #[tokio::test]
    async fn a_search_over_the_link_is_answered_for_an_operator_and_refused_for_a_preacher() {
        let (release, wait) = std::sync::mpsc::channel();
        let provider = Arc::new(Held { release: Mutex::new(wait), asked: Mutex::default() });
        let sink = Arc::new(Count::default());
        let hub = Hub::new(
            "k".repeat(64),
            sink.clone(),
            new_shared_status(),
            Arc::new(|_| {}),
            Some(Searcher(provider.clone())),
        );
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        assert_eq!(next_json(&mut ws).await["type"], "status");
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        let key_hash = sha256_hex(&hub.key());

        // The relay passes the role it knows; a preacher is refused before any lookup.
        say(&mut ws, json!({ "type": "search", "id": 1, "role": "preacher", "kind": "songs", "q": "100", "key_hash": key_hash })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
        assert_eq!((reply["id"].clone(), reply["status"].clone()), (json!(1), json!(403)));
        assert_eq!(reply["body"], json!({ "success": false, "error": "not_allowed" }));
        assert!(provider.asked.lock().unwrap().is_empty());

        // A key Disconnect all has replaced, or none at all, is refused too.
        say(&mut ws, json!({ "type": "search", "id": 2, "role": "operator", "kind": "songs", "q": "100", "key_hash": "old" })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 2).await;
        assert_eq!((reply["status"].clone(), reply["body"].clone()), (json!(401), json!({ "error": "wrong_key" })));
        say(&mut ws, json!({ "type": "search", "id": 3, "role": "operator", "kind": "songs", "q": "100" })).await;
        assert_eq!(next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 3).await["status"], 401);
        assert!(provider.asked.lock().unwrap().is_empty());

        // An operator gets results.
        say(&mut ws, json!({ "type": "search", "id": 4, "role": "operator", "kind": "songs", "q": "100", "key_hash": key_hash })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 4).await;
        assert_eq!(reply["status"], 200);
        assert_eq!(reply["body"]["results"][0]["id"], "sda:100");
        assert_eq!(reply["body"]["kind"], "songs");

        // A lookup that is still running doesn't hold up the link: a command
        // sent after it is answered first, then the lookup's reply arrives.
        say(&mut ws, json!({ "type": "search", "id": 5, "role": "operator", "kind": "songs", "q": "slow", "key_hash": key_hash })).await;
        say(&mut ws, json!({ "type": "control", "id": 6, "role": "operator", "body": { "command": "next" }, "key_hash": key_hash })).await;
        let first = next_until(&mut ws, |m| m["type"] == "reply").await;
        assert_eq!((first["id"].clone(), first["status"].clone()), (json!(6), json!(200)));
        release.send(()).unwrap();
        let second = next_until(&mut ws, |m| m["type"] == "reply").await;
        assert_eq!((second["id"].clone(), second["status"].clone()), (json!(5), json!(200)));

        link.stop().await;
    }

    #[test]
    fn a_picture_goes_as_one_binary_message_and_a_missing_one_as_text() {
        let ok = PictureInfo { seq: 258, state: PictureState::Ok, rev: Some(3) };
        let frame = picture_message(ok, Some(&[0xFF, 0xD8, 1])).unwrap();
        assert_eq!(picture_in(&frame), (258, vec![0xFF, 0xD8, 1]));
        let Message::Binary(bytes) = &frame else { unreachable!() };
        assert_eq!(&bytes[..16], &[0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 3], "seq, then the screen it shows");
        let closed = picture_message(PictureInfo { seq: 9, state: PictureState::Closed, rev: None }, None).unwrap();
        let Message::Text(text) = closed else { panic!("closed is text") };
        assert_eq!(serde_json::from_str::<Value>(text.as_str()).unwrap(), json!({ "type": "picture", "seq": 9, "state": "closed" }));
        assert!(picture_message(PictureInfo { seq: 1, state: PictureState::Ok, rev: Some(0) }, None).is_none());
    }

    #[tokio::test]
    async fn pictures_go_to_the_relay_only_while_an_operator_phone_is_on_it() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        assert_eq!(next_json(&mut ws).await["type"], "status");
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;

        // Nobody on the relay: the picture stays in Hark. The status after it
        // is the next thing on the wire, so the picture was not sent.
        hub.set_picture(PictureUpdate::Frame(vec![1, 1, 1], 0));
        hub.status.send_modify(|s| s.blanked = true);
        assert_eq!(next_json(&mut ws).await["type"], "status");

        // A preacher alone does not get one either.
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 0 })).await;
        until("the preacher", || hub.clients().preacher == 1).await;
        hub.status.send_modify(|s| s.blanked = false);
        assert_eq!(next_json(&mut ws).await["type"], "status");

        // An operator joins and gets the picture Hark already has.
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 1 })).await;
        assert_eq!(picture_in(&next_any(&mut ws).await), (1, vec![1, 1, 1]));

        // A new picture goes out once, and a state with no picture as text.
        hub.set_picture(PictureUpdate::Frame(vec![2, 2], 0));
        assert_eq!(picture_in(&next_any(&mut ws).await), (2, vec![2, 2]));
        hub.set_picture(PictureUpdate::Closed);
        let Message::Text(text) = next_any(&mut ws).await else { panic!("closed is text") };
        assert_eq!(serde_json::from_str::<Value>(text.as_str()).unwrap(), json!({ "type": "picture", "seq": 3, "state": "closed" }));

        // The operator leaves. Later pictures stay home, and when one comes
        // back the next picture is sent again even if it was seen before.
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 0 })).await;
        until("the operator to leave", || hub.clients().operator == 0).await;
        hub.set_picture(PictureUpdate::Frame(vec![4], 0));
        hub.status.send_modify(|s| s.blanked = true);
        assert_eq!(next_json(&mut ws).await["type"], "status");
        say(&mut ws, json!({ "type": "clients", "preacher": 1, "operator": 2 })).await;
        assert_eq!(picture_in(&next_any(&mut ws).await), (4, vec![4]));
        link.stop().await;
    }

    #[tokio::test]
    async fn a_relay_that_cannot_make_a_code_gives_a_plain_error() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let ask = link.code_ask();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        until("connected", || matches!(hub.relay_state(), RelayState::Connected { .. })).await;
        let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
        let request = next_json(&mut ws).await;
        say(&mut ws, json!({ "type": "code", "id": request["id"], "code": null })).await;
        let error = asked.await.unwrap().unwrap_err().to_string();
        assert!(error.contains("didn't give a code"), "{error}");
        assert!(hub.code(Role::Operator).is_none());
        link.stop().await;
    }

    #[tokio::test]
    async fn starting_the_relay_again_uses_a_new_host_id_and_token() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut first = start_relay(hub.clone(), &base).unwrap();
        let mut ws = accept(&listener).await;
        let one = next_json(&mut ws).await;
        first.stop().await;
        let mut second = start_relay(hub.clone(), &base).unwrap();
        let mut ws2 = accept(&listener).await;
        let two = next_json(&mut ws2).await;
        assert_ne!(one["host"], two["host"]);
        assert_ne!(one["token"], two["token"]);
        assert_eq!(two["host"], hub.host());
        second.stop().await;
    }

    #[tokio::test]
    async fn disconnect_all_sends_both_new_keys_and_drops_both_codes() {
        let (hub, _, _) = hub();
        hub.new_code(Role::Operator).unwrap();
        hub.new_code(Role::Preacher).unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        for _ in 0..2 {
            let ask = next_json(&mut ws).await;
            let code = if ask["role"] == "preacher" { "111222" } else { "333444" };
            say(&mut ws, json!({ "type": "code", "id": ask["id"], "role": ask["role"], "code": code, "ttl_ms": 300_000 })).await;
        }
        until("codes", || hub.code(Role::Operator).is_some() && hub.code(Role::Preacher).is_some()).await;

        let new = hub.disconnect_all();
        let mut seen = Vec::new();
        while seen.iter().filter(|m: &&Value| m["type"] == "code").count() < 2 || !seen.iter().any(|m| m["type"] == "key") {
            seen.push(next_json(&mut ws).await);
        }
        let key = seen.iter().find(|m| m["type"] == "key").unwrap();
        assert_eq!(key["key_hash"], sha256_hex(&new));
        assert_eq!(key["preacher_key_hash"], sha256_hex(&hub.key_for(Role::Preacher)));
        assert_ne!(key["key_hash"], key["preacher_key_hash"]);
        let mut roles: Vec<_> = seen.iter().filter(|m| m["type"] == "code").map(|m| (m["role"].clone(), m["code"].clone())).collect();
        roles.sort_by_key(|(role, _)| role.to_string());
        assert_eq!(roles, [(json!("operator"), Value::Null), (json!("preacher"), Value::Null)]);
        link.stop().await;
    }

    #[tokio::test]
    async fn each_role_gets_its_own_relay_code_and_pairs_with_its_own_key() {
        let (hub, _, notices) = hub();
        hub.new_code(Role::Preacher).unwrap();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        assert_eq!(next_json(&mut ws).await["type"], "status");
        // Only the preacher has a code, so only that one is asked for.
        give_code(&mut ws, Role::Preacher, "246810").await;
        until("the preacher's relay code", || hub.code(Role::Preacher).is_some_and(|c| c.code == "246810")).await;
        assert!(hub.code(Role::Operator).is_none());

        say(&mut ws, json!({ "type": "pair", "id": 1, "code": "246810", "client": "6.6.6.6" })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
        assert_eq!(reply["body"]["role"], "preacher");
        assert_eq!(reply["body"]["key"], hub.key_for(Role::Preacher));
        assert_ne!(reply["body"]["key"], hub.key());
        assert!(notices.lock().unwrap().contains(&Notice::Paired(Via::Relay, Role::Preacher)));

        // Asking for the operator's code leaves the preacher's alone.
        let ask = link.code_ask();
        let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
        give_code(&mut ws, Role::Operator, "135790").await;
        assert_eq!(asked.await.unwrap().unwrap().code, "135790");
        assert_eq!(hub.code(Role::Preacher).unwrap().code, "246810");
        say(&mut ws, json!({ "type": "pair", "id": 2, "code": "135790", "client": "6.6.6.7" })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 2).await;
        assert_eq!((reply["body"]["role"].clone(), reply["body"]["key"].clone()), (json!("operator"), json!(hub.key())));
        link.stop().await;
    }

    #[tokio::test]
    async fn a_relay_that_does_not_name_the_role_cannot_make_a_preacher_code() {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        let ask = link.code_ask();
        let asked = tokio::spawn(async move { ask.ask(Role::Preacher).await });
        let request = next_json(&mut ws).await;
        assert_eq!(request["role"], "preacher");
        // An older relay has one code per host and says nothing of roles.
        say(&mut ws, json!({ "type": "code", "id": request["id"], "code": "777777", "ttl_ms": 300_000 })).await;
        assert!(asked.await.unwrap().is_err());
        assert!(hub.code(Role::Preacher).is_none() && hub.code(Role::Operator).is_none());
        link.stop().await;
    }

    #[tokio::test]
    async fn a_command_takes_its_role_from_the_key_not_from_what_the_relay_says() {
        let (hub, sink, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_relay(hub.clone(), &base).unwrap();
        let mut ws = connected(&listener, &hub).await;
        next_json(&mut ws).await;
        let preacher = sha256_hex(&hub.key_for(Role::Preacher));
        let operator = sha256_hex(&hub.key());

        // The preacher key is a preacher whatever role comes with it.
        for (id, role) in [(1, json!("operator")), (2, json!(null))] {
            say(&mut ws, json!({ "type": "control", "id": id, "role": role, "body": { "command": "blank" }, "key_hash": preacher })).await;
            let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == id).await;
            assert_eq!((reply["status"].clone(), reply["body"]["error"].clone()), (json!(403), json!("not_allowed")));
        }
        say(&mut ws, json!({ "type": "control", "id": 3, "role": "operator", "body": { "command": "next" }, "key_hash": preacher })).await;
        assert_eq!(next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 3).await["status"], 200);
        assert_eq!(*sink.0.lock().unwrap(), [("remote:next".to_string(), Source::Preacher)]);

        // The operator key keeps the role it was sent with, and none is a script.
        say(&mut ws, json!({ "type": "control", "id": 4, "role": "operator", "body": { "command": "blank" }, "key_hash": operator })).await;
        assert_eq!(next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 4).await["status"], 200);
        say(&mut ws, json!({ "type": "control", "id": 5, "role": null, "body": { "command": "next" }, "key_hash": operator })).await;
        assert_eq!(next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 5).await["status"], 200);
        let sources: Vec<_> = sink.0.lock().unwrap().iter().map(|(_, s)| *s).collect();
        assert_eq!(sources, [Source::Preacher, Source::Operator, Source::Api]);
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

        // A command is already on its way when stop is called.
        say(&mut ws, json!({ "type": "control", "id": 1, "role": null, "body": { "command": "next" } , "key_hash": sha256_hex(&hub.key()) })).await;
        link.stop().await;
        let ran = sink.0.lock().unwrap().len();
        assert!(ran <= 1);
        let _ = ws
            .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } , "key_hash": sha256_hex(&hub.key()) }).to_string().into()))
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
        hub.shut_down();
        until("the link to end", || hub.relay_state() == RelayState::Off).await;
        let _ = ws
            .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } , "key_hash": sha256_hex(&hub.key()) }).to_string().into()))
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
