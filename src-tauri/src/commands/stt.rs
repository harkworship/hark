#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

#[cfg(feature = "whisper")]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

use hark_detection::{ChapterChange, ReadingAdvance, ReadingMode};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::events::{
    AudioLevelPayload, TranscriptPayload, EVENT_AUDIO_LEVEL, EVENT_AUDIO_SOURCE_LOST,
    EVENT_AUDIO_SOURCE_RECOVERED, EVENT_TRANSCRIPT_FINAL, EVENT_TRANSCRIPT_PARTIAL,
};
use crate::state::{lock_or_recover, number_switch, ActiveTranslation, AppState};

/// Session that last logged a word search failure. There is no path from
/// detection errors to the island, so this is a warn log, once per session.
static LAST_WORD_FAIL_SESSION: AtomicU64 = AtomicU64::new(u64::MAX);

/// True the first time `session` fails, false for the repeats.
fn first_failure_this_session(last: &AtomicU64, session: u64) -> bool {
    last.swap(session, Ordering::Relaxed) != session
}

/// [DIAG] Running counts of `AppState` lock contention on the direct-detection
/// path. Direct detection runs inside `spawn_blocking` on every Final
/// fragment, so a high contended count means workers are stalling.
static DIRECT_LOCK_OK: AtomicU64 = AtomicU64::new(0);
static DIRECT_LOCK_CONTENDED: AtomicU64 = AtomicU64::new(0);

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

/// Send a completed sentence to the semantic worker, or drop it if the worker
/// is busy.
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

/// Truncate `s` to at most `max_bytes` without splitting a UTF-8 character.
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

/// Create this session's JSONL transcript log. Logging is an opt-in setting.
/// The file goes in `$APPLOCALDATA/transcripts/`.
fn create_transcript_log(
    app: &AppHandle,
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

use hark_audio::{AudioConfig, AudioFrame};
use hark_stt::{DeepgramClient, SttConfig, SttProvider, TranscriptEvent};
use tokio::sync::mpsc::error::TrySendError;

/// A session reserved by `start_transcription` but not yet running. Dropping
/// it without [`Reservation::keep`] clears the session's flags, so a failed
/// setup does not leave Hark looking busy.
struct Reservation {
    stt: Arc<AtomicBool>,
    audio: Arc<AtomicBool>,
    kept: bool,
}

impl Reservation {
    fn new(stt: &Arc<AtomicBool>, audio: &Arc<AtomicBool>) -> Self {
        Self { stt: stt.clone(), audio: audio.clone(), kept: false }
    }

    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if !self.kept {
            self.stt.store(false, Ordering::SeqCst);
            self.audio.store(false, Ordering::SeqCst);
        }
    }
}

/// Claim the pipeline for `session`, under the state lock. Fails when it is
/// already running, or when the frontend stopped this session before its
/// start got here. Returns the session's running flags, which start out true.
///
/// Each session gets its own flags, so tasks still winding down from the last
/// session cannot stop this one. They start out true, which reserves the
/// session: a second start sees it running, and a stop during setup reaches it.
fn reserve_session(
    app_state: &mut AppState,
    session: u64,
) -> Result<(Arc<AtomicBool>, Arc<AtomicBool>), String> {
    // The frontend numbers sessions in order, so a stop for a session also
    // covers every start sent before it.
    if session <= app_state.stt_stopped_through {
        return Err(STOPPED_WHILE_STARTING.into());
    }
    if app_state.stt_active.load(Ordering::Relaxed) {
        return Err("Transcription is already running".into());
    }
    app_state.stt_active = Arc::new(AtomicBool::new(true));
    app_state.audio_active = Arc::new(AtomicBool::new(true));
    app_state.stt_session = session;
    Ok((app_state.stt_active.clone(), app_state.audio_active.clone()))
}

/// The Whisper worker slot. A stop clears `stt_active` at once, but the worker then
/// decodes its last chunk, and it holds the model (about 1 GB for turbo) until it ends. A
/// new session waits for the slot, with the mic already open, so two models are never
/// loaded together and the speech said meanwhile is kept (the channel holds 10 s). The
/// old worker sees the wait and drops what it still has queued.
#[cfg(feature = "whisper")]
static WHISPER_SLOT: std::sync::OnceLock<Arc<hark_stt::WorkerSlot>> = std::sync::OnceLock::new();

/// How long a start waits for the last Whisper worker to finish.
#[cfg(feature = "whisper")]
const OLD_WORKER_WAIT: Duration = Duration::from_secs(20);

#[cfg(feature = "whisper")]
const OLD_WORKER_STILL_RUNNING: &str = "The last Whisper session was still running, so a new \
     one could not start. Press Start listening to try again.";

