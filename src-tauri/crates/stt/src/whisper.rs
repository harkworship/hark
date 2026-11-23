//! Local speech recognition with whisper.cpp.

mod chunks;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use hark_audio::{AudioFrame, Vad, VadConfig, VadTransition, FRAME_MS};
use tokio::sync::mpsc;
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

use crate::error::SttError;
use crate::types::{TranscriptEvent, Word};
use chunks::{Chunks, VOICE_RMS};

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
        }
    }

    pub fn device_label(&self) -> &'static str {
        if self.use_gpu {
            "GPU (Vulkan)"
        } else {
            "CPU"
        }
    }

    pub async fn start(
        self,
        audio: mpsc::Receiver<AudioFrame>,
        events: mpsc::Sender<TranscriptEvent>,
    ) -> Result<(), SttError> {
        let (inference, queued) = mpsc::channel(2);
        let ready = Arc::new(AtomicBool::new(false));
        let worker_events = events.clone();
        let worker_ready = ready.clone();
        let mut worker = tokio::task::spawn_blocking(move || {
            self.run(queued, &worker_events, &worker_ready)
        });
        let joined = tokio::select! {
            result = &mut worker => result,
            // Audio closed and the last chunk is queued. The worker decodes what is left.
            () = collect(audio, inference, &events, &ready) => worker.await,
        };
        joined.map_err(|error| SttError::WorkerFailed(error.to_string()))?
    }

    fn run(
        self,
        mut queued: mpsc::Receiver<DecodeChunk>,
        events: &mpsc::Sender<TranscriptEvent>,
        ready: &AtomicBool,
    ) -> Result<(), SttError> {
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
        // `blocking_recv` ends only once the queue is closed and empty, so chunks still
        // queued when listening stops are decoded.
        while let Some(chunk) = queued.blocking_recv() {
            decoder.decode(&chunk.samples, chunk.start_ms, chunk.speech_final);
            if chunk.speech_final {
                let _ = events.blocking_send(TranscriptEvent::UtteranceEnd);
            }
        }
        let _ = events.blocking_send(TranscriptEvent::Disconnected);
        Ok(())
    }
}

struct DecodeChunk {
    samples: Vec<f32>,
    start_ms: u64,
    speech_final: bool,
}

struct DecodeQueue<'a> {
    inference: mpsc::Sender<DecodeChunk>,
    events: &'a mpsc::Sender<TranscriptEvent>,
    ready: &'a AtomicBool,
    behind_told: Option<Instant>,
    lost_while_loading: bool,
}

impl DecodeQueue<'_> {
    fn new<'a>(
        inference: mpsc::Sender<DecodeChunk>,
        events: &'a mpsc::Sender<TranscriptEvent>,
        ready: &'a AtomicBool,
    ) -> DecodeQueue<'a> {
        DecodeQueue {
            inference,
            events,
            ready,
            behind_told: None,
            lost_while_loading: false,
        }
    }

    /// An error before `Connected` would fail the start, so a chunk lost while the model
    /// loads is reported once the model is up.
    fn report_loading_gap(&mut self) {
        if self.lost_while_loading && self.ready.load(Ordering::Acquire) {
            self.lost_while_loading = false;
            log::warn!("[Whisper] Dropped chunks while the model was loading");
            let _ = self.events.try_send(TranscriptEvent::Error(
                "Whisper was still loading and missed the first words of the sermon".into(),
            ));
        }
    }

    fn push(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
        self.report_loading_gap();
        if let Ok(permit) = self.inference.try_reserve() {
            permit.send(DecodeChunk {
                samples: samples.to_vec(),
                start_ms,
                speech_final,
            });
        } else if !self.inference.is_closed() {
            if !self.ready.load(Ordering::Acquire) {
                self.lost_while_loading = true;
            } else if self.behind_told.is_none_or(|at| at.elapsed() >= BEHIND_HOLD_OFF) {
                log::warn!("[Whisper] Inference queue full; skipped a chunk");
                let _ = self.events.try_send(TranscriptEvent::Error(
                    "Whisper fell behind and missed part of the sermon".into(),
                ));
                self.behind_told = Some(Instant::now());
            }
        }
    }

    /// The chunk still being built when listening stops. It waits for a free slot instead
    /// of being skipped, which costs at most the decode in progress.
    async fn push_last(&mut self, samples: Vec<f32>, start_ms: u64) {
        self.report_loading_gap();
        let chunk = DecodeChunk { samples, start_ms, speech_final: true };
        // An error means the worker has already ended and has nothing to tell.
        let _ = self.inference.send(chunk).await;
    }
}

