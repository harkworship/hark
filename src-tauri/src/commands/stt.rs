#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::events::{
    AudioLevelPayload, TranscriptPayload, EVENT_AUDIO_LEVEL, EVENT_AUDIO_SOURCE_LOST,
    EVENT_AUDIO_SOURCE_RECOVERED, EVENT_TRANSCRIPT_FINAL, EVENT_TRANSCRIPT_PARTIAL,
};
use crate::state::{lock_or_recover, AppState};

/// [DIAG] Running totals for AppState mutex contention on the direct-detection
/// hot path. Direct-mode detection runs on every Final transcript fragment
/// inside spawn_blocking, so high contention here means workers are stalling.
static DIRECT_LOCK_OK: AtomicU64 = AtomicU64::new(0);
static DIRECT_LOCK_CONTENDED: AtomicU64 = AtomicU64::new(0);

/// Send a completed sentence to the semantic worker (drop-if-busy).
fn send_sentence(
    tx: &tokio::sync::mpsc::Sender<String>,
    sentence: String,
    sent: &Arc<AtomicU64>,
    dropped: &Arc<AtomicU64>,
) {
    match tx.try_send(sentence) {
        Ok(()) => {
            let n = sent.fetch_add(1, Ordering::Relaxed) + 1;
            if n % 25 == 0 {
                let depth = tx.max_capacity() - tx.capacity();
                let d = dropped.load(Ordering::Relaxed);
                log::info!(
                    "[QUEUE] semantic_tx sent={n} dropped={d} depth={depth}/{}",
                    tx.max_capacity()
                );
            }
        }
        Err(_) => {
            let d = dropped.fetch_add(1, Ordering::Relaxed) + 1;
            let s = sent.load(Ordering::Relaxed);
            log::warn!(
                "[QUEUE] semantic_tx DROPPED (consumer behind) sent={s} dropped={d}"
            );
        }
    }
}

