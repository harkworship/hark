//! Whether speech is getting through to Deepgram, and what the operator has been told about it.

use std::time::Duration;

use hark_audio::FRAME_MS;
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::held::{Held, HELD_FRAMES};
use super::trouble::Trouble;
use super::{send_error, REST_STABLE_ANSWERS, SLOW_STOP, STABLE_LINK, START_TRIES};
use crate::error::SttError;
use crate::types::TranscriptEvent;

/// The socket cannot connect but REST works, so the session goes on without it.
pub(super) const LATE: &str = "Deepgram's live connection is blocked on this network, so words arrive a \
few seconds late. Hark keeps trying to connect.";

/// The handshake answered 400, so Deepgram refused the live settings, not the network.
pub(super) const LATE_REFUSED: &str = "Deepgram refused the live connection's settings, so words arrive \
a few seconds late. Hark keeps trying to connect.";

pub(super) const DROPPED: &str = "Deepgram was out of reach for over 30 seconds, so some speech \
wasn't transcribed.";

/// What the operator has been told about Deepgram. Connected only ever means the
/// live socket is up, never that REST is carrying the speech.
#[expect(clippy::struct_excessive_bools, reason = "each flag is one fact about the link")]
pub(super) struct Link<'a> {
    pub(super) events: &'a mpsc::Sender<TranscriptEvent>,
    shown: Option<bool>,
    pub(super) ever_up: bool,
    pub(super) failures: u32,
    /// Each kind is told once per outage, so two that alternate do not repeat.
    pub(super) told: Vec<Trouble>,
    pub(super) last: Option<Trouble>,
    /// REST has answered, so speech gets through without the socket.
    pub(super) rest_ok: bool,
    /// A REST call failed before the socket first connected.
    rest_failed: Option<Trouble>,
    /// When the socket's start tries ran out.
    pub(super) exhausted: Option<Instant>,
    /// A REST call is out, so the start is not judged until it answers or times out.
    pub(super) rest_busy: bool,
    /// The operator was told the live connection is blocked.
    pub(super) late_told: bool,
    /// REST has carried words since the socket went down.
    pub(super) backup: bool,
    /// Held speech overflowed and the operator was told. Ends once the socket or REST
    /// catches up.
    overflowed: bool,
    /// REST answers in a row since its last failure.
    rest_good: u32,
    /// The last socket handshake before it first connected was answered with a 400.
    pub(super) live_refused: bool,
    /// Reconnect tries since the link was last stable, which set the backoff.
    pub(super) attempt: u32,
}

impl<'a> Link<'a> {
    pub(super) fn new(events: &'a mpsc::Sender<TranscriptEvent>) -> Self {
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

    pub(super) async fn up(&mut self) -> Result<(), SttError> {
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
    pub(super) fn settled(&mut self) {
        self.failures = 0;
        self.told.clear();
        self.backup = false;
    }

    /// The socket went after `open`. One that held is no part of the outage before it.
    pub(super) fn closed_after(&mut self, open: Duration) {
        if open >= STABLE_LINK {
            self.attempt = 0;
        }
    }

    pub(super) fn next_attempt(&mut self) {
        self.attempt = self.attempt.saturating_add(1);
    }

    pub(super) async fn down(&mut self) -> Result<(), SttError> {
        if self.shown.replace(false) != Some(false) {
            self.events.send(TranscriptEvent::Disconnected).await.map_err(send_error)?;
        }
        Ok(())
    }

    /// One failed attempt. Before the first connection only the socket's own tries
    /// count toward the start, since REST can carry the session without it. After it,
    /// the second in a row is told once, in words.
    pub(super) async fn failed(&mut self, trouble: Trouble, handshake: bool) -> Result<(), SttError> {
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
    pub(super) async fn rest_answered(&mut self, held: &Held) -> Result<(), SttError> {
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
    pub(super) async fn start_check(&mut self, wait: Duration) -> Result<(), SttError> {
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
    pub(super) async fn backup_works(&mut self) -> Result<(), SttError> {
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
    pub(super) async fn dropped(&mut self) -> Result<(), SttError> {
        if std::mem::replace(&mut self.overflowed, true) {
            return Ok(());
        }
        log::warn!("[Deepgram] Held speech is over 30 s, dropping the oldest");
        self.events.send(TranscriptEvent::Missed(DROPPED.into())).await.map_err(send_error)
    }

    /// The socket sent everything and the backlog is gone, so the next overflow is new.
    pub(super) fn caught_up(&mut self, held: &Held) {
        if held.unsent() == 0 && held.len() < HELD_FRAMES / 2 {
            self.overflowed = false;
        }
    }

    /// Listening stopped with speech no answer covered. It can be any part of the hold, so
    /// the message says how much, not where. `frames` are the voiced ones, since the hold
    /// also keeps silence. `why` is the reason the stop's REST calls saw, if they saw one.
    pub(super) async fn left_behind(&self, frames: usize, why: Option<&str>) {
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
