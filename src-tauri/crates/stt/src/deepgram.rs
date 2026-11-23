use std::collections::{HashSet, VecDeque};
use std::time::Duration;

use futures_util::{future::BoxFuture, SinkExt, StreamExt};
use hark_audio::{AudioFrame, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{self, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{error::Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use url::Url;

use crate::error::SttError;
use crate::keyterms::bible_keyterms;
use crate::rest::DeepgramRestClient;
use crate::types::{SttConfig, TranscriptEvent, Word};

const REST_FRAMES: usize = (5_000 / FRAME_MS) as usize;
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
const REST_RETRY: Duration = Duration::from_secs(3);
/// How long a stop waits for Deepgram's last results before it closes anyway.
const STOP_SOCKET_WAIT: Duration = Duration::from_millis(1_500);
const STOP_REST_WAIT: Duration = Duration::from_secs(5);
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
        self.frames.drain(..count.min(self.frames.len()));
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
}

impl Trouble {
    fn of(error: &SttError) -> Self {
        match error {
            SttError::Http(401 | 403) => Self::Key,
            SttError::Http(402) => Self::Credit,
            SttError::Http(429) => Self::RateLimited,
            SttError::Http(_) => Self::Unwell,
            _ => Self::Offline,
        }
    }

    /// Retrying cannot fix these, so the session ends and says why.
    fn fatal(self) -> bool {
        matches!(self, Self::Key | Self::Credit)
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
        }
    }
}

/// What the operator has been told about Deepgram. Connected only ever means the
/// live socket is up, never that REST is carrying the speech.
struct Link<'a> {
    events: &'a mpsc::Sender<TranscriptEvent>,
    shown: Option<bool>,
    ever_up: bool,
    failures: u32,
    /// Each kind is told once per outage, so two that alternate do not repeat.
    told: Vec<Trouble>,
}

impl<'a> Link<'a> {
    fn new(events: &'a mpsc::Sender<TranscriptEvent>) -> Self {
        Self { events, shown: None, ever_up: false, failures: 0, told: Vec::new() }
    }

    async fn up(&mut self) -> Result<(), SttError> {
        self.ever_up = true;
        self.failures = 0;
        self.told.clear();
        if self.shown.replace(true) != Some(true) {
            self.events.send(TranscriptEvent::Connected).await.map_err(send_error)?;
        }
        Ok(())
    }