/// Truncate a string to at most `max_bytes`, snapping to a valid UTF-8 char boundary.
fn truncate_safe(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Create the JSONL transcript log for this session (opt-in setting).
/// Lives in $APPLOCALDATA/transcripts/session-<unix-secs>.jsonl.
fn create_transcript_log(
    app: &AppHandle,
) -> Result<std::io::BufWriter<std::fs::File>, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("transcripts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Millisecond granularity: File::create truncates, and two sessions can
    // start within the same second (error → immediate restart).
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = dir.join(format!("session-{ms}.jsonl"));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    log::info!("[STT] transcript log: {}", path.display());
    Ok(std::io::BufWriter::new(file))
}

use hark_audio::{AudioConfig, AudioFrame};
use hark_stt::{DeepgramClient, SttConfig, SttProvider, TranscriptEvent};

/// Start the full audio-capture-to-transcription pipeline.
///
/// 1. Opens the microphone via cpal (on a dedicated thread so the non-Send
///    `AudioCapture` never crosses thread boundaries).
/// 2. Connects to the selected STT provider (Deepgram cloud or Whisper local).
/// 3. Fans audio out to both the level meter (emits `audio_level` events) and STT.
/// 4. Receives transcripts and emits `transcript_partial` / `transcript_final` events.
/// 5. On final transcripts, runs the detection pipeline and emits `verse_detected` events.
#[expect(clippy::too_many_lines, reason = "pipeline setup is inherently complex")]
#[tauri::command]
pub async fn start_transcription(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    api_key: String,
    device_id: Option<String>,
    gain: Option<f32>,
    provider: Option<String>,
    log_transcripts: Option<bool>,
) -> Result<(), String> {
    // ── 1. Guard: already running? ──────────────────────────────────────
    let (stt_active, audio_active, use_gpu_pref) = {
        let app_state = lock_or_recover(&state);
        if app_state.stt_active.load(Ordering::Relaxed) {
            return Err("Transcription is already running".into());
        }
        (
            app_state.stt_active.clone(),
            app_state.audio_active.clone(),
            // Stores the user's GPU preference ("auto" = try GPU). Note that
            // WhisperProvider additionally masks this with cfg!(feature =
            // "vulkan"), so the stored preference alone does not determine the
            // actual inference device.
            app_state.ai_acceleration == "auto",
        )
    };

    let provider_name = provider.as_deref().unwrap_or("deepgram");

    // ── 2. Build the STT provider ───────────────────────────────────────
    let stt_provider: Box<dyn SttProvider> = match provider_name {
        #[cfg(feature = "whisper")]
        "whisper" => {
            // Resolve bundled Whisper model path.
            // Dev: {CARGO_MANIFEST_DIR}/../models/whisper/ggml-large-v3-turbo-q8_0.bin
            // Prod: resource_dir()/models/whisper/ggml-large-v3-turbo-q8_0.bin
            let model_filename = "ggml-large-v3-turbo-q8_0.bin";
            let model_path = {
                let base_dir =
                    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
                let dev_path = base_dir
                    .join("models")
                    .join("whisper")
                    .join(model_filename);
                if dev_path.exists() {
                    dev_path
                } else {
                    app.path()
                        .resource_dir()
                        .map(|p| {
                            p.join("models")
                                .join("whisper")
                                .join(model_filename)
                        })
                        .ok()
                        .filter(|p| p.exists())
                        .ok_or_else(|| {
                            "Whisper model not found. Run: bun run download:whisper"
                                .to_string()
                        })?
                }
            };

            let parallelism = std::thread::available_parallelism()
                .map_or(4, usize::from);
            let n_threads = i32::try_from(parallelism / 2).unwrap_or(2).max(1);

            log::info!(
                "Starting Whisper transcription: model={}, threads={n_threads}, device_id={device_id:?}",
                model_path.display()
            );

            let provider = hark_stt::WhisperProvider::new(
                model_path,
                None,
                n_threads,
                use_gpu_pref,
            );
            {
                let mut app_state = lock_or_recover(&state);
                // NOTE: device_label() reflects the REQUESTED device, not the
                // actual runtime device. whisper.cpp silently falls back to CPU
                // if Vulkan initialisation fails at model load; that fallback is
                // not surfaced here and the stored label is not updated on that
                // failure — this is a known, accepted limitation.
                app_state.whisper_device = provider.device_label().to_string();
            }
            log::info!("Whisper device: {}", provider.device_label());
            Box::new(provider)
        }
        #[cfg(not(feature = "whisper"))]
        "whisper" => {
            let _ = use_gpu_pref;
            return Err(
                "Whisper support not compiled. Rebuild with --features whisper".into(),
            );
        }
        _ => {
            // Deepgram (default)
            let resolved_api_key = if api_key.is_empty() {
                std::env::var("DEEPGRAM_API_KEY").unwrap_or_default()
            } else {
                api_key
            };

            if resolved_api_key.is_empty() {
                return Err(
                    "No Deepgram API key provided. Set it in Settings or via DEEPGRAM_API_KEY env var."
                        .into(),
                );
            }

            log::info!(
                "Starting Deepgram transcription: api_key={}..., device_id={device_id:?}, gain={gain:?}",
                truncate_safe(&resolved_api_key, 8)
            );

            {
                let mut app_state = lock_or_recover(&state);
                app_state.whisper_device = "n/a (cloud)".to_string();
            }

            let stt_config = SttConfig {
                api_key: resolved_api_key,
                model: "nova-3".to_string(),
                sample_rate: 16_000,
                encoding: "linear16".to_string(),
                language: None,
            };

            Box::new(DeepgramClient::new(stt_config))
        }
    };

    stt_active.store(true, Ordering::SeqCst);
    audio_active.store(true, Ordering::SeqCst);

    // ── 3. Prepare channels ─────────────────────────────────────────────
    let (audio_send_tx, audio_send_rx) = crossbeam_channel::bounded::<Vec<i16>>(64);

    // ── 4. Spawn the audio-capture + fan-out thread ─────────────────────
    // cpal's `Stream` (inside `AudioCapture`) is !Send, so we must create
    // and drop it on the same thread. This thread:
    //   a) starts the cpal capture
    //   b) reads AudioFrames
    //   c) computes levels → emits audio_level events
    //   d) forwards samples to STT provider via crossbeam
    let gain_val = gain.unwrap_or(1.0).clamp(0.0, 2.0);
    let fan_active = stt_active.clone();
    let fan_app = app.clone();

    std::thread::Builder::new()
        .name("audio-fanout".into())
        .spawn(move || {
            // Watchdog flag — set by cpal's stream-error callback when the OS
            // device vanishes. The outer loop polls this (and frame silence)
            // to detect loss and rebuild the capture once the device returns.
            let device_lost = Arc::new(AtomicBool::new(false));
            let mut frame_count: u64 = 0;
            let mut announced_lost = false;

            // Outer loop: rebuild `AudioCapture` whenever the device is lost
            // and reappears. Exits only when `fan_active` is cleared by
            // `stop_transcription`.
            'outer: loop {
                if !fan_active.load(Ordering::SeqCst) {
                    break 'outer;
                }

                let config = AudioConfig {
                    device_id: device_id.clone(),
                    sample_rate: 16_000,
                    gain: gain_val,
                };

                let (audio_tx, audio_rx) = crossbeam_channel::bounded::<AudioFrame>(64);
                device_lost.store(false, Ordering::SeqCst);

                let capture = match hark_audio::capture::start(
                    config,
                    audio_tx,
                    device_lost.clone(),
                ) {
                    Ok(c) => {
                        if announced_lost {
                            log::info!("[AUDIO] Source recovered — capture rebuilt");
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_RECOVERED, ());
                            announced_lost = false;
                        }
                        c
                    }
                    Err(e) => {
                        if !announced_lost {
                            log::warn!(
                                "[AUDIO] Source unavailable: {e} — waiting for reconnect"
                            );
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_LOST, ());
                            announced_lost = true;
                            // Drop level meter to zero so UI reflects the gap.
                            let _ = fan_app.emit(
                                EVENT_AUDIO_LEVEL,
                                AudioLevelPayload { rms: 0.0, peak: 0.0 },
                            );
                        }
                        std::thread::sleep(Duration::from_millis(750));
                        continue 'outer;
                    }
                };

                log::info!("Audio capture started on fanout thread");

                let mut last_frame_at = Instant::now();

                // Inner loop: pump frames until loss is detected or stop is requested.
                loop {
                    if !fan_active.load(Ordering::SeqCst) {
                        capture.stop();
                        break 'outer;
                    }

                    // Loss signal #1: cpal's err_fn fired.
                    // Loss signal #2: no frames for >2s (some platforms silently
                    // stop delivering rather than calling err_fn).
                    if device_lost.load(Ordering::SeqCst)
                        || last_frame_at.elapsed() > Duration::from_secs(2)
                    {
                        log::warn!(
                            "[AUDIO] Source lost (err_flag={}, silent_for={:?}) — dropping capture",
                            device_lost.load(Ordering::SeqCst),
                            last_frame_at.elapsed()
                        );
                        if !announced_lost {
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_LOST, ());
                            let _ = fan_app.emit(
                                EVENT_AUDIO_LEVEL,
                                AudioLevelPayload { rms: 0.0, peak: 0.0 },
                            );
                            announced_lost = true;
                        }
                        break; // drop `capture`, outer loop rebuilds
                    }

                    match audio_rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(frame) => {
                            last_frame_at = Instant::now();
                            frame_count += 1;

                            // (a) Compute audio levels at ~15 Hz
                            //     At 16 kHz with ~1024-sample frames, every 4th frame is ~15 Hz.
                            if frame_count % 4 == 0 {
                                let level = hark_audio::meter::compute_level(&frame.samples);
                                let _ = fan_app.emit(
                                    EVENT_AUDIO_LEVEL,
                                    AudioLevelPayload {
                                        rms: level.rms,
                                        peak: level.peak,
                                    },
                                );
                            }

                            // (b) Forward all audio to STT provider
                            let _ = audio_send_tx.try_send(frame.samples);
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                            // Capture's sender was dropped — fall through to rebuild.
                            break;
                        }
                    }
                }

                // Dropping `capture` stops the cpal stream.
                capture.stop();
            }

            log::info!("Audio capture stopped on fanout thread");
        })
        .map_err(|e| {
            stt_active.store(false, Ordering::SeqCst);
            audio_active.store(false, Ordering::SeqCst);
            format!("Failed to spawn audio fanout thread: {e}")
        })?;

    // ── 5. Spawn the STT provider on the tokio runtime ──────────────────
    let (event_tx, mut event_rx) = tokio::sync::mpsc::channel::<TranscriptEvent>(64);

    let conn_active = stt_active.clone();
    let provider_log_name = stt_provider.name().to_string();

    // Task A: run the STT provider (Deepgram WS+REST or Whisper local).
    tauri::async_runtime::spawn(async move {
        let result = stt_provider.start(audio_send_rx, event_tx).await;
        if let Err(e) = result {
            log::error!("[STT-{provider_log_name}] Provider failed: {e}");
        }
        conn_active.store(false, Ordering::SeqCst);
        log::info!("[STT-{provider_log_name}] Provider task exited");
    });

    // Task B: consume TranscriptEvents, emit to frontend, run detection
    let evt_active = stt_active.clone();
    let event_app = app.clone();

    // Background semantic detection channel — non-blocking, drops if busy
    let (semantic_tx, mut semantic_rx) = tokio::sync::mpsc::channel::<String>(4);

    // Background detection channel — direct + reading mode, non-blocking
    let (detect_tx, mut detect_rx) = tokio::sync::mpsc::channel::<String>(16);

    // [DIAG] Counters so we can see whether transcripts are being dropped
    // because the detection workers can't keep up. Logged every 25 sends
    // alongside current queue depth.
    let detect_sent = Arc::new(AtomicU64::new(0));
    let detect_dropped = Arc::new(AtomicU64::new(0));
    let semantic_sent = Arc::new(AtomicU64::new(0));
    let semantic_dropped = Arc::new(AtomicU64::new(0));

    // Spawn semantic detection worker (runs ONNX inference without blocking transcript).
    // Uses spawn_blocking so ONNX doesn't starve the tokio async runtime
    // (WebSocket readers, event emitters, etc.).
    let sem_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(text) = semantic_rx.recv().await {
            let app_clone = sem_app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                run_semantic_detection(&app_clone, &text);
            })
            .await;
        }
    });

    // Spawn detection worker (runs direct detection + reading mode without blocking
    // transcript delivery). Uses spawn_blocking so mutex locks and DB I/O don't
    // starve the tokio runtime.
    let det_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(transcript) = detect_rx.recv().await {
            let app_clone = det_app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let direct_found = run_direct_detection(&app_clone, &transcript);
                run_song_detection(&app_clone, &transcript);
                check_reading_mode(&app_clone, &transcript, direct_found);
            })
            .await;
        }
    });

    let detect_sent_evt = detect_sent.clone();
    let detect_dropped_evt = detect_dropped.clone();
    let semantic_sent_evt = semantic_sent.clone();
    let semantic_dropped_evt = semantic_dropped.clone();

    // Opt-in transcript capture for detection tuning (corpus growth loop).
    let mut transcript_log = if log_transcripts.unwrap_or(false) {
        match create_transcript_log(&app) {
            Ok(writer) => Some(writer),
            Err(e) => {
                log::warn!("[STT] transcript log disabled: {e}");
                None
            }
        }
    } else {
        None
    };

    tauri::async_runtime::spawn(async move {
        // Sentence-cadence buffer for the semantic path. Owned exclusively
        // by this task — no new locks (spec §2.1). Direct detection keeps
        // running on raw fragments; only the semantic path waits for
        // complete sentences.
        let mut sentence_buffer = hark_detection::SentenceBuffer::new();
        let mut flush_interval =
            tokio::time::interval(std::time::Duration::from_secs(1));
        flush_interval.set_missed_tick_behavior(
            tokio::time::MissedTickBehavior::Delay,
        );

        loop {
            tokio::select! {
                maybe_event = event_rx.recv() => {
                    let Some(event) = maybe_event else { break };
                    if !evt_active.load(Ordering::SeqCst) {
                        break;
                    }
                    match event {
                        TranscriptEvent::Partial { transcript, .. } => {
                            if !transcript.is_empty() {
                                let t0 = std::time::Instant::now();
                                let _ = event_app.emit(
                                    EVENT_TRANSCRIPT_PARTIAL,
                                    TranscriptPayload {
                                        text: transcript.clone(),
                                        is_final: false,
                                        confidence: 0.0,
                                    },
                                );

                                // Check for translation commands on partials too (cheap string matching)
                                // This makes translation switching feel instant without waiting for speech_final
                                check_translation_command(&event_app, &transcript);
                                log::debug!("[EVT] Partial processed in {:?}", t0.elapsed());
                            }
                        }
                        TranscriptEvent::Final {
                            transcript,
                            confidence,
                            speech_final,
                            ..
                        } => {
                            if !transcript.is_empty() {
                                let t0 = std::time::Instant::now();
                                // Synchronous std-fs write is intentional: final
                                // fragments arrive at ~1 Hz and the flush is tiny —
                                // do not move this into a hot path.
                                if let Some(writer) = transcript_log.as_mut() {
                                    use std::io::Write;
                                    #[expect(clippy::cast_possible_truncation, reason = "millis fit u64 for centuries")]
                                    let t = std::time::SystemTime::now()
                                        .duration_since(std::time::UNIX_EPOCH)
                                        .unwrap_or_default()
                                        .as_millis() as u64;
                                    let line = serde_json::json!({
                                        "t": t,
                                        "text": transcript,
                                        "speech_final": speech_final,
                                    });
                                    let _ = writeln!(writer, "{line}");
                                    let _ = writer.flush();
                                }
                                // Emit as permanent transcript segment IMMEDIATELY
                                // (never blocked by detection work)
                                let _ = event_app.emit(
                                    EVENT_TRANSCRIPT_FINAL,
                                    TranscriptPayload {
                                        text: transcript.clone(),
                                        is_final: true,
                                        confidence,
                                    },
                                );

                                // Check for translation commands (cheap, <1ms, stays inline)
                                check_translation_command(&event_app, &transcript);

                                // Fire-and-forget: detection runs in background thread pool.
                                // Event consumer proceeds immediately to next transcript.
                                match detect_tx.try_send(transcript.clone()) {
                                    Ok(()) => {
                                        let n = detect_sent_evt.fetch_add(1, Ordering::Relaxed) + 1;
                                        if n % 25 == 0 {
                                            let depth = detect_tx.max_capacity() - detect_tx.capacity();
                                            let dropped = detect_dropped_evt.load(Ordering::Relaxed);
                                            log::info!(
                                                "[QUEUE] detect_tx sent={n} dropped={dropped} depth={depth}/{}",
                                                detect_tx.max_capacity()
                                            );
                                        }
                                    }
                                    Err(_) => {
                                        let d = detect_dropped_evt.fetch_add(1, Ordering::Relaxed) + 1;
                                        let sent = detect_sent_evt.load(Ordering::Relaxed);
                                        log::warn!(
                                            "[QUEUE] detect_tx DROPPED (consumer behind) sent={sent} dropped={d}"
                                        );
                                    }
                                }

                                // Sentence-cadence semantic path: accumulate
                                // fragments into complete sentences; flush on
                                // sentence punctuation, on the provider's
                                // speech_final signal, or via the 1s interval
                                // fallback. Whisper sets speech_final on every
                                // Final, so each utterance flushes immediately.
                                if let Some(sentence) = sentence_buffer.append(&transcript) {
                                    send_sentence(
                                        &semantic_tx,
                                        sentence,
                                        &semantic_sent_evt,
                                        &semantic_dropped_evt,
                                    );
                                }
                                if speech_final {
                                    if let Some(sentence) = sentence_buffer.force_flush() {
                                        send_sentence(
                                            &semantic_tx,
                                            sentence,
                                            &semantic_sent_evt,
                                            &semantic_dropped_evt,
                                        );
                                    }
                                }

                                log::debug!("[EVT] Final processed in {:?} ({:?})", t0.elapsed(), truncate_safe(&transcript, 40));
                            }
                        }
                        // Intentional no-op: speech_final already flushes the
                        // sentence buffer at end-of-speech; flushing here too
                        // would double-send the same sentence.
                        TranscriptEvent::UtteranceEnd => {}
                        TranscriptEvent::SpeechStarted => {
                            let _ = event_app.emit("stt_speech_started", ());
                        }
                        TranscriptEvent::Error(msg) => {
                            log::error!("[STT] Error: {msg}");
                            let _ = event_app.emit("stt_error", msg);
                        }
                        TranscriptEvent::Connected => {
                            log::info!("[STT] Connected");
                            let _ = event_app.emit("stt_connected", ());
                        }
                        TranscriptEvent::Disconnected => {
                            log::warn!("[STT] Disconnected");
                            let _ = event_app.emit("stt_disconnected", ());
                        }
                    }
                }
                _ = flush_interval.tick() => {
                    if !evt_active.load(Ordering::SeqCst) {
                        break;
                    }
                    // 3s-silence fallback flush (buffer-internal timeout).
                    if let Some(sentence) = sentence_buffer.check_timeout() {
                        send_sentence(
                            &semantic_tx,
                            sentence,
                            &semantic_sent_evt,
                            &semantic_dropped_evt,
                        );
                    }
                }
            }
        }

        log::info!("Transcript event consumer task exited");
    });

    Ok(())
}