/// Wait for the Whisper worker slot and take it. A stop wins over the wait, even when the
/// slot is free, so a session stopped before its task ran loads nothing. A worker that
/// outlasts `limit` refuses the start with a plain message.
#[cfg(feature = "whisper")]
async fn wait_for_old_worker(
    slot: &Arc<hark_stt::WorkerSlot>,
    active: &AtomicBool,
    limit: Duration,
) -> Result<hark_stt::SlotGuard, String> {
    // Told to the old worker for as long as this waits, and not after.
    let _waiting = slot.wait();
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        if !active.load(Ordering::SeqCst) {
            return Err(STOPPED_WHILE_STARTING.into());
        }
        if let Some(taken) = slot.try_take() {
            return Ok(taken);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(OLD_WORKER_STILL_RUNNING.into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// What the operator hears when audio was lost, and how much. Whisper falls behind when the
/// model is too slow, so it is told to pick a smaller one. Anything else means this computer
/// was too busy: the capture was read late, or Deepgram's reader fell 10 s behind, which its
/// socket writes, given up after 4 s, cannot cause alone. To the nearest second, at least one.
fn audio_behind(whisper_fell_behind: bool, lost_ms: u64) -> String {
    let seconds = ((lost_ms + 500) / 1000).max(1);
    let (unit, was) = if seconds == 1 { ("second", "was") } else { ("seconds", "were") };
    if whisper_fell_behind {
        // Whisper reads nothing while a start waits for the last session's worker, so a
        // start can lose speech too.
        format!(
            "Whisper could not keep up, so about {seconds} {unit} of the sermon {was}n't \
             transcribed. It was still starting, or this computer is too slow for this model. \
             If it happens again, close other programs or choose a smaller model in Settings."
        )
    } else {
        format!(
            "This computer was too busy to keep up with the mic, so about {seconds} {unit} of \
             the sermon {was} lost. If it happens again, close other programs."
        )
    }
}

/// Less lost than this is a breath or a pause, not worth stopping the operator for. It is
/// kept, never forgotten, so small losses add up until they are worth telling.
const LOST_WORTH_TELLING_MS: u64 = 500;
/// A loss this long, about a spoken reference, is told within a minute of ending. Shorter
/// ones wait for the trickle rule below, so tiny losses don't nag...
const LOST_SOON_MS: u64 = 1000;
/// ...unless this much has gathered since the last notice, so many short losses close together
/// are told once a minute too. A slow trickle stays under it for five minutes.
const GATHERED_SOON_MS: u64 = 3000;
/// A loss has ended once nothing more is lost for this long, so one stall is one notice
/// that gives its whole length...
const LOSS_ENDED: Duration = Duration::from_secs(2);
/// ...or it is told once it has gone on this long, so a loss that never stops is still told.
const LOSS_TOO_LONG: Duration = Duration::from_secs(10);
/// At most one notice this often, bar the first of a stall that goes on and the rest of a
/// stall once it ends. Loss in between is kept and told once the minute is over.
const ONE_A_MINUTE: Duration = Duration::from_secs(60);
/// How long a loss under `LOST_SOON_MS` waits after a notice, so a trickle is told every few
/// minutes with what it added up to, not all service long. What waits is told at stop.
const TRICKLE_QUIET: Duration = Duration::from_secs(300);

/// Audio lost and not yet told: speech the full speech channel turned away, and frames the
/// capture skipped, which are gone and so count whatever they held. Deepgram's channel
/// fills only after a 10 s stall, so everything it turns away counts. Whisper's counts from
/// its own gate, since quieter audio is mostly dropped there anyway, but any frame turned
/// away keeps the stall going, so a pause in the preacher's speech doesn't split it.
struct Dropped {
    whisper: bool,
    speech_ms: u64,
    skipped_ms: u64,
    /// When the current run of loss began, when audio was last lost, and whether this run
    /// has been told yet.
    run_began: Option<Instant>,
    last_lost: Option<Instant>,
    run_told: bool,
    /// What this run has lost so far, told or not.
    run_ms: u64,
    last_told: Option<Instant>,
}

impl Dropped {
    fn new(provider: &str) -> Self {
        let whisper = provider == "whisper";
        Self {
            whisper,
            speech_ms: 0,
            skipped_ms: 0,
            run_began: None,
            last_lost: None,
            run_told: false,
            run_ms: 0,
            last_told: None,
        }
    }

    /// Counts one frame: the ms the capture skipped before it, and the frame itself if the
    /// full speech channel turned it away. Also called with neither while no frames arrive.
    /// Returns what to tell, once enough is lost, the loss has ended or gone on too long, and the
    /// last notice is far enough back.
    fn frame(
        &mut self,
        skipped_ms: u64,
        turned_away: Option<&AudioFrame>,
        now: Instant,
    ) -> Option<String> {
        if turned_away.is_some() || skipped_ms > 0 {
            let level = |frame: &AudioFrame| hark_audio::meter::compute_level(&frame.samples).rms;
            let voiced = turned_away
                .is_some_and(|frame| !self.whisper || level(frame) >= hark_stt::WHISPER_VOICE_RMS);
            let lost = if voiced { hark_audio::FRAME_MS } else { 0 };
            self.speech_ms += lost;
            self.skipped_ms += skipped_ms;
            if !self.last_lost.is_some_and(|at| now.duration_since(at) < LOSS_ENDED) {
                (self.run_began, self.run_told, self.run_ms) = (Some(now), false, 0);
            }
            self.run_ms += lost + skipped_ms;
            self.last_lost = Some(now);
        }
        let (Some(began), Some(last)) = (self.run_began, self.last_lost) else {
            return None;
        };
        let told_within = |quiet| self.last_told.is_some_and(|at| now.duration_since(at) < quiet);
        let tell = if now.duration_since(last) >= LOSS_ENDED {
            let soon = self.run_ms >= LOST_SOON_MS
                || self.speech_ms + self.skipped_ms >= GATHERED_SOON_MS;
            let quiet = if soon { ONE_A_MINUTE } else { TRICKLE_QUIET };
            self.run_told || !told_within(quiet)
        } else {
            now.duration_since(began) >= LOSS_TOO_LONG
                && !(self.run_told && told_within(ONE_A_MINUTE))
        };
        if !tell {
            return None;
        }
        let said = self.tell()?;
        (self.last_told, self.run_told) = (Some(now), true);
        Some(said)
    }

    /// What to tell of the loss not yet told, once it is worth telling, and clears it. Also
    /// called when listening stops, so loss still waiting is said.
    fn tell(&mut self) -> Option<String> {
        let (speech, skipped) = (self.speech_ms, self.skipped_ms);
        if speech + skipped < LOST_WORTH_TELLING_MS {
            return None;
        }
        log::warn!(
            "[AUDIO] Lost {speech} ms of speech to a full channel and {skipped} ms of audio \
             the capture skipped"
        );
        (self.speech_ms, self.skipped_ms) = (0, 0);
        // A later notice of a stall already told replaces the first in the island, so it gives
        // all it and the first counted.
        let lost = if self.run_told { self.run_ms } else { speech + skipped };
        // Later notices of this run add to what this one counted, loss from before it included.
        self.run_ms = lost;
        Some(audio_behind(self.whisper && speech > skipped, lost))
    }
}

/// Sends one frame on to the provider, and counts what the capture skipped before it and
/// what the full channel turned away. Returns what to tell the operator, if anything.
fn forward(
    tx: &tokio::sync::mpsc::Sender<AudioFrame>,
    next_ms: &mut u64,
    dropped: &mut Dropped,
    frame: AudioFrame,
    now: Instant,
) -> Option<String> {
    let skipped_ms = capture_gap(next_ms, frame.timestamp_ms);
    let turned_away = match tx.try_send(frame) {
        Err(TrySendError::Full(frame)) => Some(frame),
        _ => None,
    };
    dropped.frame(skipped_ms, turned_away.as_ref(), now)
}

/// With no frame read for this long and none waiting, the mic is taken as lost: some platforms
/// stop sending frames without an error.
const MIC_QUIET: Duration = Duration::from_secs(2);

/// One capture's reading: the capture clock expected next, and when a frame was last read.
struct Reading {
    next_ms: u64,
    last_frame_at: Instant,
}

impl Reading {
    fn new() -> Self {
        Self { next_ms: 0, last_frame_at: Instant::now() }
    }
}

/// What one `pump` saw.
#[derive(Debug, PartialEq)]
enum Pumped {
    Frame,
    Quiet,
    /// Nothing read for `MIC_QUIET` and nothing waiting.
    MicQuiet,
    /// The capture's sender is gone.
    Closed,
}

/// Waits up to `wait` for one frame. `on_frame` sees it first (level, mic watch), then it is
/// forwarded. With none, a loss that ended is still told. Notices go to `say`. The mic counts
/// as quiet only once the queue is empty: frames waiting mean this thread was held up, not the
/// mic, so they are read and what the capture skipped meanwhile counts as lost speech.
fn pump(
    rx: &crossbeam_channel::Receiver<AudioFrame>,
    wait: Duration,
    tx: &tokio::sync::mpsc::Sender<AudioFrame>,
    reading: &mut Reading,
    dropped: &mut Dropped,
    on_frame: impl FnOnce(&AudioFrame),
    say: &dyn Fn(String),
) -> Pumped {
    match rx.recv_timeout(wait) {
        Ok(frame) => {
            reading.last_frame_at = Instant::now();
            on_frame(&frame);
            say_if(forward(tx, &mut reading.next_ms, dropped, frame, Instant::now()), say);
            Pumped::Frame
        }
        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
            say_if(dropped.frame(0, None, Instant::now()), say);
            // Frames that came while the notice went out mean this thread was held up.
            if reading.last_frame_at.elapsed() > MIC_QUIET && rx.is_empty() {
                Pumped::MicQuiet
            } else {
                Pumped::Quiet
            }
        }
        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => Pumped::Closed,
    }
}

/// Waits before capture is opened again. A loss that ended is told meanwhile, since no frames
/// arrive to tell it.
fn pause_before_retry(dropped: &mut Dropped, say: &dyn Fn(String), pause: Duration) {
    say_if(dropped.frame(0, None, Instant::now()), say);
    std::thread::sleep(pause);
}

/// Tells what is still waiting, as listening stops.
fn tell_at_stop(dropped: &mut Dropped, say: &dyn Fn(String)) {
    say_if(dropped.tell(), say);
}

fn say_if(said: Option<String>, say: &dyn Fn(String)) {
    if let Some(said) = said {
        say(said);
    }
}

/// How many ms of frames the capture dropped before `at`. Its clock counts every frame it
/// made, sent or not, so a jump means the fan-out fell behind and the capture's queue was
/// full.
fn capture_gap(next_ms: &mut u64, at: u64) -> u64 {
    let gap = at.saturating_sub(*next_ms);
    *next_ms = at + hark_audio::FRAME_MS;
    gap
}

const STOPPED_WHILE_STARTING: &str = "Transcription was stopped while starting";

/// Stop a session, under the state lock, and reply with the active
/// translation.
///
/// With `session`, the stop covers every session up to that id: a start that
/// has not reached the backend yet is refused when it arrives, and a running
/// one stops. A stop for a session older than the running one arrived late and
/// leaves the newer one running. Without `session`, as at boot, whatever runs
/// stops and the stop record is cleared, because a reloaded webview numbers its
/// sessions from 1 again.
///
/// A stop never fails. One with nothing to stop is not an error, and the reply
/// still brings the translation: a voice command from the stopped session may
/// have switched it just before, and its event may reach the webview only after
/// the webview moved on to the next session, which drops it. The flags are
/// cleared under the state lock, which [`switch_translation`] also takes, so no
/// command from this session can switch after this. A session that already
/// ended on its own replies the same way: the webview dropped its `stt_ended`
/// when this stop began, so this reply is the only one that brings the
/// translation.
fn stop_session(app_state: &mut AppState, session: Option<u64>) -> ActiveTranslation {
    request_stop(app_state, session);
    app_state.active_translation()
}

/// Clear the stop flags, and return whether a running session was stopped.
fn request_stop(app_state: &mut AppState, session: Option<u64>) -> bool {
    let running = app_state.stt_active.load(Ordering::Relaxed);
    let stops_running = if let Some(session) = session {
        app_state.stt_stopped_through = app_state.stt_stopped_through.max(session);
        running && app_state.stt_session <= session
    } else {
        app_state.stt_stopped_through = 0;
        running
    };
    if stops_running {
        // Clearing these flags makes the background threads and tasks exit.
        app_state.stt_active.store(false, Ordering::SeqCst);
        app_state.audio_active.store(false, Ordering::SeqCst);
    }
    stops_running
}

/// Whether a run told the frontend its mic is gone. Opening the capture again
/// proves nothing, since a stream can open and deliver no frames, so only a
/// frame reports the mic back. Both events carry the run's session, so a late
/// one from a run a mic change replaced does not touch the new run.
struct MicWatch {
    session: u64,
    lost: bool,
}

impl MicWatch {
    fn new(session: u64) -> Self {
        Self { session, lost: false }
    }

    /// Capture failed to open, errored, or went quiet. The lost event, the
    /// first time only.
    fn lose(&mut self) -> Option<Tagged<()>> {
        if std::mem::replace(&mut self.lost, true) {
            return None;
        }
        Some(Tagged { session: self.session, data: () })
    }

    /// A frame arrived. The back event, when it ends a reported loss.
    fn frame(&mut self) -> Option<Tagged<()>> {
        if !std::mem::replace(&mut self.lost, false) {
            return None;
        }
        Some(Tagged { session: self.session, data: () })
    }
}

/// The session a detection worker runs for: its running flag, and the id the
/// frontend gave it at start. Every detection event carries that id.
#[derive(Clone)]
struct Live {
    active: Arc<AtomicBool>,
    session: u64,
}

/// An event's payload with the session it came from. An event can still be on
/// its way to the webview when that session stops, even after the next one
/// starts, so the frontend checks the id before it acts. Every event a session
/// emits carries it, as `{ session, data }`: lifecycle, transcript and
/// detection events alike. An `stt_ended` from an old run can land after a new
/// start, and must not end the new one.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
struct Tagged<T> {
    session: u64,
    data: T,
}

/// The status event a provider event becomes, tagged with the run's session.
/// Words and speech start are not status events.
fn provider_status(
    session: u64,
    event: &TranscriptEvent,
) -> Option<(&'static str, Tagged<Option<String>>)> {
    let (name, data) = match event {
        TranscriptEvent::Error(msg) => {
            log::error!("[STT] Error: {msg}");
            ("stt_error", Some(msg.clone()))
        }
        TranscriptEvent::Connected => {
            log::info!("[STT] Connected");
            ("stt_connected", None)
        }
        TranscriptEvent::Disconnected => {
            log::warn!("[STT] Disconnected");
            ("stt_disconnected", None)
        }
        _ => return None,
    };
    Some((name, Tagged { session, data }))
}

/// Start the audio capture to transcription pipeline.
///
/// 1. Opens the microphone with cpal on its own thread, because
///    `AudioCapture` is not `Send` and must stay on one thread.
/// 2. Connects to the selected STT provider, Deepgram (cloud) or Whisper (local).
/// 3. Sends audio to the level meter, which emits `audio_level`, and to STT.
/// 4. Emits `transcript_partial` and `transcript_final` for incoming transcripts.
/// 5. Runs detection on final transcripts and emits `verse_detections`.
///
/// `session` is the frontend's id for this start. Every event from this
/// session carries it, so one that arrives after a stop is dropped there.
///
/// `test` is set for Test mic in Settings, which only shows the words: no
/// voice commands, verse detection, reading mode or hymn spotting.
///
/// Replies with the active translation and its revision, so the frontend
/// picks up a voice command whose event it dropped with the last session (see
/// [`stop_session`]).
#[expect(clippy::too_many_lines, reason = "pipeline setup is inherently complex")]
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is a field the frontend sends with the command"
)]
#[tauri::command]
pub async fn start_transcription(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    api_key: String,
    device_id: Option<String>,
    gain: Option<f32>,
    provider: Option<String>,
    log_transcripts: Option<bool>,
    session: u64,
    test: Option<bool>,
    practice: Option<bool>,
) -> Result<ActiveTranslation, String> {
    let acts = acts_on_speech(test);
    let commands = obeys_commands(test, practice);
    // ── 1. Refuse to start twice, or after this session was stopped ────
    let (stt_active, audio_active, use_gpu_pref, mic_gain) = {
        let mut app_state = lock_or_recover(&state);
        let (stt_active, audio_active) = reserve_session(&mut app_state, session)?;
        // The settings mic check holds the same device. Transcription takes over
        // and sends the level meter its own readings.
        crate::commands::audio::end_mic_check();
        if let Some(gain) = gain {
            app_state.mic_gain.set(gain);
        }
        (
            stt_active,
            audio_active,
            // "auto" means try the GPU. WhisperProvider also checks
            // cfg!(feature = "vulkan"), so this preference alone doesn't decide the
            // inference device.
            app_state.ai_acceleration == "auto",
            app_state.mic_gain.clone(),
        )
    };

    // Releases the reservation if setup returns early with an error.
    let reservation = Reservation::new(&stt_active, &audio_active);

    // Each session starts with no reading cursor. The last session's flag is
    // already clear, so its workers can no longer move the cursor (see
    // `reading_if_live`), and whatever they moved before is dropped here.
    // A Test mic session never touches it.
    if acts {
        reset_reading(app.state::<Mutex<ReadingMode>>().inner());
        // A verse held from the last session must not be released into this one.
        lock_or_recover(app.state::<Mutex<hark_detection::DirectDetector>>().inner()).reset();
    }

    let provider_name = provider.as_deref().unwrap_or("deepgram");

    // ── 2. Build the STT provider ───────────────────────────────────────
    let stt_provider = match provider_name {
        #[cfg(feature = "whisper")]
        "whisper" => {
            use crate::commands::whisper_model;
            if !whisper_model::processor_supported() {
                return Err(whisper_model::OLD_PROCESSOR.into());
            }
            let model_path = whisper_model::find_model(&app)
                .ok_or_else(|| whisper_model::NO_MODEL.to_string())?;
            let n_threads = whisper_model::whisper_threads();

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
                // device_label() is the device we asked for, which may not be the one in
                // use. whisper.cpp falls back to CPU without telling us if Vulkan fails at
                // model load, and the stored label isn't updated. We accept that.
                app_state.whisper_device = provider.device_label().to_string();
            }
            log::info!("Whisper device: {}", provider.device_label());
            SttProvider::Whisper(provider)
        }
        #[cfg(not(feature = "whisper"))]
        "whisper" => {
            let _ = use_gpu_pref;
            return Err(
                "Whisper support not compiled. Rebuild with --features whisper".into(),
            );
        }
        _ => {
            // Deepgram is the default.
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
                "Starting Deepgram transcription: device_id={device_id:?}, gain={gain:?}"
            );

            {
                let mut app_state = lock_or_recover(&state);
                app_state.whisper_device = "n/a (cloud)".to_string();
            }

            let stt_config = SttConfig {
                api_key: resolved_api_key,
                model: "nova-3".to_string(),
                language: None,
            };

            SttProvider::Deepgram(DeepgramClient::new(stt_config))
        }
    };

    reservation.keep();
    // A stop that came in while the provider was being built wins.
    if !stt_active.load(Ordering::SeqCst) {
        audio_active.store(false, Ordering::SeqCst);
        return Err(STOPPED_WHILE_STARTING.into());
    }

    // ── 3. Channels ─────────────────────────────────────────────────────
    // 10 s of audio. A socket write that stalls for its 4 s timeout stops the provider
    // reading, and 10 s rides that out. Speech it turns away is told, at most once a minute.
    let (audio_send_tx, audio_send_rx) = tokio::sync::mpsc::channel::<AudioFrame>(512);

    // ── 4. Audio capture and fan-out thread ─────────────────────────────
    // cpal's `Stream` inside `AudioCapture` is !Send, so it has to be created
    // and dropped on the same thread. This thread starts capture, reads
    // AudioFrames, emits audio_level events, and forwards samples to the STT
    // provider over crossbeam.
    let fan_active = stt_active.clone();
    let fan_app = app.clone();
    let fan_provider = provider_name.to_owned();

    std::thread::Builder::new()
        .name("audio-fanout".into())
        .spawn(move || {
            // cpal's stream-error callback sets this when the OS device disappears.
            // The outer loop checks it, along with frame silence, to notice the loss
            // and rebuild capture once the device is back.
            let device_lost = Arc::new(AtomicBool::new(false));
            let mut frame_count: u64 = 0;
            let mut mic = MicWatch::new(session);
            let mut dropped = Dropped::new(&fan_provider);
            // Lost speech, not a broken connection, so it is a missed notice and leaves the
            // status alone.
            let say = |said: String| emit_tagged(&fan_app, "stt_missed", session, said);

            // Outer loop: rebuild `AudioCapture` each time the device is lost and comes
            // back. It exits only when `stop_transcription` clears `fan_active`.
            'outer: loop {
                if !fan_active.load(Ordering::SeqCst) {
                    break 'outer;
                }

                let config = AudioConfig {
                    device_id: device_id.clone(),
                    gain: mic_gain.clone(),
                };

                let (audio_tx, audio_rx) = crossbeam_channel::bounded::<AudioFrame>(64);
                device_lost.store(false, Ordering::SeqCst);

                let capture = match hark_audio::capture::start(
                    config,
                    audio_tx,
                    device_lost.clone(),
                ) {
                    Ok(c) => c,
                    Err(e) => {
                        if let Some(lost) = mic.lose() {
                            log::warn!(
                                "[AUDIO] Source unavailable: {e}. Waiting for reconnect"
                            );
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_LOST, lost);
                            // Zero the level meter so the UI shows the gap.
                            emit_tagged(
                                &fan_app,
                                EVENT_AUDIO_LEVEL,
                                session,
                                AudioLevelPayload { rms: 0.0, peak: 0.0 },
                            );
                        }
                        pause_before_retry(&mut dropped, &say, Duration::from_millis(750));
                        continue 'outer;
                    }
                };

                log::info!("Audio capture started on fanout thread");

                let mut reading = Reading::new();

                // Inner loop: pump frames until the device is lost or stop is requested.
                loop {
                    if !fan_active.load(Ordering::SeqCst) {
                        capture.stop();
                        break 'outer;
                    }

                    let on_frame = |frame: &AudioFrame| {
                        frame_count += 1;
                        if let Some(back) = mic.frame() {
                            log::info!("[AUDIO] Source recovered, frames arriving");
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_RECOVERED, back);
                        }
                        // Emit a level on every 4th frame to throttle audio_level events.
                        if frame_count % 4 == 0 {
                            let level = hark_audio::meter::compute_level(&frame.samples);
                            let payload = AudioLevelPayload { rms: level.rms, peak: level.peak };
                            emit_tagged(&fan_app, EVENT_AUDIO_LEVEL, session, payload);
                        }
                    };
                    let wait = Duration::from_millis(100);
                    let pumped = pump(
                        &audio_rx,
                        wait,
                        &audio_send_tx,
                        &mut reading,
                        &mut dropped,
                        on_frame,
                        &say,
                    );
                    // The capture's sender was dropped, so rebuild, or a stop came during the wait,
                    // so the outer loop ends without calling the mic lost.
                    if pumped == Pumped::Closed || !fan_active.load(Ordering::SeqCst) {
                        break;
                    }

                    // Two loss signals: cpal's err_fn fired, or the mic went quiet.
                    if device_lost.load(Ordering::SeqCst) || pumped == Pumped::MicQuiet {
                        log::warn!(
                            "[AUDIO] Source lost (err_flag={}, silent_for={:?}), dropping capture",
                            device_lost.load(Ordering::SeqCst),
                            reading.last_frame_at.elapsed()
                        );
                        if let Some(lost) = mic.lose() {
                            let _ = fan_app.emit(EVENT_AUDIO_SOURCE_LOST, lost);
                            emit_tagged(
                                &fan_app,
                                EVENT_AUDIO_LEVEL,
                                session,
                                AudioLevelPayload { rms: 0.0, peak: 0.0 },
                            );
                        }
                        break; // drop `capture`, outer loop rebuilds
                    }
                }

                // Dropping `capture` stops the cpal stream.
                capture.stop();
            }

            // Loss told after the stop shows as the stopped session's, like a late final.
            tell_at_stop(&mut dropped, &say);
            log::info!("Audio capture stopped on fanout thread");
        })
        .map_err(|e| {
            stt_active.store(false, Ordering::SeqCst);
            audio_active.store(false, Ordering::SeqCst);
            format!("Failed to spawn audio fanout thread: {e}")
        })?;

    // ── 5. Run the STT provider on the tokio runtime ────────────────────
    let (event_tx, mut event_rx) = tokio::sync::mpsc::channel::<TranscriptEvent>(64);

    let conn_active = stt_active.clone();
    let conn_audio = audio_active.clone();
    let ended_app = app.clone();
    let provider_log_name = stt_provider.name().to_string();
    #[cfg(feature = "whisper")]
    let is_whisper = provider_log_name == "whisper";

    // Task A runs the STT provider (Deepgram WS+REST or local Whisper).
    tauri::async_runtime::spawn(async move {
        // The mic is already open, so speech said while the last worker finishes
        // waits in the audio channel. The wait costs time to the first word, not words.
        #[cfg(feature = "whisper")]
        let waited = if is_whisper {
            let slot = WHISPER_SLOT.get_or_init(Arc::default);
            wait_for_old_worker(slot, &conn_active, OLD_WORKER_WAIT).await.map(Some)
        } else {
            Ok(None)
        };
        #[cfg(not(feature = "whisper"))]
        let waited: Result<Option<()>, String> = Ok(None);
        let error = match waited {
            Ok(slot) => {
                // The worker owns the slot, so it is freed only when the model is dropped.
                #[cfg(feature = "whisper")]
                let stt_provider = match slot {
                    Some(slot) => stt_provider.in_slot(slot),
                    None => stt_provider,
                };
                #[cfg(not(feature = "whisper"))]
                let _ = slot;
                stt_provider.start(audio_send_rx, event_tx).await.err().map(|e| {
                    log::error!("[STT-{provider_log_name}] Provider failed: {e}");
                    e.to_string()
                })
            }
            Err(message) => Some(message),
        };
        // The flag is still set only when the provider ended on its own. A stop
        // from the frontend clears it first and the frontend already knows.
        let managed: State<'_, Mutex<AppState>> = ended_app.state();
        let ended = end_session(&lock_or_recover(&managed), &conn_active);
        if let Some(translation) = ended {
            conn_audio.store(false, Ordering::SeqCst);
            emit_tagged(&ended_app, "stt_ended", session, SttEnded { error, translation });
        }
        log::info!("[STT-{provider_log_name}] Provider task exited");
    });

    // Task B reads TranscriptEvents, emits them to the frontend and runs detection.
    let evt_live = Live {
        active: stt_active.clone(),
        session,
    };
    let evt_active = evt_live.active.clone();
    let event_app = app.clone();

    // Semantic detection queue. Sends never block and drop when it's full.
    let (semantic_tx, mut semantic_rx) = tokio::sync::mpsc::channel::<String>(4);

    // Direct detection and reading mode queue. Also non-blocking.
    // It carries fragments and hold releases in one queue, so a release is ordered after every
    // fragment already queued.
    let (detect_tx, mut detect_rx) = tokio::sync::mpsc::channel::<Detect>(16);

    // [DIAG] Counts sends and drops so we can tell when the detection workers
    // fall behind. Logged every 25 sends with the current queue depth.
    let detect_sent = Arc::new(AtomicU64::new(0));
    let detect_dropped = Arc::new(AtomicU64::new(0));
    let semantic_sent = Arc::new(AtomicU64::new(0));
    let semantic_dropped = Arc::new(AtomicU64::new(0));

    // The quote verses either search sent lately, so one verse shows once.
    let sent_quotes = Arc::new(Mutex::new(hark_detection::early::SentQuotes::default()));

    // Semantic detection worker. ONNX inference runs in spawn_blocking so it
    // doesn't starve the tokio runtime, which also runs the WebSocket readers
    // and event emitters.
    // Both workers stop at the first queued item after their session ends, and
    // a lookup still running at the stop drops its result (`emit_if_live`), so
    // detections heard before a stop never publish into the next session.
    let sem_app = app.clone();
    let sem_live = Live {
        active: stt_active.clone(),
        session,
    };
    let sem_sent = sent_quotes.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(text) = semantic_rx.recv().await {
            if !sem_live.active.load(Ordering::SeqCst) {
                break;
            }
            let app_clone = sem_app.clone();
            let live = sem_live.clone();
            let sent = sem_sent.clone();
            let _ = tokio::task::spawn_blocking(move || {
                run_semantic_detection(&app_clone, &live, &text, &sent);
            })
            .await;
        }
    });

    // Early quote worker. It looks for a quote in the words heard so far,
    // before the sentence ends. The channel holds only the latest words, so
    // words that come in during a search are searched once it's done, and a
    // slow search never builds a queue.
    let (early_tx, mut early_rx) = tokio::sync::watch::channel(String::new());
    let early_app = app.clone();
    let early_live = Live {
        active: stt_active.clone(),
        session,
    };
    tauri::async_runtime::spawn(async move {
        let mut pace = hark_detection::early::EarlyPace::default();
        let mut finder = hark_detection::early::EarlyQuotes::new();
        while early_rx.changed().await.is_ok() {
            if !early_live.active.load(Ordering::SeqCst) {
                break;
            }
            let Some(words) = early_text(&mut early_rx, &pace).await else {
                continue;
            };
            pace.ran(&words, Instant::now());
            let app_clone = early_app.clone();
            let live = early_live.clone();
            let sent = sent_quotes.clone();
            let searched = tokio::task::spawn_blocking(move || {
                run_early_quotes(&app_clone, &live, &words, &mut finder, &sent);
                finder
            })
            .await;
            finder = searched.unwrap_or_default();
        }
    });

    // Direct detection and reading mode worker, kept off the transcript path.
    // It uses spawn_blocking so mutex locks and DB I/O don't starve the tokio
    // runtime.
    let det_app = app.clone();
    let det_live = Live {
        active: stt_active.clone(),
        session,
    };
    tauri::async_runtime::spawn(async move {
        while let Some(item) = detect_rx.recv().await {
            if !det_live.active.load(Ordering::SeqCst) {
                break;
            }
            let app_clone = det_app.clone();
            let live = det_live.clone();
            let _ = tokio::task::spawn_blocking(move || match item {
                Detect::Fragment(transcript) => {
                    let direct_found = run_direct_detection(&app_clone, &live, &transcript);
                    run_song_detection(&app_clone, &live, &transcript);
                    check_reading_mode(&app_clone, &live, &transcript, direct_found);
                }
                Detect::Release => release_held(&app_clone, &live),
            })
            .await;
        }
    });

    let detect_sent_evt = detect_sent.clone();
    let detect_dropped_evt = detect_dropped.clone();
    let semantic_sent_evt = semantic_sent.clone();
    let semantic_dropped_evt = semantic_dropped.clone();

    // Opt-in transcript log, used to collect real sermons for detection tuning.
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
        // Sentence buffer for the semantic path. Only this task touches it, so it
        // needs no lock. Direct detection still runs on raw fragments. Only the
        // semantic path waits for full sentences.
        let mut sentence_buffer = hark_detection::SentenceBuffer::new();
        // What the provider says about speech, so a tick lets go of a hold only in a quiet room.
        let mut quiet = hark_stt::Quiet::default();
        let mut flush_interval =
            tokio::time::interval(std::time::Duration::from_secs(1));
        flush_interval.set_missed_tick_behavior(
            tokio::time::MissedTickBehavior::Delay,
        );

        loop {
            tokio::select! {
                maybe_event = event_rx.recv() => {
                    let Some(event) = maybe_event else { break };
                    // After a stop the provider still hands over the last words. They
                    // reach the transcript, and nothing else acts on them. A notice that
                    // speech was lost reaches the operator too.
                    let stopped = !evt_active.load(Ordering::SeqCst);
                    let lasting =
                        matches!(event, TranscriptEvent::Final { .. } | TranscriptEvent::Missed(_));
                    if stopped && !lasting {
                        continue;
                    }
                    quiet.note(&event, std::time::Instant::now());
                    match event {
                        TranscriptEvent::Partial { transcript, .. } => {
                            if !transcript.is_empty() {
                                let t0 = std::time::Instant::now();
                                emit_tagged(
                                    &event_app,
                                    EVENT_TRANSCRIPT_PARTIAL,
                                    session,
                                    TranscriptPayload {
                                        text: transcript.clone(),
                                        is_final: false,
                                        confidence: 0.0,
                                    },
                                );

                                // Check translation commands on partials too. It's cheap string matching,
                                // and switching feels instant instead of waiting for speech_final.
                                if commands {
                                    check_translation_command(&event_app, &evt_live, &transcript);
                                }
                                if acts {
                                    early_tx.send_replace(early_words(sentence_buffer.pending(), &transcript));
                                }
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
                                // A synchronous std::fs write is fine here. Finals arrive about once a
                                // second and the flush is tiny. Keep it out of any hot path.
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
                                // Emit the final transcript segment right away, before any detection work.
                                emit_tagged(
                                    &event_app,
                                    EVENT_TRANSCRIPT_FINAL,
                                    session,
                                    TranscriptPayload {
                                        text: transcript.clone(),
                                        is_final: true,
                                        confidence,
                                    },
                                );

                                // A final that comes after a stop is the last words, said
                                // before the operator pressed stop. It joins the transcript
                                // and stops there. Detection is not run on it: the session
                                // is over, so no card, auto-show or queue entry may follow,
                                // and nothing from an old session reaches the room alone.
                                // A test only shows the words. With nothing sent on, the
                                // sentence buffer stays empty and the flush tick sends nothing.
                                if !acts || stopped {
                                    continue;
                                }

                                // Translation commands are cheap (<1ms), so check them inline.
                                if commands {
                                    check_translation_command(&event_app, &evt_live, &transcript);
                                }

                                // Detection runs on the worker pool. The consumer moves straight on to the
                                // next transcript.
                                let now = std::time::Instant::now();
                                if queue_fragment(&detect_tx, &transcript, &mut quiet, now) {
                                    let n = detect_sent_evt.fetch_add(1, Ordering::Relaxed) + 1;
                                    if n % 25 == 0 {
                                        let depth = detect_tx.max_capacity() - detect_tx.capacity();
                                        let dropped = detect_dropped_evt.load(Ordering::Relaxed);
                                        log::info!(
                                            "[QUEUE] detect_tx sent={n} dropped={dropped} depth={depth}/{}",
                                            detect_tx.max_capacity()
                                        );
                                    }
                                } else {
                                    let d = detect_dropped_evt.fetch_add(1, Ordering::Relaxed) + 1;
                                    let sent = detect_sent_evt.load(Ordering::Relaxed);
                                    log::warn!(
                                        "[QUEUE] detect_tx DROPPED (consumer behind) sent={sent} dropped={d}"
                                    );
                                }

                                // Semantic path: collect fragments into full sentences. A sentence flushes
                                // on end punctuation, on the provider's speech_final, or on the 1s interval
                                // tick below. A mid-utterance Whisper cut lets direct detection run
                                // without forcing a sentence boundary for semantic detection.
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
                                // A sentence still going is searched early. A sent one is
                                // left to the sentence search, so this is then empty.
                                early_tx.send_replace(sentence_buffer.pending().to_string());

                                log::debug!("[EVT] Final processed in {:?} ({:?})", t0.elapsed(), truncate_safe(&transcript, 40));
                            }
                        }
                        // Do nothing. speech_final already flushes the sentence buffer at the end of
                        // speech, and flushing here too would send the same sentence twice.
                        // Speech was lost. The operator hears it even after a stop, so
                        // it is not a status that changes the connection.
                        TranscriptEvent::Missed(message) => {
                            emit_tagged(&event_app, "stt_missed", session, message);
                        }
                        // The live connection is blocked and REST carries the words.
                        // The session works, so this is no status change either.
                        TranscriptEvent::Late(message) => {
                            emit_tagged(&event_app, "stt_late", session, message);
                        }
                        TranscriptEvent::UtteranceEnd
                        | TranscriptEvent::Unheard
                        | TranscriptEvent::Transcribing
                        | TranscriptEvent::Transcribed => {}
                        TranscriptEvent::SpeechStarted => {
                            emit_tagged(&event_app, "stt_speech_started", session, ());
                        }
                        status @ (TranscriptEvent::Error(_)
                        | TranscriptEvent::Connected
                        | TranscriptEvent::Disconnected) => {
                            if let Some((name, payload)) = provider_status(session, &status) {
                                let _ = event_app.emit(name, payload);
                            }
                        }
                    }
                }
                _ = flush_interval.tick() => {
                    if !evt_active.load(Ordering::SeqCst) {
                        continue;
                    }
                    // A real session lets go of an item held for a speaker who trailed
                    // off, once the room is quiet. A Test mic session acts on nothing. The
                    // release rides the detect queue behind any fragment already in it.
                    let now = std::time::Instant::now();
                    let held = || anything_held(&event_app, &evt_live);
                    ask_release(acts, &quiet, now, held, &detect_tx);
                    // The buffer flushes on its own 3s silence timeout.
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

    Ok(lock_or_recover(&state).active_translation())
}

/// Emit an event tagged with the session it came from.
fn emit_tagged<S: serde::Serialize + Clone>(app: &AppHandle, event: &str, session: u64, data: S) {
    let _ = app.emit(event, Tagged { session, data });
}

/// Whether a session acts on what it hears. A Test mic run doesn't. Older
/// frontends send no flag, and their sessions are all real.
fn acts_on_speech(test: Option<bool>) -> bool {
    !test.unwrap_or(false)
}

/// Whether "switch to NIV" and the like switch the Bible. Setup's practice
/// session detects verses but leaves the Bible picked in setup alone.
fn obeys_commands(test: Option<bool>, practice: Option<bool>) -> bool {
    acts_on_speech(test) && !practice.unwrap_or(false)
}

/// Emit a detection result, tagged with its session, only while that session
/// is still running. Each session has its own flag, so a lookup that finishes
/// after a stop stays quiet even when a new session has already started.
fn emit_if_live<S: serde::Serialize + Clone>(app: &AppHandle, live: &Live, event: &str, data: S) {
    if live.active.load(Ordering::SeqCst) {
        emit_tagged(app, event, live.session, data);
    }
}

/// What the detect worker is asked to do, in the order it was asked.
enum Detect {
    Fragment(String),
    /// Let go of what was held for a speaker who trailed off.
    Release,
}

/// How long after speech too short to read the tick lets nothing go. It is the detection
/// crate's `parser::HOLD_LATE`, the longest a hold waits for the next fragment, so a hold made
/// around the short sound has run out by the time the tick asks again. It stays a card.
const UNHEARD_HOLD: std::time::Duration = std::time::Duration::from_secs(20);

/// Whether the tick asks for a release: in a real session, with the room quiet, no short
/// speech dropped lately, and something held. The held check takes locks, so it comes last.
fn release_due(
    acts: bool,
    quiet: &hark_stt::Quiet,
    now: std::time::Instant,
    held: impl FnOnce() -> bool,
) -> bool {
    acts && quiet.is_quiet(now) && !quiet.unheard_within(now, UNHEARD_HOLD) && held()
}

/// Queues a fragment for detection, and says whether it went in. A full queue drops it, and the
/// words it held may have refused a hold, so the room counts as unheard and the tick lets
/// nothing go for a while.
fn queue_fragment(
    detect_tx: &tokio::sync::mpsc::Sender<Detect>,
    text: &str,
    quiet: &mut hark_stt::Quiet,
    now: std::time::Instant,
) -> bool {
    let sent = detect_tx.try_send(Detect::Fragment(text.to_string())).is_ok();
    if !sent {
        quiet.note(&TranscriptEvent::Unheard, now);
    }
    sent
}

/// The 1 s tick's side of a release: when it is due, asks the detect worker, down the queue the
/// fragments use, so the release is read after every fragment sent before it.
fn ask_release(
    acts: bool,
    quiet: &hark_stt::Quiet,
    now: std::time::Instant,
    held: impl FnOnce() -> bool,
    detect_tx: &tokio::sync::mpsc::Sender<Detect>,
) {
    if release_due(acts, quiet, now, held) {
        let _ = detect_tx.try_send(Detect::Release);
    }
}

/// Whether the detector or the song spotter holds something for this session. With nothing
/// held, a tick costs two locks and an Option check each.
fn anything_held(app: &AppHandle, live: &Live) -> bool {
    use super::song_detection::SessionSpotter;
    use hark_detection::DirectDetector;

    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    if lock_or_recover(&detector_state).is_holding() {
        return true;
    }
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let held = lock_or_recover(&spotter_state).is_holding(live.session);
    held
}

/// Let go of an item held for a speaker who trailed off, once the hold window has passed with
/// no new fragment. It runs on the detect worker, after every fragment queued before it, and
/// goes out through the same emit path a fragment uses.
fn release_held(app: &AppHandle, live: &Live) {
    use super::song_detection::SessionSpotter;
    use hark_detection::DirectDetector;

    let now = std::time::Instant::now();
    let t0 = now;
    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    let mut detector = lock_or_recover(&detector_state);
    // Checked under the lock, as a fragment's detection is, so a release from a stopped
    // session can't land in the next one.
    let found = if live.active.load(Ordering::SeqCst) {
        detector.release_held(now)
    } else {
        Vec::new()
    };
    drop(detector);
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let mut spotter = lock_or_recover(&spotter_state);
    let songs = if live.active.load(Ordering::SeqCst) {
        spotter.release_held(live.session, now)
    } else {
        Vec::new()
    };
    let named = spotter.named_hymnal();
    drop(spotter);
    if found.is_empty() && songs.is_empty() {
        return;
    }
    // A sure whole chapter that waited for its verse starts reading mode as it would have
    // when said.
    let reads = found.iter().any(|found| found.is_chapter_only && found.confidence >= 0.90);
    let sent = emit_direct(app, live, found, "", t0);
    emit_songs(app, live, &songs, named.as_ref(), "", t0);
    if sent && reads {
        check_reading_mode(app, live, "", true);
    }
}

/// Run direct (regex and pattern) detection only. It's fast and skips ONNX.
/// `DirectDetector` and `DetectionMerger` have their own mutexes, so this never
/// waits on the semantic worker, and cooldown state carries across calls.
/// Returns true if any result had confidence of 0.90 or more.
fn run_direct_detection(app: &AppHandle, live: &Live, transcript: &str) -> bool {
    use hark_detection::DirectDetector;

    let t0 = std::time::Instant::now();
    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    // lock_or_recover, so one panicked worker can't disable detection for good.
    let mut detector = lock_or_recover(&detector_state);
    // Checked under the lock: a run from a stopped session that gets here after
    // the next start's reset() must not arm a hold in the new session.
    if !live.active.load(Ordering::SeqCst) {
        return false;
    }
    let direct_results = detector.detect(transcript);
    drop(detector); // Release immediately
    emit_direct(app, live, direct_results, transcript, t0)
}

/// Merge, look up and emit direct detections. Fragments and the hold-release
/// tick both come through here, so a release takes the same take path.
#[expect(clippy::similar_names, reason = "merger and merged are naturally named")]
fn emit_direct(
    app: &AppHandle,
    live: &Live,
    direct_results: Vec<hark_detection::Detection>,
    transcript: &str,
    t0: std::time::Instant,
) -> bool {
    use hark_detection::DetectionMerger;

    if direct_results.is_empty() {
        return false;
    }

    let has_high_confidence = direct_results.iter().any(|d| d.confidence >= 0.90);

    // The managed merger keeps cooldown state across calls. That stops duplicate
    // emissions when detection runs on both partials and finals.
    let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
    let mut merger = lock_or_recover(&merger_state);
    let merged = merger.merge(direct_results, vec![]);
    drop(merger);
    if merged.is_empty() {
        return false;
    }

    // Look up verse text. AppState is held only for the DB lookup.
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let app_state = match app_managed.try_lock() {
        Ok(guard) => Some(guard),
        // Poisoned only means a worker panicked while holding it. Recover.
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    };
    let Some(app_state) = app_state else {
        let bad = DIRECT_LOCK_CONTENDED.fetch_add(1, Ordering::Relaxed) + 1;
        let good = DIRECT_LOCK_OK.load(Ordering::Relaxed);
        log::warn!(
            "[DET-DIRECT] AppState try_lock FAILED (contention) ok={good} contended={bad}, emitting without verse text"
        );
        // AppState is busy, so emit the results without verse text.
        let results: Vec<super::detection::DetectionResult> = merged
            .iter()
            .map(|m| {
                let vr = &m.detection.verse_ref;
                let verse_end = super::detection::range_end(m);
                super::detection::DetectionResult {
                    verse_ref: super::detection::reference_label(
                        &vr.book_name,
                        vr.chapter,
                        vr.verse_start,
                        verse_end,
                        m.detection.is_chapter_only,
                    ),
                    verse_text: String::new(),
                    book_name: vr.book_name.clone(),
                    book_number: vr.book_number,
                    chapter: vr.chapter,
                    verse: vr.verse_start,
                    verse_end,
                    confidence: m.detection.confidence,
                    source: "direct".to_string(),
                    auto_queued: m.auto_queued,
                    transcript_snippet: m.detection.transcript_snippet.clone(),
                    is_chapter_only: m.detection.is_chapter_only,
                    // No words, so no translation either.
                    translation_id: 0,
                }
            })
            .collect();
        for r in &results {
            log::info!("[DET-DIRECT] Found: {} ({:.0}%) (no DB)", r.verse_ref, r.confidence * 100.0);
        }
        emit_if_live(app, live, "verse_detections", &results);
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
    emit_if_live(app, live, "verse_detections", &results);
    log::info!("[DET-DIRECT] Detection took {:?} for {:?}", t0.elapsed(), truncate_safe(transcript, 50));
    has_high_confidence
}

/// Find and resolve spoken hymn or song references ("hymn 250", "let's sing
/// Amazing Grace") and emit `song_detections`.
///
/// Spotting is pure and has its own mutex, as in [`run_direct_detection`]. The
/// `AppState` lock is held only to query the DB. The verse path can emit a
/// result without verse text when `AppState` is busy, but the song path can't
/// do anything without the DB. So this takes a blocking lock instead of
/// try-and-skip. With try-and-skip, a spoken hymn number was lost whenever
/// the semantic worker held `AppState` at that moment, and we saw that happen
/// live. The worst case is a wait of a few ms. Only this function takes
/// `AppState` and then `SongCooldown`, so the blocking lock can't deadlock.
/// The cooldown guard is taken only while `AppState` is held, and both drop
/// before the emit. The cooldown belongs to one session: a lookup from a
/// session that has stopped and been replaced returns without touching it.
fn run_song_detection(app: &AppHandle, live: &Live, transcript: &str) {
    use super::song_detection::SessionSpotter;

    let t0 = std::time::Instant::now();

    // 1. Spotting is pure and cheap, with its own mutex. Like the cooldown, the
    //    spotter belongs to one session, so a hymn word heard before Stop does
    //    not pair with a number heard after the next start.
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let mut spotter = lock_or_recover(&spotter_state);
    if spotter.wants_titles(live.session) {
        // Read with the spotter unlocked, since the read takes `AppState`. Once a session,
        // and again after a hymnal is turned on or off.
        let switches = spotter.switches();
        drop(spotter);
        let titles = installed_titles(app, live);
        spotter = lock_or_recover(&spotter_state);
        if let Some(titles) = titles {
            spotter.set_titles(live.session, switches, titles);
        }
    }
    let queries = spotter.spot(live.session, transcript);
    let named = spotter.named_hymnal();
    drop(spotter);
    emit_songs(app, live, &queries, named.as_ref(), transcript, t0);
}

/// Every installed song title and first line, for the spotter to hear one said with no cue. `None` while the
/// DB isn't open, so the next fragment asks again. A failed read gives none and tells the
/// operator, and the spotter hears cued titles only, as before.
fn installed_titles(app: &AppHandle, live: &Live) -> Option<Arc<hark_detection::songs::TitleIndex>> {
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let db = lock_or_recover(&app_managed).bible_db.clone()?;
    let t0 = std::time::Instant::now();
    let mut unread = false;
    let titles = db.song_titles().unwrap_or_else(|e| {
        unread = true;
        log::warn!("[DET-SONG] Couldn't read song titles, hearing cued titles only: {e}");
        Vec::new()
    });
    // First lines are weaker evidence, so one heard is only a card. Without them titles still work.
    let lines = db.song_first_lines().unwrap_or_else(|e| {
        unread = true;
        log::warn!("[DET-SONG] Couldn't read first lines, hearing titles only: {e}");
        Vec::new()
    });
    if unread {
        emit_if_live(app, live, crate::events::EVENT_SONGS_UNREAD, ());
    }
    let index = hark_detection::songs::TitleIndex::new(&titles).with_first_lines(&lines);
    log::info!("[DET-SONG] {} titles and first lines to hear, read in {:?}", index.len(), t0.elapsed());
    Some(Arc::new(index))
}

/// Resolve spotted queries and emit them. Fragments and the hold-release tick
/// both come through here.
fn emit_songs(
    app: &AppHandle,
    live: &Live,
    queries: &[hark_detection::SongQuery],
    named: Option<&hark_detection::HymnalName>,
    transcript: &str,
    t0: std::time::Instant,
) {
    if queries.is_empty() {
        return;
    }

    // 2. Resolve against the hymnal DB. AppState is held only to clone the
    //    handle and the hymnal slug, so a hymnal import never holds it up. The
    //    cooldown lock is blocking, which is fine inside spawn_blocking. See the
    //    doc comment above for why try-and-skip isn't used here.
    let super::song_detection::Resolved { results, missing, unread } = {
        let app_managed: State<'_, Mutex<AppState>> = app.state();
        let (db, number_hymnal) = {
            let app_state = lock_or_recover(&app_managed);
            (app_state.bible_db.clone(), app_state.number_hymnal.clone())
        };
        let Some(db) = db else {
            return;
        };
        let cooldown_state: State<'_, Mutex<super::song_detection::SongCooldown>> = app.state();
        let mut cooldown = lock_or_recover(&cooldown_state);
        if !cooldown.enter_session(live.session) {
            return;
        }
        super::song_detection::resolve_queries(&db, &number_hymnal, named, queries, &mut cooldown)
    }; // cooldown guard drops here

    if let Some(missing) = missing {
        log::info!("[DET-SONG] Heard {} {}, lacks {:?}", missing.hymnal, missing.said(), missing.lacks);
        emit_if_live(app, live, crate::events::EVENT_SONG_HYMNAL_MISSING, &missing);
    }
    if unread {
        emit_if_live(app, live, crate::events::EVENT_SONGS_UNREAD, ());
    }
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
    emit_if_live(app, live, crate::events::EVENT_SONG_DETECTIONS, &results);
    log::info!("[DET-SONG] took {:?} for {:?}", t0.elapsed(), truncate_safe(transcript, 50));
}

/// The live word search's rows. A failure is logged, at warn once per session.
fn word_hits(
    db: Option<Arc<hark_bible::BibleDb>>,
    transcript: &str,
    session: u64,
) -> Vec<hark_bible::TieredBm25Result> {
    match db.map(|db| db.search_verses_bm25_live(transcript, 10)) {
        Some(Ok(rows)) => rows,
        Some(Err(e)) if first_failure_this_session(&LAST_WORD_FAIL_SESSION, session) => {
            log::warn!("[DET-SEMANTIC] Word search failed, using vectors only: {e}");
            Vec::new()
        }
        Some(Err(e)) => {
            log::debug!("[DET-SEMANTIC] Word search failed: {e}");
            Vec::new()
        }
        None => Vec::new(),
    }
}

/// Hybrid semantic detection, run once per complete sentence.
///
/// 1. FTS5 phrase and AND tiers only. The OR tier matches almost any sentence,
///    so it's left out of the live path. Manual search still uses it.
/// 2. Vector search when the ONNX model is loaded. Without the model it logs
///    one line and continues with FTS5 alone.
/// 3. `hybrid::combine_semantic` is pure. It dedups, boosts candidates both
///    sources agree on, and derives confidence from the tier or BM25 score.
/// 4. Verses the direct path emitted recently are dropped, since direct wins.
///    The rest go through the same managed `DetectionMerger` the direct path
///    uses, so both share one cooldown and one auto-queue policy.
///
/// Locks are taken one at a time and each is dropped before the next
/// (`AppState`, pipeline, `AppState`, `DirectDetector`, `DetectionMerger`,
/// the sent quotes, `AppState`). They are never nested.
fn run_semantic_detection(
    app: &AppHandle,
    live: &Live,
    transcript: &str,
    sent: &Mutex<hark_detection::early::SentQuotes>,
) {
    use hark_detection::{hybrid, DetectionMerger};

    let t0 = std::time::Instant::now();
    log::info!("[DET-SEMANTIC] Running on: {:?}", truncate_safe(transcript, 80));

    // Search the quote itself, without a lead-in like "The Bible says,". It
    // needs at least two significant words. A lone number or filler fragment
    // like "43.", "In 21" or "Him 54" (all seen live) matches the FTS5 tiers by
    // accident and floods the UI with junk suggestion cards.
    let Some(said) = hark_detection::quote::search_text(transcript) else {
        log::debug!("[DET-SEMANTIC] Skipping, fewer than 2 significant words");
        return;
    };
    if names_song_only(app, live, transcript, said) {
        log::info!("[DET-SEMANTIC] Skipping, it names a song and no verse says it");
        return;
    }

    #[expect(clippy::cast_possible_truncation, reason = "millis fit u64 for centuries")]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut combined = search_quote(app, live, said, now_ms);
    // A story lead-in, as "the jailer asked them, Sirs, what must I do", hides
    // the quote among its own words. Search the quote after it too, about one
    // more vector search, and keep whichever matches better.
    let lead_in = hark_detection::quote::after_lead_in(transcript)
        .filter(|q| *q != said && hybrid::search_after_lead_in(&combined));
    if let Some(quote) = lead_in {
        log::info!("[DET-SEMANTIC] Also searching the quote after a lead-in: {:?}", truncate_safe(quote, 80));
        combined = hybrid::keep_better(combined, search_quote(app, live, quote, now_ms));
    }
    if combined.is_empty() {
        log::info!("[DET-SEMANTIC] No candidates");
        return;
    }

    // 4a. Direct wins. Drop verses the direct detector emitted recently.
    drop_direct(app, &mut combined);
    if combined.is_empty() {
        log::info!("[DET-SEMANTIC] All candidates already covered by direct");
        return;
    }

    // 4b. Same managed merger as the direct path, so both share one cooldown and
    //     auto-queue policy and can't both emit the same verse.
    let mut merged = {
        let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
        let mut merger = lock_or_recover(&merger_state);
        merger.merge(vec![], combined)
    };
    // 4c. A verse an early card already showed goes again only when it is
    //     surer now. Checked and noted under one lock, so the early worker
    //     can't send the same verse in between.
    {
        let now = Instant::now();
        let mut sent = lock_or_recover(sent);
        sent.drop_repeats(&mut merged, now);
        for m in &merged {
            sent.note(hark_detection::early::verse_key(&m.detection.verse_ref), m.detection.confidence, now);
        }
    }
    if merged.is_empty() {
        return;
    }

    // 5. Look up verse text and emit. The guards drop before the emit.
    let results = verse_results(app, &merged);
    for r in &results {
        log::info!(
            "[DET-SEMANTIC] Found: {} ({:.0}% {}) auto_q={}",
            r.verse_ref, r.confidence * 100.0, r.source, r.auto_queued
        );
    }
    emit_if_live(app, live, "verse_detections", &results);
    log::info!("[DET-SEMANTIC] Total: {:?}", t0.elapsed());
}

/// Whether a sentence is only an installed song title or first line that no verse says word for
/// word. "Amazing grace." then opens the song card alone, not a loose quote card above it, while
/// "Great is thy faithfulness." is still searched. A failed phrase read searches as before.
fn names_song_only(app: &AppHandle, live: &Live, sentence: &str, said: &str) -> bool {
    use super::song_detection::SessionSpotter;

    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    if !lock_or_recover(&spotter_state).names_song(live.session, sentence) {
        return false;
    }
    let db = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        db
    };
    db.is_some_and(|db| db.phrase_verses(said, 1).is_ok_and(|verses| verses.is_empty()))
}

/// Drops verses the direct detector emitted recently. Direct wins.
fn drop_direct(app: &AppHandle, found: &mut Vec<hark_detection::Detection>) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    let detector = lock_or_recover(&detector_state);
    found.retain(|d| {
        !detector.recent_detections().iter().any(|r| {
            r.book_number == d.verse_ref.book_number
                && r.chapter == d.verse_ref.chapter
                && r.verse_start == d.verse_ref.verse_start
        })
    });
}

/// Merged verses with their text, for the frontend.
fn verse_results(
    app: &AppHandle,
    merged: &[hark_detection::MergedDetection],
) -> Vec<super::detection::DetectionResult> {
    let managed: State<'_, Mutex<AppState>> = app.state();
    let app_state = lock_or_recover(&managed);
    merged.iter().map(|m| super::detection::to_result(&app_state, m)).collect()
}

/// Quote cards from the words heard so far, before the sentence ends. Only the
/// FTS5 phrase index is asked, and only a run of words one verse holds counts.
/// An early card is a suggestion, never sure, so it can't join the schedule or
/// reach the room. It takes the same direct-wins filter, merger and session
/// check as the sentence search, which can still make the same verse sure.
fn run_early_quotes(
    app: &AppHandle,
    live: &Live,
    text: &str,
    finder: &mut hark_detection::early::EarlyQuotes,
    sent: &Mutex<hark_detection::early::SentQuotes>,
) {
    use hark_detection::{early, DetectionMerger};

    let t0 = Instant::now();
    let db = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        db
    };
    let Some(db) = db else { return };
    let hits = finder.find(text, |run| match db.phrase_verses(run, 2) {
        Ok(verses) => Some(verses),
        Err(e) => {
            log::debug!("[DET-EARLY] Phrase search failed: {e}");
            None
        }
    });
    if hits.is_empty() {
        log::debug!("[DET-EARLY] Nothing in {:?} ({:?})", truncate_safe(text, 60), t0.elapsed());
        return;
    }

    #[expect(clippy::cast_possible_truncation, reason = "millis fit u64 for centuries")]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut found: Vec<_> = hits.iter().map(|h| early::to_detection(h, now_ms)).collect();
    drop_direct(app, &mut found);
    // Checked and noted under one lock, so the sentence search can't send the
    // same verse in between.
    {
        let now = Instant::now();
        let mut sent = lock_or_recover(sent);
        found.retain(|d| sent.early_ok(early::verse_key(&d.verse_ref), now));
        for d in &found {
            sent.note(early::verse_key(&d.verse_ref), d.confidence, now);
        }
    }
    if found.is_empty() {
        return;
    }

    let mut merged = {
        let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
        let mut merger = lock_or_recover(&merger_state);
        merger.merge(vec![], found)
    };
    // Never sure, even if the auto-queue line is ever set below an early card.
    for m in &mut merged {
        m.auto_queued = false;
    }
    if merged.is_empty() {
        return;
    }
    let results = verse_results(app, &merged);
    for r in &results {
        log::info!("[DET-EARLY] Found: {} ({:.0}%) from {:?}", r.verse_ref, r.confidence * 100.0, truncate_safe(text, 80));
    }
    emit_if_live(app, live, "verse_detections", &results);
    log::info!("[DET-EARLY] Total: {:?}", t0.elapsed());
}

