//! Local Whisper STT provider using whisper.cpp via whisper-rs.
//!
//! Runs audio through the app's VAD to find where speech starts and stops,
//! then runs Whisper on each speech segment. It emits the same
//! [`TranscriptEvent`] types as the Deepgram provider.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crossbeam_channel::Receiver;
use tokio::sync::mpsc;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState};

use crate::error::SttError;
use crate::provider::SttProvider;
use crate::types::{TranscriptEvent, Word};

/// Largest buffer before it is flushed to inference anyway. 10 seconds at 16 kHz.
const MAX_BUFFER_SAMPLES: usize = 16_000 * 10;

/// Smallest buffer worth sending to inference, 1 second. Whisper warns
/// "input is too short" below that.
const MIN_BUFFER_SAMPLES: usize = 16_000;

/// Convert i16 PCM samples to f32 in the range [-1.0, 1.0].
fn i16_to_f32(samples: &[i16]) -> Vec<f32> {
    samples.iter().map(|&s| f32::from(s) / 32768.0).collect()
}

/// Load the model, then report the provider connected. Until then the island
/// says Connecting. A failed load sends nothing and returns the error, which
/// ends the start.
fn load_then_connect<T>(
    load: impl FnOnce() -> Result<T, String>,
    event_tx: &mpsc::Sender<TranscriptEvent>,
) -> Result<T, String> {
    let loaded = load().inspect_err(|e| log::error!("[Whisper] {e}"))?;
    let _ = event_tx.blocking_send(TranscriptEvent::Connected);
    Ok(loaded)
}

/// Extract transcript text, words, and average confidence from Whisper state.
#[expect(clippy::cast_precision_loss, reason = "timestamps and word counts are small enough")]
fn extract_segments(state: &WhisperState) -> (String, Vec<Word>, f64) {
    let n_segments = state.full_n_segments();
    let mut full_text = String::new();
    let mut words = Vec::new();
    let mut total_confidence: f64 = 0.0;

    for i in 0..n_segments {
        let Some(segment) = state.get_segment(i) else { continue; };
        let text = segment.to_str_lossy().unwrap_or_default().to_string();
        let start_ts = segment.start_timestamp();
        let end_ts = segment.end_timestamp();

        let start_sec = start_ts as f64 / 100.0;
        let end_sec = end_ts as f64 / 100.0;
        let confidence = 0.9;

        let n_words = text.split_whitespace().count();
        if n_words > 0 {
            let duration_per_word = (end_sec - start_sec) / n_words as f64;
            for (j, word_text) in text.split_whitespace().enumerate() {
                let w_start = start_sec + (j as f64 * duration_per_word);
                let w_end = w_start + duration_per_word;
                words.push(Word {
                    text: word_text.to_lowercase(),
                    start: w_start,
                    end: w_end,
                    confidence,
                    punctuated_word: Some(word_text.to_string()),
                });
            }
        }

        full_text.push_str(&text);
        total_confidence += confidence;
    }

    let avg_confidence = if n_segments > 0 {
        total_confidence / f64::from(n_segments)
    } else {
        0.0
    };

    (full_text.trim().to_string(), words, avg_confidence)
}

/// Local Whisper STT provider.
pub struct WhisperProvider {
    model_path: PathBuf,
    language: Option<String>,
    n_threads: i32,
    use_gpu: bool,
    cancelled: Arc<AtomicBool>,
}

impl WhisperProvider {
    /// Create a new Whisper provider.
    ///
    /// `model_path` points to a GGML model file. `language` is an ISO code
    /// such as "en", or `None` to auto-detect. `n_threads` is the number of
    /// CPU threads for inference.
    ///
    /// `use_gpu` asks for GPU decoding. It only has an effect when the crate
    /// is built with the `vulkan` feature, and whisper.cpp falls back to the
    /// CPU on its own if GPU init fails at runtime.
    pub fn new(model_path: PathBuf, language: Option<String>, n_threads: i32, use_gpu: bool) -> Self {
        Self {
            model_path,
            language,
            n_threads: n_threads.max(1),
            use_gpu: use_gpu && cfg!(feature = "vulkan"),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    /// The decode device this provider will ask for, "GPU (Vulkan)" or "CPU".
    pub fn device_label(&self) -> &'static str {
        if self.use_gpu { "GPU (Vulkan)" } else { "CPU" }
    }
}

impl std::fmt::Debug for WhisperProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WhisperProvider")
            .field("model_path", &self.model_path)
            .field("language", &self.language)
            .field("n_threads", &self.n_threads)
            .field("use_gpu", &self.use_gpu)
            .finish_non_exhaustive()
    }
}

