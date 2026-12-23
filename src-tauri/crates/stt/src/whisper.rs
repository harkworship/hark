//! Local speech recognition with whisper.cpp.

mod chunks;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use hark_audio::meter::compute_level;
use hark_audio::{AudioFrame, Vad, VadConfig, VadTransition, FRAME_MS, FRAME_SAMPLES};
use tokio::sync::mpsc;
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

use crate::error::SttError;
use crate::quiet::{begin, deliver};
use crate::types::{TranscriptEvent, Word};
use chunks::{Chunks, VOICE_RMS};

/// Chunks that may wait for the worker. A longer line only adds delay.
const QUEUED_CHUNKS: usize = 2;

/// Speech kept while the model loads, in samples: 20 s at 16 kHz, 1.3 MB. Chunks end at
/// a pause and run 1 to 5 s, so the bound counts audio, not chunks. A mic change
/// mid-service loads the model again, so the speech said meanwhile waits and is decoded
/// once the model is up, late rather than lost. Past it the oldest goes. Those chunks are
/// then exempt from the two-chunk limit, which would drop them the moment the model is up.
const LOADING_SAMPLES: usize = 20 * 16_000;

/// A new session that waits for the old worker's slot tells that worker to stop
/// decoding, since the speech said now matters more than the tail of the last session.
/// Less than this much dropped speech is not worth a notice.
const SKIPPED_NOTICE_SAMPLES: usize = 16_000 / 2;

/// The one Whisper worker slot. A worker holds it until its model is dropped, so a new
/// session can wait for it and two models (turbo is about 1 GB) are never loaded at once.
#[derive(Debug, Default)]
pub struct WorkerSlot {
    held: AtomicBool,
    waiting: AtomicUsize,
}

/// The slot, held until dropped.
#[derive(Debug)]
pub struct SlotGuard(Arc<WorkerSlot>);

impl Drop for SlotGuard {
    fn drop(&mut self) {
        self.0.held.store(false, Ordering::SeqCst);
    }
}

/// A session waiting for the slot, for as long as this lives.
pub struct Waiting(Arc<WorkerSlot>);

impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.waiting.fetch_sub(1, Ordering::SeqCst);
    }
}

impl WorkerSlot {
    /// Takes the slot only if no worker holds it, in one step, so two starts that both
    /// saw it free cannot both load a model.
    pub fn try_take(self: &Arc<Self>) -> Option<SlotGuard> {
        let free = self.held.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst);
        free.ok().map(|_| SlotGuard(self.clone()))
    }

    /// Say a session is waiting. The worker that holds the slot then stops decoding its
    /// queue after the chunk it is on.
    pub fn wait(self: &Arc<Self>) -> Waiting {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        Waiting(self.clone())
    }
}

impl SlotGuard {
    fn successor_waiting(&self) -> bool {
        self.0.waiting.load(Ordering::SeqCst) > 0
    }
}

/// The fell-behind notice stays quiet this long after it was shown, so a slow
/// computer does not repeat it with every episode.
const BEHIND_HOLD_OFF: Duration = Duration::from_secs(60);

fn load_then_connect<T>(
    load: impl FnOnce() -> Result<T, SttError>,
    events: &mpsc::Sender<TranscriptEvent>,
) -> Result<T, SttError> {
    let loaded = load()?;
    let _ = events.blocking_send(TranscriptEvent::Connected);
    Ok(loaded)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "sample time and token counts fit comfortably in f64"
)]
fn extract_segments(state: &WhisperState, eot: i32, start_ms: u64) -> (String, Vec<Word>, f64) {
    let mut full_text = String::new();
    let mut words = Vec::new();
    let (mut probability, mut tokens) = (0.0, 0);
    let offset_sec = start_ms as f64 / 1_000.0;

    for index in 0..state.full_n_segments() {
        let Some(segment) = state.get_segment(index) else {
            continue;
        };
        let text = segment.to_str_lossy().unwrap_or_default();
        let mut segment_count = 0;
        let segment_probability: f64 = (0..segment.n_tokens())
            .filter_map(|token| segment.get_token(token))
            .filter(|token| token.token_id() < eot)
            .map(|token| {
                segment_count += 1;
                f64::from(token.token_probability())
            })
            .sum();
        probability += segment_probability;
        tokens += segment_count;
        let confidence = segment_probability / f64::from(segment_count.max(1));

        let n_words = text.split_whitespace().count();
        if n_words > 0 {
            let start = offset_sec + segment.start_timestamp() as f64 / 100.0;
            let duration = (segment.end_timestamp() - segment.start_timestamp()) as f64 / 100.0;
            let per_word = duration / n_words as f64;
            words.extend(text.split_whitespace().enumerate().map(|(index, word)| {
                let start = start + index as f64 * per_word;
                Word {
                    text: word.to_lowercase(),
                    start,
                    end: start + per_word,
                    confidence,
                    punctuated_word: Some(word.to_string()),
                }
            }));
        }
        full_text.push_str(&text);
    }

    (
        full_text.trim().to_string(),
        words,
        probability / f64::from(tokens.max(1)),
    )
}

#[derive(Debug)]
pub struct WhisperProvider {
    model_path: PathBuf,
    language: Option<String>,
    n_threads: i32,
    use_gpu: bool,
    slot: Option<SlotGuard>,
}

impl WhisperProvider {
    pub fn new(
        model_path: PathBuf,
        language: Option<String>,
        n_threads: i32,
        use_gpu: bool,
    ) -> Self {
        Self {
            model_path,
            language,
            n_threads: n_threads.max(1),
            use_gpu: use_gpu && cfg!(feature = "vulkan"),
            slot: None,
        }
    }

    /// The worker holds the slot until its model is dropped, even if the task that
    /// started it is dropped first.
    #[must_use]
    pub fn in_slot(mut self, slot: SlotGuard) -> Self {
        self.slot = Some(slot);
        self
    }

