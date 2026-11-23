//! Local speech recognition with whisper.cpp.

mod chunks;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use hark_audio::{AudioFrame, Vad, VadConfig, VadTransition, FRAME_MS};
use tokio::sync::mpsc;
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

use crate::error::SttError;
use crate::keyterms::BIBLE_BOOKS;
use crate::types::{TranscriptEvent, Word};
use chunks::{Chunks, VOICE_RMS};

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
        let stopped = Arc::new(AtomicBool::new(false));
        let worker_events = events.clone();
        let worker_ready = ready.clone();
        let worker_stopped = stopped.clone();
        let mut worker = tokio::task::spawn_blocking(move || {
            self.run(queued, &worker_events, &worker_ready, &worker_stopped)
        });
        let joined = tokio::select! {
            result = &mut worker => result,
            () = collect(audio, inference, &events, &ready) => {
                stopped.store(true, Ordering::Release);
                worker.await
            }
        };
        joined.map_err(|error| SttError::WorkerFailed(error.to_string()))?
    }

    fn run(
        self,
        mut queued: mpsc::Receiver<DecodeChunk>,
        events: &mpsc::Sender<TranscriptEvent>,
        ready: &AtomicBool,
        stopped: &Arc<AtomicBool>,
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

        let book_names = BIBLE_BOOKS.join(", ");
        let mut decoder = Decoder {
            provider: &self,
            state: &mut state,
            eot: context.token_eot(),
            audio_ctx: context.n_audio_ctx().min(512),
            book_names: &book_names,
            tail: String::new(),
            events,
            stopped,
        };
        while !queued.is_closed() && !events.is_closed() {
            let Some(chunk) = queued.blocking_recv() else { break };
            if chunk.reset_prompt {
                decoder.tail.clear();
            }
            decoder.decode(&chunk.samples, chunk.start_ms, chunk.speech_final);
            if chunk.speech_final && !stopped.load(Ordering::Acquire) {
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
    reset_prompt: bool,
}

struct DecodeQueue<'a> {
    inference: mpsc::Sender<DecodeChunk>,
    events: &'a mpsc::Sender<TranscriptEvent>,
    ready: &'a AtomicBool,
    reset_prompt: bool,
    overloaded: bool,
}

impl DecodeQueue<'_> {
    fn push(&mut self, samples: &[f32], start_ms: u64, speech_final: bool) {
        if let Ok(permit) = self.inference.try_reserve() {
            permit.send(DecodeChunk {
                samples: samples.to_vec(),
                start_ms,
                speech_final,
                reset_prompt: std::mem::take(&mut self.reset_prompt),
            });
            self.overloaded = false;
        } else if !self.inference.is_closed() {
            self.reset_prompt = true;
            if !self.overloaded && self.ready.load(Ordering::Acquire) {
                log::warn!("[Whisper] Inference queue full; skipped a chunk");
                let _ = self.events.try_send(TranscriptEvent::Error(
                    "Whisper fell behind and missed part of the sermon".into(),
                ));
                self.overloaded = true;
            }
        }
    }
}

async fn collect(
    mut audio: mpsc::Receiver<AudioFrame>,
    inference: mpsc::Sender<DecodeChunk>,
    events: &mpsc::Sender<TranscriptEvent>,
    ready: &AtomicBool,
) {
    let mut queue = DecodeQueue { inference, events, ready, reset_prompt: false, overloaded: false };
    let mut vad = Vad::new(VadConfig { voice_rms: VOICE_RMS, ..VadConfig::default() });
    let mut chunks = Chunks::new();
    let mut next_ms = None;
    while !audio.is_closed() {
        let frame = tokio::select! {
            frame = audio.recv() => frame,
            () = events.closed() => None,
        };
        let Some(frame) = frame else { break };
        if next_ms.is_some_and(|expected| frame.timestamp_ms != expected) {
            chunks.cut(true, |samples, ms| queue.push(samples, ms, true));
            vad.reset();
            queue.reset_prompt = true;
        }
        next_ms = Some(frame.timestamp_ms + FRAME_MS);
        let transition = vad.process(frame, |frame, rms| chunks.push(frame, rms));
        if transition == Some(VadTransition::SpeechStarted) && ready.load(Ordering::Acquire) {
            let _ = events.try_send(TranscriptEvent::SpeechStarted);
        }
        let end = transition == Some(VadTransition::SpeechEnded);
        chunks.cut(end, |samples, ms| queue.push(samples, ms, end));
    }
}

struct Decoder<'a> {
    provider: &'a WhisperProvider,
    state: &'a mut WhisperState,
    eot: i32,
    audio_ctx: i32,
    book_names: &'a str,
    tail: String,
    events: &'a mpsc::Sender<TranscriptEvent>,
    stopped: &'a Arc<AtomicBool>,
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
        params.set_initial_prompt(&format!("Bible books: {}. {}", self.book_names, self.tail));
        // 512 encoder steps give a 5.2 s chunk over 5 s of headroom without encoding a 30 s window.
        params.set_audio_ctx(self.audio_ctx);
        let stopped = self.stopped.clone();
        params.set_abort_callback_safe(Some(move || stopped.load(Ordering::Acquire)));

        let start = Instant::now();
        let result = self.state.full(params, samples);
        if self.stopped.load(Ordering::Acquire) {
            return;
        }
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
            let tail_start = text
                .rmatch_indices(char::is_whitespace)
                .nth(23)
                .map_or(0, |(index, _)| index);
            text[tail_start..].trim_start().clone_into(&mut self.tail);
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

    use super::*;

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
            matches!(&result, Err(SttError::ModelLoadFailed(error)) if error.contains("Failed to load")),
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
}