/// Run direct (regex/pattern) detection only. Instant, no ONNX.
/// Uses SEPARATE Mutex<DirectDetector> and Mutex<DetectionMerger> so it
/// never blocks on the semantic worker, and cooldown state persists across calls.
/// Returns true if high-confidence results were found (>= 0.90).
#[expect(clippy::similar_names, reason = "merger and merged are naturally named")]
fn run_direct_detection(app: &AppHandle, transcript: &str) -> bool {
    use hark_detection::{DirectDetector, DetectionMerger};

    let t0 = std::time::Instant::now();
    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    // lock_or_recover: a panicked worker must never permanently disable detection.
    let mut detector = lock_or_recover(&detector_state);
    let direct_results = detector.detect(transcript);
    drop(detector); // Release immediately

    if direct_results.is_empty() {
        return false;
    }

    // Check if any result has high confidence before merging
    let has_high_confidence = direct_results.iter().any(|d| d.confidence >= 0.90);

    // Merge using the managed merger (persists cooldown state across calls,
    // preventing duplicate emissions when running on both partials and finals)
    let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
    let mut merger = lock_or_recover(&merger_state);
    let merged = merger.merge(direct_results, vec![]);
    drop(merger);
    if merged.is_empty() {
        return false;
    }

    // Resolve verse info from DB (needs AppState, but only briefly for DB lookup)
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let app_state = match app_managed.try_lock() {
        Ok(guard) => Some(guard),
        // Poisoned just means some worker panicked while holding it — recover.
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    };
    let Some(app_state) = app_state else {
        let bad = DIRECT_LOCK_CONTENDED.fetch_add(1, Ordering::Relaxed) + 1;
        let good = DIRECT_LOCK_OK.load(Ordering::Relaxed);
        log::warn!(
            "[DET-DIRECT] AppState try_lock FAILED (contention) ok={good} contended={bad} — emitting without verse text"
        );
        // AppState locked — emit results without verse text
        let results: Vec<super::detection::DetectionResult> = merged
            .iter()
            .map(|m| {
                let vr = &m.detection.verse_ref;
                super::detection::DetectionResult {
                    verse_ref: format!("{} {}:{}", vr.book_name, vr.chapter, vr.verse_start),
                    verse_text: String::new(),
                    book_name: vr.book_name.clone(),
                    book_number: vr.book_number,
                    chapter: vr.chapter,
                    verse: vr.verse_start,
                    confidence: m.detection.confidence,
                    source: "direct".to_string(),
                    auto_queued: m.auto_queued,
                    transcript_snippet: m.detection.transcript_snippet.clone(),
                    is_chapter_only: m.detection.is_chapter_only,
                }
            })
            .collect();
        for r in &results {
            log::info!("[DET-DIRECT] Found: {} ({:.0}%) (no DB)", r.verse_ref, r.confidence * 100.0);
        }
        let _ = app.emit("verse_detections", &results);
        return has_high_confidence;
    };
    let ok = DIRECT_LOCK_OK.fetch_add(1, Ordering::Relaxed) + 1;
    if ok % 50 == 0 {
        let bad = DIRECT_LOCK_CONTENDED.load(Ordering::Relaxed);
        log::info!("[DET-DIRECT] AppState lock stats ok={ok} contended={bad}");
    }
    let results: Vec<super::detection::DetectionResult> = merged
        .iter()
        .map(|m| super::detection::to_result(&app_state, m))
        .collect();

    for r in &results {
        log::info!("[DET-DIRECT] Found: {} ({:.0}%)", r.verse_ref, r.confidence * 100.0);
    }
    drop(app_state);
    let _ = app.emit("verse_detections", &results);
    log::info!("[DET-DIRECT] Detection took {:?} for {:?}", t0.elapsed(), truncate_safe(transcript, 50));
    has_high_confidence
}