#[async_trait::async_trait]
impl SttProvider for WhisperProvider {
    #[expect(clippy::too_many_lines, reason = "spawns two blocking tasks with setup; splitting would obscure the pipeline flow")]
    async fn start(
        &self,
        audio_rx: Receiver<Vec<i16>>,
        event_tx: mpsc::Sender<TranscriptEvent>,
    ) -> Result<(), SttError> {
        if !self.model_path.exists() {
            return Err(SttError::ModelNotFound(format!(
                "Whisper model not found: {}",
                self.model_path.display()
            )));
        }

        let model_path = self.model_path.clone();
        let language = self.language.clone();
        let n_threads = self.n_threads;
        let use_gpu = self.use_gpu;
        let cancelled = self.cancelled.clone();

        let (inference_tx, mut inference_rx) = mpsc::channel::<Vec<i16>>(4);

        // ── Task 1: VAD and audio buffering ─────────────────────────────
        let vad_cancelled = cancelled.clone();
        let vad_event_tx = event_tx.clone();
        let vad_handle = tokio::task::spawn_blocking(move || {
            use hark_audio::{AudioFrame, Vad, VadConfig, VadTransition};

            // Thresholds sit above the defaults because Whisper hallucinates
            // text when it gets near-silence.
            let vad_config = VadConfig {
                silence_threshold: 0.01,
                frame_threshold: 0.005,
                min_voice_frames: 6,
                ..VadConfig::default()
            };
            let mut vad = Vad::new(vad_config);
            let mut audio_buffer: Vec<i16> = Vec::new();
            let mut frames_seen: u64 = 0;

            loop {
                // Inference has ended, for one because the model failed to
                // load. Nothing would hear this audio.
                if inference_tx.is_closed() {
                    break;
                }
                if vad_cancelled.load(Ordering::SeqCst) {
                    if audio_buffer.len() >= MIN_BUFFER_SAMPLES {
                        let _ = inference_tx.blocking_send(std::mem::take(&mut audio_buffer));
                    }
                    break;
                }

                match audio_rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(samples) => {
                        let frame = AudioFrame { samples, timestamp_ms: 0 };
                        let result = vad.process(&frame);

                        if let Some(transition) = result.transition {
                            match transition {
                                VadTransition::SpeechStarted => {
                                    let _ = vad_event_tx
                                        .blocking_send(TranscriptEvent::SpeechStarted);
                                }
                                VadTransition::SpeechEnded => {
                                    log::info!(
                                        "[WHISPER] flush on SpeechEnded: audio_buffer={} samples ({:.1}s)",
                                        audio_buffer.len(),
                                        audio_buffer.len() as f64 / 16_000.0,
                                    );
                                    if audio_buffer.len() >= MIN_BUFFER_SAMPLES {
                                        let _ = inference_tx
                                            .blocking_send(std::mem::take(&mut audio_buffer));
                                    } else {
                                        audio_buffer.clear();
                                    }
                                }
                            }
                        }

                        for frame in result.frames {
                            audio_buffer.extend_from_slice(&frame.samples);
                            frames_seen += 1;
                        }

                        if frames_seen.is_multiple_of(50) && !audio_buffer.is_empty() {
                            log::debug!(
                                "[WHISPER] audio_buffer={} samples ({:.1}s) frames_seen={frames_seen}",
                                audio_buffer.len(),
                                audio_buffer.len() as f64 / 16_000.0,
                            );
                        }

                        if audio_buffer.len() >= MAX_BUFFER_SAMPLES {
                            log::warn!(
                                "[WHISPER] flush on MAX_BUFFER ({} samples / {:.1}s), VAD never closed",
                                audio_buffer.len(),
                                audio_buffer.len() as f64 / 16_000.0,
                            );
                            let _ = inference_tx.blocking_send(std::mem::take(&mut audio_buffer));
                        }
                    }
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                        if audio_buffer.len() >= MIN_BUFFER_SAMPLES {
                            let _ = inference_tx.blocking_send(std::mem::take(&mut audio_buffer));
                        }
                        break;
                    }
                }
            }
        });

        // ── Task 2: Whisper inference ────────────────────────────────────
        let inf_cancelled = cancelled.clone();
        let inf_event_tx = event_tx.clone();
        let inf_handle = tokio::task::spawn_blocking(move || {
            log::info!("[Whisper] GPU decode requested: {use_gpu}");
            let mut ctx_params = WhisperContextParameters::default();
            ctx_params.use_gpu(use_gpu);
            let load = || {
                let ctx = WhisperContext::new_with_params(&model_path, ctx_params)
                    .map_err(|e| format!("Failed to load Whisper model: {e}"))?;
                let state = ctx
                    .create_state()
                    .map_err(|e| format!("Failed to create Whisper state: {e}"))?;
                Ok((ctx, state))
            };
            let (_ctx, mut state) = load_then_connect(load, &inf_event_tx)?;

            log::info!("[Whisper] Model loaded, ready for inference");
            // Connected only now: a model that fails to load is an error,
            // never a session that looks ready.
            let _ = inf_event_tx.blocking_send(TranscriptEvent::Connected);

            while let Some(audio_i16) = inference_rx.blocking_recv() {
                if inf_cancelled.load(Ordering::SeqCst) {
                    break;
                }

                let audio_f32 = i16_to_f32(&audio_i16);

                let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
                params.set_language(Some(
                    language.as_deref().unwrap_or("en"),
                ));
                params.set_n_threads(n_threads);
                params.set_print_progress(false);
                params.set_print_special(false);
                params.set_print_realtime(false);
                params.set_single_segment(false);
                params.set_token_timestamps(true);
                params.set_no_speech_thold(0.6);
                params.set_suppress_blank(true);
                params.set_suppress_nst(true);

                let start = std::time::Instant::now();
                if let Err(e) = state.full(params, &audio_f32) {
                    log::error!("[Whisper] Inference error: {e}");
                    let _ = inf_event_tx.blocking_send(TranscriptEvent::Error(
                        format!("Whisper inference error: {e}"),
                    ));
                    continue;
                }
                let elapsed = start.elapsed();

                let (text, words, confidence) = extract_segments(&state);

                #[expect(clippy::cast_precision_loss, reason = "audio sample count fits in f64")]
                let audio_duration_s = audio_i16.len() as f64 / 16_000.0;
                log::info!(
                    "[Whisper] Transcribed {audio_duration_s:.1}s audio in {elapsed:.1?}: \"{text}\""
                );

                if !text.is_empty() {
                    let _ = inf_event_tx.blocking_send(TranscriptEvent::Final {
                        transcript: text,
                        words,
                        confidence,
                        speech_final: true,
                    });
                }

                let _ = inf_event_tx.blocking_send(TranscriptEvent::UtteranceEnd);
            }

            log::info!("[Whisper] Inference task exiting");
            Ok(())
        });

        let (_, inference) = tokio::join!(vad_handle, inf_handle);
        if let Ok(Err(e)) = inference {
            return Err(SttError::ModelLoadFailed(e));
        }
        let _ = event_tx.send(TranscriptEvent::Disconnected).await;

        Ok(())
    }

    fn stop(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    fn name(&self) -> &'static str {
        "whisper"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connected_only_after_the_model_loads() {
        let (tx, mut rx) = mpsc::channel(4);
        let loaded = load_then_connect(
            || {
                // Nothing may say connected while the model loads.
                assert!(rx.try_recv().is_err());
                Ok(7)
            },
            &tx,
        );
        assert_eq!(loaded, Ok(7));
        assert!(matches!(rx.try_recv(), Ok(TranscriptEvent::Connected)));
    }

    /// The provider's own start, with a file that is not a model and the mic
    /// still sending. The start must end with the load error, so the app
    /// reports listening stopped, and must never say it is connected.
    #[test]
    fn start_fails_when_the_model_fails_to_load_while_the_mic_is_open() {
        let path =
            std::env::temp_dir().join(format!("hark-not-a-model-{}.bin", std::process::id()));
        std::fs::write(&path, b"not a whisper model").unwrap();
        let provider = WhisperProvider::new(path.clone(), None, 1, false);
        let (audio_tx, audio_rx) = crossbeam_channel::bounded::<Vec<i16>>(1);
        let (tx, mut rx) = mpsc::channel(16);
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = rt.block_on(async {
            tokio::time::timeout(Duration::from_secs(10), provider.start(audio_rx, tx)).await
        });
        let _ = std::fs::remove_file(&path);
        // Let a hung audio worker go so the test can report the failure.
        provider.stop();
        drop(audio_tx);
        rt.shutdown_timeout(Duration::from_secs(1));

        let result = result.expect("start kept running after the model failed to load");
        assert!(
            matches!(&result, Err(SttError::ModelLoadFailed(e)) if e.contains("Failed to load")),
            "{result:?}"
        );
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            events.push(event);
        }
        assert!(!events.iter().any(|e| matches!(e, TranscriptEvent::Connected)), "{events:?}");
    }

    #[test]
    fn a_failed_load_returns_the_error_and_never_connects() {
        let (tx, mut rx) = mpsc::channel(4);
        let loaded = load_then_connect(
            || Err::<(), _>("Failed to load Whisper model: bad".into()),
            &tx,
        );
        assert!(matches!(loaded, Err(e) if e.contains("bad")));
        assert!(rx.try_recv().is_err());
    }

    /// Setup counts Connected as ready to listen, so a model that can't load
    /// must say so with an error and never send Connected first.
    #[tokio::test]
    async fn a_model_that_fails_to_load_never_says_connected() {
        let dir = std::env::temp_dir().join(format!("hark-whisper-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let model = dir.join("broken.bin");
        std::fs::write(&model, b"not a whisper model").unwrap();

        let provider = WhisperProvider::new(model, None, 1, false);
        let (audio_tx, audio_rx) = crossbeam_channel::bounded::<Vec<i16>>(1);
        // No audio: the buffering task ends once the load has failed.
        drop(audio_tx);
        let (event_tx, mut event_rx) = mpsc::channel(16);
        let _ = provider.start(audio_rx, event_tx).await;
        let _ = std::fs::remove_dir_all(&dir);

        let mut events = Vec::new();
        while let Ok(e) = event_rx.try_recv() {
            events.push(e);
        }
        assert!(
            !events
                .iter()
                .any(|e| matches!(e, TranscriptEvent::Connected)),
            "{events:?}"
        );
    }
}
