//! What the provider heard, shared out to the screen, the log and the searches.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use hark_stt::TranscriptEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::direct::run_direct_detection;
use super::holds::{anything_held, ask_release, queue_fragment, release_held, Detect};
use super::hymns::run_song_detection;
use super::meaning::{run_early_quotes, run_semantic_detection, truncate_safe, SentQuotes};
use super::reading::check_reading_mode;
use super::session::{emit_tagged, provider_status, Live};
use super::translation::{check_translation_command, Asked};
use crate::events::{TranscriptPayload, EVENT_TRANSCRIPT_FINAL, EVENT_TRANSCRIPT_PARTIAL};

/// The words the early quote search reads: the sentence heard so far, then
/// the words the provider may still change.
fn early_words(pending: &str, partial: &str) -> String {
    match (pending.is_empty(), partial.is_empty()) {
        (_, true) => pending.to_string(),
        (true, false) => partial.to_string(),
        (false, false) => format!("{pending} {partial}"),
    }
}

/// The words to search early once their turn comes, or `None` when they are
/// the words searched last or too few yet. Words that come in while it waits
/// are searched in place of the ones it waited with.
async fn early_text(
    rx: &mut tokio::sync::watch::Receiver<String>,
    pace: &hark_detection::early::EarlyPace,
) -> Option<String> {
    use hark_detection::early::Pace;
    loop {
        let text = rx.borrow_and_update().clone();
        match pace.check(&text, tokio::time::Instant::now().into_std()) {
            Pace::Run => return Some(text),
            Pace::Same | Pace::Short => return None,
            Pace::Wait(gap) => tokio::time::sleep(gap).await,
        }
    }
}

/// Counts what went into a detection queue and what a full one dropped, so
/// we can tell when its worker falls behind. Logged every 25 sends with the depth.
struct Tally {
    queue: &'static str,
    sent: u64,
    dropped: u64,
}

impl Tally {
    fn new(queue: &'static str) -> Self {
        Self {
            queue,
            sent: 0,
            dropped: 0,
        }
    }

    fn note<T>(&mut self, went_in: bool, tx: &tokio::sync::mpsc::Sender<T>) {
        let queue = self.queue;
        if went_in {
            self.sent += 1;
            if self.sent.is_multiple_of(25) {
                let (sent, dropped, size) = (self.sent, self.dropped, tx.max_capacity());
                let depth = size - tx.capacity();
                log::debug!("[QUEUE] {queue} sent={sent} dropped={dropped} depth={depth}/{size}");
            }
        } else {
            self.dropped += 1;
            let (sent, dropped) = (self.sent, self.dropped);
            log::warn!("[QUEUE] {queue} DROPPED (consumer behind) sent={sent} dropped={dropped}");
        }
    }
}

/// The session's transcript log, or none when it can't be made. Listening goes on without it.
fn open_transcript_log<R: Runtime>(app: &AppHandle<R>) -> Option<std::io::BufWriter<std::fs::File>> {
    create_transcript_log(app)
        .inspect_err(|e| log::warn!("[STT] transcript log disabled: {e}"))
        .ok()
}

/// Create this session's JSONL transcript log. Logging is an opt-in setting.
/// The file goes in `$APPLOCALDATA/transcripts/`.
fn create_transcript_log<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<std::io::BufWriter<std::fs::File>, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("transcripts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Use milliseconds in the name. File::create truncates, and an error followed
    // by an instant restart can start two sessions in the same second.
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let path = dir.join(format!("session-{ms}.jsonl"));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    log::info!("[STT] transcript log: {}", path.display());
    Ok(std::io::BufWriter::new(file))
}

/// The ways into a session's detection workers. Sends never block, and a full queue drops.
/// The workers end when this is dropped.
struct Workers {
    /// Whole sentences, for search by meaning.
    semantic: tokio::sync::mpsc::Sender<String>,
    /// Fragments and hold releases in one queue, so a release is ordered after every
    /// fragment already queued.
    detect: tokio::sync::mpsc::Sender<Detect>,
    /// The words heard so far. It holds only the latest, so words that come in during a
    /// search are searched once it's done, and a slow search never builds a queue.
    early: tokio::sync::watch::Sender<String>,
}