    pub fn device_label(&self) -> &'static str {
        if self.use_gpu {
            "GPU (Vulkan)"
        } else {
            "CPU"
        }
    }

    pub async fn start(
        mut self,
        audio: mpsc::Receiver<AudioFrame>,
        events: mpsc::Sender<TranscriptEvent>,
    ) -> Result<(), SttError> {
        let slot = self.slot.take();
        drive(audio, events, slot, move |queued, events, ready, slot| {
            self.run(queued, events, ready, slot)
        })
        .await
    }

    fn run(
        self,
        queued: &WorkQueue,
        events: &mpsc::Sender<TranscriptEvent>,
        ready: &AtomicBool,
        slot: Option<&SlotGuard>,
    ) -> Result<(), SttError> {
        // A session already waiting would only wait longer for this model to load and drop.
        // Returning counts what is queued as lost, as a stop with a successor does.
        if slot.is_some_and(SlotGuard::successor_waiting) {
            return Ok(());
        }
        if !self.model_path.exists() {
            return Err(SttError::ModelNotFound(
                self.model_path.display().to_string(),
            ));
        }
        let mut context_params = WhisperContextParameters::default();
        context_params.use_gpu(self.use_gpu);
        let (context, mut state) = load_then_connect(
            || {
                let context = WhisperContext::new_with_params(&self.model_path, context_params)
                    .map_err(|error| {
                        SttError::ModelLoadFailed(format!("Failed to load Whisper model: {error}"))
                    })?;
                let state = context.create_state().map_err(|error| {
                    SttError::ModelLoadFailed(format!("Failed to create Whisper state: {error}"))
                })?;
                Ok((context, state))
            },
            events,
        )?;
        ready.store(true, Ordering::Release);

        let mut decoder = Decoder {
            provider: &self,
            state: &mut state,
            eot: context.token_eot(),
            audio_ctx: context.n_audio_ctx().min(512),
            events,
        };
        // `next_chunk` ends only once the queue is closed and empty, so chunks still
        // queued when listening stops are decoded, unless a new session is waiting.
        while let Some(chunk) = next_chunk(queued, slot) {
            // An empty chunk only closes the utterance, behind whatever was queued before it.
            if !chunk.samples.is_empty() {
                decoder.decode(&chunk.samples, chunk.start_ms, chunk.speech_final);
            }
            queued.end_utterance(events, chunk.speech_final);
        }
        let _ = events.blocking_send(TranscriptEvent::Disconnected);
        Ok(())
    }
}

/// Cuts the microphone into chunks while `worker` decodes them on its own thread.
async fn drive(
    mut audio: mpsc::Receiver<AudioFrame>,
    events: mpsc::Sender<TranscriptEvent>,
    slot: Option<SlotGuard>,
    worker: impl FnOnce(
            &WorkQueue,
            &mpsc::Sender<TranscriptEvent>,
            &AtomicBool,
            Option<&SlotGuard>,
        ) -> Result<(), SttError>
        + Send
        + 'static,
) -> Result<(), SttError> {
    let queued = Arc::new(WorkQueue::default());
    let (inference, left) = (queued.clone(), queued.clone());
    let mut chunks = Chunks::new();
    let ready = Arc::new(AtomicBool::new(false));
    let (worker_events, worker_ready) = (events.clone(), ready.clone());
    let mut worker = spawn_worker(slot, move |slot| {
        worker(&queued, &worker_events, &worker_ready, slot)
    });
    let (joined, lost_loading) = tokio::select! {
        result = &mut worker => (result, false),
        // Audio closed and the last chunk is queued. The worker decodes what is left.
        lost = collect(&mut audio, &mut chunks, inference, &events, &ready) => {
            (worker.await, lost)
        }
    };
    // A stop while the model loads waits for the load, so a load that then fails does not
    // also claim lost words next to its own error.
    if lost_loading && ready.load(Ordering::Acquire) {
        let _ = events.send(loading_gap()).await;
    }
    // A worker that stops for a waiting session leaves `collect` cut off with a chunk half
    // built and frames unread, and the queue may have filled since. That speech is lost
    // with what the worker skipped, and told as one. A worker that fails ends the session
    // with an error the operator already sees, which covers the speech it left.
    if matches!(joined, Ok(Ok(()))) {
        // A worker that left before its model was up never told what the loading bound dropped.
        let unloaded = if ready.load(Ordering::Acquire) {
            0
        } else {
            left.unloaded.load(Ordering::SeqCst)
        };
        if let Some(notice) = skipped_notice(unloaded + cut_off(&left, &chunks, &mut audio)) {
            let _ = events.send(notice).await;
        }
    }
    joined.map_err(|error| SttError::WorkerFailed(error.to_string()))?
}

/// Runs the worker on a blocking thread. The slot is released after `work` returns, which
/// is after the model it loaded is dropped.
fn spawn_worker<T: Send + 'static>(
    slot: Option<SlotGuard>,
    work: impl FnOnce(Option<&SlotGuard>) -> T + Send + 'static,
) -> tokio::task::JoinHandle<T> {
    tokio::task::spawn_blocking(move || work(slot.as_ref()))
}

/// The next chunk to decode. When a new session is waiting for this worker's slot, the
/// chunk it was about to decode and the rest of the queue are dropped and counted, so the
/// speech said now is not the speech that is lost.
fn next_chunk(queued: &WorkQueue, slot: Option<&SlotGuard>) -> Option<DecodeChunk> {
    let chunk = queued.next()?;
    if !slot.is_some_and(SlotGuard::successor_waiting) {
        return Some(chunk);
    }
    queued.skipped.fetch_add(chunk.samples.len() + queued.drain(), Ordering::SeqCst);
    None
}

/// Samples of speech nothing will decode once the worker has gone: what it skipped and what
/// is still queued (whole chunks, which end at pauses), and the voiced frames of the chunk
/// half built and of those unread.
fn cut_off(work: &WorkQueue, chunks: &Chunks, audio: &mut mpsc::Receiver<AudioFrame>) -> usize {
    let mut samples = work.skipped.load(Ordering::SeqCst) + work.drain() + chunks.voiced_samples();
    while let Ok(frame) = audio.try_recv() {
        if compute_level(&frame.samples).rms >= VOICE_RMS {
            samples += FRAME_SAMPLES;
        }
    }
    samples
}