/// Spot and resolve spoken hymn/song references ("hymn 250",
/// "let's sing Amazing Grace") and emit `song_detections`.
///
/// Mirrors [`run_direct_detection`]'s lock discipline: spotting is pure and
/// fast (own mutex, never blocks on `AppState`); the `AppState` lock is held
/// only for the DB resolution. Unlike the verse path, which can still emit
/// a result without verse text under contention, the song path can do nothing
/// without the DB — so we use a blocking lock rather than try-and-skip; a
/// spoken hymn reference would otherwise be permanently lost if the semantic
/// worker happens to hold `AppState` at the same moment (observed live).
/// Worst case we wait a few ms. Lock order AppState → SongCooldown is unique
/// to this function, so blocking cannot deadlock. The cooldown guard is taken
/// only WHILE `AppState` is held; all guards drop before the emit.
fn run_song_detection(app: &AppHandle, transcript: &str) {
    use hark_detection::SongSpotter;

    let t0 = std::time::Instant::now();

    // 1. Pure spotting (cheap; own mutex, never blocks on AppState).
    let spotter_state: State<'_, Mutex<SongSpotter>> = app.state();
    let mut spotter = lock_or_recover(&spotter_state);
    let queries = spotter.spot(transcript);
    drop(spotter);
    if queries.is_empty() {
        return;
    }

    // 2. Resolve against the hymnal DB. AppState is held only briefly, and
    //    only here. Blocking lock (we're inside spawn_blocking): unlike the
    //    verse path, which can still emit a result without verse text under
    //    contention, the song path can do nothing without the DB — a
    //    try-and-skip here permanently drops a spoken hymn reference (observed
    //    live when the semantic worker held AppState for its FTS query). Worst
    //    case we wait a few ms. Lock order AppState → SongCooldown is unique
    //    to this function, so blocking cannot deadlock. Both guards drop at the
    //    end of this block.
    let results = {
        let app_managed: State<'_, Mutex<AppState>> = app.state();
        let app_state = lock_or_recover(&app_managed);
        let Some(ref db) = app_state.bible_db else {
            return;
        };
        let cooldown_state: State<'_, Mutex<super::song_detection::SongCooldown>> = app.state();
        let mut cooldown = lock_or_recover(&cooldown_state);
        super::song_detection::resolve_queries(db, &app_state.number_hymnal, &queries, &mut cooldown)
    }; // app_state + cooldown guards dropped here

    if results.is_empty() {
        return;
    }
    for r in &results {
        match r.number {
            Some(n) => log::info!(
                "[DET-SONG] Found: {} #{n} {} ({:.0}% {}) auto_q={}",
                r.collection, r.title, r.confidence * 100.0, r.source, r.auto_queued
            ),
            None => log::info!(
                "[DET-SONG] Found: {} {} ({:.0}% {}) auto_q={}",
                r.collection, r.title, r.confidence * 100.0, r.source, r.auto_queued
            ),
        }
    }
    let _ = app.emit(crate::events::EVENT_SONG_DETECTIONS, &results);
    log::info!("[DET-SONG] took {:?} for {:?}", t0.elapsed(), truncate_safe(transcript, 50));
}

