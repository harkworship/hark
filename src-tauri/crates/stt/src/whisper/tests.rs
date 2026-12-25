use std::cell::Cell;
use std::rc::Rc;

use hark_audio::FRAME_SAMPLES;

use super::queue::{Limit, QUEUED_CHUNKS};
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
fn half_a_note_sign_is_not_a_word() {
    assert_eq!(without_halves(&String::from_utf8_lossy(b" \xE2\x99")).trim(), "");
    assert_eq!(without_halves(" Amen caf\u{E9} \u{266A}"), " Amen caf\u{E9} \u{266A}");
}

#[test]
fn words_share_the_chunks_time() {
    let words = spread_words("Hymn 108, please.", 2_000, 3.0, 0.9);
    let times: Vec<(&str, f64, f64)> =
        words.iter().map(|word| (word.text.as_str(), word.start, word.end)).collect();
    assert_eq!(times, [("hymn", 2.0, 3.0), ("108,", 3.0, 4.0), ("please.", 4.0, 5.0)]);
    assert!(spread_words("", 0, 3.0, 0.0).is_empty());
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
    // The reason is for the log. The operator reads what to do.
    let said = result.unwrap_err().to_string();
    assert!(said.contains("Settings > Speech to text") && !said.contains("Failed to load"), "{said}");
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
async fn a_gap_in_the_audio_closes_the_words_before_it() {
    // The computer slept, or its sound was cut, between the two halves.
    for (gap, starts) in [(0, vec![0]), (50, vec![0, 150 * FRAME_MS])] {
        let (audio_tx, mut audio_rx) = mpsc::channel(256);
        let (events, _rx) = mpsc::channel(16);
        let work = Arc::new(WorkQueue::default());
        for index in 0..200 {
            let at = if index < 100 { index } else { index + gap };
            audio_tx.try_send(frame(at, 0.1)).unwrap();
        }
        drop(audio_tx);
        collect(&mut audio_rx, &mut Chunks::new(), work.clone(), &events, &AtomicBool::new(true)).await;
        assert_eq!(queued_starts(&work), starts, "a gap of {gap} frames");
    }
}

#[tokio::test]
async fn a_gap_in_the_audio_ends_the_speech_before_it() {
    // Left as if someone still spoke, no sentence after the gap would close.
    for (gap, speaking) in [(0, true), (50, false)] {
        let (audio_tx, mut audio_rx) = mpsc::channel(256);
        let (events, _rx) = mpsc::channel(16);
        let work = Arc::new(WorkQueue::default());
        for index in 0..100 {
            audio_tx.try_send(frame(index, 0.1)).unwrap();
        }
        audio_tx.try_send(frame(100 + gap, 0.0)).unwrap();
        let (mut chunks, ready) = (Chunks::new(), AtomicBool::new(true));
        let all_read = async {
            while audio_tx.capacity() < audio_tx.max_capacity() {
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            _ = collect(&mut audio_rx, &mut chunks, work.clone(), &events, &ready) => panic!("the sound is still on"),
            () = all_read => {}
        }
        assert_eq!(work.in_speech.load(Ordering::Acquire), speaking, "a gap of {gap} frames");
    }
}

#[tokio::test]
async fn a_gap_just_after_a_cut_still_ends_the_sentence() {
    // 5.2 s make a chunk, cut where it goes quiet, so the gap finds no words left to close.
    let (audio_tx, mut audio_rx) = mpsc::channel(512);
    for index in (0..260).chain([400]) {
        audio_tx.try_send(frame(index, if index < 255 { 0.1 } else { 0.0 })).unwrap();
    }
    drop(audio_tx);
    let (events, _rx) = mpsc::channel(16);
    let work = Arc::new(WorkQueue::default());
    collect(&mut audio_rx, &mut Chunks::new(), work.clone(), &events, &AtomicBool::new(true)).await;
    work.close();
    let ends: Vec<bool> = std::iter::from_fn(|| work.next()).map(|chunk| chunk.speech_final).collect();
    assert_eq!(ends, [false, true]);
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

/// The end of an utterance first in line, as after a pause: the speech behind it goes, or the
/// utterance would never end and the slow computer would have three chunks to decode.
#[tokio::test]
async fn behind_a_closing_marker_the_oldest_speech_goes_and_the_marker_stays() {
    let work = Arc::new(WorkQueue::default());
    let (events, _heard) = mpsc::channel(8);
    let ready = AtomicBool::new(true);
    let limit = Limit::Chunks(QUEUED_CHUNKS);
    DecodeQueue::new(work.clone(), &events, &ready).push_end();
    assert!(!work.push(chunk(1), limit));
    assert!(!work.push(chunk(2), limit));
    assert!(work.push(chunk(3), limit));
    assert_eq!(queued_starts(&work), [0, 2, 3]);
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
fn falling_behind_is_told_once_and_not_for_every_chunk_skipped() {
    let work = Arc::new(WorkQueue::default());
    let (events, mut heard) = mpsc::channel(8);
    let ready = AtomicBool::new(true);
    let mut queue = DecodeQueue::new(work.clone(), &events, &ready);
    for start in 0..6 {
        queue.push(&[0.1], start * 100, false);
    }
    assert!(matches!(heard.try_recv(), Ok(TranscriptEvent::Missed(_))));
    assert!(heard.try_recv().is_err(), "one notice for four chunks skipped");
    drop(queue);
    assert_eq!(queued_starts(&work), [400, 500]);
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

/// A Whisper model with no weights, which whisper.cpp takes "for testing": it runs the whole
/// network and hears nothing.
fn empty_model() -> WhisperContext {
    let mut file: Vec<u8> = b"lmgg".to_vec();
    // Words, then the encoder's and the decoder's length, width, heads and layers, then the
    // mel bands and the number type, all as small as they go.
    let shape = [51_864, 1_500, 64, 1, 1, 448, 64, 1, 1, 80, 1];
    // The mel filters' size and values, then one word, the space every decode looks up.
    let filters = [80, 201].into_iter().chain(std::iter::repeat_n(0, 80 * 201)).chain([1, 1]);
    for number in shape.into_iter().chain(filters) {
        file.extend(i32::to_le_bytes(number));
    }
    file.push(b' ');
    let mut params = WhisperContextParameters::default();
    params.use_gpu(false);
    WhisperContext::new_from_buffer_with_params(&file, params).unwrap()
}

/// What decoding 2 s of speech told and how many samples it counted as lost, with a new
/// session `waiting` for the slot or not.
fn decode_with(waiting: bool, grace: Duration) -> (Vec<TranscriptEvent>, usize) {
    let slot = Arc::new(WorkerSlot::default());
    let guard = slot.try_take().unwrap();
    let context = empty_model();
    let mut state = context.create_state().unwrap();
    let provider = WhisperProvider::new(PathBuf::new(), None, 1, false);
    let work = WorkQueue::default();
    let (events, mut heard) = mpsc::channel(8);
    let mut decoder = Decoder::new(&provider, &context, &mut state, &work, &events);
    decoder.cut_short_for(&guard, grace);
    let successor = waiting.then(|| slot.wait());
    decoder.decode(&secs(2), 0, true);
    let told = std::iter::from_fn(|| heard.try_recv().ok()).collect();
    let lost = work.skipped.load(Ordering::SeqCst);
    // The next decode isn't touched by the last one's end.
    drop(successor);
    decoder.decode(&secs(2), 0, true);
    assert_eq!(work.skipped.load(Ordering::SeqCst), lost);
    (told, lost)
}

#[test]
fn a_decode_that_outlasts_a_waiting_start_ends_with_no_words_and_counts_them_lost() {
    let (told, lost) = decode_with(true, Duration::ZERO);
    assert_eq!(lost, secs(2).len());
    // Lost for the restart, which `drive` tells, so not a fault of this computer.
    assert!(
        matches!(
            told.as_slice(),
            [TranscriptEvent::Transcribing, TranscriptEvent::Unheard, TranscriptEvent::Transcribed]
        ),
        "{told:?}"
    );
}

#[test]
fn a_decode_runs_to_its_end_on_a_plain_stop_and_while_a_start_has_waited_a_moment() {
    for (waiting, grace) in [(false, Duration::ZERO), (true, Duration::from_secs(3_600))] {
        let (told, lost) = decode_with(waiting, grace);
        assert_eq!(lost, 0, "waiting: {waiting}");
        assert!(!told.iter().any(|event| matches!(event, TranscriptEvent::Error(_))), "{told:?}");
    }
}

#[test]
fn the_wait_for_the_slot_starts_again_when_nobody_waits() {
    let slot = Arc::new(WorkerSlot::default());
    let guard = slot.try_take().unwrap();
    let cut_short = Arc::new(AtomicBool::new(false));
    let (start, passed) = (Instant::now(), Rc::new(Cell::new(0)));
    let clock = passed.clone();
    let now = move || start + Duration::from_secs(clock.get());
    let mut outwaited = guard.outwaited(Duration::from_secs(3), cut_short.clone(), now);
    let mut outwaited_at = |secs| {
        passed.set(secs);
        outwaited()
    };

    let first = slot.wait();
    assert!(!outwaited_at(0) && !outwaited_at(2));
    // That start gives up, and another comes 5 s after it.
    drop(first);
    assert!(!outwaited_at(4));
    let _second = slot.wait();
    assert!(!outwaited_at(5) && !outwaited_at(7), "the second start got the first one's wait");
    assert!(!cut_short.load(Ordering::SeqCst));
    assert!(outwaited_at(8));
    assert!(cut_short.load(Ordering::SeqCst));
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
    let (opened, open) = tokio::sync::oneshot::channel();
    // On its own thread, since the test couldn't end while the runtime waited for this.
    std::thread::spawn(move || opened.send(std::fs::OpenOptions::new().write(true).open(model)));
    let writer = tokio::time::timeout(LOAD_LIMIT, open).await.expect("the worker loads the model").unwrap();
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
