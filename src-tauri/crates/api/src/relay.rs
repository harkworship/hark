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

/// How often the link pings, how long it waits to hear anything back, and how long
/// it waits before each new try.
#[derive(Clone, Copy)]
struct Timing {
    ping_every: Duration,
    silent_after: Duration,
    retry_after: fn(usize) -> Duration,
}

const TIMING: Timing = Timing { ping_every: PING_EVERY, silent_after: SILENT_AFTER, retry_after: backoff };

/// The close codes of a relay that will never take this host id again: it ended the id
/// after Hark was away for a day, or another token has it.
const ID_IS_OVER: [u16; 2] = [4005, 4001];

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

/// What one run of the link connects to. Its own copy, so a link still
/// winding down can't pick up the next run's identity.
struct Target {
    base: String,
    url: String,
    host: String,
    token: String,
}

impl Target {
    /// The relay at `base`, under a host id and token it has never seen.
    fn new(hub: &Hub, base: &str) -> Result<Target, CommandError> {
        let (host, token) = hub.rotate_relay_identity();
        let url = host_url(base, &host)?;
        Ok(Target { base: base.to_string(), url, host, token })
    }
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
    let target = Target::new(&hub, base)?;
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
    /// The relay won't take this host id again, so trying it again is no use.
    IdOver,
}

const UNREACHABLE: &str = "Hark couldn't reach the relay. Check the internet connection.";
// The relay, or something in front of it such as a bot check, answered with
// an HTTP error, so the internet works and the operator can't fix it.
const REFUSED: &str = "The relay turned Hark away. Phones on the same Wi-Fi still work.";
const DROPPED: &str = "The relay closed the link. Hark will try again.";

async fn run(
    hub: Arc<Hub>,
    run_id: u64,
    mut target: Target,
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
        let id_over = matches!(end, End::IdOver);
        let (ready, error) = match end {
            End::Stopped => break,
            End::Lost { ready, error } => (ready, error),
            End::IdOver => (false, DROPPED),
        };
        if ready {
            tries = 0;
        }
        failed = true;
        hub.set_relay_state(run_id, RelayState::Failed { error: error.into() });
        let wait = (timing.retry_after)(tries);
        tries += 1;
        let wait = wait + Duration::from_millis(fastrand::u64(0..=u64::try_from(wait.as_millis()).unwrap_or(0) / 5));
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = halt.wait() => break,
        }
        // The address and QR code follow when the link is up again.
        if id_over && !halt.is_set() {
            log::info!("The relay has ended this host id, so the link takes a new one");
            if let Ok(renewed) = Target::new(&hub, &target.base) {
                target = renewed;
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
                        Some(Ok(Message::Close(Some(why)))) if ID_IS_OVER.contains(&u16::from(why.code)) => {
                            return Err(End::IdOver);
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
mod tests;