/// Steps 1 to 3 of [`run_semantic_detection`] for one search text: the FTS5
/// tiers and the vector search, weighed and combined.
fn search_quote(app: &AppHandle, live: &Live, said: &str, now_ms: u64) -> Vec<hark_detection::Detection> {
    use hark_detection::{hybrid, DetectionPipeline};

    // 1. FTS5 live tiers, about 5-20ms. AppState is held only to clone the
    //    handle, so the query never makes other commands wait on it.
    let fts = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        word_hits(db, said, live.session)
    };

    // 2. Vector search, 50-400ms when the ONNX model is loaded.
    let hits = {
        let pipeline_state: State<'_, Mutex<DetectionPipeline>> = app.state();
        let mut pipeline = lock_or_recover(&pipeline_state);
        if pipeline.has_semantic() {
            pipeline.detect_semantic_hits(said)
        } else {
            log::info!("[DET-SEMANTIC] No vector model loaded, using FTS5 only");
            hark_detection::VectorHits::default()
        }
    };
    let field = hybrid::VectorField::of(&hits);
    let vector_raw = hits.detections;

    if fts.is_empty() && vector_raw.is_empty() {
        return vec![];
    }

    // 3. Map vector verse_ids to refs so the combiner can dedup by verse. Ids
    //    that don't resolve are dropped, since they can't be shown anyway.
    let vector: Vec<hark_detection::Detection> = if vector_raw.is_empty() {
        vec![]
    } else {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        vector_raw
            .into_iter()
            .filter_map(|mut d| {
                let id = d.verse_id?;
                let v = db.as_ref()?.get_verse_by_id(id).ok().flatten()?;
                d.verse_ref = hark_detection::VerseRef {
                    book_number: v.book_number,
                    book_name: v.book_name,
                    chapter: v.chapter,
                    verse_start: v.verse,
                    verse_end: None,
                };
                hybrid::weigh_vector_hit(&mut d, said, &v.text, &field);
                Some(d)
            })
            .collect()
    };

    let mut combined = hybrid::combine_semantic(said, &fts, vector, now_ms);
    if combined.len() > 1 {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        if let Some(db) = db {
            // The KJV text, which both searches index.
            hybrid::settle_near_tie(&mut combined, said, |r| {
                db.get_verse(1, r.book_number, r.chapter, r.verse_start).ok().flatten().map(|v| v.text)
            });
        }
    }
    combined
}