/// Starts a session's detection workers.
///
/// Each runs its searches in `spawn_blocking`, so inference, mutex locks and DB I/O don't
/// starve the tokio runtime, which also runs the WebSocket readers and event emitters.
/// They stop at the first queued item after their session ends, and a lookup still running
/// at the stop drops its result (`emit_if_live`), so detections heard before a stop never
/// publish into the next session.
fn spawn_workers<R: Runtime>(app: &AppHandle<R>, live: &Live) -> Workers {
    let (semantic, semantic_rx) = tokio::sync::mpsc::channel(4);
    let (detect, detect_rx) = tokio::sync::mpsc::channel(16);
    let (early, early_rx) = tokio::sync::watch::channel(String::new());
    // The quote verses either search sent lately, so one verse shows once.
    let sent = SentQuotes::default();
    let semantic_task = semantic_worker(app.clone(), live.clone(), semantic_rx, sent.clone());
    tauri::async_runtime::spawn(semantic_task);
    tauri::async_runtime::spawn(early_worker(app.clone(), live.clone(), early_rx, sent));
    tauri::async_runtime::spawn(detect_worker(app.clone(), live.clone(), detect_rx));
    Workers {
        semantic,
        detect,
        early,
    }
}

/// Searches each finished sentence by meaning.
async fn semantic_worker<R: Runtime>(
    app: AppHandle<R>,
    live: Live,
    mut sentences: tokio::sync::mpsc::Receiver<String>,
    sent: SentQuotes,
) {
    while let Some(text) = sentences.recv().await {
        if !live.active.load(Ordering::SeqCst) {
            break;
        }
        let (app, live, sent) = (app.clone(), live.clone(), sent.clone());
        let _ = tokio::task::spawn_blocking(move || {
            run_semantic_detection(&app, &live, &text, &sent);
        })
        .await;
    }
}

/// Looks for a quote in the words heard so far, before the sentence ends.
async fn early_worker<R: Runtime>(
    app: AppHandle<R>,
    live: Live,
    mut heard: tokio::sync::watch::Receiver<String>,
    sent: SentQuotes,
) {
    let mut pace = hark_detection::early::EarlyPace::default();
    let mut finder = hark_detection::early::EarlyQuotes::new();
    while heard.changed().await.is_ok() {
        if !live.active.load(Ordering::SeqCst) {
            break;
        }
        let Some(words) = early_text(&mut heard, &pace).await else {
            continue;
        };
        pace.ran(&words, Instant::now());
        let (app, live, sent) = (app.clone(), live.clone(), sent.clone());
        let searched = tokio::task::spawn_blocking(move || {
            run_early_quotes(&app, &live, &words, &mut finder, &sent);
            finder
        })
        .await;
        finder = searched.unwrap_or_default();
    }
}

/// Runs direct detection, song spotting and reading mode, off the transcript path.
async fn detect_worker<R: Runtime>(app: AppHandle<R>, live: Live, mut queue: tokio::sync::mpsc::Receiver<Detect>) {
    while let Some(item) = queue.recv().await {
        if !live.active.load(Ordering::SeqCst) {
            break;
        }
        let (app, live) = (app.clone(), live.clone());
        let _ = tokio::task::spawn_blocking(move || match item {
            Detect::Fragment(transcript) => {
                let direct_found = run_direct_detection(&app, &live, &transcript);
                run_song_detection(&app, &live, &transcript);
                check_reading_mode(&app, &live, &transcript, direct_found);
            }
            Detect::Release => release_held(&app, &live),
        })
        .await;
    }
}

/// Takes what the provider hears, emits it to the frontend and sends it to detection.
pub(super) struct Listener<R: Runtime> {
    app: AppHandle<R>,
    live: Live,
    /// Whether this session acts on what it hears (see [`super::session::acts_on_speech`]).
    acts: bool,
    /// Whether it obeys "switch to NIV" (see [`super::session::obeys_commands`]).
    commands: bool,
    /// The Bible the words being said now have asked for.
    asked: Asked,
    /// Opt-in transcript log, used to collect real sermons for detection tuning.
    transcript_log: Option<std::io::BufWriter<std::fs::File>>,
    /// Collects fragments into sentences for the semantic path. Direct detection
    /// still runs on raw fragments.
    sentences: hark_detection::SentenceBuffer,
    /// What the provider says about speech, so a tick lets go of a hold only in a quiet room.
    quiet: hark_stt::Quiet,
    workers: Workers,
    detect_tally: Tally,
    semantic_tally: Tally,
}

