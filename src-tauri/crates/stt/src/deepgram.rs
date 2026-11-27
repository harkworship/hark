use std::collections::{HashSet, VecDeque};
use std::time::Duration;

use futures_util::{future::BoxFuture, SinkExt, StreamExt};
use hark_audio::meter::compute_level;
use hark_audio::{AudioFrame, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{self, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{error::Error as WsError, Message};
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};
use url::Url;

use crate::error::SttError;
use crate::keyterms::bible_keyterms;
use crate::rest::DeepgramRestClient;
use crate::types::{SttConfig, TranscriptEvent, Word};

const REST_FRAMES: usize = (5_000 / FRAME_MS) as usize;
/// The shortest batch a stop sends, unless that is all there is.
const MIN_BATCH_FRAMES: usize = (2_000 / FRAME_MS) as usize;
/// Speech kept until its words are published, so a reconnect can replay it. 30 s is
/// 1.9 MB, and covers an ordinary outage. Past it the oldest speech goes first.
const HELD_FRAMES: usize = (30_000 / FRAME_MS) as usize;
const WS_FRAMES: usize = 4;
/// Replay after a reconnect goes about six times faster than speech, so a long
/// backlog catches up in seconds.
const CATCH_UP_FRAMES: usize = 20;
const WS_SEND_INTERVAL: Duration = Duration::from_millis(WS_FRAMES as u64 * FRAME_MS * 4 / 5);
const HEARTBEAT: Duration = Duration::from_secs(4);
const IO_TIMEOUT: Duration = Duration::from_secs(4);
const STABLE_LINK: Duration = Duration::from_secs(20);
/// REST answers in a row that end a REST outage. REST is called once per 5 s of speech,
/// so this is the 20 s of `STABLE_LINK` that the socket must hold, counted in answers. A
/// link that fails every few calls stays one outage, told once, until it has been steady
/// that long.
const REST_STABLE_ANSWERS: u32 = 4;
const REST_RETRY: Duration = Duration::from_secs(3);
/// How long a stop waits for Deepgram's last results before it closes anyway.
const STOP_SOCKET_WAIT: Duration = Duration::from_millis(1_500);
/// Nothing waits on a stop's REST calls: `stop_transcription` has already replied, and late
/// finals still reach the transcript. So the limit is set by what a held 30 s needs at
/// about a second a call, not by what the operator waits for.
const STOP_REST_WAIT: Duration = Duration::from_secs(12);
const SLOW_STOP: &str = "Deepgram did not finish in time when listening stopped";
const ERRORED_STOP: &str = "Deepgram answered with an error when listening stopped";
const DROPPED_STOP: &str = "the connection to Deepgram dropped when listening stopped";
const UNREACHABLE_STOP: &str = "Hark couldn't reach Deepgram. Check the internet connection";
/// Socket tries a start gets before it has to lean on REST. Each try is bounded by
/// `IO_TIMEOUT`, so there is no wall clock on top of it to cut a slow try short.
const START_TRIES: u32 = 3;
/// After the tries run out, how long REST has to answer before the start fails. It
/// covers 5 s of speech reaching REST, and the call.
const REST_VERDICT: Duration = Duration::from_secs(15);
/// Once the socket looks blocked, how slowly it is tried again. REST carries the words.
const BLOCKED_RETRY: Duration = Duration::from_secs(30);
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub struct DeepgramClient {
    config: SttConfig,
}

impl std::fmt::Debug for DeepgramClient {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DeepgramClient")
            .field("model", &self.config.model)
            .finish_non_exhaustive()
    }
}

impl DeepgramClient {
    pub fn new(config: SttConfig) -> Self {
        Self { config }
    }

    pub async fn start(
        self,
        audio: mpsc::Receiver<AudioFrame>,
        events: mpsc::Sender<TranscriptEvent>,
    ) -> Result<(), SttError> {
        if self.config.api_key.is_empty() {
            return Err(SttError::ApiKeyMissing);
        }
        let url = listen_url("wss://api.deepgram.com/v1/listen", &self.config, true)?;
        let rest = DeepgramRestClient::new(&self.config)?;
        let mut request = url.as_str().into_client_request().map_err(ws_error)?;
        request
            .headers_mut()
            .insert("Authorization", authorization(&self.config)?);
        tokio::select! {
            result = run(request, &rest, audio, &events, Pace::LIVE) => result,
            () = events.closed() => Ok(()),
        }
    }
}

pub(crate) fn authorization(config: &SttConfig) -> Result<HeaderValue, SttError> {
    let mut value = HeaderValue::from_str(&format!("Token {}", config.api_key))
        .map_err(|_| SttError::ConnectionFailed("Invalid Deepgram API key".into()))?;
    value.set_sensitive(true);
    Ok(value)
}

pub(crate) fn listen_url(endpoint: &str, config: &SttConfig, live: bool) -> Result<Url, SttError> {
    let mut url =
        Url::parse(endpoint).map_err(|error| SttError::ConnectionFailed(error.to_string()))?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("model", &config.model);
        query.append_pair("encoding", "linear16");
        query.append_pair("sample_rate", &SAMPLE_RATE.to_string());
        query.append_pair("channels", "1");
        query.append_pair("punctuate", "true");
        query.append_pair("smart_format", "true");
        if live {
            query.append_pair("interim_results", "true");
            query.append_pair("endpointing", "300");
            query.append_pair("utterance_end_ms", "1000");
            query.append_pair("vad_events", "true");
        }
        if let Some(language) = &config.language {
            query.append_pair("language", language);
        }

        let core = ["Jesus", "Christ", "God", "Lord", "Holy Spirit"];
        let books = bible_keyterms();
        let mut seen = HashSet::new();
        for term in core.into_iter().chain(books.iter().map(String::as_str)) {
            if seen.insert(term) {
                query.append_pair("keyterm", term);
                if seen.len() == 100 {
                    break;
                }
            }
        }
    }
    Ok(url)
}

