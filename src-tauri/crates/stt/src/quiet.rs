//! Whether the room has gone quiet, from the provider's own events.
//!
//! A held verse or hymn is let go by time only when nobody is speaking and nothing said is
//! still being transcribed. Otherwise the next fragment, which may be a refusal, is on its way.
//!
//! Deepgram sends `SpeechStarted`, `Partial`, `Final` and `UtteranceEnd`. The utterance end
//! comes after the finals of the words before it, so it marks the room quiet. On its REST backup
//! a batch that came back with no words gives the `UtteranceEnd`, and one with words the
//! `SpeechStarted`, as does a voice loud enough to be speech that REST has yet to be asked about.
//!
//! Whisper has no partials: its VAD sends `SpeechStarted` and, when speech stops, `UtteranceEnd`.
//! Each buffer it sends to inference is announced with `Transcribing` first and closed with
//! `Transcribed` after its `Final` (or with no `Final` when the text came back empty or inference
//! failed), so the final for a speech that just ended is never still in flight when the room reads
//! quiet. `Unheard` says something was said that a hold never got the words of. Whisper sends
//! it for a buffer that came back with no text or failed. Speech too short to fill a chunk is
//! padded and decoded like any other, so it reaches here only as a `Transcribed` with or without
//! a `Final`. A reconnect after a lost link marks `Unheard` as well, unless REST had caught up,
//! since what was said while it was down was never heard; a first connect marks nothing. The app
//! notes `Unheard` too when a fragment is dropped for a full queue.

use std::time::{Duration, Instant};

use tokio::sync::mpsc;

use crate::types::{TranscriptEvent, Word};

/// How long the room must have been quiet before a hold is let go. The speaker may start
/// again a moment after the provider says the speech ended.
pub const QUIET_GRACE: Duration = Duration::from_secs(2);

/// How long "speaking" lasts with no event at all. Continuous speech sends something at least
/// every 5.2 s chunk Whisper decodes, so this only frees a start that never got an end,
/// such as noise Deepgram heard no words in.
pub const SPEECH_STALE: Duration = Duration::from_secs(20);

/// Follows the provider's events to tell whether the room is quiet.
#[derive(Debug, Default)]
pub struct Quiet {
    speaking: bool,
    /// Buffers sent to Whisper inference whose `Transcribed` has not come back.
    in_flight: u32,
    last_event: Option<Instant>,
    /// When speech last went unheard: an empty or failed chunk, a dropped fragment, a link gap.
    last_unheard: Option<Instant>,
    /// The link is down, so what is said may not be heard and the room may not be quiet. REST
    /// ends it too, once it has answered for all that was said.
    deaf: bool,
}

impl Quiet {
    /// Takes one provider event, as it is read off the event channel.
    pub fn note(&mut self, event: &TranscriptEvent, now: Instant) {
        match event {
            // Deepgram sends empty results for silent audio. They are not speech.
            TranscriptEvent::Partial { transcript, .. } | TranscriptEvent::Final { transcript, .. }
                if transcript.trim().is_empty() =>
            {
                return;
            }
            TranscriptEvent::SpeechStarted | TranscriptEvent::Partial { .. } => {
                self.speaking = true;
            }
            TranscriptEvent::UtteranceEnd => {
                self.speaking = false;
                self.deaf = false;
            }
            TranscriptEvent::Transcribing => self.in_flight += 1,
            TranscriptEvent::Transcribed => self.in_flight = self.in_flight.saturating_sub(1),
            // Speech was dropped (an overflowed hold, a stop that ran out of time), so a
            // hold never got those words.
            TranscriptEvent::Unheard | TranscriptEvent::Missed(_) => self.last_unheard = Some(now),
            // Whisper connects once its model loads, after the VAD may already have counted
            // buffers in, so a connect must not drop that count.
            TranscriptEvent::Final { .. } | TranscriptEvent::Error(_) | TranscriptEvent::Late(_) => {}
            // Back from a lost link, whatever was said in the gap was never heard. A first
            // connect was never deaf to anything, so it marks nothing.
            TranscriptEvent::Connected => {
                if self.deaf {
                    self.last_unheard = Some(now);
                }
                self.deaf = false;
            }
            // A lost connection starts clean, but deaf until the link is back.
            TranscriptEvent::Disconnected => *self = Self { deaf: true, ..Self::default() },
        }
        self.last_event = Some(now);
    }