/// Clear the reading cursor for a new session.
fn reset_reading(rm: &Mutex<ReadingMode>) {
    *lock_or_recover(rm) = ReadingMode::new();
}

/// Lock the reading cursor to change it, but only while `live` is running.
/// A worker can still be in a chapter lookup when its session stops. Checking
/// under the lock means it either changes the cursor before the next session
/// resets it, or sees the stop and leaves the cursor alone.
fn reading_if_live<'a>(rm: &'a Mutex<ReadingMode>, live: &Live) -> Option<MutexGuard<'a, ReadingMode>> {
    let guard = lock_or_recover(rm);
    live.active.load(Ordering::SeqCst).then_some(guard)
}

/// Move the reading cursor to the chapter a spoken command asked for and
/// return the verse to show. `verses` is the whole chapter as
/// `(verse_number, text)`, in `translation_id`. Returns `None`, with the
/// cursor where it was, when the verse isn't there or `live` has stopped.
fn enter_chapter(
    rm: &Mutex<ReadingMode>,
    live: &Live,
    change: &ChapterChange,
    translation_id: i64,
    verses: Vec<(i32, String)>,
) -> Option<ReadingAdvance> {
    let start_verse = change.start_verse.unwrap_or_else(|| {
        verses.iter().find(|(_, text)| !text.trim().is_empty()).map_or(1, |(verse, _)| *verse)
    });
    let mut cursor = reading_if_live(rm, live)?;
    let started = cursor.start(
        translation_id,
        change.book_number,
        &change.book_name,
        change.new_chapter,
        start_verse,
        verses,
    );
    if started { cursor.current() } else { None }
}