/// Audio whose words have not reached the transcript yet. Frames leave only when
/// their text was published: a REST answer went out, or a socket final covers them.
/// So after any drop nothing is missing, and nothing published is sent again.
struct Held {
    frames: VecDeque<AudioFrame>,
    /// How many of the oldest frames the current socket has been sent.
    sent: usize,
    /// Frames sent on the current socket, which is Deepgram's clock for its timestamps.
    stream_sent: u64,
}

impl Held {
    fn new() -> Self {
        Self { frames: VecDeque::new(), sent: 0, stream_sent: 0 }
    }

    fn len(&self) -> usize {
        self.frames.len()
    }

    fn unsent(&self) -> usize {
        self.frames.len() - self.sent
    }

    /// Whether the oldest frame had to go to stay inside the bound.
    fn push(&mut self, frame: AudioFrame) -> bool {
        let full = self.frames.len() == HELD_FRAMES;
        if full {
            self.frames.pop_front();
            self.sent = self.sent.saturating_sub(1);
        }
        self.frames.push_back(frame);
        full
    }

    /// A new socket starts its clock at zero and gets everything held again.
    fn restart(&mut self) {
        self.sent = 0;
        self.stream_sent = 0;
    }

    fn take_unsent(&mut self, most: usize) -> Vec<u8> {
        let count = self.unsent().min(most);
        let bytes = pcm(self.frames.iter().skip(self.sent).take(count));
        self.sent += count;
        self.stream_sent += count as u64;
        bytes
    }

    /// The socket published words up to `end_secs` of its stream.
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "seconds from Deepgram are small, and negatives are clamped to zero"
    )]
    fn finalized(&mut self, end_secs: f64) {
        let end = (end_secs * 1_000.0).round().max(0.0) as u64 / FRAME_MS;
        let first = self.stream_sent - self.sent as u64;
        let done = usize::try_from(end.saturating_sub(first)).unwrap_or(usize::MAX);
        let done = done.min(self.sent);
        self.frames.drain(..done);
        self.sent -= done;
    }

    /// The first `count` frames were published by REST.
    fn published(&mut self, count: usize) {
        let count = count.min(self.frames.len());
        self.frames.drain(..count);
        // `sent` is stale while the socket is down, but never reads past what is held.
        self.sent = self.sent.saturating_sub(count);
    }
}

/// What went wrong with Deepgram, as far as the operator needs to know.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Trouble {
    Key,
    Credit,
    RateLimited,
    Unwell,
    Offline,
    /// A 4xx at the handshake that is not about the key, credit or rate.
    Refused,
    /// A proxy or the network said no (403, 407) after Deepgram had worked.
    Blocked,
}

impl Trouble {
    /// `ever_up` is whether the socket has connected before. A proxy can start saying
    /// 403 or 407 mid-service, which is the network's doing and can pass. At the
    /// start a 403 is the key's.
    fn of(error: &SttError, ever_up: bool) -> Self {
        match error {
            SttError::Http(403 | 407) if ever_up => Self::Blocked,
            SttError::Http(401 | 403) => Self::Key,
            SttError::Http(402) => Self::Credit,
            SttError::Http(429) => Self::RateLimited,
            // A request timeout can pass. Other 4xx answers won't change on a retry.
            SttError::Http(408) => Self::Unwell,
            SttError::Http(400..=499) => Self::Refused,
            SttError::Http(_) | SttError::ParseError(_) => Self::Unwell,
            _ => Self::Offline,
        }
    }

    /// Retrying cannot fix these, so the session ends and says why.
    fn fatal(self) -> bool {
        matches!(self, Self::Key | Self::Credit | Self::Refused)
    }

    /// What the operator reads when the start never worked. Retrying is theirs to do.
    fn start_message(self) -> &'static str {
        match self {
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Try again in a minute, \
                 or switch to Whisper in Settings."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Try again in a minute, \
                 or switch to Whisper in Settings."
            }
            Self::Offline => {
                "Can't reach Deepgram. Check the internet connection and try again, \
                 or switch to Whisper in Settings."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram. Check the network and try again, \
                 or switch to Whisper in Settings."
            }
            Self::Key | Self::Credit | Self::Refused => self.message(),
        }
    }

    /// Said once the backup has carried words, which the first notice could not promise.
    fn message_with_backup(self) -> &'static str {
        match self {
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Offline => {
                "Deepgram's live connection is down. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram's live connection. Words still \
                 arrive, a few seconds late, through the backup. Hark keeps trying."
            }
            Self::Key | Self::Credit | Self::Refused => self.message(),
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::Key => "Deepgram rejected the API key. Check it in Settings.",
            Self::Credit => {
                "Deepgram has no credit left. Add credit at deepgram.com, \
                 or switch to Whisper in Settings."
            }
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Hark keeps trying \
                 and carries on as soon as it lets us in."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Hark keeps trying \
                 and carries on when it is back."
            }
            Self::Offline => {
                "Can't reach Deepgram. Check the internet connection. Hark keeps the \
                 last 30 seconds of speech and catches up when it is back."
            }
            Self::Refused => {
                "Deepgram refused the request. Check the Deepgram settings."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram. Check the network, or switch \
                 to Whisper in Settings. Hark keeps trying."
            }
        }
    }
}