    /// Whether nobody is speaking, nothing is still being transcribed, and the last event was
    /// at least [`QUIET_GRACE`] ago. With nothing heard yet it is quiet.
    pub fn is_quiet(&self, now: Instant) -> bool {
        let since = self.last_event.map_or(Duration::MAX, |at| now.saturating_duration_since(at));
        let speaking = self.speaking && since < SPEECH_STALE;
        !self.deaf && self.in_flight == 0 && since >= QUIET_GRACE && !speaking
    }

    /// Whether speech went unheard within `window` before `now`.
    pub fn unheard_within(&self, now: Instant, window: Duration) -> bool {
        self.last_unheard.is_some_and(|at| now.saturating_duration_since(at) <= window)
    }
}

/// Tells the app a chunk is being decoded. The app counts it before the `Final` it brings,
/// since both go down the same channel in order.
#[cfg_attr(
    not(any(feature = "whisper", test)),
    expect(dead_code, reason = "only Whisper calls it")
)]
pub(crate) fn begin(event_tx: &mpsc::Sender<TranscriptEvent>) {
    let _ = event_tx.blocking_send(TranscriptEvent::Transcribing);
}

/// Sends what inference made of one chunk, then closes its count. `None` is a failed run.
/// Empty text and a failed run send `Unheard` instead of a `Final`, since speech went by that
/// was not read, and every chunk ends in `Transcribed` after it.
#[cfg_attr(
    not(any(feature = "whisper", test)),
    expect(dead_code, reason = "only Whisper calls it")
)]
pub(crate) fn deliver(
    heard: Option<(String, Vec<Word>, f64)>,
    speech_final: bool,
    event_tx: &mpsc::Sender<TranscriptEvent>,
) {
    if let Some((transcript, words, confidence)) = heard.filter(|(text, ..)| !text.is_empty()) {
        let _ = event_tx.blocking_send(TranscriptEvent::Final {
            transcript,
            words,
            confidence,
            speech_final,
        });
    } else {
        let _ = event_tx.blocking_send(TranscriptEvent::Unheard);
    }
    let _ = event_tx.blocking_send(TranscriptEvent::Transcribed);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(secs: u64) -> Instant {
        use std::sync::OnceLock;
        static START: OnceLock<Instant> = OnceLock::new();
        *START.get_or_init(Instant::now) + Duration::from_secs(secs)
    }

    fn partial() -> TranscriptEvent {
        TranscriptEvent::Partial { transcript: "turn to".into(), words: vec![] }
    }

    fn final_text() -> TranscriptEvent {
        TranscriptEvent::Final {
            transcript: "Turn to John 3:16, church,".into(),
            words: vec![],
            confidence: 0.9,
            speech_final: true,
        }
    }

    fn feed(quiet: &mut Quiet, events: &[(u64, TranscriptEvent)]) {
        for (secs, event) in events {
            quiet.note(event, at(*secs));
        }
    }

    #[test]
    fn unheard_is_remembered_for_the_window_only() {
        let mut quiet = Quiet::default();
        let window = Duration::from_secs(20);
        assert!(!quiet.unheard_within(at(0), window));
        quiet.note(&TranscriptEvent::Unheard, at(5));
        assert!(quiet.unheard_within(at(5), window));
        assert!(quiet.unheard_within(at(25), window));
        assert!(!quiet.unheard_within(at(26), window));
    }

    #[test]
    fn unheard_leaves_speaking_and_in_flight_alone() {
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, TranscriptEvent::SpeechStarted), (1, TranscriptEvent::Unheard)]);
        assert!(!quiet.is_quiet(at(10)), "still speaking");
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, TranscriptEvent::Transcribing), (1, TranscriptEvent::Unheard)]);
        assert!(!quiet.is_quiet(at(10)), "still in flight");
        let mut quiet = Quiet::default();
        quiet.note(&TranscriptEvent::Unheard, at(0));
        assert!(!quiet.is_quiet(at(1)), "counts as an event for the grace");
        assert!(quiet.is_quiet(at(2)));
    }

    #[test]
    fn dropped_speech_counts_as_unheard() {
        let mut quiet = Quiet::default();
        quiet.note(&TranscriptEvent::Missed("2 seconds of speech weren't transcribed.".into()), at(5));
        assert!(quiet.unheard_within(at(5), Duration::from_secs(20)));
        let mut quiet = Quiet::default();
        quiet.note(&TranscriptEvent::Late("The live connection is blocked.".into()), at(5));
        assert!(!quiet.unheard_within(at(5), Duration::from_secs(20)));
    }

    #[test]
    fn a_reconnect_marks_the_gap_unheard_and_a_first_connect_does_not() {
        let window = Duration::from_secs(20);
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, TranscriptEvent::Disconnected), (3, TranscriptEvent::Connected)]);
        assert!(quiet.unheard_within(at(3), window));
        assert!(quiet.unheard_within(at(23), window));
        assert!(!quiet.unheard_within(at(24), window));
        // Whisper's first connect, and Deepgram's, come with nothing missed.
        let mut quiet = Quiet::default();
        quiet.note(&TranscriptEvent::Connected, at(3));
        assert!(!quiet.unheard_within(at(3), window));
        // A connect that follows another connect was not deaf either.
        quiet.note(&TranscriptEvent::Connected, at(5));
        assert!(!quiet.unheard_within(at(5), window));
    }

    #[test]
    fn a_disconnect_forgets_the_unheard() {
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, TranscriptEvent::Unheard), (1, TranscriptEvent::Disconnected)]);
        assert!(!quiet.unheard_within(at(2), Duration::from_secs(20)));
    }

    #[test]
    fn nothing_heard_yet_is_quiet() {
        assert!(Quiet::default().is_quiet(at(0)));
    }

    #[test]
    fn deepgram_is_quiet_after_the_utterance_end_and_the_grace() {
        let mut quiet = Quiet::default();
        feed(
            &mut quiet,
            &[
                (0, TranscriptEvent::SpeechStarted),
                (1, partial()),
                (2, final_text()),
                (3, TranscriptEvent::UtteranceEnd),
            ],
        );
        assert!(!quiet.is_quiet(at(4)));
        assert!(quiet.is_quiet(at(5)));
    }

    #[test]
    fn deepgram_speech_that_starts_after_the_hold_blocks_the_release() {
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, final_text()), (1, TranscriptEvent::UtteranceEnd)]);
        assert!(quiet.is_quiet(at(9)));
        feed(&mut quiet, &[(9, TranscriptEvent::SpeechStarted)]);
        assert!(!quiet.is_quiet(at(10)));
        assert!(!quiet.is_quiet(at(12)));
        // Words keep coming, so it stays blocked however long they run.
        feed(&mut quiet, &[(12, partial()), (14, partial()), (16, partial())]);
        assert!(!quiet.is_quiet(at(17)));
    }

    #[test]
    fn deepgram_start_with_no_end_is_freed_after_a_long_silence() {
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, TranscriptEvent::SpeechStarted)]);
        assert!(!quiet.is_quiet(at(19)));
        assert!(quiet.is_quiet(at(20)));
    }

    #[test]
    fn whisper_waits_for_the_final_of_the_speech_that_just_ended() {
        let mut quiet = Quiet::default();
        // The VAD ends the speech and sends the buffer to inference.
        feed(
            &mut quiet,
            &[
                (0, TranscriptEvent::SpeechStarted),
                (8, TranscriptEvent::Transcribing),
                (8, TranscriptEvent::UtteranceEnd),
            ],
        );
        // Inference of a long buffer is slow, and the room is silent meanwhile.
        assert!(!quiet.is_quiet(at(11)));
        assert!(!quiet.is_quiet(at(25)));
        feed(&mut quiet, &[(26, final_text()), (26, TranscriptEvent::Transcribed)]);
        assert!(!quiet.is_quiet(at(27)));
        assert!(quiet.is_quiet(at(28)));
    }

    #[test]
    fn whisper_waits_for_every_buffer_it_was_sent_and_a_stray_close_does_not_hide_the_next() {
        let mut quiet = Quiet::default();
        let sent = [(0, TranscriptEvent::Transcribing), (0, TranscriptEvent::Transcribing)];
        feed(&mut quiet, &sent);
        feed(&mut quiet, &[(1, TranscriptEvent::UtteranceEnd), (2, TranscriptEvent::Transcribed)]);
        assert!(!quiet.is_quiet(at(9)), "the second buffer is still being read");
        // A link that dropped starts its count again, so an old buffer can close after it.
        feed(&mut quiet, &[(10, TranscriptEvent::Transcribed), (11, TranscriptEvent::Transcribed)]);
        assert!(quiet.is_quiet(at(13)));
        feed(&mut quiet, &[(13, TranscriptEvent::Transcribing)]);
        assert!(!quiet.is_quiet(at(20)));
    }

    #[test]
    fn whisper_speech_that_starts_while_the_last_buffer_is_in_inference_is_not_quiet() {
        let mut quiet = Quiet::default();
        feed(
            &mut quiet,
            &[
                (0, TranscriptEvent::Transcribing),
                (0, TranscriptEvent::UtteranceEnd),
                (3, TranscriptEvent::SpeechStarted),
                (4, final_text()),
                (4, TranscriptEvent::Transcribed),
            ],
        );
        // The first buffer is done, but the speaker is mid-sentence again.
        assert!(!quiet.is_quiet(at(8)));
        feed(&mut quiet, &[(9, TranscriptEvent::Transcribing), (9, TranscriptEvent::UtteranceEnd)]);
        assert!(!quiet.is_quiet(at(12)));
    }

    #[test]
    fn whisper_full_buffer_flushed_mid_speech_is_not_quiet() {
        let mut quiet = Quiet::default();
        feed(
            &mut quiet,
            &[
                (0, TranscriptEvent::SpeechStarted),
                (10, TranscriptEvent::Transcribing),
                (12, final_text()),
                (12, TranscriptEvent::Transcribed),
            ],
        );
        // The final is in, but the speech that filled the buffer is still going.
        assert!(!quiet.is_quiet(at(15)));
        assert!(!quiet.is_quiet(at(19)));
    }

    #[test]
    fn whisper_short_buffer_dropped_with_no_final_is_quiet_once_the_speech_ends() {
        let mut quiet = Quiet::default();
        let events = [(0, TranscriptEvent::SpeechStarted), (1, TranscriptEvent::UtteranceEnd)];
        feed(&mut quiet, &events);
        assert!(quiet.is_quiet(at(3)));
    }

    #[test]
    fn whisper_buffer_with_empty_text_or_an_error_still_closes_its_count() {
        let mut quiet = Quiet::default();
        feed(
            &mut quiet,
            &[
                (0, TranscriptEvent::Transcribing),
                (0, TranscriptEvent::UtteranceEnd),
                (2, TranscriptEvent::Transcribed),
                (3, TranscriptEvent::Transcribing),
                (3, TranscriptEvent::UtteranceEnd),
                (4, TranscriptEvent::Error("Whisper inference error".into())),
                (4, TranscriptEvent::Transcribed),
            ],
        );
        assert!(quiet.is_quiet(at(6)));
    }

    #[test]
    fn deepgram_empty_results_in_a_silent_room_are_not_speech() {
        let mut quiet = Quiet::default();
        feed(&mut quiet, &[(0, final_text()), (1, TranscriptEvent::UtteranceEnd)]);
        let empty = TranscriptEvent::Partial { transcript: String::new(), words: vec![] };
        let empty_final = TranscriptEvent::Final {
            transcript: " ".into(),
            words: vec![],
            confidence: 0.0,
            speech_final: false,
        };
        let silence: Vec<_> = (2..12).map(|s| (s, empty.clone())).collect();
        feed(&mut quiet, &silence);
        feed(&mut quiet, &[(12, empty_final)]);
        assert!(quiet.is_quiet(at(12)));
    }

    #[test]
    fn whisper_buffers_counted_before_the_model_loaded_stay_counted() {
        let mut quiet = Quiet::default();
        let events = [(0, TranscriptEvent::Transcribing), (5, TranscriptEvent::Connected)];
        feed(&mut quiet, &events);
        assert!(!quiet.is_quiet(at(10)));
        feed(&mut quiet, &[(11, final_text()), (11, TranscriptEvent::Transcribed)]);
        assert!(quiet.is_quiet(at(13)));
    }

    #[test]
    fn a_lost_link_is_not_quiet_until_it_connects_again_and_then_starts_clean() {
        let mut quiet = Quiet::default();
        let events = [(0, TranscriptEvent::Transcribing), (0, TranscriptEvent::SpeechStarted)];
        feed(&mut quiet, &events);
        feed(&mut quiet, &[(1, TranscriptEvent::Disconnected)]);
        assert!(!quiet.is_quiet(at(60)));
        feed(&mut quiet, &[(61, TranscriptEvent::Connected)]);
        assert!(quiet.is_quiet(at(63)));
    }

    fn drain(rx: &mut mpsc::Receiver<TranscriptEvent>) -> Vec<&'static str> {
        let mut seen = Vec::new();
        while let Ok(event) = rx.try_recv() {
            seen.push(match event {
                TranscriptEvent::Transcribing => "transcribing",
                TranscriptEvent::Transcribed => "transcribed",
                TranscriptEvent::Final { .. } => "final",
                TranscriptEvent::Unheard => "unheard",
                _ => "other",
            });
        }
        seen
    }

    #[test]
    fn a_chunk_is_counted_before_its_final_and_closed_after_it() {
        let (event_tx, mut event_rx) = mpsc::channel(8);
        begin(&event_tx);
        assert_eq!(drain(&mut event_rx), ["transcribing"]);
        deliver(Some(("Turn to John 3:16".into(), vec![], 0.9)), true, &event_tx);
        assert_eq!(drain(&mut event_rx), ["final", "transcribed"]);
    }

    #[test]
    fn a_chunk_keeps_its_own_speech_final() {
        let (event_tx, mut event_rx) = mpsc::channel(8);
        deliver(Some(("Turn to John".into(), vec![], 0.9)), false, &event_tx);
        assert!(matches!(
            event_rx.try_recv(),
            Ok(TranscriptEvent::Final { speech_final: false, .. })
        ));
    }

    #[test]
    fn empty_text_and_a_failed_run_send_unheard_and_still_close_the_count() {
        let (event_tx, mut event_rx) = mpsc::channel(8);
        deliver(Some((String::new(), vec![], 0.0)), true, &event_tx);
        assert_eq!(drain(&mut event_rx), ["unheard", "transcribed"]);
        deliver(None, true, &event_tx);
        assert_eq!(drain(&mut event_rx), ["unheard", "transcribed"]);
    }

    #[test]
    fn on_rest_alone_only_a_batch_with_no_words_reads_as_quiet() {
        let mut quiet = Quiet::default();
        // The socket never connects. "Turn to John 3:16, church," comes back at 5 s.
        feed(
            &mut quiet,
            &[
                (1, TranscriptEvent::Disconnected),
                (4, TranscriptEvent::Transcribing),
                (5, TranscriptEvent::SpeechStarted),
                (5, final_text()),
                (5, TranscriptEvent::Transcribed),
                // The next batch goes out at 10 s and takes until 16 s to come back.
                (10, TranscriptEvent::Transcribing),
            ],
        );
        assert!(!quiet.is_quiet(at(8)), "the last batch had words in it");
        assert!(!quiet.is_quiet(at(14)), "a request is still out");
        feed(
            &mut quiet,
            &[
                (16, TranscriptEvent::SpeechStarted),
                (16, final_text()),
                (16, TranscriptEvent::Transcribed),
            ],
        );
        assert!(!quiet.is_quiet(at(20)), "the speech went on");
        // A batch with no words in it ends the speech, and the grace passes.
        feed(
            &mut quiet,
            &[
                (21, TranscriptEvent::Transcribing),
                (24, TranscriptEvent::UtteranceEnd),
                (24, TranscriptEvent::Transcribed),
            ],
        );
        assert!(!quiet.is_quiet(at(25)));
        assert!(quiet.is_quiet(at(26)));
        // REST heard what the socket could not, so its coming back leaves no gap.
        quiet.note(&TranscriptEvent::Connected, at(30));
        assert!(!quiet.unheard_within(at(30), Duration::from_secs(20)));
    }
}