/// A whole chapter in the active translation, as `(verse_number, text)`. It's
/// empty when the translation doesn't have the chapter or the lookup failed.
fn load_chapter(app: &AppHandle, book_number: i32, chapter: i32) -> (i64, Vec<(i32, String)>) {
    let t_db = std::time::Instant::now();
    let app_managed: State<'_, Mutex<crate::state::AppState>> = app.state();
    // A blocking lock is fine inside spawn_blocking. It drops before the read.
    let (translation_id, db) = {
        let app_state = lock_or_recover(&app_managed);
        (app_state.active_translation_id, app_state.bible_db.clone())
    };
    let verses = db
        .and_then(|db| {
            db.get_chapter(translation_id, book_number, chapter)
                .inspect_err(|e| log::warn!("[READING] get_chapter failed: {e}"))
                .ok()
        })
        .unwrap_or_default();
    log::info!("[READING] get_chapter took {:?}", t_db.elapsed());
    (translation_id, verses.into_iter().map(|v| (v.verse, v.text)).collect())
}

/// Handle reading mode. If it's active, test the transcript against the
/// expected verse. If direct detection just found a new verse, start or
/// restart reading mode. Returns `true` when reading mode handled the
/// transcript, which skips semantic handling.
#[expect(clippy::too_many_lines, reason = "sequential state-machine logic is clearer in one flow")]
fn check_reading_mode(app: &AppHandle, live: &Live, transcript: &str, direct_found: bool) -> bool {
    let rm_managed: &Mutex<ReadingMode> = app.state::<Mutex<ReadingMode>>().inner();

    // When direct detection finds a verse, maybe start or restart reading mode.
    // If reading mode is already on a book and chapter, don't jump to a
    // different book on a weak match. Bare numbers cause false positives, like
    // "verse 5" read as "Job 3:5", and those would hijack the reading session.
    if direct_found {
        let (verse_info, whole_chapter) = {
            let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
            let detector = lock_or_recover(&detector_state);
            (detector.recent_detections().front().cloned(), detector.named_whole_chapter())
        };

        if let Some(recent) = verse_info {
            // Confidence tells an explicit reference apart from a false positive.
            let detection_confidence = {
                let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
                let detector = lock_or_recover(&detector_state);
                // Direct detections are always high confidence.
                detector.recent_detections().front().map_or(0.0, |_| 0.95)
            };

            let should_start = {
                let rm = lock_or_recover(rm_managed);
                if !rm.is_active() && !rm.has_verses() {
                    true // Not active and nothing loaded, so start fresh
                } else if !rm.is_active() && rm.has_verses() {
                    // Paused. Restart on any new explicit reference.
                    true
                } else if rm.is_lost() {
                    true // An explicit reference finds the place again
                } else if rm.current_book() == recent.book_number
                    && rm.current_chapter() == recent.chapter {
                    false // Already tracking this book and chapter
                } else if rm.current_book() != recent.book_number
                    && detection_confidence >= 0.90 {
                    // A different book with high confidence is an explicit new
                    // reference, like "John 1:1" while reading Exodus. Restart.
                    true
                } else if rm.current_book() == recent.book_number {
                    // Same book, new chapter. The reader moved on.
                    true
                } else {
                    // A different book with low confidence is likely a false positive.
                    false
                }
            };

            if should_start {
                let (translation_id, verses) = load_chapter(app, recent.book_number, recent.chapter);
                let Some(mut rm) = reading_if_live(rm_managed, live) else {
                    return false;
                };
                let started = rm.start(
                    translation_id,
                    recent.book_number,
                    &recent.book_name,
                    recent.chapter,
                    recent.verse_start,
                    verses,
                );
                // Checking the old chapter would read this reference's numbers as its own.
                if !started {
                    return true;
                }

                // A chapter alone puts nothing on screen, so its first verse goes out when
                // it is read.
                let first = rm.named(transcript, whole_chapter);
                drop(rm);
                let Some(first) = first else { return false };
                emit_if_live(app, live, "reading_mode_verse", &first);
                follow_reading(app, &first);
                return true;
            }
        }
    }

    // Chapter navigation commands, like "let's go to chapter seven".
    {
        let chapter_change = {
            let Some(mut rm) = reading_if_live(rm_managed, live) else {
                return false;
            };
            if !rm.is_active() && !rm.has_verses() {
                None
            } else {
                log::info!("[READING] Checking chapter command for: {:?}", transcript);
                rm.check_chapter_command(transcript)
            }
        };

        if let Some(change) = chapter_change {
            let (translation_id, verses) = load_chapter(app, change.book_number, change.new_chapter);
            if let Some(advance) = enter_chapter(rm_managed, live, &change, translation_id, verses) {
                emit_if_live(app, live, "reading_mode_verse", &advance);
                follow_reading(app, &advance);
            }
            // Handled even when refused. The numbers aren't for the old chapter.
            return true;
        }
    }

    // Check for verse advancement. This also runs while paused (has_verses but
    // not active) so a "verse N" command can resume reading mode after a timeout.
    let advance = {
        let Some(mut rm) = reading_if_live(rm_managed, live) else {
            return false;
        };
        if !rm.is_active() && !rm.has_verses() {
            return false;
        }
        rm.check_transcript(transcript)
    };

    if let Some(advance) = advance {
        emit_if_live(app, live, "reading_mode_verse", &advance);
        follow_reading(app, &advance);
        return true;
    }

    false
}

/// "The next verse" steps on from the verse reading mode moved to, not the
/// last one said aloud.
fn follow_reading(app: &AppHandle, advance: &ReadingAdvance) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    lock_or_recover(&detector_state).follow_reading(advance.book_number, advance.chapter, advance.verse);
}

/// A Bible switch the voice asked for, as the frontend hears it. `revision`
/// orders it against switches made in the app, and the event carries the
/// session that heard it.
#[derive(serde::Serialize, Clone)]
struct TranslationSwitch {
    abbreviation: String,
    #[serde(flatten)]
    translation: ActiveTranslation,
}

/// A spoken Bible switch: its number, taken when it was heard, the session
/// that heard it, and the abbreviation it names.
type VoiceSwitch = (u64, Live, String);

/// Spoken Bible switches wait here and apply in order on one thread of their
/// own. The transcript loop hands a switch over and moves on, so it never
/// waits on `AppState`, and a switch is never dropped because something else
/// holds that lock.
static VOICE_SWITCHES: std::sync::OnceLock<std::sync::mpsc::Sender<VoiceSwitch>> =
    std::sync::OnceLock::new();

/// Start the thread that applies queued switches with `apply`, one at a time.
fn start_switcher(
    apply: impl Fn(u64, &Live, &str) + Send + 'static,
) -> std::sync::mpsc::Sender<VoiceSwitch> {
    let (tx, rx) = std::sync::mpsc::channel::<VoiceSwitch>();
    std::thread::Builder::new()
        .name("voice-bible-switch".into())
        .spawn(move || {
            for (revision, live, abbrev) in rx {
                apply(revision, &live, &abbrev);
            }
        })
        .expect("spawn the voice Bible switch thread");
    tx
}

/// Number a heard switch now and queue it. A switch made in the app after it
/// was heard gets a higher number, so it wins even if this one applies later.
fn hear_switch(switches: &std::sync::mpsc::Sender<VoiceSwitch>, live: &Live, abbrev: String) {
    let _ = switches.send((number_switch(), live.clone(), abbrev));
}

/// Make the translation with this abbreviation the active one as switch
/// `revision`, waiting for `AppState` if it is busy. Returns what it put in
/// force, or `None` if there is no such translation, the session that heard it
/// is over, or a newer switch went in first. The database is read with the
/// lock released.
fn apply_translation_switch(
    state: &Mutex<AppState>,
    live: &Live,
    revision: u64,
    abbrev: &str,
) -> Option<ActiveTranslation> {
    let _change = crate::state::bible_change();
    let db = lock_or_recover(state).bible_db.clone()?;
    let id = db
        .list_translations()
        .ok()?
        .into_iter()
        .find(|t| t.abbreviation == abbrev)?
        .id;
    switch_translation(&mut lock_or_recover(state), live, revision, id)
}

/// Handle voice translation commands like "read in NIV" or "switch to ESV".
/// The command only counts for the session that heard it (see
/// [`switch_translation`]), and its event carries that session.
fn check_translation_command(app: &AppHandle, live: &Live, transcript: &str) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    let Some(abbrev) = lock_or_recover(&detector_state).detect_translation_command(transcript)
    else {
        return;
    };
    let switches = VOICE_SWITCHES.get_or_init(|| {
        let app = app.clone();
        start_switcher(move |revision, live, abbrev| {
            let managed: State<'_, Mutex<AppState>> = app.state();
            match apply_translation_switch(&managed, live, revision, abbrev) {
                Some(translation) => {
                    log::info!(
                        "[STT] Voice command: switched to {abbrev} (id={})",
                        translation.translation_id
                    );
                    emit_tagged(&app, "translation_command", live.session, TranslationSwitch {
                        abbreviation: abbrev.to_string(),
                        translation,
                    });
                }
                None => log::info!("[STT] Voice command for {abbrev} changed nothing"),
            }
        })
    });
    hear_switch(switches, live, abbrev);
}

/// Set the active translation for a voice command as switch `revision`, but
/// only if the session that heard it is still the running one. The check is
/// under the state lock, which a stop or a new start also takes, so a command
/// from a capture the operator already stopped, or switched mics away from,
/// changes nothing. Returns `None` too when a newer switch is in force.
fn switch_translation(
    app_state: &mut AppState,
    live: &Live,
    revision: u64,
    id: i64,
) -> Option<ActiveTranslation> {
    let current =
        Arc::ptr_eq(&app_state.stt_active, &live.active) && live.active.load(Ordering::SeqCst);
    if !current {
        return None;
    }
    let won = app_state.apply_switch(revision, id);
    (won.revision == revision).then_some(won)
}

/// Why a session ended on its own, and the active translation once it did. A
/// voice command's event can come after `stt_ended`, and the frontend drops it
/// then, so the picker takes the translation from here.
#[derive(Clone, serde::Serialize)]
struct SttEnded {
    error: Option<String>,
    #[serde(flatten)]
    translation: ActiveTranslation,
}

/// Clear a session that ended on its own and return the active translation,
/// or None when a stop cleared it first. It runs under the state lock, like
/// [`stop_session`], so no voice command from this session can switch after.
fn end_session(app_state: &AppState, active: &AtomicBool) -> Option<ActiveTranslation> {
    active.swap(false, Ordering::SeqCst).then(|| app_state.active_translation())
}