impl<R: Runtime> Listener<R> {
    pub(super) fn new(app: AppHandle<R>, live: Live, acts: bool, commands: bool, log: bool) -> Self {
        Self {
            acts,
            commands,
            asked: Asked::default(),
            transcript_log: if log { open_transcript_log(&app) } else { None },
            sentences: hark_detection::SentenceBuffer::new(),
            quiet: hark_stt::Quiet::default(),
            workers: spawn_workers(&app, &live),
            detect_tally: Tally::new("detect_tx"),
            semantic_tally: Tally::new("semantic_tx"),
            app,
            live,
        }
    }

    pub(super) async fn run(mut self, mut events: tokio::sync::mpsc::Receiver<TranscriptEvent>) {
        let mut ticks = tokio::time::interval(Duration::from_secs(1));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                event = events.recv() => {
                    let Some(event) = event else { break };
                    self.hear(event);
                }
                _ = ticks.tick() => self.tick(),
            }
        }
        log::info!("Transcript event consumer task exited");
    }

    fn hear(&mut self, event: TranscriptEvent) {
        // After a stop the provider still hands over the last words. They
        // reach the transcript, and nothing else acts on them. A notice that
        // speech was lost reaches the operator too.
        let stopped = !self.live.active.load(Ordering::SeqCst);
        let lasting = matches!(
            event,
            TranscriptEvent::Final { .. } | TranscriptEvent::Missed(_)
        );
        if stopped && !lasting {
            return;
        }
        self.quiet.note(&event, Instant::now());
        self.asked.note(&event);
        let session = self.live.session;
        match event {
            TranscriptEvent::Partial { transcript, .. } => {
                if !transcript.is_empty() {
                    self.unfinished(&transcript);
                }
            }
            TranscriptEvent::Final {
                transcript,
                confidence,
                speech_final,
                ..
            } => {
                if !transcript.is_empty() {
                    self.finished(&transcript, confidence, speech_final, stopped);
                }
            }
            // Speech was lost. The operator hears it even after a stop, so
            // it is not a status that changes the connection.
            TranscriptEvent::Missed(message) => {
                emit_tagged(&self.app, "stt_missed", session, message);
            }
            // The live connection is blocked and REST carries the words.
            // The session works, so this is no status change either.
            TranscriptEvent::Late(message) => {
                emit_tagged(&self.app, "stt_late", session, message);
            }
            // Do nothing. speech_final already flushes the sentence buffer at the end of
            // speech, and flushing here too would send the same sentence twice.
            TranscriptEvent::UtteranceEnd
            | TranscriptEvent::Unheard
            | TranscriptEvent::Transcribing
            | TranscriptEvent::Transcribed => {}
            TranscriptEvent::SpeechStarted => {
                emit_tagged(&self.app, "stt_speech_started", session, ());
            }
            status @ (TranscriptEvent::Error(_)
            | TranscriptEvent::Connected
            | TranscriptEvent::Disconnected) => {
                if let Some((name, payload)) = provider_status(session, &status) {
                    let _ = self.app.emit(name, payload);
                }
            }
        }
    }

    /// Words the provider may still change.
    fn unfinished(&mut self, transcript: &str) {
        let t0 = Instant::now();
        self.emit_words(transcript, 0.0, false);

        // Check translation commands on partials too. It's cheap string matching,
        // and switching feels instant instead of waiting for speech_final.
        if self.commands {
            check_translation_command(&self.app, &self.live, &mut self.asked, transcript, false);
        }
        if self.acts {
            self.workers
                .early
                .send_replace(early_words(self.sentences.pending(), transcript));
        }
        log::debug!("[EVT] Partial processed in {:?}", t0.elapsed());
    }

    /// Words the provider won't change any more.
    fn finished(&mut self, transcript: &str, confidence: f64, speech_final: bool, stopped: bool) {
        let t0 = Instant::now();
        if let Some(writer) = self.transcript_log.as_mut() {
            log_words(writer, transcript, speech_final);
        }
        // Emit the final transcript segment right away, before any detection work.
        self.emit_words(transcript, confidence, true);

        // A final that comes after a stop is the last words, said
        // before the operator pressed stop. It joins the transcript
        // and stops there. Detection is not run on it: the session
        // is over, so no card, auto-show or queue entry may follow,
        // and nothing from an old session reaches the room alone.
        // A test only shows the words. With nothing sent on, the
        // sentence buffer stays empty and the flush tick sends nothing.
        if !self.acts || stopped {
            return;
        }

        // Translation commands are cheap (<1ms), so check them inline.
        if self.commands {
            check_translation_command(&self.app, &self.live, &mut self.asked, transcript, true);
        }

        // Detection runs on the worker pool, so this moves straight on to the next transcript.
        let queue = &self.workers.detect;
        let went_in = queue_fragment(queue, transcript, &mut self.quiet, Instant::now());
        self.detect_tally.note(went_in, queue);

        // Semantic path: collect fragments into full sentences. A sentence flushes
        // on end punctuation, on the provider's speech_final, or on the 1s
        // tick below. A mid-utterance Whisper cut lets direct detection run
        // without forcing a sentence boundary for semantic detection.
        if let Some(sentence) = self.sentences.append(transcript) {
            self.send_sentence(sentence);
        }
        if speech_final {
            if let Some(sentence) = self.sentences.force_flush() {
                self.send_sentence(sentence);
            }
        }
        // A sentence still going is searched early. A sent one is
        // left to the sentence search, so this is then empty.
        self.workers
            .early
            .send_replace(self.sentences.pending().to_string());

        log::debug!(
            "[EVT] Final processed in {:?} ({:?})",
            t0.elapsed(),
            truncate_safe(transcript, 40)
        );
    }

    /// Once a second: lets go of what is held, and sends a sentence nobody finished.
    fn tick(&mut self) {
        if !self.live.active.load(Ordering::SeqCst) {
            return;
        }
        // A real session lets go of an item held for a speaker who trailed
        // off, once the room is quiet. A Test mic session acts on nothing. The
        // release rides the detect queue behind any fragment already in it.
        let held = || anything_held(&self.app, &self.live);
        ask_release(
            self.acts,
            &self.quiet,
            Instant::now(),
            held,
            &self.workers.detect,
        );
        // The buffer flushes on its own 3s silence timeout.
        if let Some(sentence) = self.sentences.check_timeout() {
            self.send_sentence(sentence);
        }
    }

    /// Sends a finished sentence to the semantic worker, or drops it if the worker is busy.
    fn send_sentence(&mut self, sentence: String) {
        let queue = &self.workers.semantic;
        self.semantic_tally
            .note(queue.try_send(sentence).is_ok(), queue);
    }

    fn emit_words(&self, text: &str, confidence: f64, is_final: bool) {
        let event = if is_final {
            EVENT_TRANSCRIPT_FINAL
        } else {
            EVENT_TRANSCRIPT_PARTIAL
        };
        let payload = TranscriptPayload {
            text: text.to_string(),
            is_final,
            confidence,
        };
        emit_tagged(&self.app, event, self.live.session, payload);
    }
}