    async fn down(&mut self) -> Result<(), SttError> {
        if self.shown.replace(false) != Some(false) {
            self.events.send(TranscriptEvent::Disconnected).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// One failed attempt. The second in a row is told once, in words. Before the
    /// first connection an error would read as a failed start, so only the
    /// Reconnecting state shows then.
    async fn failed(&mut self, trouble: Trouble) -> Result<(), SttError> {
        self.failures += 1;
        if self.ever_up && self.failures >= 2 && !self.told.contains(&trouble) {
            self.told.push(trouble);
            let message = trouble.message().to_owned();
            self.events.send(TranscriptEvent::Error(message)).await.map_err(send_error)?;
        }
        Ok(())
    }
}

/// How fast reconnect waits run. Tests shorten them.
#[derive(Clone, Copy)]
struct Pace(u32);

impl Pace {
    const LIVE: Self = Self(1);

    fn scale(self, wait: Duration) -> Duration {
        wait / self.0
    }
}

struct Session<'a> {
    request: &'a Request,
    rest: &'a DeepgramRestClient,
    events: &'a mpsc::Sender<TranscriptEvent>,
    pace: Pace,
    held: Held,
    link: Link<'a>,
    attempt: u32,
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
        attempt: 0,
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
        match run_socket(&mut socket, &mut session.held, &mut audio, events).await {
            Ok(()) => return Ok(()),
            Err(error) => log::warn!("[Deepgram] WebSocket lost: {error}"),
        }
        if opened.elapsed() >= STABLE_LINK {
            session.attempt = 0;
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
        let delay = reconnect_delay(self.attempt, fastrand::u32(75..=125));
        self.attempt = self.attempt.saturating_add(1);
        self.pace.scale(delay)
    }

    /// Judge a failed connect or REST call. Fatal ones end the session.
    async fn trouble(&mut self, error: &SttError) -> Result<(), SttError> {
        log::warn!("[Deepgram] {error}");
        let trouble = Trouble::of(error);
        if trouble.fatal() {
            return Err(SttError::Refused(trouble.message().into()));
        }
        self.link.down().await?;
        self.link.failed(trouble).await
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
        let connecting = connect_once(self.request, self.next_delay(first));
        tokio::pin!(connecting);
        let mut on_rest: Option<(BoxFuture<'_, RestResult>, usize)> = None;
        let mut rest_after = Instant::now();

        loop {
            tokio::select! {
                result = &mut connecting => match result {
                    Ok(socket) => return Ok(Some(socket)),
                    Err(error) => {
                        self.trouble(&error).await?;
                        connecting.set(connect_once(self.request, self.next_delay(false)));
                    }
                },
                frame = audio.recv() => {
                    let Some(frame) = frame else {
                        drop(on_rest);
                        self.finish_on_rest().await;
                        return Ok(None);
                    };
                    if self.held.push(frame) {
                        log::warn!("[Deepgram] Held speech is over 30 s, dropping the oldest");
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
                    match result {
                        Ok(event) => {
                            self.held.published(count);
                            if let Some(event) = event {
                                events.send(event).await.map_err(send_error)?;
                            }
                        }
                        Err(error) => {
                            self.trouble(&error).await?;
                            rest_after = Instant::now() + self.pace.scale(REST_RETRY);
                        }
                    }
                }
            }
            if on_rest.is_none() && self.held.len() >= REST_FRAMES && Instant::now() >= rest_after {
                let batch = pcm(self.held.frames.iter().take(REST_FRAMES));
                on_rest = Some((Box::pin(rest.transcribe(batch)), REST_FRAMES));
            }
        }
    }

    /// Listening stopped while the socket was down. One last REST call takes
    /// whatever is held.
    async fn finish_on_rest(&mut self) {
        if self.held.len() == 0 {
            return;
        }
        let audio = pcm(self.held.frames.iter());
        match time::timeout(STOP_REST_WAIT, self.rest.transcribe(audio)).await {
            Ok(Ok(Some(event))) => {
                let _ = self.events.send(event).await;
            }
            Ok(Ok(None)) => {}
            Ok(Err(error)) => log::warn!("[Deepgram] Last REST call failed: {error}"),
            Err(_) => log::warn!("[Deepgram] Last REST call timed out"),
        }
    }
}

type RestResult = Result<Option<TranscriptEvent>, SttError>;

fn reconnect_delay(attempt: u32, jitter_percent: u32) -> Duration {
    let base_ms = (500_u64 << attempt.min(6)).min(24_000);
    Duration::from_millis(base_ms * u64::from(jitter_percent) / 100)
}

async fn connect_once(request: &Request, delay: Duration) -> Result<Socket, SttError> {
    time::sleep(delay).await;
    match time::timeout(IO_TIMEOUT, tokio_tungstenite::connect_async(request.clone())).await {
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
    audio: &mut mpsc::Receiver<AudioFrame>,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
    held.restart();
    let now = Instant::now();
    let mut send_at = now;
    let mut heartbeat = time::interval_at(now + HEARTBEAT, HEARTBEAT);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut received_since_heartbeat = true;
    let mut last_audio = now;

    loop {
        tokio::select! {
            frame = audio.recv() => {
                let Some(frame) = frame else {
                    return finish(socket, held, events).await;
                };
                held.push(frame);
            }
            () = time::sleep_until(send_at), if held.unsent() > 0 => {
                let most = if held.unsent() > 3 * WS_FRAMES { CATCH_UP_FRAMES } else { WS_FRAMES };
                send(socket, Message::Binary(held.take_unsent(most).into())).await?;
                last_audio = Instant::now();
                send_at = last_audio + WS_SEND_INTERVAL;
            }
            _ = heartbeat.tick() => {
                if !received_since_heartbeat {
                    return Err(SttError::WebSocketError("Deepgram stopped responding".into()));
                }
                received_since_heartbeat = false;
                if last_audio.elapsed() >= HEARTBEAT {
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
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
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
    Ok(())
}

async fn deliver(
    text: &str,
    held: &mut Held,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
    let heard = parse_event(text)?;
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