/// Stop the transcription pipeline, both audio capture and the STT provider.
///
/// `session` is the frontend's id for the session it stops. Its start can
/// still be on its way here, and then it is refused when it arrives. `None` is
/// the boot stop (see [`stop_session`]). The stop always replies with the
/// active translation, even with nothing running.
#[tauri::command]
pub fn stop_transcription(
    state: State<'_, Mutex<AppState>>,
    detector: State<'_, Mutex<hark_detection::DirectDetector>>,
    session: Option<u64>,
) -> ActiveTranslation {
    log::info!("Transcription stop requested");
    let mut app_state = lock_or_recover(&state);
    let reply = stop_session(&mut app_state, session);
    // A verse held when the session stopped is not released into the next one.
    if !app_state.stt_active.load(Ordering::SeqCst) {
        lock_or_recover(&detector).reset();
    }
    reply
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_search_failure_is_reported_once_per_session() {
        let last = AtomicU64::new(u64::MAX);
        assert!(first_failure_this_session(&last, 3));
        assert!(!first_failure_this_session(&last, 3));
        assert!(first_failure_this_session(&last, 4));
    }

    #[test]
    fn an_apostrophe_sentence_finds_a_verse_but_stays_below_auto_queue() {
        let (db, _file) = hark_bible::testing::bible_with_words(&[(1, "KJV")]);
        let rows = word_hits(Some(Arc::new(db)), "It's how God so loved the world", 1);
        assert!(!rows.is_empty(), "a contraction must not hide the verse");
        let said = "It's how God so loved the world";
        let out = hark_detection::hybrid::combine_semantic(said, &rows, vec![], 0);
        assert!(out.iter().all(|d| d.confidence < 0.80), "{out:?}");
    }

    fn flags() -> (Arc<AtomicBool>, Arc<AtomicBool>) {
        (Arc::new(AtomicBool::new(true)), Arc::new(AtomicBool::new(true)))
    }

    fn frame_at(level: f32) -> AudioFrame {
        AudioFrame {
            samples: std::array::from_fn(|i| if i % 2 == 0 { level } else { -level }),
            timestamp_ms: 0,
        }
    }

    /// Feeds `ms` of frames 20 ms apart, from `from` ms after `start`. Each is turned away by
    /// a full channel, as a voice at 0.05, when `lose` holds. Returns each notice and its ms.
    fn run(
        dropped: &mut Dropped,
        start: Instant,
        from: u64,
        ms: u64,
        lose: bool,
    ) -> Vec<(u64, String)> {
        let voice = frame_at(0.05);
        (from..from + ms)
            .step_by(20)
            .filter_map(|at| {
                let now = start + Duration::from_millis(at);
                Some((at, dropped.frame(0, lose.then_some(&voice), now)?))
            })
            .collect()
    }

    #[test]
    fn one_stall_is_told_once_when_it_ends_with_how_long_it_was() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(run(&mut dropped, start, 0, 5000, true), []);
        let told = run(&mut dropped, start, 5000, 5000, false);
        assert_eq!(told, [(6980, audio_behind(true, 5000))]);
        assert!(told[0].1.contains("about 5 seconds"), "{}", told[0].1);
    }

    #[test]
    fn a_loss_that_never_stops_is_told_after_ten_seconds_then_each_minute_with_its_length() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let told = run(&mut dropped, start, 0, 180_000, true);
        let said = |at: u64| (at, audio_behind(true, at));
        assert_eq!(told, [said(10_000), said(70_000), said(130_000)]);
        assert_eq!(dropped.tell(), Some(audio_behind(true, 180_000)), "the whole stall at stop");
    }

    /// Skips `ms` once every `every_ms` for `count` times, with frames in between, and
    /// returns each notice and its ms.
    fn skip_every(dropped: &mut Dropped, every_ms: u64, ms: u64, count: u64) -> Vec<(u64, String)> {
        let start = Instant::now();
        (0..count)
            .flat_map(|n| {
                let at = n * every_ms;
                let skip = dropped.frame(ms, None, start + Duration::from_millis(at));
                let after = run(dropped, start, at + 20, every_ms - 20, false);
                skip.map(|said| (at, said)).into_iter().chain(after)
            })
            .collect()
    }

    #[test]
    fn small_losses_a_minute_or_more_apart_add_up() {
        let mut dropped = Dropped::new("deepgram");
        // The capture skips 0.48 s once a minute: never one loss worth telling, but it adds up.
        // The first notice has 0.96 s. The next waits five minutes and has 2.4 s.
        let told = skip_every(&mut dropped, 60_000, 480, 7);
        let first = audio_behind(false, 960);
        assert_eq!(told, [(62_000, first), (362_000, audio_behind(false, 2400))]);
        assert_eq!(dropped.tell(), None, "nothing left at stop");
    }

    /// The seconds a list of notices add up to.
    fn seconds(told: &[(u64, String)]) -> u64 {
        told.iter()
            .map(|(_, said)| said.split_whitespace().find_map(|w| w.parse::<u64>().ok()).unwrap())
            .sum()
    }

    #[test]
    fn a_trickle_is_told_every_few_minutes_with_what_it_added_up_to() {
        let mut dropped = Dropped::new("deepgram");
        // 0.16 s skipped every 20 s for 90 minutes is 43.2 s lost. No single loss is big, so
        // it is told once every five minutes, each time with what it came to.
        let told = skip_every(&mut dropped, 20_000, 160, 270);
        assert!(told.len() <= 18, "{} notices", told.len());
        assert!(told.windows(2).all(|pair| pair[1].0 - pair[0].0 >= 300_000), "{told:?}");
        // Each notice rounds its 2.4 s down to 2, so the total reads a few seconds short.
        let rest = dropped.tell().into_iter().map(|said| (0, said)).collect::<Vec<_>>();
        let seconds = seconds(&told) + seconds(&rest);
        assert!((34..=43).contains(&seconds), "told {seconds} s of 43.2 s");
    }

    #[test]
    fn short_losses_close_together_are_told_within_a_minute_once_they_add_up() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(1500, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // Then 0.7 s every 5 s, each too short to tell soon on its own: 3 s gathers by 25 s.
        let told: Vec<(u64, String)> = (1..=16)
            .flat_map(|n| {
                let at = n * 5000;
                let skip = dropped.frame(700, None, start + Duration::from_millis(at));
                skip.map(|said| (at, said)).into_iter().chain(run(
                    &mut dropped,
                    start,
                    at + 20,
                    4980,
                    false,
                ))
            })
            .collect();
        assert_eq!(told.first().map(|(at, _)| *at), Some(62_000), "{told:?}");
        assert!(seconds(&told[..1]) >= 6, "{told:?}");
    }

    #[test]
    fn the_mic_is_lost_once_no_frame_has_come_for_two_seconds() {
        let (_capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut reading, mut dropped) = (Reading::new(), Dropped::new("deepgram"));
        let wait = Duration::from_millis(10);
        let mut quiet_for = |ms| {
            reading.last_frame_at = Instant::now().checked_sub(Duration::from_millis(ms)).unwrap();
            pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &|_| ())
        };
        assert_eq!(quiet_for(0), Pumped::Quiet);
        assert_eq!(quiet_for(1900), Pumped::Quiet);
        assert_eq!(quiet_for(2100), Pumped::MicQuiet);
    }

    #[test]
    fn frames_that_arrive_while_a_notice_goes_out_keep_the_mic() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        reading.last_frame_at = Instant::now().checked_sub(Duration::from_secs(3)).unwrap();
        // The thread stalls telling the loss, and the capture's frames queue up meanwhile.
        let say = |_: String| capture.send(frame_at(0.05)).unwrap();
        let wait = Duration::from_millis(10);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(pumped, Pumped::Quiet, "a frame is waiting, so the mic is still here");
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(pumped, Pumped::Frame);
    }

    #[test]
    fn a_held_up_thread_reads_its_queue_and_counts_what_the_capture_skipped() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(64);
        let (tx, _speech) = tokio::sync::mpsc::channel(128);
        let (mut reading, mut dropped) = (Reading::new(), Dropped::new("deepgram"));
        let stamped = |ms| AudioFrame { timestamp_ms: ms, ..frame_at(0.05) };
        // Held up 2.5 s: the capture filled the 1.28 s queue, then skipped 1.22 s.
        reading.last_frame_at = Instant::now().checked_sub(Duration::from_millis(2500)).unwrap();
        (0..64).for_each(|n| capture.send(stamped(n * 20)).unwrap());
        assert!(capture.try_send(stamped(1280)).is_err(), "the queue is full");
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let mut pump_once = || pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert!((0..64).all(|_| pump_once() == Pumped::Frame), "the queue is read, not dropped");
        capture.send(stamped(2500)).unwrap();
        assert_eq!(pump_once(), Pumped::Frame);
        assert_eq!(pump_once(), Pumped::Quiet, "a frame was just read, so the mic is still here");
        let ended = Instant::now() + Duration::from_secs(3);
        assert_eq!(dropped.frame(0, None, ended), Some(audio_behind(false, 1220)));
    }

    #[test]
    fn a_later_notice_of_a_stall_keeps_what_its_first_notice_counted() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(dropped.frame(1500, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // 3.5 s more waits out the minute, then a 12 s stall begins.
        for n in 1..=5 {
            assert_eq!(dropped.frame(700, None, start + Duration::from_secs(n * 5)), None);
        }
        let mut told = run(&mut dropped, start, 62_000, 12_000, true);
        told.extend(run(&mut dropped, start, 74_000, 3000, false));
        let seconds: Vec<u64> =
            told.iter().map(|(_, said)| seconds(&[(0, said.clone())])).collect();
        assert_eq!(seconds, [14, 16], "{told:?}");
    }

    #[test]
    fn a_loss_under_a_second_waits_five_minutes_after_a_notice() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        assert_eq!(dropped.frame(500, None, start + Duration::from_secs(20)), None);
        assert_eq!(run(&mut dropped, start, 20_020, 280_000, false), []);
        let told = run(&mut dropped, start, 300_020, 4000, false);
        assert_eq!(told, [(302_000, audio_behind(false, 500))]);
    }

    /// Skips `ms` once every `every_ms` for ten minutes. Returns each notice and its ms, and
    /// what was left to tell at stop.
    fn ten_minutes_of(ms: u64, every_ms: u64) -> (Vec<(u64, String)>, u64) {
        let mut dropped = Dropped::new("deepgram");
        let told = skip_every(&mut dropped, every_ms, ms, 600_000 / every_ms);
        let rest = dropped.tell().map_or(0, |said| seconds(&[(0, said)]));
        (told, rest)
    }

    #[test]
    fn big_stalls_over_and_over_are_told_once_a_minute() {
        // 2 s every 4.1 s, 2 s every 10 s, and 1.2 s every 4.2 s, for ten minutes.
        let cases = [(2000, 4100, 292_000), (2000, 10_000, 120_000), (1200, 4200, 171_600)];
        for (ms, every_ms, total_ms) in cases {
            let (told, rest) = ten_minutes_of(ms, every_ms);
            assert!(told.len() <= 11, "{ms} ms every {every_ms}: {} notices", told.len());
            assert!(told.windows(2).all(|pair| pair[1].0 - pair[0].0 >= 60_000), "{told:?}");
            let said = seconds(&told) + rest;
            assert!(said.abs_diff(total_ms / 1000) <= told.len() as u64, "{said} s of {total_ms}");
        }
    }

    #[test]
    fn the_first_big_loss_after_a_quiet_minute_is_told_as_it_ends() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        let told = [
            dropped.frame(2000, None, start + Duration::from_secs(300)),
            run(&mut dropped, start, 300_020, 4000, false).pop().map(|(_, said)| said),
        ];
        assert_eq!(told, [None, Some(audio_behind(false, 2000))]);
    }

    #[test]
    fn a_second_lost_soon_after_a_notice_is_told_within_a_minute() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // 1.9 s is lost at 10 s: told with the next minute, not after five.
        assert_eq!(dropped.frame(1900, None, start + Duration::from_secs(10)), None);
        let told = run(&mut dropped, start, 10_020, 60_000, false);
        assert_eq!(told, [(62_000, audio_behind(false, 1900))]);
    }

    #[test]
    fn a_second_and_a_half_after_a_long_stall_is_told_within_a_minute() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        let mut told = run(&mut dropped, start, 0, 30_000, true);
        told.extend(run(&mut dropped, start, 30_000, 3000, false));
        let last = told.last().map(|(at, _)| *at).unwrap();
        // The stall ended and was told at once. 1.5 s is lost 20 s later.
        assert_eq!(dropped.frame(1500, None, start + Duration::from_millis(last + 20_000)), None);
        let after = last + 20_020;
        let told = run(&mut dropped, start, after, 60_000, false);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].0 - last <= 62_000, "told {} ms after the stall", told[0].0 - last);
    }

    #[test]
    fn a_stall_just_over_ten_seconds_is_told_at_ten_and_in_full_as_it_ends() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let mut told = run(&mut dropped, start, 0, 12_000, true);
        told.extend(run(&mut dropped, start, 12_000, 3000, false));
        let at: Vec<u64> = told.iter().map(|(at, _)| *at).collect();
        assert_eq!(at, [10_000, 13_980], "{told:?}");
        // The second replaces the first in the island, so it gives the whole stall.
        assert!(told[1].1.contains("about 12 seconds"), "{}", told[1].1);
    }

    #[test]
    fn a_pause_inside_a_whisper_stall_does_not_split_it() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let room = frame_at(0.003);
        assert_eq!(run(&mut dropped, start, 0, 2000, true), []);
        // The preacher pauses for 3 s while the channel stays full.
        for at in (2000..5000).step_by(20) {
            let now = start + Duration::from_millis(at);
            assert_eq!(dropped.frame(0, Some(&room), now), None);
        }
        assert_eq!(run(&mut dropped, start, 5000, 2000, true), []);
        let told = run(&mut dropped, start, 7000, 3000, false);
        assert_eq!(told, [(8980, audio_behind(true, 4000))]);
    }

    #[test]
    fn a_big_loss_soon_after_a_notice_waits_for_the_minute_to_be_over() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        assert_eq!(run(&mut dropped, start, 20_000, 5000, true), []);
        assert_eq!(run(&mut dropped, start, 25_000, 30_000, false), []);
        let told = run(&mut dropped, start, 55_000, 10_000, false);
        assert_eq!(told, [(62_000, audio_behind(false, 5000))]);
    }

    #[test]
    fn a_long_stall_soon_after_a_notice_is_told_at_ten_seconds() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        let told = run(&mut dropped, start, 20_000, 15_000, true);
        assert_eq!(told.first().map(|(at, _)| *at), Some(30_000), "{told:?}");
    }

    #[test]
    fn seconds_lost_are_rounded_to_the_nearest_and_never_zero() {
        assert!(audio_behind(false, 300).contains("about 1 second of the sermon was lost"));
        assert!(audio_behind(false, 1020).contains("about 1 second of the sermon was lost"));
        assert!(audio_behind(false, 1500).contains("about 2 seconds of the sermon were lost"));
        assert!(audio_behind(true, 1499).contains("about 1 second of the sermon wasn't"));
    }

    #[test]
    fn a_dropped_breath_or_room_tone_is_not_told() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let room = frame_at(0.003);
        for at in 0..3000 {
            let now = start + Duration::from_millis(at * 20);
            assert_eq!(dropped.frame(0, Some(&room), now), None);
        }
        assert_eq!(run(&mut dropped, start, 60_000, 480, true), [], "0.48 s is a breath");
        assert_eq!(run(&mut dropped, start, 60_480, 3000, false), []);
        assert_eq!(dropped.tell(), None, "nor told at stop");
        // One more frame makes 0.5 s, told once it ends.
        let told = run(&mut dropped, start, 70_000, 20, true);
        assert_eq!([told, run(&mut dropped, start, 70_020, 3000, false)].concat().len(), 1);
    }

    #[test]
    fn everything_deepgram_turns_away_counts() {
        // Deepgram's channel fills only after a 10 s stall, worth telling whatever it held.
        let silence = frame_at(0.0);
        let told = |provider| {
            let start = Instant::now();
            let mut dropped = Dropped::new(provider);
            for at in 0..25 {
                let _ = dropped.frame(0, Some(&silence), start + Duration::from_millis(at * 20));
            }
            run(&mut dropped, start, 500, 3000, false).len()
        };
        assert_eq!(told("deepgram"), 1);
        assert_eq!(told("whisper"), 0, "Whisper's gate would have dropped it anyway");
    }

    #[test]
    fn a_small_loss_still_waiting_is_told_when_listening_stops() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(run(&mut dropped, start, 0, 1000, true), []);
        assert_eq!(run(&mut dropped, start, 1000, 3000, false).len(), 1);
        // 1 s more is lost soon after, which waits, then the operator stops.
        assert_eq!(run(&mut dropped, start, 10_000, 1000, true), []);
        assert_eq!(run(&mut dropped, start, 11_000, 3000, false), []);
        assert_eq!(dropped.tell(), Some(audio_behind(true, 1000)));
        assert_eq!(dropped.tell(), None, "told once");
    }

    #[test]
    fn the_advice_follows_the_larger_cause() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        // A little speech next to a long capture skip blames the busy computer, not the model.
        assert_eq!(run(&mut dropped, start, 0, 20, true), []);
        assert_eq!(dropped.frame(2000, None, start + Duration::from_millis(20)), None);
        let told = run(&mut dropped, start, 40, 3000, false);
        assert_eq!(told, [(2020, audio_behind(false, 2020))]);
    }

    #[test]
    fn forwarding_counts_turned_away_and_skipped_audio() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut dropped = Dropped::new("deepgram");
        let mut next_ms = 0;
        let start = Instant::now();
        let mut send = |at_ms| {
            let frame = AudioFrame { timestamp_ms: at_ms, ..frame_at(0.05) };
            forward(&tx, &mut next_ms, &mut dropped, frame, start + Duration::from_millis(at_ms))
        };
        // The first frame fills the channel and the next 24 are turned away: 0.48 s. Then
        // the capture skips 1.5 s, and the frame after the gap is turned away too.
        assert_eq!((0..25).filter_map(|n| send(n * 20)).count(), 0);
        assert_eq!(send(2000), None, "still going");
        assert_eq!(dropped.tell(), Some(audio_behind(false, 2000)));
        assert_eq!(rx.try_recv().map(|frame| frame.timestamp_ms), Ok(0));
    }

    #[test]
    fn a_jump_in_the_capture_clock_is_audio_lost() {
        let mut next = 0;
        let gaps: Vec<u64> =
            [0, 20, 40, 100, 120].iter().map(|&at| capture_gap(&mut next, at)).collect();
        assert_eq!(gaps, [0, 0, 0, 40, 0]);
        // Frames the capture skipped are gone whatever they held, so a long gap is told.
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false), [(2000, audio_behind(false, 600))]);
    }

    /// A loss that has already ended, told or not: 1.5 s skipped 5 s ago.
    fn ended_loss() -> Dropped {
        let mut dropped = Dropped::new("deepgram");
        let ago = Instant::now().checked_sub(Duration::from_secs(5)).unwrap();
        assert_eq!(dropped.frame(1500, None, ago), None);
        dropped
    }

    #[test]
    fn a_loss_that_ended_is_told_while_no_frames_arrive() {
        let (_capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(pumped, Pumped::Quiet);
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!((pumped, said.borrow().len()), (Pumped::Quiet, 1), "told once");
    }

    #[test]
    fn a_frame_is_seen_then_forwarded_and_a_dropped_sender_reports_closed() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, mut speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        let wait = Duration::from_millis(10);
        capture.send(frame_at(0.05)).unwrap();
        let seen = std::cell::Cell::new(false);
        let on_frame = |_: &AudioFrame| seen.set(true);
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, on_frame, &say);
        assert_eq!((pumped, seen.get()), (Pumped::Frame, true));
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)], "a frame tells an ended loss");
        assert!(speech.try_recv().is_ok(), "the frame went on to the provider");
        drop(capture);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &|_| ());
        assert_eq!(pumped, Pumped::Closed);
    }

    #[test]
    fn loss_still_waiting_when_the_capture_closes_is_told_at_stop() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let now = Instant::now();
        let ago = |secs| now.checked_sub(Duration::from_secs(secs)).unwrap();
        let mut dropped = Dropped::new("deepgram");
        // A notice went out 3 s ago, so this 1.5 s, lost 1 s ago, waits for the minute.
        assert_eq!(dropped.frame(600, None, ago(5)), None);
        assert!(dropped.frame(0, None, ago(3)).is_some());
        assert_eq!(dropped.frame(1500, None, ago(1)), None);
        drop(capture);
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let pumped = pump(&rx, wait, &tx, &mut Reading::new(), &mut dropped, |_| (), &say);
        assert_eq!((pumped, said.borrow().len()), (Pumped::Closed, 0));
        tell_at_stop(&mut dropped, &say);
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
    }

    #[test]
    fn a_loss_that_ended_is_told_while_capture_is_being_rebuilt() {
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let mut dropped = ended_loss();
        pause_before_retry(&mut dropped, &say, Duration::from_millis(1));
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
    }

    #[test]
    fn mic_is_back_only_once_a_frame_arrives() {
        let mut mic = MicWatch::new(1);
        assert!(mic.frame().is_none(), "frames before any loss report nothing");
        assert!(mic.lose().is_some(), "the first loss is reported");
        // Capture reopens but stays silent, then is dropped again. No new
        // loss is reported, and nothing said the mic was back.
        assert!(mic.lose().is_none());
        assert!(
            mic.frame().is_some(),
            "the first frame after the loss reports the mic back"
        );
        assert!(mic.frame().is_none());
        assert!(mic.lose().is_some(), "a later loss is reported again");
    }

    #[test]
    fn failed_setup_releases_the_session() {
        let (stt, audio) = flags();
        drop(Reservation::new(&stt, &audio));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn detection_events_carry_their_session() {
        let json = serde_json::to_value(Tagged {
            session: 7,
            data: vec![1, 2],
        })
        .unwrap();
        assert_eq!(json, serde_json::json!({ "session": 7, "data": [1, 2] }));
    }

    fn reading_john_3() -> Mutex<ReadingMode> {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 43, "John", 3, 1, vec![(1, "a".into()), (2, "b".into())]));
        Mutex::new(rm)
    }

    fn to_john_4() -> ChapterChange {
        ChapterChange {
            book_number: 43,
            book_name: "John".into(),
            new_chapter: 4,
            start_verse: Some(2),
        }
    }

    fn john_4() -> Vec<(i32, String)> {
        vec![(1, "first".into()), (2, "second".into())]
    }

    #[test]
    fn a_chapter_command_moves_the_cursor_while_live() {
        let rm = reading_john_3();
        let live = Live { active: Arc::new(AtomicBool::new(true)), session: 1 };

        let advance = enter_chapter(&rm, &live, &to_john_4(), 3, john_4()).unwrap();

        assert_eq!(advance.reference, "John 4:2");
        assert_eq!(advance.verse_text, "second");
        assert_eq!(advance.translation_id, 3);
        assert_eq!(lock_or_recover(&rm).current_chapter(), 4);
    }

    #[test]
    fn a_chapter_command_for_a_missing_or_blank_verse_shows_nothing() {
        let live = Live { active: Arc::new(AtomicBool::new(true)), session: 1 };
        let chapters = [
            vec![(1, "first".to_string())],
            vec![(1, "first".into()), (3, "third".into())],
            vec![(1, "first".into()), (2, "  ".into()), (3, "third".into())],
            vec![],
        ];
        for verses in chapters {
            let rm = reading_john_3();

            assert_eq!(enter_chapter(&rm, &live, &to_john_4(), 3, verses.clone()), None, "{verses:?}");

            let mut cursor = lock_or_recover(&rm);
            assert_eq!((cursor.current_chapter(), cursor.current_verse()), (3, Some(1)));
            // The speaker is in John 4, so a verse number isn't one in John 3.
            assert_eq!(cursor.check_transcript("verse 2"), None, "{verses:?}");
        }
    }

    #[test]
    fn a_chapter_without_a_verse_opens_at_the_first_one_it_has() {
        let live = Live { active: Arc::new(AtomicBool::new(true)), session: 1 };
        let rm = reading_john_3();
        let change = ChapterChange { start_verse: None, ..to_john_4() };
        let verses = vec![(1, String::new()), (2, "second".into()), (3, "third".into())];

        let advance = enter_chapter(&rm, &live, &change, 3, verses).unwrap();

        assert_eq!(advance.reference, "John 4:2");
        assert_eq!((advance.verse, advance.verse_text.as_str()), (2, "second"));
        assert_eq!(lock_or_recover(&rm).current_verse(), Some(2));
    }

    #[test]
    fn a_stopped_worker_leaves_the_cursor_alone() {
        let rm = reading_john_3();
        // The stop landed while this worker was looking up the chapter.
        let live = Live { active: Arc::new(AtomicBool::new(false)), session: 1 };

        assert!(enter_chapter(&rm, &live, &to_john_4(), 3, john_4()).is_none());
        assert_eq!(lock_or_recover(&rm).current_chapter(), 3);
        assert!(reading_if_live(&rm, &live).is_none());
    }

    #[test]
    fn a_new_session_starts_without_the_last_cursor() {
        let rm = reading_john_3();
        reset_reading(&rm);
        let cursor = lock_or_recover(&rm);
        assert!(!cursor.is_active());
        assert!(!cursor.has_verses());
    }

    #[test]
    fn a_translation_command_switches_while_its_session_runs() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live { active: app_state.stt_active.clone(), session: 1 };

        assert!(switch_translation(&mut app_state, &live, number_switch(), 3).is_some());
        assert_eq!(app_state.active_translation_id, 3);
    }

    #[test]
    fn a_stop_that_lands_before_its_start_keeps_the_mic_closed() {
        let mut app_state = AppState::new();
        // The stop for session 5 arrives while its start is still queued.
        stop_session(&mut app_state, Some(5));

        assert_eq!(reserve_session(&mut app_state, 5).err().as_deref(), Some(STOPPED_WHILE_STARTING));
        assert!(!app_state.stt_active.load(Ordering::SeqCst));
        assert!(!app_state.audio_active.load(Ordering::SeqCst));

        // The next session starts as normal, and its own stop reaches it.
        let (stt, audio) = reserve_session(&mut app_state, 6).unwrap();
        assert!(stt.load(Ordering::SeqCst));
        stop_session(&mut app_state, Some(7));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn a_reloaded_webview_can_start_with_lower_ids() {
        let mut app_state = AppState::new();
        stop_session(&mut app_state, Some(900));
        // The boot stop of the new webview replaces the old id.
        stop_session(&mut app_state, None);
        assert!(reserve_session(&mut app_state, 11).is_ok());
    }

    #[test]
    fn a_boot_stop_stops_a_session_from_the_last_webview() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 900).unwrap();
        stop_session(&mut app_state, None);
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_stop_from_an_older_session_leaves_the_running_one_alone() {
        let mut app_state = AppState::new();
        // Session 6 was stopped by id 7, and session 8 is running when a
        // duplicate stop for id 7 finally arrives.
        reserve_session(&mut app_state, 6).unwrap();
        stop_session(&mut app_state, Some(7));
        let (stt, audio) = reserve_session(&mut app_state, 8).unwrap();

        // The late stop is not an error: it replies, and changes nothing.
        assert_eq!(stop_session(&mut app_state, Some(7)), app_state.active_translation());
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
        assert_eq!(app_state.stt_stopped_through, 7);

        // Its own stop still works.
        stop_session(&mut app_state, Some(9));
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_stop_never_moves_the_stopped_id_back() {
        let mut app_state = AppState::new();
        stop_session(&mut app_state, Some(9));
        // A duplicate stop for 7 lands after the stop for 9, with nothing running.
        stop_session(&mut app_state, Some(7));
        assert_eq!(app_state.stt_stopped_through, 9);
        // A start for 8, sent before the stop for 9, stays refused.
        assert_eq!(reserve_session(&mut app_state, 8).err().as_deref(), Some(STOPPED_WHILE_STARTING));
    }

    #[test]
    fn every_translation_change_bumps_the_revision() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live { active: app_state.stt_active.clone(), session: 1 };

        // The picker, then a voice command, then the picker back to the first one.
        let picked = app_state.apply_switch(number_switch(), 2);
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        let back = app_state.apply_switch(number_switch(), 2);
        assert_eq!(picked.translation_id, 2);
        assert_eq!(voiced.translation_id, 3);
        assert_eq!(back.translation_id, 2);
        assert!(picked.revision < voiced.revision && voiced.revision < back.revision);
        let json = serde_json::to_value(back).unwrap();
        assert_eq!(json, serde_json::json!({ "translation_id": 2, "revision": back.revision }));
    }

    #[test]
    fn a_translation_command_from_a_stopped_session_changes_nothing() {
        let mut app_state = AppState::new();
        let old = Live { active: Arc::new(AtomicBool::new(true)), session: 1 };
        app_state.stt_active = old.active.clone();
        // The operator switched mics: the old capture stopped and a new one started.
        old.active.store(false, Ordering::SeqCst);
        app_state.stt_active = Arc::new(AtomicBool::new(true));

        assert!(switch_translation(&mut app_state, &old, number_switch(), 3).is_none());
        assert_eq!(app_state.active_translation(), ActiveTranslation { translation_id: 1, revision: 0 });
    }

    #[test]
    fn a_translation_command_needs_the_current_session_not_just_a_running_flag() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let other = Live { active: Arc::new(AtomicBool::new(true)), session: 1 };

        assert!(switch_translation(&mut app_state, &other, number_switch(), 3).is_none());
        assert_eq!(app_state.active_translation_id, 1);

        assert_eq!(app_state.active_translation_id, 1);
    }

    #[test]
    fn a_stop_replies_with_a_translation_its_session_switched_to() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 2).unwrap();
        let live = Live { active: stt, session: 2 };

        // "read in NIV" lands just before the mic switch stops this session.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        assert_eq!(stop_session(&mut app_state, Some(3)), voiced);

        // Nothing from the stopped session can switch after the reply.
        assert!(switch_translation(&mut app_state, &live, number_switch(), 5).is_none());
        assert_eq!(app_state.active_translation_id, 3);
    }

    #[test]
    fn a_stop_after_the_session_ended_on_its_own_still_replies_with_the_translation() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 2).unwrap();
        let live = Live { active: stt, session: 2 };

        // "read in NIV", then the provider ends just as the operator presses
        // Stop. The webview drops stt_ended once its stop has begun.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        assert!(end_session(&app_state, &live.active).is_some());

        let reply = stop_session(&mut app_state, Some(3));
        assert_eq!(reply, ActiveTranslation { translation_id: 3, revision: voiced.revision });
        let json = serde_json::to_value(reply).unwrap();
        assert_eq!(json, serde_json::json!({ "translation_id": 3, "revision": voiced.revision }));
    }

    #[test]
    fn an_ended_session_carries_a_translation_it_switched_to() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live { active: app_state.stt_active.clone(), session: 1 };

        // "read in NIV" lands just before the provider dies.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        let translation = end_session(&app_state, &live.active).unwrap();
        let json = serde_json::to_value(SttEnded { error: Some("closed".into()), translation })
            .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "error": "closed", "translation_id": 3, "revision": voiced.revision })
        );

        // Nothing from the ended session can switch after it, and a second end
        // (or a stop that got there first) sends nothing.
        assert!(switch_translation(&mut app_state, &live, number_switch(), 5).is_none());
        assert_eq!(end_session(&app_state, &live.active), None);
    }

    #[test]
    fn a_voice_switch_waits_for_a_busy_state_instead_of_dropping() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::new(db));
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let live = Live { active: Arc::clone(&state.lock().unwrap().stt_active), session: 1 };
        live.active.store(true, Ordering::SeqCst);
        let switches = start_switcher({
            let state = Arc::clone(&state);
            move |revision, live, abbrev| {
                let _ = done_tx.send(
                    apply_translation_switch(&state, live, revision, abbrev).map(|w| w.translation_id),
                );
            }
        });
        // Something else, such as a search, holds AppState when the switch is heard.
        let busy = state.lock().unwrap();
        hear_switch(&switches, &live, "NIV".into());
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        drop(busy);
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(5)).unwrap(), Some(2));
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
        // Switches apply in the order they were heard.
        hear_switch(&switches, &live, "KJV".into());
        hear_switch(&switches, &live, "NIV".into());
        hear_switch(&switches, &live, "XYZ".into());
        let got: Vec<_> = (0..3)
            .map(|_| done_rx.recv_timeout(Duration::from_secs(5)).unwrap())
            .collect();
        assert_eq!(got, [Some(1), Some(2), None]);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
    }

    #[test]
    fn a_switch_made_after_a_voice_switch_was_heard_wins_though_the_voice_one_applies_later() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let db = Arc::new(db);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::clone(&db));
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let live = Live { active: Arc::clone(&state.lock().unwrap().stt_active), session: 1 };
        live.active.store(true, Ordering::SeqCst);
        let switches = start_switcher({
            let state = Arc::clone(&state);
            move |revision, live, abbrev| {
                let _ = done_tx.send(apply_translation_switch(&state, live, revision, abbrev));
            }
        });
        // The database is busy, so the first spoken switch is stuck checking
        // its name, and the second one waits in the queue behind it.
        let scan = db.hold_connection();
        hear_switch(&switches, &live, "NIV".into());
        std::thread::sleep(Duration::from_millis(100));
        hear_switch(&switches, &live, "KJV".into());
        // Then the operator picks NIV in the app.
        let (click_tx, click_rx) = std::sync::mpsc::channel();
        std::thread::spawn({
            let state = Arc::clone(&state);
            move || {
                let _ = click_tx.send(crate::commands::bible::switch_translation(&state, 2));
            }
        });
        std::thread::sleep(Duration::from_millis(100));
        drop(scan);
        let click = click_rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        for _ in 0..2 {
            done_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        // The pick came after both spoken switches were heard, so it stays.
        assert_eq!(click.translation_id, 2);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
    }

    #[test]
    fn provider_status_events_carry_their_session() {
        let ended = serde_json::to_value(Tagged {
            session: 3,
            data: Some("socket closed".to_string()),
        })
        .unwrap();
        assert_eq!(ended, serde_json::json!({ "session": 3, "data": "socket closed" }));

        let status = |event: &TranscriptEvent| {
            provider_status(4, event).map(|(name, payload)| {
                (name, serde_json::to_value(payload).unwrap())
            })
        };
        assert_eq!(
            status(&TranscriptEvent::Connected),
            Some(("stt_connected", serde_json::json!({ "session": 4, "data": null })))
        );
        assert_eq!(
            status(&TranscriptEvent::Disconnected),
            Some(("stt_disconnected", serde_json::json!({ "session": 4, "data": null })))
        );
        assert_eq!(
            status(&TranscriptEvent::Error("bad key".into())),
            Some(("stt_error", serde_json::json!({ "session": 4, "data": "bad key" })))
        );
        assert_eq!(status(&TranscriptEvent::SpeechStarted), None);
    }

    #[test]
    fn lost_speech_and_a_late_start_leave_the_status_alone() {
        let missed = TranscriptEvent::Missed("some speech was lost".into());
        let late = TranscriptEvent::Late("words come late".into());
        assert_eq!(provider_status(4, &missed), None);
        assert_eq!(provider_status(4, &late), None);
    }

    #[cfg(feature = "whisper")]
    fn new_slot() -> Arc<hark_stt::WorkerSlot> {
        Arc::default()
    }

    #[cfg(feature = "whisper")]
    #[tokio::test]
    async fn a_start_waits_for_the_old_whisper_worker_to_end() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let guard = slot.try_take().unwrap();
        let release = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            drop(guard);
        });
        let started = Instant::now();
        let taken = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert!(taken.is_ok());
        assert!(started.elapsed() >= Duration::from_millis(100), "it did not wait");
        release.await.unwrap();
        assert!(slot.try_take().is_none(), "the start holds the slot");
        drop(taken);
        assert!(slot.try_take().is_some());
    }

    #[cfg(feature = "whisper")]
    #[tokio::test]
    async fn a_start_refuses_in_plain_words_when_the_old_worker_never_ends() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let _stuck = slot.try_take().unwrap();
        let waited = wait_for_old_worker(&slot, &active, Duration::from_millis(120)).await;
        assert_eq!(waited.err(), Some(OLD_WORKER_STILL_RUNNING.to_string()));
        active.store(false, Ordering::SeqCst);
        let waited = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert_eq!(waited.err(), Some(STOPPED_WHILE_STARTING.to_string()));
    }

    #[cfg(feature = "whisper")]
    #[tokio::test]
    async fn a_session_stopped_before_its_task_ran_takes_no_slot_and_loads_nothing() {
        let slot = new_slot();
        let active = AtomicBool::new(false);
        let waited = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert_eq!(waited.err(), Some(STOPPED_WHILE_STARTING.to_string()));
        assert!(slot.try_take().is_some(), "the slot was taken");
    }

    #[cfg(feature = "whisper")]
    #[tokio::test]
    async fn two_starts_that_both_see_a_free_slot_cannot_both_take_it() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let first = wait_for_old_worker(&slot, &active, Duration::from_millis(150));
        let second = wait_for_old_worker(&slot, &active, Duration::from_millis(150));
        let (first, second) = tokio::join!(first, second);
        // One got the slot. The other waited out its limit and was refused.
        assert_eq!(u8::from(first.is_ok()) + u8::from(second.is_ok()), 1);
    }

    #[test]
    fn falling_behind_gives_advice_that_fits_the_provider() {
        let start = Instant::now();
        let told = |provider: &str, lose: bool| {
            let mut dropped = Dropped::new(provider);
            if !lose {
                assert_eq!(dropped.frame(600, None, start), None);
            }
            let mut said = run(&mut dropped, start, 0, 1000, lose);
            said.extend(run(&mut dropped, start, 1000, 3000, false));
            assert_eq!(said.len(), 1, "{provider}: {said:?}");
            said.remove(0).1
        };
        // Whisper's full channel means the model is too slow.
        assert!(told("whisper", true).contains("smaller model"));
        // Deepgram's reader never waits on the network, so its full channel, like a capture
        // skip for either provider, means a busy computer.
        let said = told("deepgram", true);
        assert!(said.contains("too busy") && !said.contains("internet"), "{said}");
        for provider in ["whisper", "deepgram"] {
            let said = told(provider, false);
            assert!(said.contains("too busy"), "{provider}: {said}");
            assert!(!said.contains("internet") && !said.contains("model"), "{provider}");
        }
    }

    #[test]
    fn mic_lost_and_back_carry_the_run_session_once_each() {
        let mut mic = MicWatch::new(6);
        // Back without a loss says nothing.
        assert_eq!(mic.frame(), None);
        assert_eq!(mic.lose(), Some(Tagged { session: 6, data: () }));
        // The capture retries while the mic is gone, and says it once.
        assert_eq!(mic.lose(), None);
        assert_eq!(mic.frame(), Some(Tagged { session: 6, data: () }));
        assert_eq!(mic.frame(), None);
        let json = serde_json::to_value(MicWatch::new(8).lose()).unwrap();
        assert_eq!(json, serde_json::json!({ "session": 8, "data": null }));
    }

    #[test]
    fn heard_words_are_tagged_like_every_other_event() {
        let json = serde_json::to_value(Tagged {
            session: 9,
            data: TranscriptPayload {
                text: "in the beginning".into(),
                is_final: true,
                confidence: 1.0,
            },
        })
        .unwrap();
        assert_eq!(json["session"], 9);
        assert_eq!(json["data"]["text"], "in the beginning");
    }

    #[test]
    fn a_mic_test_does_not_act_on_what_it_hears() {
        assert!(!acts_on_speech(Some(true)));
        assert!(acts_on_speech(Some(false)));
        assert!(acts_on_speech(None));
    }

    #[test]
    fn practice_hears_verses_but_not_bible_switches() {
        assert!(!obeys_commands(None, Some(true)));
        assert!(!obeys_commands(Some(true), None));
        assert!(obeys_commands(None, Some(false)));
        assert!(obeys_commands(None, None));
    }

    #[test]
    fn a_stop_that_overtakes_its_start_keeps_the_mic_closed() {
        let mut state = AppState::new();
        // Test mic closes before its start reaches the backend.
        assert!(!request_stop(&mut state, Some(4)));
        assert!(reserve_session(&mut state, 4).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
        // The next start is not held back by it.
        let (stt, _) = reserve_session(&mut state, 5).expect("a later start runs");
        assert!(stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_stop_after_the_start_stops_that_session() {
        let mut state = AppState::new();
        let (stt, audio) = reserve_session(&mut state, 4).expect("start");
        assert!(request_stop(&mut state, Some(4)));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 5).is_ok());
    }

    #[test]
    fn an_unused_stop_does_not_hold_back_a_later_start() {
        let mut state = AppState::new();
        request_stop(&mut state, Some(2));
        assert!(reserve_session(&mut state, 3).is_ok());
        request_stop(&mut state, None);
        assert!(reserve_session(&mut state, 2).is_ok());
    }

    #[test]
    fn two_stops_that_overtake_their_starts_keep_the_mic_closed() {
        let mut state = AppState::new();
        // Test mic opens and closes twice before either start gets here.
        assert!(!request_stop(&mut state, Some(1)));
        assert!(!request_stop(&mut state, Some(3)));
        assert!(reserve_session(&mut state, 1).is_err());
        assert!(reserve_session(&mut state, 3).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_start_after_a_newer_session_stopped_stays_closed() {
        let mut state = AppState::new();
        // start(4) is still on its way when it is stopped.
        assert!(!request_stop(&mut state, Some(4)));
        let (stt, _) = reserve_session(&mut state, 6).expect("a newer start runs");
        assert!(request_stop(&mut state, Some(6)));
        assert!(!stt.load(Ordering::SeqCst));
        // start(4) arrives last and must not open the mic.
        assert!(reserve_session(&mut state, 4).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 8).is_ok());
    }

    #[test]
    fn a_stop_for_an_older_session_leaves_the_running_one_alone() {
        let mut state = AppState::new();
        let (stt, audio) = reserve_session(&mut state, 6).expect("start");
        assert!(!request_stop(&mut state, Some(4)));
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 4).is_err());
    }

    #[test]
    fn a_stop_for_a_newer_session_also_stops_an_older_one_still_running() {
        let mut state = AppState::new();
        // The frontend moved on to session 5 while session 3 still ran here.
        let (stt, audio) = reserve_session(&mut state, 3).expect("start");
        assert!(request_stop(&mut state, Some(5)));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn a_stop_without_a_session_lets_a_reloaded_webview_start_from_one() {
        let mut state = AppState::new();
        let (stt, _) = reserve_session(&mut state, 9).expect("start");
        request_stop(&mut state, Some(9));
        // A stop whose start never came is left over too.
        request_stop(&mut state, Some(1));
        // The webview reloads. Its boot stop sends no session.
        assert!(!request_stop(&mut state, None));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 1).is_ok());
    }

    #[test]
    fn a_stop_without_a_session_stops_whatever_runs() {
        let mut state = AppState::new();
        let (stt, _) = reserve_session(&mut state, 3).expect("start");
        assert!(request_stop(&mut state, None));
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn kept_reservation_leaves_the_session_running() {
        let (stt, audio) = flags();
        Reservation::new(&stt, &audio).keep();
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
    }

    // ── The quiet tick ───────────────────────────────────────────────────────

    fn heard(text: &str) -> TranscriptEvent {
        TranscriptEvent::Final {
            transcript: text.into(),
            words: vec![],
            confidence: 0.9,
            speech_final: true,
        }
    }

    fn partial() -> TranscriptEvent {
        TranscriptEvent::Partial { transcript: "we are".into(), words: vec![] }
    }

    /// Plays provider events and the 1 s tick the way the event task does, with the real
    /// detector behind the same queue. Gives each auto-queue and when it went out, in ms.
    fn play(steps: &[(u64, TranscriptEvent)], until_ms: u64) -> Vec<(u64, String)> {
        use hark_detection::{DetectionMerger, DirectDetector};

        let t0 = std::time::Instant::now();
        let mut detector = DirectDetector::new();
        let mut merger = DetectionMerger::new();
        merger.set_cooldown_ms(0);
        let mut quiet = hark_stt::Quiet::default();
        // The same queue the worker reads, and the same tick call.
        let (queue, mut worker) = tokio::sync::mpsc::channel::<Detect>(16);
        let mut autos = Vec::new();
        for ms in (0..=until_ms).step_by(100) {
            let now = t0 + Duration::from_millis(ms);
            for (_, event) in steps.iter().filter(|(at, _)| *at == ms) {
                quiet.note(event, now);
                if let TranscriptEvent::Final { transcript, .. } = event {
                    queue.try_send(Detect::Fragment(transcript.clone())).unwrap();
                }
            }
            let holding = detector.is_holding();
            if ms % 1000 == 0 {
                ask_release(true, &quiet, now, || holding, &queue);
            }
            while let Ok(item) = worker.try_recv() {
                let found = match item {
                    Detect::Fragment(text) => detector.detect_at(&text, now),
                    Detect::Release => detector.release_held(now),
                };
                for merged in merger.merge(found, vec![]).into_iter().filter(|m| m.auto_queued) {
                    let verse = &merged.detection.verse_ref;
                    let (book, chapter) = (&verse.book_name, verse.chapter);
                    let said = format!("{book} {chapter}:{}", verse.verse_start);
                    autos.push((ms, said));
                }
            }
        }
        autos
    }

    /// Whisper's events for one decoded chunk: it is announced when the VAD cuts it at `cut`,
    /// and its text comes back at `back`, both in ms from the start.
    fn whisper_chunk(cut: u64, back: u64, text: &str) -> Vec<(u64, TranscriptEvent)> {
        vec![
            (cut, TranscriptEvent::Transcribing),
            (back, heard(text)),
            (back, TranscriptEvent::Transcribed),
        ]
    }

    /// The last chunk of a speech that ended at `end`. Real Whisper sends `UtteranceEnd` after
    /// the decode, once the text and `Transcribed` are out.
    fn whisper_speech(end: u64, back: u64, text: &str) -> Vec<(u64, TranscriptEvent)> {
        let mut events = whisper_chunk(end, back, text);
        events.push((back, TranscriptEvent::UtteranceEnd));
        events
    }

    #[test]
    fn whisper_continuous_speech_keeps_the_card_until_the_next_final_lands() {
        // The first Final lands at 2 s, and the speaker never pauses, so there is no utterance
        // end in between. The next 5.2 s chunk fills at 6.3 s. On a slow laptop its Final comes
        // at 13.5 s, after the 12 s tick that would release.
        let mut steps = vec![(0, TranscriptEvent::SpeechStarted)];
        steps.extend(whisper_chunk(1_000, 2_000, "Turn to John 3:16, church,"));
        steps.push((1_100, TranscriptEvent::SpeechStarted));
        let next = "we are not reading it now, first let me tell you a story";
        steps.extend(whisper_chunk(6_300, 13_500, next));
        assert_eq!(play(&steps, 20_000), vec![]);
    }

    #[test]
    fn deepgram_continuous_speech_keeps_the_card_until_the_next_final_lands() {
        let mut steps = vec![(0, TranscriptEvent::SpeechStarted)];
        steps.push((2_000, heard("Turn to John 3:16, church,")));
        // Partials keep coming while the speaker goes on, with no utterance end.
        steps.extend((3..=13).map(|s| (s * 1_000, partial())));
        steps.push((13_500, heard("we are not reading it now, first let me tell you a story")));
        steps.push((14_500, TranscriptEvent::UtteranceEnd));
        assert_eq!(play(&steps, 20_000), vec![]);
    }

    #[test]
    fn a_transcription_still_running_at_the_tick_holds_the_release() {
        // "sorry, Romans 8:38" ended at 9 s, and its text comes back at 11.2 s.
        let mut steps = whisper_speech(500, 1_000, "Turn to Romans 8:28,");
        steps.extend(whisper_speech(9_000, 11_200, "sorry, Romans 8:38"));
        let autos = play(&steps, 20_000);
        assert!(!autos.iter().any(|(_, said)| said == "Romans 8:28"), "{autos:?}");
    }

    /// Whisper's events for speech too short to read, ending at `end` ms.
    fn short_speech(end: u64) -> Vec<(u64, TranscriptEvent)> {
        vec![(end, TranscriptEvent::Unheard), (end, TranscriptEvent::UtteranceEnd)]
    }

    #[test]
    fn short_unheard_speech_after_a_hold_keeps_it_a_card() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.extend(short_speech(2_000));
        assert_eq!(play(&steps, 30_000), vec![]);
    }

    #[test]
    fn a_hold_over_a_short_sound_is_never_released_by_time() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.extend(short_speech(1_500));
        // The tick is due again once the unheard window is over, but the hold has run out.
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::Unheard, std::time::Instant::now());
        let t0 = std::time::Instant::now();
        assert!(!release_due(true, &quiet, t0 + Duration::from_secs(10), || true));
        assert!(release_due(true, &quiet, t0 + Duration::from_secs(22), || true));
        assert_eq!(play(&steps, 22_000), vec![]);
        assert_eq!(play(&steps, 60_000), vec![]);
    }

    #[test]
    fn a_fragment_dropped_by_a_full_queue_keeps_the_hold_a_card() {
        let (queue, mut worker) = tokio::sync::mpsc::channel::<Detect>(1);
        let mut quiet = hark_stt::Quiet::default();
        let t0 = std::time::Instant::now();
        let later = t0 + Duration::from_secs(10);
        assert!(queue_fragment(&queue, "Turn to John 3:16,", &mut quiet, t0));
        assert!(!quiet.unheard_within(t0, UNHEARD_HOLD));
        // The worker is behind, so "no, not 3:16" is dropped. It may have refused the hold.
        assert!(!queue_fragment(&queue, "no, not 3:16", &mut quiet, t0));
        assert!(quiet.unheard_within(later, UNHEARD_HOLD));
        assert!(!release_due(true, &quiet, later, || true));
        // The hold has run out by the time the window is over.
        assert!(release_due(true, &quiet, t0 + Duration::from_secs(40), || true));
        assert!(matches!(worker.try_recv(), Ok(Detect::Fragment(_))));
    }

    #[test]
    fn without_unheard_speech_the_same_hold_still_releases() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.push((2_000, TranscriptEvent::UtteranceEnd));
        let autos = play(&steps, 30_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
    }

    #[test]
    fn unheard_speech_from_before_the_hold_window_does_not_stop_the_release() {
        let mut steps = short_speech(0);
        steps.extend(whisper_speech(25_500, 26_000, "Turn to John 3:16, church,"));
        let autos = play(&steps, 60_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
    }

    #[test]
    fn a_quiet_room_releases_about_ten_seconds_after_the_hold() {
        let whisper = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        let deepgram = vec![
            (0, TranscriptEvent::SpeechStarted),
            (1_000, heard("Turn to John 3:16, church,")),
            (2_000, TranscriptEvent::UtteranceEnd),
        ];
        for steps in [whisper, deepgram] {
            let autos = play(&steps, 20_000);
            assert_eq!(autos.len(), 1, "{autos:?}");
            let (at, said) = &autos[0];
            assert_eq!(said, "John 3:16");
            assert!((11_000..=13_000).contains(at), "released at {at} ms");
        }
    }

    #[test]
    fn speech_after_the_hold_keeps_it_a_card_until_the_room_is_quiet_again() {
        let steps = vec![
            (1_000, heard("Turn to John 3:16, church,")),
            (2_000, TranscriptEvent::UtteranceEnd),
            // The speaker starts again at 9 s and stops at 14 s with no words heard.
            (9_000, TranscriptEvent::SpeechStarted),
            (14_000, TranscriptEvent::UtteranceEnd),
        ];
        let autos = play(&steps, 40_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
        assert!(autos[0].0 >= 16_000, "released at {} ms, mid-speech", autos[0].0);
        // Speech that never ends keeps it a card past the late limit.
        let autos = play(&steps[..3], 40_000);
        assert!(autos.is_empty(), "{autos:?}");
    }

    #[test]
    fn the_tick_asks_for_a_release_only_in_a_real_quiet_session_with_something_held() {
        let t0 = std::time::Instant::now();
        let later = t0 + Duration::from_secs(30);
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::UtteranceEnd, t0);
        assert!(release_due(true, &quiet, later, || true));
        // A Test mic acts on nothing.
        assert!(!release_due(false, &quiet, later, || true));
        // With nothing held there is nothing to ask for.
        assert!(!release_due(true, &quiet, later, || false));
        // The held check takes locks, so it is not made while the room is loud.
        quiet.note(&TranscriptEvent::SpeechStarted, later);
        assert!(!release_due(true, &quiet, later, || panic!("locked while speech goes on")));
    }

    #[test]
    fn a_due_tick_queues_its_release_behind_the_fragments_already_waiting() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Detect>(16);
        tx.try_send(Detect::Fragment("one".into())).unwrap();
        tx.try_send(Detect::Fragment("two".into())).unwrap();
        let t0 = std::time::Instant::now();
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::UtteranceEnd, t0);
        let later = t0 + Duration::from_secs(30);
        ask_release(true, &quiet, later, || true, &tx);
        assert!(matches!(rx.try_recv(), Ok(Detect::Fragment(text)) if text == "one"));
        assert!(matches!(rx.try_recv(), Ok(Detect::Fragment(text)) if text == "two"));
        assert!(matches!(rx.try_recv(), Ok(Detect::Release)));
        // Not due: nothing is queued at all.
        ask_release(true, &quiet, later, || false, &tx);
        ask_release(false, &quiet, later, || true, &tx);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn the_early_search_reads_the_finished_words_and_the_words_still_coming() {
        assert_eq!(early_words("seek ye first", "the kingdom of"), "seek ye first the kingdom of");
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
            later.send("draw nigh to God and he will draw".into()).unwrap();
        });
        assert_eq!(early_text(&mut rx, &pace).await.as_deref(), Some("draw nigh to God and he will draw"));
        assert!(t0.elapsed() >= EARLY_GAP);
    }
}