/// What the operator hears when speech was dropped while the model loaded.
fn loading_gap() -> TranscriptEvent {
    log::warn!("[Whisper] Dropped chunks while the model was loading");
    TranscriptEvent::Missed(
        "Whisper was still loading, so some speech from just before it started wasn't \
         transcribed."
            .into(),
    )
}

/// What the operator hears when a restart cut the last session's speech short.
fn skipped_notice(samples: usize) -> Option<TranscriptEvent> {
    if samples < SKIPPED_NOTICE_SAMPLES {
        return None;
    }
    let seconds = samples.div_ceil(16_000);
    log::warn!("[Whisper] Restarted, {seconds} s of the last session were not transcribed");
    let (unit, verb) = if seconds == 1 { ("second", "wasn't") } else { ("seconds", "weren't") };
    Some(TranscriptEvent::Missed(format!(
        "Transcription restarted before Whisper finished the last session, so {seconds} \
         {unit} of its speech {verb} transcribed."
    )))
}

struct DecodeChunk {
    samples: Vec<f32>,
    start_ms: u64,
    speech_final: bool,
}

/// Chunks waiting for the worker. When it is full the oldest goes, so the transcript
/// keeps up with the preacher instead of falling further behind.
#[derive(Default)]
struct WorkQueue {
    state: Mutex<QueueState>,
    wake: Condvar,
    /// Samples the worker dropped for a session that was waiting.
    skipped: AtomicUsize,
    /// Samples the loading bound dropped. The loading notice tells them if the model comes up.
    unloaded: AtomicUsize,
    /// Whether the VAD is inside speech right now. It is set when speech starts and cleared
    /// when it ends or the audio has a gap, so the worker can tell a final chunk that closes
    /// the last utterance from one decoded while the next is already being said.
    in_speech: AtomicBool,
}

impl WorkQueue {
    /// Closes the room's utterance after a decoded chunk, unless the VAD is already in the next
    /// one: that one's own final chunk closes it, so a timed release cannot fire mid-speech.
    fn end_utterance(&self, events: &mpsc::Sender<TranscriptEvent>, speech_final: bool) {
        if speech_final && !self.in_speech.load(Ordering::Acquire) {
            let _ = events.blocking_send(TranscriptEvent::UtteranceEnd);
        }
    }
}

#[derive(Default)]
struct QueueState {
    chunks: VecDeque<DecodeChunk>,
    closed: bool,
    /// How many of the oldest chunks were queued while the model loaded.
    backlog: usize,
}

/// How much a queue holds before the oldest chunk goes.
#[derive(Clone, Copy)]
enum Limit {
    /// This many chunks of speech, not counting the loading backlog.
    Chunks(usize),
    /// This many samples in all, but never the newest chunk.
    Samples(usize),
}

impl WorkQueue {
    /// Queue a chunk, dropping the oldest to stay within `limit`. Returns whether one
    /// went.
    fn push(&self, chunk: DecodeChunk, limit: Limit) -> bool {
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
    fn drain(&self) -> usize {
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

    fn close(&self) {
        self.state.lock().unwrap_or_else(PoisonError::into_inner).closed = true;
        self.wake.notify_one();
    }

    /// Waits for a chunk. None once the queue is closed and empty.
    fn next(&self) -> Option<DecodeChunk> {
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

struct DecodeQueue<'a> {
    work: Arc<WorkQueue>,
    events: &'a mpsc::Sender<TranscriptEvent>,
    ready: &'a AtomicBool,
    behind_told: Option<Instant>,
    lost_while_loading: bool,
    backlog_kept: bool,
}

impl Drop for DecodeQueue<'_> {
    fn drop(&mut self) {
        self.work.close();
    }
}

impl DecodeQueue<'_> {
    fn new<'a>(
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
    fn report_loading_gap(&mut self) {
        if self.lost_while_loading && self.ready.load(Ordering::Acquire) {
            // A full channel keeps the flag, so the next chunk tries again.
            self.lost_while_loading = self.events.try_send(loading_gap()).is_err();
        }
    }

    fn push(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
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
    fn push_end(&mut self) {
        if self.ready.load(Ordering::Acquire) {
            let end = DecodeChunk { samples: Vec::new(), start_ms: 0, speech_final: true };
            self.work.push(end, Limit::Chunks(usize::MAX));
        }
    }

    /// The chunk still being built when listening stops. It joins the queue even when
    /// it is full, so the last words are never the ones skipped.
    fn push_last(&mut self, samples: Vec<f32>, start_ms: u64) {
        self.report_loading_gap();
        self.work.push(
            DecodeChunk { samples, start_ms, speech_final: true },
            Limit::Chunks(usize::MAX),
        );
    }
}

/// Cuts the microphone into chunks for the worker. When the audio closes it reads the
/// frames still buffered in the channel and queues the speech that was in progress.
/// Returns whether speech was dropped while the model loaded and is still untold.
async fn collect(
    audio: &mut mpsc::Receiver<AudioFrame>,
    chunks: &mut Chunks,
    work: Arc<WorkQueue>,
    events: &mpsc::Sender<TranscriptEvent>,
    ready: &AtomicBool,
) -> bool {
    let shared = work.clone();
    let mut queue = DecodeQueue::new(work, events, ready);
    let mut vad = Vad::new(VadConfig { voice_rms: VOICE_RMS, ..VadConfig::default() });
    let mut next_ms = None;
    // Speech began and the room has not been told: the model was still loading, or the
    // channel was full. It is tried again on each frame until it fits or the speech ends.
    let mut untold = false;
    loop {
        let frame = tokio::select! {
            frame = audio.recv() => frame,
            () = events.closed() => return false,
        };
        let Some(frame) = frame else { break };
        if next_ms.is_some_and(|expected| frame.timestamp_ms != expected) {
            if !chunks.cut(true, |samples, ms| queue.push(samples, ms, true)) {
                queue.push_end();
            }
            vad.reset();
            shared.in_speech.store(false, Ordering::Release);
            untold = false;
        }
        next_ms = Some(frame.timestamp_ms + FRAME_MS);
        let transition = vad.process(frame, |frame, rms| chunks.push(frame, rms));
        if transition == Some(VadTransition::SpeechStarted) {
            shared.in_speech.store(true, Ordering::Release);
            untold = true;
        }
        let end = transition == Some(VadTransition::SpeechEnded);
        if end {
            shared.in_speech.store(false, Ordering::Release);
            untold = false;
        }
        if untold && ready.load(Ordering::Acquire) {
            untold = events.try_send(TranscriptEvent::SpeechStarted).is_err();
        }
        let decoded = chunks.cut(end, |samples, ms| queue.push(samples, ms, end));
        if end && !decoded {
            // The last cut was only silence, so no final chunk will close the utterance.
            queue.push_end();
        }
    }
    shared.in_speech.store(false, Ordering::Release);
    let mut last = None;
    chunks.cut(true, |samples, ms| last = Some((samples.to_vec(), ms)));
    if let Some((samples, ms)) = last {
        queue.push_last(samples, ms);
    }
    queue.report_loading_gap();
    queue.lost_while_loading
}

struct Decoder<'a> {
    provider: &'a WhisperProvider,
    state: &'a mut WhisperState,
    eot: i32,
    audio_ctx: i32,
    events: &'a mpsc::Sender<TranscriptEvent>,
}

impl Decoder<'_> {
    fn decode(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some(self.provider.language.as_deref().unwrap_or("en")));
        params.set_n_threads(self.provider.n_threads);
        params.set_print_progress(false);
        params.set_print_special(false);
        params.set_print_realtime(false);
        params.set_no_speech_thold(0.6);
        params.set_suppress_blank(true);
        params.set_suppress_nst(true);
        params.set_no_context(true);
        // No initial prompt: a book list plus the last words cost 300 to 450 ms per chunk on
        // tiny.en, did not change the JFK words, and the tail alone made it mishear.
        // 512 encoder steps give a 5.2 s chunk over 5 s of headroom without encoding a 30 s window.
        // On turbo q8 it read the same words as full context and ran about 3.5x faster.
        params.set_audio_ctx(self.audio_ctx);

