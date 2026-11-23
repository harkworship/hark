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
const WS_FRAMES: usize = 4;
const WS_SEND_INTERVAL: Duration = Duration::from_millis(WS_FRAMES as u64 * FRAME_MS * 4 / 5);
const HEARTBEAT: Duration = Duration::from_secs(4);
const IO_TIMEOUT: Duration = Duration::from_secs(4);
const STABLE_LINK: Duration = Duration::from_secs(20);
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
            result = run(request, &rest, audio, &events) => result,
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

async fn run(
    request: Request,
    rest: &DeepgramRestClient,
    mut audio: mpsc::Receiver<AudioFrame>,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
    let mut initial = true;
    let mut attempt = 0;
    loop {
        let Some(mut recovered) =
            recover(&request, rest, &mut audio, events, &mut attempt, initial).await?
        else {
            return Ok(());
        };
        initial = false;
        log::info!("[Deepgram] WebSocket connected");
        update_link(events, recovered.rest_ok, true).await?;
        let opened = Instant::now();
        match run_socket(&mut recovered.socket, recovered.backlog, &mut audio, events).await {
            Ok(()) => return Ok(()),
            Err(error) => log::warn!("[Deepgram] WebSocket lost: {error}"),
        }
        if opened.elapsed() >= STABLE_LINK {
            attempt = 0;
        }
        update_link(events, true, false).await?;
        log::info!("[Deepgram] Using REST while WebSocket reconnects");
    }
}

struct Recovered {
    socket: Socket,
    backlog: VecDeque<AudioFrame>,
    rest_ok: bool,
}

async fn recover(
    request: &Request,
    rest: &DeepgramRestClient,
    audio: &mut mpsc::Receiver<AudioFrame>,
    events: &mpsc::Sender<TranscriptEvent>,
    attempt: &mut u32,
    initial: bool,
) -> Result<Option<Recovered>, SttError> {
    let reconnect = retry_socket(request, events, attempt, initial);
    tokio::pin!(reconnect);
    let mut queued = VecDeque::new();
    let mut in_flight = VecDeque::new();
    let mut rest_request: Option<BoxFuture<'_, Result<Option<TranscriptEvent>, SttError>>> = None;
    let mut rest_ok = false;

    loop {
        tokio::select! {
            socket = &mut reconnect => {
                let socket = socket?;
                // If REST has not published a batch, it is safe to give it to the socket.
                in_flight.append(&mut queued);
                let excess = in_flight.len().saturating_sub(REST_FRAMES);
                if excess > 0 {
                    log::warn!("[Deepgram] Dropping {excess} older frames to catch up after reconnect");
                    in_flight.drain(..excess);
                }
                return Ok(Some(Recovered { socket, backlog: in_flight, rest_ok }));
            }
            frame = audio.recv() => {
                let Some(frame) = frame else { return Ok(None) };
                push_recent(&mut queued, frame);
                if rest_request.is_none() && queued.len() == REST_FRAMES {
                    std::mem::swap(&mut queued, &mut in_flight);
                    rest_request = Some(Box::pin(rest.transcribe(pcm(in_flight.iter()))));
                }
            }
            result = async {
                match &mut rest_request {
                    Some(request) => request.as_mut().await,
                    None => std::future::pending().await,
                }
            } => {
                rest_request = None;
                in_flight.clear();
                rest_ok = publish_rest(result, events, rest_ok).await?;
                if queued.len() == REST_FRAMES {
                    std::mem::swap(&mut queued, &mut in_flight);
                    rest_request = Some(Box::pin(rest.transcribe(pcm(in_flight.iter()))));
                }
            }
        }
    }
}

fn reconnect_delay(attempt: u32, jitter_percent: u32) -> Duration {
    let base_ms = (500_u64 << attempt.min(6)).min(24_000);
    Duration::from_millis(base_ms * u64::from(jitter_percent) / 100)
}