/// Hybrid semantic detection on COMPLETE SENTENCES (sentence cadence).
///
/// 1. FTS5 phrase+AND tiers only — the OR tier matches nearly any sentence
///    and is excluded from the live path (manual search keeps it).
/// 2. Vector search when the ONNX model is loaded; model absent → one log
///    line, FTS5-only continues.
/// 3. `hybrid::combine_semantic` (pure): dedup, agreement boost, honest
///    tier/BM25-derived confidences.
/// 4. Verses the direct path recently emitted are dropped (direct wins),
///    then everything flows through the SAME managed `DetectionMerger` as
///    the direct path — shared cooldown, one auto-queue policy.
///
/// Lock discipline: locks are taken strictly one at a time and dropped
/// before the next (`AppState` → pipeline → `AppState` → `DirectDetector` →
/// `DetectionMerger` → `AppState`); never nested.
fn run_semantic_detection(app: &AppHandle, transcript: &str) {
    use hark_detection::{hybrid, DetectionMerger, DetectionPipeline, DirectDetector};

    let t0 = std::time::Instant::now();
    log::info!("[DET-SEMANTIC] Running on: {:?}", truncate_safe(transcript, 80));

    // A quote needs at least two significant words: a lone numeral or filler
    // fragment ("43.", "In 21", "Him 54" — all observed live) matches FTS5
    // tiers spuriously and floods junk suggestion cards.
    if hark_bible::significant_word_count(transcript) < 2 {
        log::debug!("[DET-SEMANTIC] Skipping — fewer than 2 significant words");
        return;
    }

    // 1. FTS5 live tiers (~5-20ms). AppState held only for the query.
    let fts = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let app_state = lock_or_recover(&managed);
        app_state
            .bible_db
            .as_ref()
            .and_then(|db| db.search_verses_bm25_live(transcript, 10).ok())
            .unwrap_or_default()
    };

    // 2. Vector search (50-400ms when the ONNX model is loaded).
    let vector_raw = {
        let pipeline_state: State<'_, Mutex<DetectionPipeline>> = app.state();
        let mut pipeline = lock_or_recover(&pipeline_state);
        if pipeline.has_semantic() {
            pipeline.detect_semantic_raw(transcript)
        } else {
            log::info!("[DET-SEMANTIC] No vector model loaded — FTS5-only");
            vec![]
        }
    };

    if fts.is_empty() && vector_raw.is_empty() {
        log::info!("[DET-SEMANTIC] No candidates");
        return;
    }

    // 3. Resolve vector verse_ids → refs so the pure combiner can dedup by
    //    verse. Unresolvable ids are dropped (cannot be displayed anyway).
    let vector: Vec<hark_detection::Detection> = if vector_raw.is_empty() {
        vec![]
    } else {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let app_state = lock_or_recover(&managed);
        vector_raw
            .into_iter()
            .filter_map(|mut d| {
                let id = d.verse_id?;
                let v = app_state
                    .bible_db
                    .as_ref()?
                    .get_verse_by_id(id)
                    .ok()
                    .flatten()?;
                d.verse_ref = hark_detection::VerseRef {
                    book_number: v.book_number,
                    book_name: v.book_name,
                    chapter: v.chapter,
                    verse_start: v.verse,
                    verse_end: None,
                };
                Some(d)
            })
            .collect()
    };

    #[expect(clippy::cast_possible_truncation, reason = "millis fit u64 for centuries")]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut combined = hybrid::combine_semantic(transcript, &fts, vector, now_ms);
    if combined.is_empty() {
        return;
    }

    // 4a. Direct wins: drop verses the direct detector recently emitted.
    {
        let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
        let detector = lock_or_recover(&detector_state);
        combined.retain(|d| {
            !detector.recent_detections().iter().any(|r| {
                r.book_number == d.verse_ref.book_number
                    && r.chapter == d.verse_ref.chapter
                    && r.verse_start == d.verse_ref.verse_start
            })
        });
    }
    if combined.is_empty() {
        log::info!("[DET-SEMANTIC] All candidates already covered by direct");
        return;
    }

    // 4b. Shared managed merger: same cooldown and auto-queue policy as the
    //     direct path (closes the dual-brain emission gap).
    let merged = {
        let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
        let mut merger = lock_or_recover(&merger_state);
        merger.merge(vec![], combined)
    };
    if merged.is_empty() {
        return;
    }

    // 5. Resolve verse text and emit. Guards drop before the emit.
    let results: Vec<super::detection::DetectionResult> = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let app_state = lock_or_recover(&managed);
        merged
            .iter()
            .map(|m| super::detection::to_result(&app_state, m))
            .collect()
    };
    for r in &results {
        log::info!(
            "[DET-SEMANTIC] Found: {} ({:.0}% {}) auto_q={}",
            r.verse_ref, r.confidence * 100.0, r.source, r.auto_queued
        );
    }
    let _ = app.emit("verse_detections", &results);
    log::info!("[DET-SEMANTIC] Total: {:?}", t0.elapsed());
}