/// Cuts the microphone into chunks for the worker. When the audio closes it reads the
/// frames still buffered in the channel and queues the speech that was in progress.
async fn collect(
    mut audio: mpsc::Receiver<AudioFrame>,
    inference: mpsc::Sender<DecodeChunk>,
    events: &mpsc::Sender<TranscriptEvent>,
    ready: &AtomicBool,
) {
    let mut queue = DecodeQueue::new(inference, events, ready);
    let mut vad = Vad::new(VadConfig { voice_rms: VOICE_RMS, ..VadConfig::default() });
    let mut chunks = Chunks::new();
    let mut next_ms = None;
    loop {
        let frame = tokio::select! {
            frame = audio.recv() => frame,
            () = events.closed() => return,
        };
        let Some(frame) = frame else { break };
        if next_ms.is_some_and(|expected| frame.timestamp_ms != expected) {
            chunks.cut(true, |samples, ms| queue.push(samples, ms, true));
            vad.reset();
        }
        next_ms = Some(frame.timestamp_ms + FRAME_MS);
        let transition = vad.process(frame, |frame, rms| chunks.push(frame, rms));
        if transition == Some(VadTransition::SpeechStarted) && ready.load(Ordering::Acquire) {
            let _ = events.try_send(TranscriptEvent::SpeechStarted);
        }
        let end = transition == Some(VadTransition::SpeechEnded);
        chunks.cut(end, |samples, ms| queue.push(samples, ms, end));
    }
    let mut last = None;
    chunks.cut(true, |samples, ms| last = Some((samples.to_vec(), ms)));
    if let Some((samples, ms)) = last {
        queue.push_last(samples, ms).await;
    }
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

        let start = Instant::now();
        let result = self.state.full(params, samples);
        if let Err(error) = result {
            log::error!("[Whisper] Inference error: {error}");
            let _ = self.events.blocking_send(TranscriptEvent::Error(format!(
                "Whisper inference error: {error}"
            )));
            return;
        }
        let (text, words, confidence) = extract_segments(self.state, self.eot, start_ms);
        log::debug!(
            "[Whisper] Decoded {} samples in {:?}",
            samples.len(),
            start.elapsed()
        );
        if !text.is_empty() {
            let _ = self.events.blocking_send(TranscriptEvent::Final {
                transcript: text,
                words,
                confidence,
                speech_final,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use hark_audio::FRAME_SAMPLES;

    use super::*;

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
        let result =
            tokio::time::timeout(Duration::from_secs(10), provider.start(audio_rx, tx)).await;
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
    fn a_failed_load_returns_the_error_and_never_connects() {
        let (tx, mut rx) = mpsc::channel(4);
        let loaded = load_then_connect(
            || Err::<(), _>(SttError::ModelLoadFailed("bad".into())),
            &tx,
        );
        assert!(matches!(loaded, Err(SttError::ModelLoadFailed(error)) if error == "bad"));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn stopping_queues_the_speech_still_buffered() {
        let (inference, mut queued) = mpsc::channel(2);
        let (events, _heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        collect(closed_audio(), inference, &events, &ready).await;
        let chunk = queued.recv().await.expect("the last chunk was dropped");
        assert!(chunk.speech_final);
        assert_eq!(chunk.start_ms, 0);
        assert!(chunk.samples.len() >= 100 * FRAME_SAMPLES);
        assert!(queued.recv().await.is_none());
    }

    #[tokio::test]
    async fn stopping_waits_for_a_slot_instead_of_dropping_the_last_chunk() {
        let (inference, mut queued) = mpsc::channel(2);
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        for _ in 0..2 {
            inference
                .try_send(DecodeChunk { samples: Vec::new(), start_ms: 0, speech_final: false })
                .unwrap();
        }
        let collecting = collect(closed_audio(), inference, &events, &ready);
        let draining = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut chunks = Vec::new();
            while let Some(chunk) = queued.recv().await {
                chunks.push(chunk);
            }
            chunks
        };
        let ((), chunks) = tokio::join!(collecting, draining);
        assert_eq!(chunks.len(), 3);
        assert!(chunks[2].speech_final && !chunks[2].samples.is_empty());
        while let Ok(event) = heard.try_recv() {
            assert!(!matches!(event, TranscriptEvent::Error(_)), "waiting is not an error");
        }
    }

    #[test]
    fn falling_behind_again_within_a_minute_is_not_told_again() {
        let (inference, mut queued) = mpsc::channel(1);
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(true);
        let mut queue = DecodeQueue::new(inference, &events, &ready);
        queue.push(&[0.1], 0, false);
        queue.push(&[0.1], 100, false);
        assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::Error(_))));
        // The worker catches up, then falls behind again.
        queued.try_recv().unwrap();
        queue.push(&[0.1], 200, false);
        queue.push(&[0.1], 300, false);
        assert!(heard.try_recv().is_err());
    }

    #[tokio::test]
    async fn chunks_lost_while_the_model_loads_are_reported_once_it_is_ready() {
        let (inference, _queued) = mpsc::channel(1);
        let (events, mut heard) = mpsc::channel(8);
        let ready = AtomicBool::new(false);
        let mut queue = DecodeQueue::new(inference, &events, &ready);
        queue.push(&[0.1], 0, false);
        queue.push(&[0.1], 100, false);
        queue.push(&[0.1], 200, false);
        assert!(heard.try_recv().is_err(), "an error before Connected would fail the start");
        ready.store(true, Ordering::Release);
        queue.push(&[0.1], 300, false);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Error(message)) if message.contains("still loading")
        ));
        queue.push(&[0.1], 400, false);
        assert!(matches!(
            heard.try_recv(),
            Ok(TranscriptEvent::Error(message)) if message.contains("fell behind")
        ));
        assert!(heard.try_recv().is_err());
    }
}