        begin(self.events);
        let start = Instant::now();
        let result = self.state.full(params, samples);
        if let Err(error) = result {
            log::error!("[Whisper] Inference error: {error}");
            let _ = self.events.blocking_send(TranscriptEvent::Error(format!(
                "Whisper inference error: {error}"
            )));
            deliver(None, speech_final, self.events);
            return;
        }
        let (text, words, confidence) = extract_segments(self.state, self.eot, start_ms);
        #[expect(clippy::cast_precision_loss, reason = "sample count fits in f64")]
        let seconds = samples.len() as f64 / 16_000.0;
        log::info!("[Whisper] Transcribed {seconds:.1}s audio in {:.1?}", start.elapsed());
        log::debug!("[Whisper] Heard {text:?}");
        deliver(Some((text, words, confidence)), speech_final, self.events);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use hark_audio::FRAME_SAMPLES;

    use super::*;

    /// The longest a test waits for Whisper itself to give up on a model. The first load on
    /// a Mac builds Whisper's Metal code, which took 13 s on GitHub's virtual Macs.
    const LOAD_LIMIT: Duration = Duration::from_secs(60);

    fn frame(index: u64, sample: f32) -> AudioFrame {
        AudioFrame { timestamp_ms: index * FRAME_MS, samples: [sample; FRAME_SAMPLES] }
    }

    /// Two seconds of speech and 400 ms of silence, all sitting in the channel when the
    /// sender goes away.
    fn closed_audio() -> mpsc::Receiver<AudioFrame> {
        let (audio_tx, audio_rx) = mpsc::channel(256);
        for index in 0..120 {
            let sample = if index < 100 { 0.1 } else { 0.0 };
            audio_tx.try_send(frame(index, sample)).unwrap();
        }
        audio_rx
    }

    #[test]
    fn connected_only_after_the_model_loads() {
        let (tx, mut rx) = mpsc::channel(4);
        let loaded = load_then_connect(
            || {
                assert!(rx.try_recv().is_err());
                Ok(7)
            },
            &tx,
        );
        assert!(matches!(loaded, Ok(7)));
        assert!(matches!(rx.try_recv(), Ok(TranscriptEvent::Connected)));
    }