/// The socket cannot connect but REST works, so the session goes on without it.
const LATE: &str = "Deepgram's live connection is blocked on this network, so words arrive a \
few seconds late. Hark keeps trying to connect.";

/// The handshake answered 400, so Deepgram refused the live settings, not the network.
const LATE_REFUSED: &str = "Deepgram refused the live connection's settings, so words arrive \
a few seconds late. Hark keeps trying to connect.";

const DROPPED: &str = "Deepgram was out of reach for over 30 seconds, so some speech \
wasn't transcribed.";

/// What the operator has been told about Deepgram. Connected only ever means the
/// live socket is up, never that REST is carrying the speech.
#[expect(clippy::struct_excessive_bools, reason = "each flag is one fact about the link")]
struct Link<'a> {
    events: &'a mpsc::Sender<TranscriptEvent>,
    shown: Option<bool>,
    ever_up: bool,
    failures: u32,
    /// Each kind is told once per outage, so two that alternate do not repeat.
    told: Vec<Trouble>,
    last: Option<Trouble>,
    /// REST has answered, so speech gets through without the socket.
    rest_ok: bool,
    /// A REST call failed before the socket first connected.
    rest_failed: Option<Trouble>,
    /// When the socket's start tries ran out.
    exhausted: Option<Instant>,
    /// A REST call is out, so the start is not judged until it answers or times out.
    rest_busy: bool,
    /// The operator was told the live connection is blocked.
    late_told: bool,
    /// REST has carried words since the socket went down.
    backup: bool,
    /// Held speech overflowed and the operator was told. Ends once the socket or REST
    /// catches up.
    overflowed: bool,
    /// REST answers in a row since its last failure.
    rest_good: u32,
    /// The last socket handshake before it first connected was answered with a 400.
    live_refused: bool,
    /// Reconnect tries since the link was last stable, which set the backoff.
    attempt: u32,
}

impl<'a> Link<'a> {
    fn new(events: &'a mpsc::Sender<TranscriptEvent>) -> Self {
        Self {
            events,
            shown: None,
            ever_up: false,
            failures: 0,
            told: Vec::new(),
            last: None,
            rest_ok: false,
            rest_failed: None,
            exhausted: None,
            rest_busy: false,
            late_told: false,
            backup: false,
            overflowed: false,
            rest_good: 0,
            live_refused: false,
            attempt: 0,
        }
    }

