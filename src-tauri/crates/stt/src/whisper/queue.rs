//! The speech that waits for the Whisper worker, and what goes when it waits too long.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::mpsc;

use crate::types::TranscriptEvent;

/// Chunks that may wait for the worker. A longer line only adds delay.
pub(super) const QUEUED_CHUNKS: usize = 2;

/// Speech kept while the model loads, in samples: 20 s at 16 kHz, 1.3 MB. Chunks end at
/// a pause and run 1 to 5 s, so the bound counts audio, not chunks. A mic change
/// mid-service loads the model again, so the speech said meanwhile waits and is decoded
/// once the model is up, late rather than lost. Past it the oldest goes. Those chunks are
/// then exempt from the two-chunk limit, which would drop them the moment the model is up.
const LOADING_SAMPLES: usize = 20 * 16_000;

/// The fell-behind notice stays quiet this long after it was shown, so a slow
/// computer does not repeat it with every episode.
const BEHIND_HOLD_OFF: Duration = Duration::from_secs(60);

/// What the operator hears when speech was dropped while the model loaded.
pub(super) fn loading_gap() -> TranscriptEvent {
    log::warn!("[Whisper] Dropped chunks while the model was loading");
    TranscriptEvent::Missed(
        "Whisper was still loading, so some speech from just before it started wasn't \
         transcribed."
            .into(),
    )
}

pub(super) struct DecodeChunk {
    pub(super) samples: Vec<f32>,
    pub(super) start_ms: u64,
    pub(super) speech_final: bool,
}

/// Chunks waiting for the worker. When it is full the oldest goes, so the transcript
/// keeps up with the preacher instead of falling further behind.
#[derive(Default)]
pub(super) struct WorkQueue {
    pub(super) state: Mutex<QueueState>,
    wake: Condvar,
    /// Samples the worker dropped for a session that was waiting.
    pub(super) skipped: AtomicUsize,
    /// Samples the loading bound dropped. The loading notice tells them if the model comes up.
    pub(super) unloaded: AtomicUsize,
    /// Whether the VAD is inside speech right now. It is set when speech starts and cleared
    /// when it ends or the audio has a gap, so the worker can tell a final chunk that closes
    /// the last utterance from one decoded while the next is already being said.
    pub(super) in_speech: AtomicBool,
}

impl WorkQueue {
    /// Closes the room's utterance after a decoded chunk, unless the VAD is already in the next
    /// one: that one's own final chunk closes it, so a timed release cannot fire mid-speech.
    pub(super) fn end_utterance(&self, events: &mpsc::Sender<TranscriptEvent>, speech_final: bool) {
        if speech_final && !self.in_speech.load(Ordering::Acquire) {
            let _ = events.blocking_send(TranscriptEvent::UtteranceEnd);
        }
    }
}

#[derive(Default)]
pub(super) struct QueueState {
    pub(super) chunks: VecDeque<DecodeChunk>,
    pub(super) closed: bool,
    /// How many of the oldest chunks were queued while the model loaded.
    pub(super) backlog: usize,
}

/// How much a queue holds before the oldest chunk goes.
#[derive(Clone, Copy)]
pub(super) enum Limit {
    /// This many chunks of speech, not counting the loading backlog.
    Chunks(usize),
    /// This many samples in all, but never the newest chunk.
    Samples(usize),
}

impl WorkQueue {
    /// Queue a chunk, dropping the oldest to stay within `limit`. Returns whether one
    /// went.
    pub(super) fn push(&self, chunk: DecodeChunk, limit: Limit) -> bool {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let backlog = state.backlog;
        let mut dropped = false;
        match limit {
            Limit::Chunks(most) => {
                // The empty chunk that closes an utterance takes no time to decode, so it
                // doesn't count, and it stays.
                let is_speech = |chunk: &DecodeChunk| !chunk.samples.is_empty();
                dropped = state.chunks.iter().skip(backlog).filter(|chunk| is_speech(chunk)).count() >= most;
                if dropped {
                    let oldest = state.chunks.iter().skip(backlog).position(is_speech);
                    state.chunks.remove(backlog + oldest.unwrap_or(0));
                }
                state.chunks.push_back(chunk);
            }
            Limit::Samples(most) => {
                state.chunks.push_back(chunk);
                let mut total: usize = state.chunks.iter().map(|chunk| chunk.samples.len()).sum();
                while total > most && state.chunks.len() > 1 {
                    let gone = state.chunks.pop_front().map_or(0, |chunk| chunk.samples.len());
                    total -= gone;
                    self.unloaded.fetch_add(gone, Ordering::SeqCst);
                    dropped = true;
                }
            }
        }
        drop(state);
        self.wake.notify_one();
        dropped
    }