/// Check reading mode: if active, test transcript against expected verse.
/// If direct detection just found a new verse, start/restart reading mode.
/// Returns `true` when reading mode handled the transcript (suppresses semantic).
#[expect(clippy::too_many_lines, reason = "sequential state-machine logic is clearer in one flow")]
fn check_reading_mode(app: &AppHandle, transcript: &str, direct_found: bool) -> bool {
    use hark_detection::ReadingMode;

    // If direct detection found a verse, consider starting/restarting reading mode.
    // BUT: if reading mode is already active on a book/chapter, do NOT restart
    // on a different book — false positives from bare numbers (e.g., "verse 5"
    // getting matched as "Job 3:5") would hijack the reading session.
    if direct_found {
        let verse_info = {
            let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
            let detector = lock_or_recover(&detector_state);
            detector.recent_detections().front().cloned()
        };

        if let Some(recent) = verse_info {
            // Get the confidence of the detection to distinguish explicit refs from false positives
            let detection_confidence = {
                let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
                let detector = lock_or_recover(&detector_state);
                // Direct detections are always high confidence
                detector.recent_detections().front().map_or(0.0, |_| 0.95)
            };

            let should_start = {
                let rm_managed: &Mutex<ReadingMode> = app.state::<Mutex<ReadingMode>>().inner();
                let rm = lock_or_recover(rm_managed);
                if !rm.is_active() && !rm.has_verses() {
                    true // Not active, no verses loaded — start fresh
                } else if !rm.is_active() && rm.has_verses() {
                    // Paused — restart on any new explicit reference
                    true
                } else if rm.current_book() == recent.book_number
                    && rm.current_chapter() == recent.chapter {
                    false // Same book+chapter — already tracking this
                } else if rm.current_book() != recent.book_number
                    && detection_confidence >= 0.90 {
                    // Different book with high confidence — explicit new reference
                    // (e.g., "John 1:1" after reading Exodus). Restart.
                    true
                } else if rm.current_book() == recent.book_number {
                    // Same book, different chapter — natural progression
                    true
                } else {
                    // Different book, low confidence — likely false positive
                    false
                }
            };

            if should_start {
                let chapter_data = {
                    let t_db = std::time::Instant::now();
                    let app_managed: State<'_, Mutex<crate::state::AppState>> = app.state();
                    // Blocking lock is OK — we're inside spawn_blocking, not on the async runtime.
                    let app_state = lock_or_recover(&app_managed);
                    let result = match &app_state.bible_db {
                        Some(db) => db.get_chapter(app_state.active_translation_id, recent.book_number, recent.chapter).ok(),
                        None => None,
                    };
                    log::info!("[READING] get_chapter took {:?}", t_db.elapsed());
                    result
                };

                if let Some(chapter_verses) = chapter_data {
                    let verses: Vec<(i32, String)> = chapter_verses
                        .into_iter()
                        .map(|v| (v.verse, v.text))
                        .collect();

                    let rm_managed: &Mutex<ReadingMode> = app.state::<Mutex<ReadingMode>>().inner();
                    let mut rm = lock_or_recover(rm_managed);
                    rm.start(
                        recent.book_number,
                        &recent.book_name,
                        recent.chapter,
                        recent.verse_start,
                        verses,
                    );

                    // Check if transcript contains "chapter" keyword - if so, expect chapter number next
                    // This handles "Genesis chapter" → pause → "5" → go to chapter 5
                    let lower = transcript.to_lowercase();
                    if lower.contains("chapter") && !lower.contains("next") && !lower.contains("previous") {
                        rm.set_expecting_chapter();
                    }
                }
            }
        }
    }

    let rm_managed: &Mutex<ReadingMode> = app.state::<Mutex<ReadingMode>>().inner();

    // Check for chapter navigation commands (e.g., "let's go to chapter seven").
    {
        let chapter_change = {
            let mut rm = lock_or_recover(rm_managed);
            if !rm.is_active() && !rm.has_verses() {
                None
            } else {
                log::info!("[READING] Checking chapter command for: {:?}", transcript);
                rm.check_chapter_command(transcript)
            }
        };

        if let Some(change) = chapter_change {
            let chapter_data = {
                let t_db = std::time::Instant::now();
                let app_managed: State<'_, Mutex<crate::state::AppState>> = app.state();
                // Blocking lock is OK — we're inside spawn_blocking, not on the async runtime.
                let app_state = lock_or_recover(&app_managed);
                let result = match &app_state.bible_db {
                    Some(db) => db.get_chapter(
                        app_state.active_translation_id,
                        change.book_number,
                        change.new_chapter,
                    ).ok(),
                    None => None,
                };
                log::info!("[READING] get_chapter (nav) took {:?}", t_db.elapsed());
                result
            };

            if let Some(chapter_verses) = chapter_data {
                if !chapter_verses.is_empty() {
                    let start_verse = change.start_verse.unwrap_or(1);

                    // Find the text for the starting verse
                    let start_verse_text = chapter_verses
                        .iter()
                        .find(|v| v.verse == start_verse)
                        .map(|v| v.text.clone())
                        .unwrap_or_else(|| chapter_verses[0].text.clone());

                    let verses: Vec<(i32, String)> = chapter_verses
                        .into_iter()
                        .map(|v| (v.verse, v.text))
                        .collect();

                    lock_or_recover(rm_managed).start(
                        change.book_number,
                        &change.book_name,
                        change.new_chapter,
                        start_verse,
                        verses,
                    );

                    // Emit the starting verse of the new chapter
                    let reference = format!("{} {}:{}", change.book_name, change.new_chapter, start_verse);
                    let advance = hark_detection::ReadingAdvance {
                        book_number: change.book_number,
                        book_name: change.book_name.clone(),
                        chapter: change.new_chapter,
                        verse: start_verse,
                        verse_text: start_verse_text.clone(),
                        reference: reference.clone(),
                        confidence: 1.0,
                    };
                    let _ = app.emit("reading_mode_verse", &advance);

                    return true;
                }
            }
        }
    }

    // Check reading mode for verse advancement.
    // Allow check even when paused (has_verses but !active) so "verse N"
    // commands can re-activate reading mode after timeout.
    let advance = {
        let mut rm = lock_or_recover(rm_managed);
        if !rm.is_active() && !rm.has_verses() {
            return false;
        }
        rm.check_transcript(transcript)
    };

    if let Some(advance) = advance {
        let _ = app.emit("reading_mode_verse", &advance);
        return true;
    }

    false
}