    #[tokio::test]
    async fn start_fails_when_the_model_fails_to_load_while_the_mic_is_open() {
        let path =
            std::env::temp_dir().join(format!("hark-not-a-model-{}.bin", std::process::id()));
        std::fs::write(&path, b"not a whisper model").unwrap();
        let provider = WhisperProvider::new(path.clone(), None, 1, false);
        let (audio_tx, audio_rx) = mpsc::channel(1);
        let (tx, mut rx) = mpsc::channel(16);
        let result = tokio::time::timeout(LOAD_LIMIT, provider.start(audio_rx, tx)).await;
        drop(audio_tx);
        std::fs::remove_file(&path).unwrap();
        let result = result.expect("start kept running after the model failed to load");
        assert!(
            matches!(
                &result,
                Err(SttError::ModelLoadFailed(error)) if error.contains("Failed to load")
            ),
            "{result:?}"
        );
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn an_utterance_end_waits_for_the_speech_that_is_still_going() {
        let queue = WorkQueue::default();
        let (tx, mut rx) = mpsc::channel(4);
        // A ended and B began; now A's final chunk is decoded.
        queue.in_speech.store(true, Ordering::Release);
        queue.end_utterance(&tx, true);
        assert!(rx.try_recv().is_err(), "B is still being said");
        // A chunk of B that is not final closes nothing either.
        queue.end_utterance(&tx, false);
        assert!(rx.try_recv().is_err());
        // B ended, and its final chunk is decoded.
        queue.in_speech.store(false, Ordering::Release);
        queue.end_utterance(&tx, true);
        assert!(matches!(rx.try_recv(), Ok(TranscriptEvent::UtteranceEnd)));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn speech_that_ends_on_a_silent_cut_still_closes_the_utterance() {
        let (audio_tx, mut audio_rx) = mpsc::channel(512);
        let (events, _rx) = mpsc::channel(16);
        let work = Arc::new(WorkQueue::default());
        let ready = AtomicBool::new(true);
        // Speech fills one forced cut exactly, then silence runs until the VAD ends it.
        for index in 0..400 {
            audio_tx.try_send(frame(index, if index < 260 { 0.1 } else { 0.0 })).unwrap();
        }
        drop(audio_tx);
        collect(&mut audio_rx, &mut Chunks::new(), work.clone(), &events, &ready).await;
        work.close();
        let chunks: Vec<DecodeChunk> = std::iter::from_fn(|| work.next()).collect();
        let last = chunks.last().expect("nothing was queued");
        assert!(last.speech_final && last.samples.is_empty(), "no closing chunk was queued");
        assert!(chunks[..chunks.len() - 1].iter().all(|chunk| !chunk.samples.is_empty()));
    }

    #[tokio::test]
    async fn the_closing_chunk_never_pushes_a_queued_chunk_out() {
        let work = Arc::new(WorkQueue::default());
        let (events, _heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        work.push(chunk(1), Limit::Chunks(QUEUED_CHUNKS));
        work.push(chunk(2), Limit::Chunks(QUEUED_CHUNKS));
        DecodeQueue::new(work.clone(), &events, &ready).push_end();
        work.close();
        let queued: Vec<DecodeChunk> = std::iter::from_fn(|| work.next()).collect();
        let starts: Vec<u64> = queued.iter().map(|chunk| chunk.start_ms).collect();
        assert_eq!(starts, [1, 2, 0]);
        assert!(queued[2].samples.is_empty() && queued[2].speech_final);
    }

    #[tokio::test]
    async fn a_closing_marker_takes_no_place_from_speech() {
        let work = Arc::new(WorkQueue::default());
        let (events, _heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        let limit = Limit::Chunks(QUEUED_CHUNKS);
        assert!(!work.push(chunk(1), limit));
        DecodeQueue::new(work.clone(), &events, &ready).push_end();
        // One chunk of speech is waiting, so there is room for a second.
        assert!(!work.push(chunk(2), limit));
        // The third pushes out the oldest speech, and the marker stays.
        assert!(work.push(chunk(3), limit));
        work.close();
        let queued: Vec<DecodeChunk> = std::iter::from_fn(|| work.next()).collect();
        let starts: Vec<u64> = queued.iter().map(|chunk| chunk.start_ms).collect();
        assert_eq!(starts, [0, 2, 3]);
        assert!(queued[0].samples.is_empty() && queued[0].speech_final);
    }

    #[tokio::test]
    async fn the_vad_tells_the_worker_when_speech_is_going() {
        let (audio_tx, mut audio_rx) = mpsc::channel(256);
        let (events, _rx) = mpsc::channel(16);
        let work = Arc::new(WorkQueue::default());
        let ready = AtomicBool::new(true);
        for index in 0..100 {
            audio_tx.try_send(frame(index, 0.1)).unwrap();
        }
        drop(audio_tx);
        // The audio closes inside speech, and the last chunk then closes it.
        collect(&mut audio_rx, &mut Chunks::new(), work.clone(), &events, &ready).await;
        assert!(!work.in_speech.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn speech_that_began_while_the_model_loaded_is_told_once_it_is_up() {
        let (audio_tx, mut audio_rx) = mpsc::channel(256);
        let (events, mut heard) = mpsc::channel(16);
        let ready = AtomicBool::new(false);
        let model = &ready;
        let feeder = async move {
            for index in 0..60 {
                audio_tx.send(frame(index, 0.1)).await.unwrap();
                tokio::task::yield_now().await;
                if index == 30 {
                    model.store(true, Ordering::Release);
                }
            }
        };
        let work = Arc::new(WorkQueue::default());
        let mut chunks = Chunks::new();
        tokio::join!(collect(&mut audio_rx, &mut chunks, work, &events, &ready), feeder);
        assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::SpeechStarted)));
        assert!(!matches!(heard.try_recv(), Ok(TranscriptEvent::SpeechStarted)));
    }

    #[tokio::test]
    async fn a_speech_start_that_met_a_full_channel_is_sent_on_the_next_frame() {
        let (audio_tx, mut audio_rx) = mpsc::channel(256);
        let (events, mut heard) = mpsc::channel(1);
        events.try_send(TranscriptEvent::UtteranceEnd).unwrap();
        let ready = AtomicBool::new(true);
        let feeder = async move {
            for index in 0..60 {
                audio_tx.send(frame(index, 0.1)).await.unwrap();
                tokio::task::yield_now().await;
            }
        };
        let work = Arc::new(WorkQueue::default());
        let drain = async {
            // Speech has started by now, and its first notice met the full channel.
            for _ in 0..30 {
                tokio::task::yield_now().await;
            }
            assert!(matches!(heard.recv().await, Some(TranscriptEvent::UtteranceEnd)));
            let later = tokio::time::timeout(Duration::from_secs(2), heard.recv()).await;
            assert!(matches!(later, Ok(Some(TranscriptEvent::SpeechStarted))), "{later:?}");
        };
        let mut chunks = Chunks::new();
        tokio::join!(collect(&mut audio_rx, &mut chunks, work, &events, &ready), feeder, drain);
    }

    #[test]
    fn a_failed_load_returns_the_error_and_never_connects() {
        let (tx, mut rx) = mpsc::channel(4);
        let loaded = load_then_connect(
            || Err::<(), _>(SttError::ModelLoadFailed("bad".into())),
            &tx,
        );
        assert!(matches!(loaded, Err(SttError::ModelLoadFailed(error)) if error == "bad"));
        assert!(rx.try_recv().is_err());
    }

    /// A chunk of `seconds` of audio.
    fn secs(seconds: usize) -> Vec<f32> {
        vec![0.1; seconds * 16_000]
    }

    fn chunk(start_ms: u64) -> DecodeChunk {
        DecodeChunk { samples: vec![0.1], start_ms, speech_final: false }
    }

    fn queued_starts(work: &WorkQueue) -> Vec<u64> {
        work.close();
        std::iter::from_fn(|| work.next()).map(|chunk| chunk.start_ms).collect()
    }

    #[tokio::test]
    async fn stopping_queues_the_speech_still_buffered() {
        let work = Arc::new(WorkQueue::default());
        let (events, _heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        collect(&mut closed_audio(), &mut Chunks::new(), work.clone(), &events, &ready).await;
        let last = work.next().expect("the last chunk was dropped");
        assert!(last.speech_final);
        assert_eq!(last.start_ms, 0);
        assert!(last.samples.len() >= 100 * FRAME_SAMPLES);
        assert!(work.next().is_none());
    }

    #[tokio::test]
    async fn stopping_keeps_the_last_chunk_even_when_the_queue_is_full() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        work.push(chunk(1), Limit::Chunks(QUEUED_CHUNKS));
        work.push(chunk(2), Limit::Chunks(QUEUED_CHUNKS));
        collect(&mut closed_audio(), &mut Chunks::new(), work.clone(), &events, &ready).await;
        let mut starts = Vec::new();
        let mut last = None;
        while let Some(next) = work.next() {
            starts.push(next.start_ms);
            last = Some(next);
        }
        assert_eq!(starts, [1, 2, 0]);
        assert!(last.is_some_and(|chunk| chunk.speech_final && !chunk.samples.is_empty()));
        while let Ok(event) = heard.try_recv() {
            assert!(!matches!(event, TranscriptEvent::Missed(_)), "keeping the last is no loss");
        }
    }

    #[test]
    fn a_full_queue_drops_the_oldest_chunk_and_says_so_once_a_minute() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
        queue.push(&[0.1], 0, false);
        queue.push(&[0.1], 100, false);
        assert!(heard.try_recv().is_err());
        queue.push(&[0.1], 200, false);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("older speech")
        ));
        // The worker takes the oldest left, then the queue fills and drops again.
        assert_eq!(work.next().map(|chunk| chunk.start_ms), Some(100));
        queue.push(&[0.1], 300, false);
        queue.push(&[0.1], 400, false);
        assert!(heard.try_recv().is_err());
        drop(queue);
        assert_eq!(queued_starts(&work), [300, 400]);
    }