    /// Drops everything queued and returns how many samples that was.
    pub(super) fn drain(&self) -> usize {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.backlog = 0;
        state.chunks.drain(..).map(|chunk| chunk.samples.len()).sum()
    }

    /// The model is up. What is queued now is the loading backlog, which the worker
    /// decodes first and the limit leaves alone.
    fn keep_backlog(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.backlog = state.chunks.len();
    }

    pub(super) fn close(&self) {
        self.state.lock().unwrap_or_else(PoisonError::into_inner).closed = true;
        self.wake.notify_one();
    }

    /// Waits for a chunk. None once the queue is closed and empty.
    pub(super) fn next(&self) -> Option<DecodeChunk> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if let Some(chunk) = state.chunks.pop_front() {
                state.backlog = state.backlog.saturating_sub(1);
                return Some(chunk);
            }
            if state.closed {
                return None;
            }
            state = self.wake.wait(state).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

pub(super) struct DecodeQueue<'a> {
    pub(super) work: Arc<WorkQueue>,
    pub(super) events: &'a mpsc::Sender<TranscriptEvent>,
    pub(super) ready: &'a AtomicBool,
    pub(super) behind_told: Option<Instant>,
    pub(super) lost_while_loading: bool,
    backlog_kept: bool,
}

impl Drop for DecodeQueue<'_> {
    fn drop(&mut self) {
        self.work.close();
    }
}

impl DecodeQueue<'_> {
    pub(super) fn new<'a>(
        work: Arc<WorkQueue>,
        events: &'a mpsc::Sender<TranscriptEvent>,
        ready: &'a AtomicBool,
    ) -> DecodeQueue<'a> {
        DecodeQueue {
            work,
            events,
            ready,
            behind_told: None,
            lost_while_loading: false,
            backlog_kept: false,
        }
    }

    /// Speech lost while the model loads is told once the model is up, so a start that
    /// then fails does not also claim lost words. After a stop, `drive` tells it.
    pub(super) fn report_loading_gap(&mut self) {
        if self.lost_while_loading && self.ready.load(Ordering::Acquire) {
            // A full channel keeps the flag, so the next chunk tries again.
            self.lost_while_loading = self.events.try_send(loading_gap()).is_err();
        }
    }

    pub(super) fn push(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
        self.report_loading_gap();
        let chunk = DecodeChunk { samples: samples.to_vec(), start_ms, speech_final };
        let ready = self.ready.load(Ordering::Acquire);
        if ready && !std::mem::replace(&mut self.backlog_kept, true) {
            self.work.keep_backlog();
        }
        let limit =
            if ready { Limit::Chunks(QUEUED_CHUNKS) } else { Limit::Samples(LOADING_SAMPLES) };
        if !self.work.push(chunk, limit) {
            return;
        }
        if !ready {
            self.lost_while_loading = true;
        } else if self.behind_told.is_none_or(|at| at.elapsed() >= BEHIND_HOLD_OFF) {
            log::warn!("[Whisper] Inference queue full; dropped the oldest chunk");
            // Only a notice that went out holds the next one off.
            let sent = self.events.try_send(TranscriptEvent::Missed(
                "Whisper fell behind and skipped older speech to keep up with the preacher. \
                 Part of the sermon wasn't transcribed."
                    .into(),
            ));
            if sent.is_ok() {
                self.behind_told = Some(Instant::now());
            }
        }
    }

    /// Closes an utterance whose last cut held no speech. The empty chunk is never decoded,
    /// but it waits behind any final chunk still queued, so `UtteranceEnd` stays in order.
    /// It holds no audio, so it never pushes a real chunk out.
    pub(super) fn push_end(&mut self) {
        if self.ready.load(Ordering::Acquire) {
            let end = DecodeChunk { samples: Vec::new(), start_ms: 0, speech_final: true };
            self.work.push(end, Limit::Chunks(usize::MAX));
        }
    }

    /// The chunk still being built when listening stops. It joins the queue even when
    /// it is full, so the last words are never the ones skipped.
    pub(super) fn push_last(&mut self, samples: Vec<f32>, start_ms: u64) {
        self.report_loading_gap();
        self.work.push(
            DecodeChunk { samples, start_ms, speech_final: true },
            Limit::Chunks(usize::MAX),
        );
    }
}