/// Check for voice translation commands like "read in NIV", "switch to ESV".
fn check_translation_command(app: &AppHandle, transcript: &str) {
    #[derive(serde::Serialize, Clone)]
    struct TranslationSwitch {
        abbreviation: String,
        translation_id: i64,
    }

    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    let detector = lock_or_recover(&detector_state);

    if let Some(abbrev) = detector.detect_translation_command(transcript) {
        drop(detector);

        // Find the translation ID for this abbreviation
        let managed: State<'_, Mutex<AppState>> = app.state();
        let mut app_state = match managed.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        };

        if let Some(ref db) = app_state.bible_db {
            if let Ok(translations) = db.list_translations() {
                if let Some(t) = translations.iter().find(|t| t.abbreviation == abbrev) {
                    app_state.active_translation_id = t.id;
                    log::info!("[STT] Voice command: switched to {abbrev} (id={})", t.id);
                    drop(app_state);

                    let _ = app.emit("translation_command", TranslationSwitch {
                        abbreviation: abbrev,
                        translation_id: t.id,
                    });
                }
            }
        }
    }
}

/// Stop the transcription pipeline (audio capture + STT provider).
#[tauri::command]
pub fn stop_transcription(
    state: State<'_, Mutex<AppState>>,
) -> Result<(), String> {
    let app_state = lock_or_recover(&state);

    if !app_state.stt_active.load(Ordering::Relaxed) {
        return Err("Transcription is not running".into());
    }

    // Setting these flags causes the background threads/tasks to exit.
    app_state.stt_active.store(false, Ordering::SeqCst);
    app_state.audio_active.store(false, Ordering::SeqCst);

    log::info!("Transcription stop requested");
    Ok(())
}

