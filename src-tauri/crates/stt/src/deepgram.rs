use std::collections::HashSet;
use std::time::Duration;

use futures_util::future::BoxFuture;
use hark_audio::{AudioFrame, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE};
use tokio::sync::mpsc;
use tokio::time::{self, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use url::Url;

mod heard;
mod held;
mod link;
mod quiet;
mod socket;
mod trouble;

pub(crate) use heard::alternative_event;
use held::Held;
use link::Link;
use quiet::{quiet_cut, speech_floor, voiced, Lull};
use socket::{connect_once, reconnect_delay, run_socket, ws_error, Socket};
use trouble::Trouble;

use crate::error::SttError;
use crate::keyterms::bible_keyterms;
use crate::rest::DeepgramRestClient;
use crate::types::{SttConfig, TranscriptEvent};

const REST_FRAMES: usize = (5_000 / FRAME_MS) as usize;
/// The shortest batch a stop sends, unless that is all there is.
const MIN_BATCH_FRAMES: usize = (2_000 / FRAME_MS) as usize;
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

/// The key holds something no request can carry, such as a line break.
const BAD_KEY: &str = "That isn't a Deepgram API key. Copy it from Deepgram again and paste it in Settings.";

pub(crate) fn authorization(config: &SttConfig) -> Result<HeaderValue, SttError> {
    let mut value = HeaderValue::from_str(&format!("Token {}", config.api_key))
        .map_err(|_| SttError::Refused(BAD_KEY.into()))?;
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
        // Set while REST's last answer had no words and nobody has spoken since.
        let mut lull: Option<Lull> = None;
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
                    if lull.as_mut().is_some_and(|lull| lull.hear(std::iter::once(&frame))) {
                        lull = None;
                        events.send(TranscriptEvent::SpeechStarted).await.map_err(send_error)?;
                    }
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
                            lull = self.batch_answered(event, count).await?;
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

    /// REST answered for the first `count` held frames, with a final or with no words. It sends
    /// no speech events, so its answer stands in for them. Gives the lull when nobody has spoken.
    async fn batch_answered(
        &mut self,
        event: Option<TranscriptEvent>,
        count: usize,
    ) -> Result<Option<Lull>, SttError> {
        let lull = event
            .is_none()
            .then(|| Lull::after(&self.held.frames, count))
            .filter(|lull| !lull.over());
        self.held.published(count);
        self.link.rest_answered(&self.held).await?;
        let room = if lull.is_some() {
            TranscriptEvent::UtteranceEnd
        } else {
            TranscriptEvent::SpeechStarted
        };
        self.events.send(room).await.map_err(send_error)?;
        if let Some(event) = event {
            self.events.send(event).await.map_err(send_error)?;
            self.link.backup_works().await?;
        }
        Ok(lull)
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

type RestResult = Result<Option<TranscriptEvent>, SttError>;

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

#[expect(
    clippy::needless_pass_by_value,
    reason = "used with map_err on the owned channel error"
)]
fn send_error(error: mpsc::error::SendError<TranscriptEvent>) -> SttError {
    SttError::SendError(error.to_string())
}

#[cfg(test)]
mod tests;