/// Adds one line to the transcript log. A synchronous write is fine here. Finals arrive
/// about once a second and the flush is tiny. Keep it out of any hot path.
fn log_words(writer: &mut impl std::io::Write, transcript: &str, speech_final: bool) {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "millis fit u64 for centuries"
    )]
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let line = serde_json::json!({ "t": t, "text": transcript, "speech_final": speech_final });
    let _ = writeln!(writer, "{line}");
    let _ = writer.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_early_search_reads_the_finished_words_and_the_words_still_coming() {
        assert_eq!(
            early_words("seek ye first", "the kingdom of"),
            "seek ye first the kingdom of"
        );
        assert_eq!(early_words("", "the kingdom of"), "the kingdom of");
        assert_eq!(early_words("seek ye first", ""), "seek ye first");
    }

    #[tokio::test(start_paused = true)]
    async fn the_early_search_waits_its_turn_and_takes_the_latest_words() {
        use hark_detection::early::{EarlyPace, EARLY_GAP};
        let (tx, mut rx) = tokio::sync::watch::channel(String::new());
        let mut pace = EarlyPace::default();
        tx.send("draw nigh".into()).unwrap();
        assert_eq!(early_text(&mut rx, &pace).await, None, "too few words");
        tx.send("draw nigh to God and he".into()).unwrap();
        let text = early_text(&mut rx, &pace).await.unwrap();
        assert_eq!(text, "draw nigh to God and he");
        pace.ran(&text, tokio::time::Instant::now().into_std());
        assert_eq!(early_text(&mut rx, &pace).await, None, "the same words");
        // Words that come while it waits its turn are searched instead.
        let t0 = tokio::time::Instant::now();
        tx.send("draw nigh to God and he will".into()).unwrap();
        let later = tx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            later
                .send("draw nigh to God and he will draw".into())
                .unwrap();
        });
        assert_eq!(
            early_text(&mut rx, &pace).await.as_deref(),
            Some("draw nigh to God and he will draw")
        );
        assert!(t0.elapsed() >= EARLY_GAP);
    }
}