    async fn up(&mut self) -> Result<(), SttError> {
        if !self.ever_up {
            // Tries before the first connection were the start's, not an outage's, and
            // the slow retries while blocked must not leave the next backoff at its cap.
            self.failures = 0;
            self.attempt = 0;
        }
        self.ever_up = true;
        if self.shown.replace(true) != Some(true) {
            self.events.send(TranscriptEvent::Connected).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// The socket stayed up and caught up. Only now is the outage over, so a socket
    /// that connects and drops again does not tell the operator each time.
    fn settled(&mut self) {
        self.failures = 0;
        self.told.clear();
        self.backup = false;
    }

    fn next_attempt(&mut self) {
        self.attempt = self.attempt.saturating_add(1);
    }

    async fn down(&mut self) -> Result<(), SttError> {
        if self.shown.replace(false) != Some(false) {
            self.events.send(TranscriptEvent::Disconnected).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// One failed attempt. Before the first connection only the socket's own tries
    /// count toward the start, since REST can carry the session without it. After it,
    /// the second in a row is told once, in words.
    async fn failed(&mut self, trouble: Trouble, handshake: bool) -> Result<(), SttError> {
        self.last = Some(trouble);
        if !self.ever_up && handshake {
            // Once the start's tries are spent the socket is tried slowly in the
            // background, and those tries say nothing about the outage.
            if self.exhausted.is_none() {
                self.failures += 1;
                if self.failures >= START_TRIES {
                    self.exhausted = Some(Instant::now());
                }
            }
            return Ok(());
        }
        if !handshake {
            // REST is what failed, so it is no backup for now.
            self.rest_good = 0;
            self.backup = false;
        }
        if !self.ever_up && !self.late_told {
            self.rest_failed = Some(trouble);
            return Ok(());
        }
        self.failures += 1;
        // On REST alone a call that got no answer at all is a dead link, and waiting for
        // a second one would leave the operator on "late" for most of a minute.
        let dead = !handshake && !self.ever_up && trouble == Trouble::Offline;
        if (self.failures >= 2 || dead) && !self.told.contains(&trouble) {
            self.told.push(trouble);
            let message = if self.backup {
                trouble.message_with_backup()
            } else {
                trouble.message()
            };
            self.events.send(TranscriptEvent::Error(message.into())).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// REST answered, with words or with nothing to say. On REST alone, an outage ends
    /// once REST has answered `REST_STABLE_ANSWERS` times with no failure between:
    /// `failures` start over, and if the operator was told of an error they hear it is
    /// back, once. Answers between failures prove nothing, whatever the failures were.
    async fn rest_answered(&mut self, held: &Held) -> Result<(), SttError> {
        self.rest_ok = true;
        self.rest_failed = None;
        if self.late_told && !self.ever_up {
            self.rest_good += 1;
            if self.rest_good >= REST_STABLE_ANSWERS {
                self.failures = 0;
                if !self.told.is_empty() {
                    self.told.clear();
                    let late = if self.live_refused { LATE_REFUSED } else { LATE };
                    self.events.send(TranscriptEvent::Late(late.into())).await.map_err(send_error)?;
                }
            }
        }
        if held.len() < HELD_FRAMES / 2 {
            self.overflowed = false;
        }
        Ok(())
    }

    /// Once the socket's tries have run out before it ever connected: carry on over REST
    /// if it works, and say so once. End the start only when REST has not shown it works
    /// within `wait`.
    async fn start_check(&mut self, wait: Duration) -> Result<(), SttError> {
        let Some(since) = self.exhausted.filter(|_| !self.ever_up) else {
            return Ok(());
        };
        if self.rest_ok {
            if !std::mem::replace(&mut self.late_told, true) {
                log::warn!("[Deepgram] WebSocket blocked, carrying on over REST");
                let late = if self.live_refused { LATE_REFUSED } else { LATE };
                self.events.send(TranscriptEvent::Late(late.into())).await.map_err(send_error)?;
            }
            return Ok(());
        }
        // REST is retried until the window is over, since one failure can pass. A call
        // still out at the end gets to finish, so both really failed.
        if Instant::now() >= since + wait && !self.rest_busy {
            // REST's own trouble says more than a socket that never opened.
            let trouble = self.rest_failed.or(self.last).unwrap_or(Trouble::Offline);
            return Err(SttError::Refused(trouble.start_message().into()));
        }
        Ok(())
    }

    /// REST carried words. If the outage notice already went out without saying so,
    /// say it now, once.
    async fn backup_works(&mut self) -> Result<(), SttError> {
        if std::mem::replace(&mut self.backup, true) || (self.late_told && !self.ever_up) {
            return Ok(());
        }
        if let Some(trouble) = self.told.last() {
            let message = trouble.message_with_backup().to_owned();
            self.events.send(TranscriptEvent::Error(message)).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// Held speech overflowed. Told and logged once, whatever caused the outage.
    async fn dropped(&mut self) -> Result<(), SttError> {
        if std::mem::replace(&mut self.overflowed, true) {
            return Ok(());
        }
        log::warn!("[Deepgram] Held speech is over 30 s, dropping the oldest");
        self.events.send(TranscriptEvent::Missed(DROPPED.into())).await.map_err(send_error)
    }

    /// The socket sent everything and the backlog is gone, so the next overflow is new.
    fn caught_up(&mut self, held: &Held) {
        if held.unsent() == 0 && held.len() < HELD_FRAMES / 2 {
            self.overflowed = false;
        }
    }

    /// Listening stopped with speech no answer covered. It can be any part of the hold, so
    /// the message says how much, not where. `frames` are the voiced ones, since the hold
    /// also keeps silence. `why` is the reason the stop's REST calls saw, if they saw one.
    async fn left_behind(&self, frames: usize, why: Option<&str>) {
        let seconds = (frames as u64 * FRAME_MS + 500) / 1_000;
        if seconds == 0 {
            return;
        }
        log::warn!("[Deepgram] Stopped with {seconds} s of speech not transcribed");
        let (unit, verb) = if seconds == 1 { ("second", "wasn't") } else { ("seconds", "weren't") };
        let why = why.unwrap_or(SLOW_STOP);
        let message = format!("{seconds} {unit} of speech {verb} transcribed, because {why}.");
        let _ = self.events.send(TranscriptEvent::Missed(message)).await;
    }
}

/// How fast reconnect waits, the heartbeat and the handshake limit run. Tests shorten them.
#[derive(Clone, Copy)]
struct Pace {
    waits: u32,
    beat: u32,
    io: u32,
}

impl Pace {
    const LIVE: Self = Self { waits: 1, beat: 1, io: 1 };

    fn scale(self, wait: Duration) -> Duration {
        wait / self.waits
    }

    fn heartbeat(self) -> Duration {
        HEARTBEAT / self.beat
    }

    fn handshake(self) -> Duration {
        IO_TIMEOUT / self.io
    }
}

struct Session<'a> {
    request: &'a Request,
    rest: &'a DeepgramRestClient,
    events: &'a mpsc::Sender<TranscriptEvent>,
    pace: Pace,
    held: Held,
    link: Link<'a>,
}

async fn run(
    request: Request,
    rest: &DeepgramRestClient,
    mut audio: mpsc::Receiver<AudioFrame>,
    events: &mpsc::Sender<TranscriptEvent>,
    pace: Pace,
) -> Result<(), SttError> {
    let mut session = Session {
        request: &request,
        rest,
        events,
        pace,
        held: Held::new(),
        link: Link::new(events),
    };
    let mut first = true;
    loop {
        let Some(mut socket) = session.recover(&mut audio, first).await? else {
            return Ok(());
        };
        first = false;
        log::info!("[Deepgram] WebSocket connected");
        session.link.up().await?;
        let opened = Instant::now();
        let held = &mut session.held;
        match run_socket(&mut socket, held, &mut session.link, &mut audio, pace).await {
            Ok(()) => return Ok(()),
            Err(error) => log::warn!("[Deepgram] WebSocket lost: {error}"),
        }
        if opened.elapsed() >= STABLE_LINK {
            session.link.attempt = 0;
        }
        session.link.down().await?;
        log::info!("[Deepgram] Using REST while WebSocket reconnects");
    }
}

impl Session<'_> {
    fn next_delay(&mut self, first: bool) -> Duration {
        if first {
            return Duration::ZERO;
        }
        let mut delay = reconnect_delay(self.link.attempt, fastrand::u32(75..=125));
        self.link.next_attempt();
        // With the start's tries spent, REST is the way in. The socket is tried slowly.
        if self.link.exhausted.is_some() && !self.link.ever_up {
            delay = delay.max(BLOCKED_RETRY);
        }
        self.pace.scale(delay)
    }

    /// Judge a failed connect or REST call. Fatal ones end the session.
    async fn trouble(&mut self, error: &SttError, handshake: bool) -> Result<(), SttError> {
        log::warn!("[Deepgram] {error}");
        let mut trouble = Trouble::of(error, self.link.ever_up);
        // A proxy or firewall can answer the upgrade with 403. REST settles whether it is
        // the key: a 401 or 403 there is, and a 403 once REST has worked is not.
        let first_handshake = handshake && !self.link.ever_up;
        if first_handshake {
            self.link.live_refused = matches!(error, SttError::Http(400));
        }
        if (first_handshake || self.link.rest_ok) && matches!(error, SttError::Http(403)) {
            trouble = Trouble::Blocked;
        }
        // Only the handshake refusing us is final. A REST call may fail for its own reasons,
        // unless REST has never worked, when its refusal is the answer to the start.
        if trouble == Trouble::Refused && !handshake && (self.link.rest_ok || self.link.ever_up) {
            trouble = Trouble::Unwell;
        }
        // A filtering firewall can refuse the upgrade with any other 4xx while HTTPS works.
        // Only REST's answer settles it, so the first handshake does not end the start on
        // its own. 401 and 402 are about the account and stay final.
        if first_handshake && trouble == Trouble::Refused {
            trouble = Trouble::Blocked;
        }
        if trouble.fatal() {
            return Err(SttError::Refused(trouble.message().into()));
        }
        self.link.down().await?;
        self.link.failed(trouble, handshake).await?;
        self.link.start_check(self.pace.scale(REST_VERDICT)).await
    }

    /// Keep reconnecting. Meanwhile REST turns the held speech into text, 5 s at a
    /// time. A reconnect cancels the batch in flight and the socket takes those
    /// frames, since REST published nothing for them. Returns None if listening
    /// stopped first.
    async fn recover(
        &mut self,
        audio: &mut mpsc::Receiver<AudioFrame>,
        first: bool,
    ) -> Result<Option<Socket>, SttError> {
        let (rest, events) = (self.rest, self.events);
        let connecting = connect_once(
            self.request,
            self.rest.tls(),
            self.next_delay(first),
            self.pace.handshake(),
        );
        tokio::pin!(connecting);
        let mut on_rest: Option<(BoxFuture<'_, RestResult>, usize)> = None;
        let mut rest_after = Instant::now();
        let verdict = self.pace.scale(REST_VERDICT);

        loop {
            // With the socket's tries spent, REST has until then to show it works.
            let give_up = self.link.exhausted.map(|at| at + verdict);
            self.link.rest_busy = on_rest.is_some();
            let judging = give_up.is_some() && !self.link.ever_up && !self.link.rest_ok;
            tokio::select! {
                () = time::sleep_until(give_up.unwrap_or_else(Instant::now)),
                    if judging && !self.link.rest_busy => {
                    self.link.start_check(verdict).await?;
                }
                result = &mut connecting => match result {
                    Ok(socket) => {
                        // The socket takes this batch's frames, so its answer never comes.
                        if on_rest.take().is_some() {
                            events.send(TranscriptEvent::Transcribed).await.map_err(send_error)?;
                        }
                        return Ok(Some(socket));
                    }
                    Err(error) => {
                        self.trouble(&error, true).await?;
                        let delay = self.next_delay(false);
                        connecting.set(connect_once(
                            self.request,
                            self.rest.tls(),
                            delay,
                            self.pace.handshake(),
                        ));
                    }
                },
                frame = audio.recv() => {
                    let Some(frame) = frame else {
                        let out = on_rest.is_some();
                        self.finish_on_rest(on_rest.take()).await;
                        if out {
                            let _ = events.send(TranscriptEvent::Transcribed).await;
                        }
                        return Ok(None);
                    };
                    if self.held.push(frame) {
                        self.link.dropped().await?;
                        if let Some((_, count)) = &mut on_rest {
                            *count = count.saturating_sub(1);
                        }
                    }
                }
                result = async {
                    match &mut on_rest {
                        Some((request, _)) => request.as_mut().await,
                        None => std::future::pending().await,
                    }
                } => {
                    let count = on_rest.take().map_or(0, |(_, count)| count);
                    self.link.rest_busy = false;
                    match result {
                        Ok(event) => {
                            self.held.published(count);
                            self.link.rest_answered(&self.held).await?;
                            if let Some(event) = event {
                                events.send(event).await.map_err(send_error)?;
                                self.link.backup_works().await?;
                            }
                            self.link.start_check(verdict).await?;
                        }
                        Err(error) => {
                            self.trouble(&error, false).await?;
                            rest_after = Instant::now() + self.pace.scale(REST_RETRY);
                        }
                    }
                    // Every batch closes its count, after the final it brought, so the room
                    // never reads quiet while a final is still on its way.
                    events.send(TranscriptEvent::Transcribed).await.map_err(send_error)?;
                }
            }
            if on_rest.is_none() && self.held.len() >= REST_FRAMES && Instant::now() >= rest_after {
                let count = quiet_cut(&self.held.frames);
                let batch = pcm(self.held.frames.iter().take(count));
                events.send(TranscriptEvent::Transcribing).await.map_err(send_error)?;
                on_rest = Some((Box::pin(rest.transcribe(batch)), count));
            }
        }
    }

    /// Listening stopped while the socket was down. A REST call already out is awaited first,
    /// since it carries the oldest held speech. The rest goes to REST oldest first, one call
    /// at a time, each published as it lands, all inside one limit. A short hold is one
    /// call. A longer one is cut at quiet points into batches of about 5 s, and a remainder
    /// under 2 s joins the last, so a batch is 2 to about 7 s. They are not sent together: on
    /// a slow uplink they would share it and all miss the limit, where one at a time keeps
    /// the oldest. Tells how much did not finish.
    async fn finish_on_rest(&mut self, in_flight: Option<(BoxFuture<'_, RestResult>, usize)>) {
        let deadline = Instant::now() + STOP_REST_WAIT;
        // Whether the latest batch could not connect. A cut-off before the first batch is
        // slow, since the call out says nothing about the fresh connections the batches use.
        let mut unreachable = false;
        // If the call out fails, its frames are still held and go out again below.
        if let Some((call, count)) = in_flight {
            if let Ok(Ok(event)) = time::timeout_at(deadline, call).await {
                self.held.published(count);
                self.heard_on_rest(event).await;
            }
        }
        let mut frames = std::mem::take(&mut self.held.frames);
        // The pooled connection may be dead, so these calls use a new one.
        let fresh = if frames.is_empty() {
            None
        } else {
            let made = self.rest.fresh();
            if let Err(error) = &made {
                log::warn!("[Deepgram] Stop reuses the pooled REST client: {error}");
            }
            made.ok()
        };
        let rest = fresh.as_ref().unwrap_or(self.rest);
        // Speech lost for each reason, in the order of `main_reason`.
        let mut lost = [0; 4];
        let floor = speech_floor(&frames);
        while !frames.is_empty() {
            if Instant::now() >= deadline {
                // The limit is spent, so another call would only be cut off.
                lost[if unreachable { 1 } else { 3 }] += voiced(frames.iter(), floor);
                break;
            }
            let cut = if frames.len() > REST_FRAMES { quiet_cut(&frames) } else { frames.len() };
            // A short remainder joins this batch instead of going out as a sliver.
            let count = if frames.len() - cut < MIN_BATCH_FRAMES { frames.len() } else { cut };
            let audio = pcm(frames.iter().take(count));
            let sound = voiced(frames.iter().take(count), floor);
            frames.drain(..count);
            let tries = async {
                match rest.transcribe(audio.clone()).await {
                    Err(error) => {
                        log::warn!("[Deepgram] Last REST call failed, trying once more: {error}");
                        rest.transcribe(audio).await
                    }
                    done => done,
                }
            };
            // The latest try of the batch decides the reason.
            let reason = match time::timeout_at(deadline, tries).await {
                Ok(Ok(event)) => {
                    unreachable = false;
                    self.heard_on_rest(event).await;
                    continue;
                }
                Ok(Err(error)) => {
                    log::warn!("[Deepgram] Last REST call failed: {error}");
                    unreachable = matches!(error, SttError::ConnectionFailed(_));
                    match error {
                        SttError::Http(_) | SttError::ParseError(_) => 0,
                        SttError::ConnectionFailed(_) => 1,
                        SttError::Dropped(_) => 2,
                        _ => 3,
                    }
                }
                Err(_) => {
                    // Cut off. It was the link if the try was still connecting.
                    log::warn!("[Deepgram] Last REST call timed out");
                    unreachable = rest.connecting();
                    if unreachable { 1 } else { 3 }
                }
            };
            lost[reason] += sound;
        }
        self.link.left_behind(lost.iter().sum(), main_reason(lost)).await;
    }

    async fn heard_on_rest(&mut self, event: Option<TranscriptEvent>) {
        self.link.rest_ok = true;
        if let Some(event) = event {
            let _ = self.events.send(event).await;
        }
    }
}

/// The reason that covers the most lost speech. On a tie the earlier one wins, since an
/// error answer or no connection says more than a late answer.
fn main_reason(lost: [usize; 4]) -> Option<&'static str> {
    let reasons = [ERRORED_STOP, UNREACHABLE_STOP, DROPPED_STOP, SLOW_STOP];
    let (index, most) = lost.iter().enumerate().rev().max_by_key(|(_, frames)| **frames)?;
    (*most > 0).then(|| reasons[index])
}

/// How far before the 5 s mark a REST batch may end, to land in a pause.
const CUT_SLACK_FRAMES: usize = (1_000 / FRAME_MS) as usize;
/// A pause is judged over this many frames (80 ms), since one quiet frame can be the gap
/// inside a word, like the stop in "doctor".
const CUT_WINDOW_FRAMES: usize = 4;

/// How many of the held frames the next REST batch takes: up to 5 s, ending in the middle
/// of the quietest 80 ms of the last second, so a word on the boundary is not split. On
/// ties the latest wins, so steady audio still gives whole 5 s batches.
fn quiet_cut(frames: &VecDeque<AudioFrame>) -> usize {
    let half = CUT_WINDOW_FRAMES / 2;
    let energy: Vec<f32> = frames
        .iter()
        .take(REST_FRAMES + half)
        .map(|frame| frame.samples.iter().map(|sample| sample * sample).sum())
        .collect();
    let last = REST_FRAMES.min(energy.len());
    let mut best = last;
    let mut quietest = f32::MAX;
    for cut in (last.saturating_sub(CUT_SLACK_FRAMES) + 1).max(1)..=last {
        // Near the end of what is held, the window is what exists.
        let window = &energy[cut.saturating_sub(half)..(cut + half).min(energy.len())];
        #[expect(clippy::cast_precision_loss, reason = "a window is a few frames")]
        let level = window.iter().sum::<f32>() / window.len() as f32;
        if level <= quietest {
            quietest = level;
            best = cut;
        }
    }
    best
}

/// The lowest level ever counted as lost speech, about -60 dBFS. Deepgram hears the audio
/// ungated, so a far or quiet voice, well under Whisper's 0.01 gate, is still speech to
/// it. A muted or unplugged mic sits below this.
const LOST_FLOOR: f32 = 0.001;
/// Any frame this loud is counted. Room tone and mixer hum stay under 0.01.
const LOUD: f32 = 0.015;

/// The level a quiet frame must pass to count as speech: 1.5 times the quiet level of the
/// same hold (its 10th percentile), so room tone alone is not counted, but a voice
/// over it is.
fn speech_floor(frames: &VecDeque<AudioFrame>) -> f32 {
    let mut levels: Vec<f32> =
        frames.iter().map(|frame| compute_level(&frame.samples).rms).collect();
    levels.sort_by(f32::total_cmp);
    levels.get(levels.len() / 10).map_or(LOST_FLOOR, |quiet| (quiet * 1.5).max(LOST_FLOOR))
}

/// How many of `frames` carry speech. What is held also has silence and room tone, and the
/// operator does not need telling that those were not transcribed.
fn voiced<'a>(frames: impl Iterator<Item = &'a AudioFrame>, floor: f32) -> usize {
    frames
        .filter(|frame| {
            let level = compute_level(&frame.samples).rms;
            level >= floor || level >= LOUD
        })
        .count()
}

type RestResult = Result<Option<TranscriptEvent>, SttError>;

fn reconnect_delay(attempt: u32, jitter_percent: u32) -> Duration {
    let base_ms = (500_u64 << attempt.min(6)).min(24_000);
    Duration::from_millis(base_ms * u64::from(jitter_percent) / 100)
}

async fn connect_once(
    request: &Request,
    tls: &native_tls::TlsConnector,
    delay: Duration,
    limit: Duration,
) -> Result<Socket, SttError> {
    time::sleep(delay).await;
    // A connector is built once, since connect_async builds a new one for every attempt.
    let connector = Some(Connector::NativeTls(tls.clone()));
    let connecting =
        tokio_tungstenite::connect_async_tls_with_config(request.clone(), None, false, connector);
    match time::timeout(limit, connecting).await {
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(WsError::Http(response))) => Err(SttError::Http(response.status().as_u16())),
        Ok(Err(error)) => Err(SttError::ConnectionFailed(error.to_string())),
        Err(_) => Err(SttError::ConnectionFailed("WebSocket handshake timed out".into())),
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "input is normalized and clamped to linear16 range"
)]
fn pcm<'a>(frames: impl ExactSizeIterator<Item = &'a AudioFrame>) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(frames.len() * FRAME_SAMPLES * 2);
    for frame in frames {
        for &sample in &frame.samples {
            let linear16 = (sample * 32_768.0).clamp(-32_768.0, 32_767.0) as i16;
            bytes.extend_from_slice(&linear16.to_le_bytes());
        }
    }
    bytes
}

async fn run_socket(
    socket: &mut Socket,
    held: &mut Held,
    link: &mut Link<'_>,
    audio: &mut mpsc::Receiver<AudioFrame>,
    pace: Pace,
) -> Result<(), SttError> {
    let events = link.events;
    held.restart();
    let now = Instant::now();
    let mut send_at = now;
    let beat = pace.heartbeat();
    let mut heartbeat = time::interval_at(now + beat, beat);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut received_since_heartbeat = true;
    let mut last_audio = now;
    let opened = now;

    loop {
        tokio::select! {
            frame = audio.recv() => {
                let Some(frame) = frame else {
                    return finish(socket, held, link).await;
                };
                if held.push(frame) {
                    link.dropped().await?;
                }
            }
            () = time::sleep_until(send_at), if held.unsent() > 0 => {
                let most = if held.unsent() > 3 * WS_FRAMES { CATCH_UP_FRAMES } else { WS_FRAMES };
                send(socket, Message::Binary(held.take_unsent(most).into())).await?;
                last_audio = Instant::now();
                send_at = last_audio + WS_SEND_INTERVAL;
                link.caught_up(held);
            }
            _ = heartbeat.tick() => {
                if !received_since_heartbeat {
                    return Err(SttError::WebSocketError("Deepgram stopped responding".into()));
                }
                received_since_heartbeat = false;
                if opened.elapsed() >= STABLE_LINK && held.unsent() == 0 {
                    link.settled();
                }
                if last_audio.elapsed() >= beat {
                    send(socket, Message::Text(r#"{"type":"KeepAlive"}"#.into())).await?;
                }
                send(socket, Message::Ping(Vec::new().into())).await?;
            }
            incoming = socket.next() => {
                received_since_heartbeat = true;
                match incoming.transpose().map_err(ws_error)? {
                    None | Some(Message::Close(_)) => {
                        return Err(SttError::WebSocketError("Deepgram closed the stream".into()));
                    }
                    Some(Message::Text(text)) => deliver(&text, held, events).await?,
                    Some(_) => {}
                }
            }
        }
    }
}

/// Listening stopped. Send what is still unsent, ask Deepgram to finish what it has,
/// and pass on its last results. Bounded, so a silent Deepgram cannot hold up the end.
async fn finish(
    socket: &mut Socket,
    held: &mut Held,
    link: &Link<'_>,
) -> Result<(), SttError> {
    let events = link.events;
    let flush = async {
        while held.unsent() > 0 {
            send(socket, Message::Binary(held.take_unsent(CATCH_UP_FRAMES * 2).into())).await?;
        }
        send(socket, Message::Text(r#"{"type":"CloseStream"}"#.into())).await?;
        while let Some(message) = socket.next().await {
            match message.map_err(ws_error)? {
                Message::Text(text) => deliver(&text, held, events).await?,
                Message::Close(_) => break,
                _ => {}
            }
        }
        Ok::<(), SttError>(())
    };
    match time::timeout(STOP_SOCKET_WAIT, flush).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => log::warn!("[Deepgram] Could not flush the last words: {error}"),
        Err(_) => log::warn!("[Deepgram] Deepgram did not answer the stop in time"),
    }
    // Whatever no final covered is lost. The stop is no slower for saying so.
    link.left_behind(voiced(held.frames.iter(), speech_floor(&held.frames)), None).await;
    Ok(())
}

async fn deliver(
    text: &str,
    held: &mut Held,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
    // A message Hark cannot read is not a broken connection, and a socket that
    // reconnects for it would replay speech that was already published.
    let heard = match parse_event(text) {
        Ok(heard) => heard,
        Err(error) => {
            log::warn!("[Deepgram] Skipped a message: {error}");
            return Ok(());
        }
    };
    if let Some(end) = heard.finalized_to {
        held.finalized(end);
    }
    if let Some(event) = heard.event {
        events.send(event).await.map_err(send_error)?;
    }
    Ok(())
}

async fn send(socket: &mut Socket, message: Message) -> Result<(), SttError> {
    time::timeout(IO_TIMEOUT, socket.send(message))
        .await
        .map_err(|_| SttError::WebSocketError("Deepgram write timed out".into()))?
        .map_err(ws_error)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "used with map_err on the owned transport error"
)]
fn ws_error(error: WsError) -> SttError {
    SttError::WebSocketError(error.to_string())
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "used with map_err on the owned channel error"
)]
fn send_error(error: mpsc::error::SendError<TranscriptEvent>) -> SttError {
    SttError::SendError(error.to_string())
}

struct Heard {
    event: Option<TranscriptEvent>,
    /// Seconds of the stream whose words are final now.
    finalized_to: Option<f64>,
}

fn parse_event(text: &str) -> Result<Heard, SttError> {
    let json: Value =
        serde_json::from_str(text).map_err(|error| SttError::ParseError(error.to_string()))?;
    let event = |event| Ok(Heard { event: Some(event), finalized_to: None });
    match json["type"].as_str() {
        Some("UtteranceEnd") => event(TranscriptEvent::UtteranceEnd),
        Some("SpeechStarted") => event(TranscriptEvent::SpeechStarted),
        Some("Error") => Err(SttError::WebSocketError(
            json["description"]
                .as_str()
                .unwrap_or("Deepgram reported an error")
                .into(),
        )),
        Some("Results") => {
            let is_final = json["is_final"].as_bool().unwrap_or(false);
            let event = alternative_event(
                &json["channel"]["alternatives"][0],
                is_final,
                json["speech_final"].as_bool().unwrap_or(false),
            )?;
            // Without timestamps, assume the final covers everything sent. That can
            // lose a second at a drop, where guessing less could say it twice.
            let finalized_to = is_final.then(|| {
                match (json["start"].as_f64(), json["duration"].as_f64()) {
                    (Some(start), Some(duration)) => start + duration,
                    _ => f64::INFINITY,
                }
            });
            Ok(Heard { event, finalized_to })
        }
        _ => Ok(Heard { event: None, finalized_to: None }),
    }
}

pub(crate) fn alternative_event(
    alt: &Value,
    is_final: bool,
    speech_final: bool,
) -> Result<Option<TranscriptEvent>, SttError> {
    let transcript = alt["transcript"]
        .as_str()
        .ok_or_else(|| SttError::ParseError("Deepgram response is missing its transcript".into()))?
        .to_owned();
    if transcript.is_empty() {
        return Ok(None);
    }
    let words = alt["words"].as_array().map_or_else(Vec::new, |items| {
        items
            .iter()
            .filter_map(|word| {
                Some(Word {
                    text: word["word"].as_str()?.to_owned(),
                    start: word["start"].as_f64()?,
                    end: word["end"].as_f64()?,
                    confidence: word["confidence"].as_f64()?,
                    punctuated_word: word["punctuated_word"].as_str().map(str::to_owned),
                })
            })
            .collect()
    });
    let event = if is_final {
        TranscriptEvent::Final {
            transcript,
            words,
            confidence: alt["confidence"].as_f64().unwrap_or(0.0),
            speech_final,
        }
    } else {
        TranscriptEvent::Partial { transcript, words }
    };
    Ok(Some(event))
}

#[cfg(test)]
mod tests;
