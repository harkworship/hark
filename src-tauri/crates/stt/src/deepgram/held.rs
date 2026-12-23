//! The speech kept until its words are out, so a reconnect can send it again.

use std::collections::VecDeque;

use hark_audio::{AudioFrame, FRAME_MS};

use super::pcm;

/// Speech kept until its words are published, so a reconnect can replay it. 30 s is
/// 1.9 MB, and covers an ordinary outage. Past it the oldest speech goes first.
pub(super) const HELD_FRAMES: usize = (30_000 / FRAME_MS) as usize;

/// Audio whose words have not reached the transcript yet. Frames leave only when
/// their text was published: a REST answer went out, or a socket final covers them.
/// So after any drop nothing is missing, and nothing published is sent again.
pub(super) struct Held {
    pub(super) frames: VecDeque<AudioFrame>,
    /// How many of the oldest frames the current socket has been sent.
    pub(super) sent: usize,
    /// Frames sent on the current socket, which is Deepgram's clock for its timestamps.
    stream_sent: u64,
}

impl Held {
    pub(super) fn new() -> Self {
        Self { frames: VecDeque::new(), sent: 0, stream_sent: 0 }
    }

    pub(super) fn len(&self) -> usize {
        self.frames.len()
    }

    pub(super) fn unsent(&self) -> usize {
        self.frames.len() - self.sent
    }

    /// Whether the oldest frame had to go to stay inside the bound.
    pub(super) fn push(&mut self, frame: AudioFrame) -> bool {
        let full = self.frames.len() == HELD_FRAMES;
        if full {
            self.frames.pop_front();
            self.sent = self.sent.saturating_sub(1);
        }
        self.frames.push_back(frame);
        full
    }

    /// A new socket starts its clock at zero and gets everything held again.
    pub(super) fn restart(&mut self) {
        self.sent = 0;
        self.stream_sent = 0;
    }

    pub(super) fn take_unsent(&mut self, most: usize) -> Vec<u8> {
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
    pub(super) fn finalized(&mut self, end_secs: f64) {
        let end = (end_secs * 1_000.0).round().max(0.0) as u64 / FRAME_MS;
        let first = self.stream_sent - self.sent as u64;
        let done = usize::try_from(end.saturating_sub(first)).unwrap_or(usize::MAX);
        let done = done.min(self.sent);
        self.frames.drain(..done);
        self.sent -= done;
    }

    /// The first `count` frames were published by REST.
    pub(super) fn published(&mut self, count: usize) {
        let count = count.min(self.frames.len());
        self.frames.drain(..count);
        // `sent` is stale while the socket is down, but never reads past what is held.
        self.sent = self.sent.saturating_sub(count);
    }
}
