//! Local speech recognition with whisper.cpp.

mod chunks;
mod queue;
mod slot;

use std::ops::Range;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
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
use queue::{loading_gap, DecodeChunk, DecodeQueue, WorkQueue};
pub use slot::{SlotGuard, WorkerSlot};

/// How long a decode under way may go on once a new session waits. The mic channel holds 10 s
/// of the new session's speech, so nothing new is lost, and most computers finish the chunk.
const DECODE_GRACE: Duration = Duration::from_secs(5);

/// Less than this much dropped speech is not worth a notice.
const SKIPPED_NOTICE_SAMPLES: usize = 16_000 / 2;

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
    let mut heard = Heard::default();
    let (mut probability, mut tokens) = (0.0, 0);
    let offset_sec = start_ms as f64 / 1_000.0;

    for index in 0..state.full_n_segments() {
        let Some(segment) = state.get_segment(index) else {
            continue;
        };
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

        let start = offset_sec + segment.start_timestamp() as f64 / 100.0;
        let end = offset_sec + segment.end_timestamp() as f64 / 100.0;
        heard.add(&segment.to_str_lossy().unwrap_or_default(), start..end, confidence);
    }

    (
        heard.text.trim().to_string(),
        heard.words,
        probability / f64::from(tokens.max(1)),
    )
}

/// The words of one chunk so far.
#[derive(Default)]
struct Heard {
    text: String,
    words: Vec<Word>,
}

impl Heard {
    /// Adds what Whisper wrote for the seconds in `during`. It doesn't say when each word
    /// was, so they share the time evenly.
    #[expect(clippy::cast_precision_loss, reason = "a few hundred words at most")]
    fn add(&mut self, written: &str, during: Range<f64>, confidence: f64) {
        let text = without_halves(written);
        let n_words = text.split_whitespace().count().max(1);
        let per_word = (during.end - during.start) / n_words as f64;
        self.words.extend(text.split_whitespace().enumerate().map(|(index, word)| {
            let start = during.start + index as f64 * per_word;
            Word {
                text: word.to_lowercase(),
                start,
                end: start + per_word,
                confidence,
                punctuated_word: Some(word.to_string()),
            }
        }));
        self.text.push_str(&text);
    }
}

/// Whisper hears music as note signs, and can stop halfway through one. A half reads as "\u{FFFD}".
fn without_halves(text: &str) -> String {
    text.replace(char::REPLACEMENT_CHARACTER, "")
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

        let mut decoder = Decoder::new(&self, &context, &mut state, queued, events);
        if let Some(slot) = slot {
            decoder.cut_short_for(slot, DECODE_GRACE);
        }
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
    state: &'a mut WhisperState,
    /// Built once and copied for each chunk: whisper-rs never frees the language or the
    /// callback a set of params is given.
    params: FullParams<'a, 'a>,
    eot: i32,
    /// Set when a decode was ended for a waiting session.
    cut_short: Arc<AtomicBool>,
    queued: &'a WorkQueue,
    events: &'a mpsc::Sender<TranscriptEvent>,
}

impl<'a> Decoder<'a> {
    fn new(
        provider: &'a WhisperProvider,
        context: &WhisperContext,
        state: &'a mut WhisperState,
        queued: &'a WorkQueue,
        events: &'a mpsc::Sender<TranscriptEvent>,
    ) -> Self {
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some(provider.language.as_deref().unwrap_or("en")));
        params.set_n_threads(provider.n_threads);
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
        params.set_audio_ctx(context.n_audio_ctx().min(512));
        Self {
            state,
            params,
            eot: context.token_eot(),
            cut_short: Arc::default(),
            queued,
            events,
        }
    }

    /// Ends the decode under way once another session has waited `grace` for the slot. One
    /// chunk can take over 20 s on an old laptop, longer than a start waits.
    fn cut_short_for(&mut self, slot: &SlotGuard, grace: Duration) {
        // whisper-rs calls what it stored as if it were an `F`, and what it stores is a boxed
        // closure, so `F` has to be one too.
        type Asked = Box<dyn FnMut() -> bool>;
        let asked: Asked = Box::new(slot.outwaited(grace, self.cut_short.clone(), Instant::now));
        self.params.set_abort_callback_safe::<_, Asked>(asked);
    }

    fn decode(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
        begin(self.events);
        let start = Instant::now();
        let result = self.state.full(self.params.clone(), samples);
        if self.cut_short.swap(false, Ordering::SeqCst) {
            // `drive` tells this with the rest the restart cost.
            self.queued.skipped.fetch_add(samples.len(), Ordering::SeqCst);
            deliver(None, speech_final, self.events);
            return;
        }
        if let Err(error) = result {
            log::error!("[Whisper] Inference error: {error}");
            let _ = self.events.blocking_send(TranscriptEvent::Error(
                "This computer couldn't turn some speech into words. If it keeps happening, \
                 restart Hark or use Deepgram."
                    .into(),
            ));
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
mod tests;