    #[test]
    fn whisper_notices_about_lost_speech_are_never_connection_errors() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work, &events, &ready);
        for start in 0..=4 {
            queue.push(&secs(5), start * 100, false);
        }
        ready.store(true, Ordering::Release);
        queue.push(&[0.1], 500, false);
        queue.push(&[0.1], 600, false);
        while let Ok(event) = heard.try_recv() {
            assert!(matches!(event, TranscriptEvent::Missed(_)), "{event:?}");
        }
    }

    #[test]
    fn chunks_lost_while_the_model_loads_are_reported_once_it_is_ready() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work, &events, &ready);
        for start in 0..=4 {
            queue.push(&secs(5), start * 100, false);
        }
        assert!(heard.try_recv().is_err(), "a loss before Connected should wait for the model");
        ready.store(true, Ordering::Release);
        queue.push(&[0.1], 500, false);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("still loading")
        ));
        // The backlog that is left is not over the limit, so nothing else is told.
        queue.push(&[0.1], 600, false);
        assert!(heard.try_recv().is_err());
    }

    #[test]
    fn speech_said_while_the_model_loads_is_kept_for_when_it_is_up() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
        for start in 0..4 {
            queue.push(&secs(5), start * 100, false);
        }
        ready.store(true, Ordering::Release);
        queue.report_loading_gap();
        assert!(heard.try_recv().is_err(), "kept speech is no loss");
        drop(queue);
        assert_eq!(queued_starts(&work), [0, 100, 200, 300]);
    }

    #[test]
    fn the_loading_backlog_is_decoded_whole_and_the_two_chunk_limit_starts_after_it() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
        for start in 0..4 {
            queue.push(&secs(5), start * 100, false);
        }
        ready.store(true, Ordering::Release);
        queue.push(&[0.1], 400, false);
        queue.push(&[0.1], 500, false);
        assert!(heard.try_recv().is_err(), "nothing was lost yet");
        // A third new chunk is over the limit. The oldest new one goes, not the backlog.
        queue.push(&[0.1], 600, false);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("fell behind")
        ));
        drop(queue);
        assert_eq!(queued_starts(&work), [0, 100, 200, 300, 500, 600]);
    }

    #[test]
    fn a_backlog_the_worker_has_decoded_no_longer_counts() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
        queue.push(&[0.1], 0, false);
        queue.push(&[0.1], 100, false);
        ready.store(true, Ordering::Release);
        queue.push(&[0.1], 200, false);
        assert_eq!(work.next().map(|chunk| chunk.start_ms), Some(0));
        assert_eq!(work.next().map(|chunk| chunk.start_ms), Some(100));
        queue.push(&[0.1], 300, false);
        queue.push(&[0.1], 400, false);
        assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::Missed(_))));
        drop(queue);
        assert_eq!(queued_starts(&work), [300, 400]);
    }

    #[test]
    fn a_notice_that_did_not_fit_the_channel_is_sent_again() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(1);
        events.try_send(TranscriptEvent::UtteranceEnd).unwrap();
        let ready = AtomicBool::new(true);
        let mut queue = DecodeQueue::new(work, &events, &ready);
        for start in 0..3 {
            queue.push(&[0.1], start * 100, false);
        }
        // The channel was full, so the notice was lost and must not hold the next back.
        assert!(queue.behind_told.is_none());
        assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::UtteranceEnd)));
        queue.push(&[0.1], 300, false);
        assert!(queue.behind_told.is_some());
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("fell behind")
        ));
    }

    #[test]
    fn a_loading_notice_that_did_not_fit_the_channel_is_sent_again() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(1);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work, &events, &ready);
        for start in 0..=4 {
            queue.push(&secs(5), start * 100, false);
        }
        events.try_send(TranscriptEvent::UtteranceEnd).unwrap();
        ready.store(true, Ordering::Release);
        queue.report_loading_gap();
        assert!(queue.lost_while_loading, "the lost notice was forgotten");
        assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::UtteranceEnd)));
        queue.report_loading_gap();
        assert!(!queue.lost_while_loading);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("still loading")
        ));
    }

    #[test]
    fn the_loading_backlog_is_bounded_by_seconds_of_speech_not_chunks() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
        // Twenty chunks of 1 s are 20 s, so all stay. Four chunks would have dropped 16.
        for start in 0..20 {
            queue.push(&secs(1), start, false);
        }
        ready.store(true, Ordering::Release);
        queue.report_loading_gap();
        assert!(heard.try_recv().is_err(), "20 s is kept, so nothing was lost");
        // One more second is over, so the oldest chunk goes and the loss is told.
        ready.store(false, Ordering::Release);
        queue.push(&secs(1), 20, false);
        ready.store(true, Ordering::Release);
        queue.report_loading_gap();
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Missed(message)) if message.contains("still loading")
        ));
        drop(queue);
        assert_eq!(queued_starts(&work), (1..=20).collect::<Vec<_>>());
    }

    #[test]
    fn a_waiting_start_makes_the_old_worker_drop_its_queue_and_say_how_much() {
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        let work = WorkQueue::default();
        for start in 0..3 {
            work.push(
                DecodeChunk { samples: secs(5), start_ms: start, speech_final: false },
                Limit::Chunks(usize::MAX),
            );
        }
        // The worker is on the first chunk when a new session starts waiting.
        let first = next_chunk(&work, Some(&guard)).expect("nothing waits yet");
        assert_eq!(first.start_ms, 0);
        let waiting = slot.wait();
        assert!(next_chunk(&work, Some(&guard)).is_none());
        work.close();
        assert!(work.next().is_none(), "the rest of the queue was kept");
        // The second chunk it took and the third it dropped: 10 s.
        assert!(matches!(
            skipped_notice(work.skipped.load(Ordering::SeqCst)),
            Some(TranscriptEvent::Missed(message)) if message.contains("10 seconds")
        ));
        drop(waiting);
    }

    /// Wait until the session has taken every frame sent. These tests run on one thread, so
    /// each turn given up here is one for the session.
    async fn all_read<T>(audio: &mpsc::Sender<T>) {
        let read = async {
            while audio.capacity() < audio.max_capacity() {
                tokio::task::yield_now().await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), read).await.expect("the frames went unread");
    }

    #[tokio::test]
    async fn a_restart_counts_the_chunk_being_built_and_the_unread_frames_as_lost() {
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        let _waiting = slot.wait();
        let (go, gone) = std::sync::mpsc::channel::<()>();
        let (events, mut heard) = mpsc::channel(8);
        let (audio, capture) = mpsc::channel(512);
        let session = tokio::spawn(drive(capture, events, Some(guard), move |queued, _, _, slot| {
            // Decoding something, until the test says the successor's wait has begun.
            let _ = gone.recv();
            assert!(next_chunk(queued, slot).is_none());
            Ok(())
        }));
        // 8 s of speech: a forced cut queues 5.2 s, and the rest is a chunk half built or
        // frames still unread, whichever the session had reached.
        for index in 0..300 {
            audio.try_send(frame(index, 0.1)).unwrap();
        }
        all_read(&audio).await;
        for index in 300..400 {
            audio.try_send(frame(index, 0.1)).unwrap();
        }
        go.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(10), session).await.unwrap().unwrap().unwrap();
        let Ok(TranscriptEvent::Missed(message)) = heard.try_recv() else {
            panic!("a restart that cut speech short said nothing");
        };
        // The queued chunk alone is 5.2 s, which reads as 6.
        assert!(message.starts_with("Transcription restarted"), "{message}");
        assert!(message.contains("8 seconds"), "{message}");
        assert!(heard.try_recv().is_err());
        drop(audio);
    }

    #[tokio::test]
    async fn a_stop_while_the_model_loads_holds_the_loading_notice_back() {
        let work = Arc::new(WorkQueue::default());
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let (tx, mut rx) = mpsc::channel(1_300);
        for index in 0..1_250 {
            tx.try_send(frame(index, 0.1)).unwrap();
        }
        drop(tx);
        // 25 s of speech and the model never came up: the 20 s bound dropped the oldest.
        let untold = collect(&mut rx, &mut Chunks::new(), work, &events, &ready).await;
        assert!(untold, "the loss was forgotten");
        assert!(heard.try_recv().is_err(), "told before the load result was known");
    }

    /// A session with 25 s of speech that stops while its model loads. The worker waits for
    /// `go`, so the stop is over before the load has a result, then loads or fails.
    async fn stop_during_load(loads: bool) -> (Result<(), SttError>, Vec<TranscriptEvent>) {
        let (go, gone) = std::sync::mpsc::channel::<()>();
        let (events, mut heard) = mpsc::channel(8);
        let (audio, capture) = mpsc::channel(1_300);
        let session = tokio::spawn(drive(capture, events, None, move |queued, _, ready, slot| {
            let _ = gone.recv();
            if !loads {
                return Err(SttError::ModelLoadFailed("Failed to load Whisper model".into()));
            }
            ready.store(true, Ordering::Release);
            while next_chunk(queued, slot).is_some() {}
            Ok(())
        }));
        for index in 0..1_250 {
            audio.try_send(frame(index, 0.1)).unwrap();
        }
        all_read(&audio).await;
        drop(audio);
        // The session sees the stop.
        tokio::task::yield_now().await;
        go.send(()).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(10), session).await;
        let result = result.unwrap().unwrap();
        (result, std::iter::from_fn(|| heard.try_recv().ok()).collect())
    }

    #[tokio::test]
    async fn a_model_that_loads_after_the_stop_tells_the_lost_speech_once() {
        let (result, said) = stop_during_load(true).await;
        assert!(result.is_ok(), "{result:?}");
        let told = said.iter().filter(|event| {
            matches!(event, TranscriptEvent::Missed(message) if message.contains("still loading"))
        });
        assert_eq!(told.count(), 1, "{said:?}");
    }

    #[tokio::test]
    async fn a_model_that_fails_to_load_after_the_stop_does_not_claim_lost_speech() {
        let (result, said) = stop_during_load(false).await;
        assert!(matches!(result, Err(SttError::ModelLoadFailed(_))), "{result:?}");
        assert!(said.is_empty(), "{said:?}");
    }

    #[tokio::test]
    async fn an_old_worker_with_a_successor_waiting_does_not_load_its_model() {
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        let waiting = slot.wait();
        // No model file: a worker that went on to load would fail with ModelNotFound.
        let path = std::env::temp_dir().join("hark-no-such-model.bin");
        let provider = WhisperProvider::new(path, None, 1, false).in_slot(guard);
        let (audio, capture) = mpsc::channel(256);
        let (events, mut heard) = mpsc::channel(8);
        for index in 0..150 {
            audio.try_send(frame(index, 0.1)).unwrap();
        }
        drop(audio);
        let result = provider.start(capture, events).await;
        assert!(result.is_ok(), "{result:?}");
        // The 3 s it was holding are counted as lost, as for a worker that stops mid-queue.
        let Ok(TranscriptEvent::Missed(message)) = heard.try_recv() else {
            panic!("the speech it never decoded went untold");
        };
        assert!(message.contains("3 seconds"), "{message}");
        drop(waiting);
    }

    #[tokio::test]
    async fn a_worker_that_leaves_before_loading_counts_what_the_loading_bound_dropped() {
        let (go, gone) = std::sync::mpsc::channel::<()>();
        let (events, mut heard) = mpsc::channel(8);
        let (audio, capture) = mpsc::channel(1_300);
        let session = tokio::spawn(drive(capture, events, None, move |_, _, _, _| {
            let _ = gone.recv();
            Ok(())
        }));
        // 25 s of speech and no model: 20 s stay queued and the rest is dropped by the bound.
        for index in 0..1_250 {
            audio.try_send(frame(index, 0.1)).unwrap();
        }
        all_read(&audio).await;
        go.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(10), session).await.unwrap().unwrap().unwrap();
        let Ok(TranscriptEvent::Missed(message)) = heard.try_recv() else {
            panic!("speech dropped while loading went untold");
        };
        assert!(message.contains("25 seconds"), "{message}");
        drop(audio);
    }

    #[test]
    fn a_restart_counts_the_voiced_frames_unread_and_in_the_chunk_being_built() {
        let work = WorkQueue::default();
        let mut chunks = Chunks::new();
        for index in 0..10 {
            chunks.push(&frame(index, 0.1), 0.1);
        }
        chunks.push(&frame(10, 0.0), 0.0);
        let (audio, mut unread) = mpsc::channel(16);
        for index in 0..4 {
            audio.try_send(frame(20 + index, 0.1)).unwrap();
        }
        audio.try_send(frame(30, 0.0)).unwrap();
        // 10 voiced frames built and 4 unread. The silent frame of each is left out.
        assert_eq!(cut_off(&work, &chunks, &mut unread), 14 * FRAME_SAMPLES);
    }

    #[test]
    fn with_no_start_waiting_the_stop_decodes_everything_queued() {
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        let work = WorkQueue::default();
        for start in 0..3 {
            work.push(chunk(start), Limit::Chunks(usize::MAX));
        }
        work.close();
        let mut seen = Vec::new();
        while let Some(next) = next_chunk(&work, Some(&guard)) {
            seen.push(next.start_ms);
        }
        assert_eq!(seen, [0, 1, 2]);
        assert_eq!(work.skipped.load(Ordering::SeqCst), 0);
        // A start that gave up waiting no longer hurries anything.
        drop(slot.wait());
        assert!(!guard.successor_waiting());
    }

    #[test]
    fn a_slot_has_one_holder_until_its_guard_drops() {
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        assert!(slot.try_take().is_none());
        drop(guard);
        assert!(slot.try_take().is_some());
    }

    /// The model file is a named pipe, so the worker blocks loading it for as long as the
    /// test says. That stands in for a model that is still loaded.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_slot_stays_held_while_the_worker_runs_even_if_its_task_is_dropped() {
        let path = std::env::temp_dir().join(format!("hark-fifo-model-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let made = std::process::Command::new("mkfifo").arg(&path).status();
        if !made.is_ok_and(|status| status.success()) {
            return;
        }
        let slot = Arc::new(WorkerSlot::default());
        let guard = slot.try_take().unwrap();
        let provider = WhisperProvider::new(path.clone(), None, 1, false).in_slot(guard);
        let (audio_tx, audio_rx) = mpsc::channel(1);
        let (tx, _heard) = mpsc::channel(16);
        let task = tokio::spawn(provider.start(audio_rx, tx));
        // This end opens once the worker has opened the other, so the load has begun.
        let model = path.clone();
        let opened = tokio::task::spawn_blocking(move || std::fs::OpenOptions::new().write(true).open(model));
        let writer = tokio::time::timeout(LOAD_LIMIT, opened).await.expect("the worker loads the model").unwrap();
        task.abort();
        let _ = task.await;
        let kept = slot.try_take().is_none();
        // Let the load fail: a writer that closes with nothing written gives an empty model.
        drop(writer);
        let freed = async {
            loop {
                if let Some(guard) = slot.try_take() {
                    break guard;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        let freed = tokio::time::timeout(LOAD_LIMIT, freed).await;
        drop(audio_tx);
        std::fs::remove_file(&path).unwrap();
        assert!(kept, "the slot was freed while the worker held the model");
        assert!(freed.is_ok(), "the slot was never freed after the worker ended");
    }
}
