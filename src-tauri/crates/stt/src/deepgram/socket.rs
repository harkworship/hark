//! The live connection: opening it, sending speech down it and reading what comes back.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use hark_audio::AudioFrame;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{self, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::{error::Error as WsError, Message};
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};

use super::heard::parse_event;
use super::held::Held;
use super::link::Link;
use super::quiet::{speech_floor, voiced};
use super::{
    send_error, Pace, CATCH_UP_FRAMES, IO_TIMEOUT, STABLE_LINK, STOP_SOCKET_WAIT,
    WS_FRAMES, WS_SEND_INTERVAL,
};
use crate::error::SttError;
use crate::types::TranscriptEvent;

pub(super) type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub(super) fn reconnect_delay(attempt: u32, jitter_percent: u32) -> Duration {
    let base_ms = (500_u64 << attempt.min(6)).min(24_000);
    Duration::from_millis(base_ms * u64::from(jitter_percent) / 100)
}

pub(super) async fn connect_once(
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

pub(super) async fn run_socket(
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
pub(super) async fn finish(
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

pub(super) async fn send(socket: &mut Socket, message: Message) -> Result<(), SttError> {
    time::timeout(IO_TIMEOUT, socket.send(message))
        .await
        .map_err(|_| SttError::WebSocketError("Deepgram write timed out".into()))?
        .map_err(ws_error)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "used with map_err on the owned transport error"
)]
pub(super) fn ws_error(error: WsError) -> SttError {
    SttError::WebSocketError(error.to_string())
}