async fn retry_socket(
    request: &Request,
    events: &mpsc::Sender<TranscriptEvent>,
    attempt: &mut u32,
    mut initial: bool,
) -> Result<Socket, SttError> {
    loop {
        if !initial {
            time::sleep(reconnect_delay(*attempt, fastrand::u32(75..=125))).await;
            *attempt = attempt.saturating_add(1);
        }
        match time::timeout(
            IO_TIMEOUT,
            tokio_tungstenite::connect_async(request.clone()),
        )
        .await
        {
            Ok(Ok((socket, _))) => return Ok(socket),
            Ok(Err(WsError::Http(response))) if matches!(response.status().as_u16(), 401 | 403) => {
                return Err(SttError::ConnectionFailed(
                    "Deepgram rejected the API key. Check it in Settings.".into(),
                ));
            }
            Ok(Err(error)) => log::warn!("[Deepgram] WebSocket handshake failed: {error}"),
            Err(_) => log::warn!("[Deepgram] WebSocket handshake timed out"),
        }
        if initial {
            update_link(events, true, false).await?;
            initial = false;
        }
    }
}

fn push_recent(queue: &mut VecDeque<AudioFrame>, frame: AudioFrame) {
    if queue.len() == REST_FRAMES {
        queue.pop_front();
    }
    queue.push_back(frame);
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
    mut queued: VecDeque<AudioFrame>,
    audio: &mut mpsc::Receiver<AudioFrame>,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<(), SttError> {
    let now = Instant::now();
    let mut send_at = now;
    let mut heartbeat = time::interval_at(now + HEARTBEAT, HEARTBEAT);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut received_since_heartbeat = true;
    let mut last_audio = now;

    loop {
        tokio::select! {
            frame = audio.recv() => {
                let Some(frame) = frame else { return Ok(()) };
                push_recent(&mut queued, frame);
            }
            () = time::sleep_until(send_at), if !queued.is_empty() => {
                let bytes = pcm(queued.iter().take(WS_FRAMES));
                send(socket, Message::Binary(bytes.into())).await?;
                queued.drain(..WS_FRAMES.min(queued.len()));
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
                    None | Some(Message::Close(_)) => return Err(SttError::WebSocketError("Deepgram closed the stream".into())),
                    Some(Message::Text(text)) => {
                        if let Some(event) = parse_event(&text)? {
                            events.send(event).await.map_err(send_error)?;
                        }
                    }
                    Some(_) => {}
                }
            }
        }
    }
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

fn parse_event(text: &str) -> Result<Option<TranscriptEvent>, SttError> {
    let json: Value =
        serde_json::from_str(text).map_err(|error| SttError::ParseError(error.to_string()))?;
    match json["type"].as_str() {
        Some("UtteranceEnd") => Ok(Some(TranscriptEvent::UtteranceEnd)),
        Some("SpeechStarted") => Ok(Some(TranscriptEvent::SpeechStarted)),
        Some("Error") => Err(SttError::WebSocketError(
            json["description"]
                .as_str()
                .unwrap_or("Deepgram reported an error")
                .into(),
        )),
        Some("Results") => alternative_event(
            &json["channel"]["alternatives"][0],
            json["is_final"].as_bool().unwrap_or(false),
            json["speech_final"].as_bool().unwrap_or(false),
        ),
        _ => Ok(None),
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

fn rest_link_event(was_ok: bool, ok: bool) -> Option<TranscriptEvent> {
    match (was_ok, ok) {
        (false, true) => Some(TranscriptEvent::Connected),
        (true, false) => Some(TranscriptEvent::Disconnected),
        _ => None,
    }
}

async fn update_link(
    events: &mpsc::Sender<TranscriptEvent>,
    was_ok: bool,
    ok: bool,
) -> Result<(), SttError> {
    if let Some(event) = rest_link_event(was_ok, ok) {
        events.send(event).await.map_err(send_error)?;
    }
    Ok(())
}

async fn publish_rest(
    result: Result<Option<TranscriptEvent>, SttError>,
    events: &mpsc::Sender<TranscriptEvent>,
    was_ok: bool,
) -> Result<bool, SttError> {
    let ok = result.is_ok();
    update_link(events, was_ok, ok).await?;
    match result {
        Ok(Some(event)) => events.send(event).await.map_err(send_error)?,
        Ok(None) => {}
        Err(error) => log::warn!("[Deepgram] REST failed: {error}"),
    }
    Ok(ok)
}

#[cfg(test)]
mod tests;
