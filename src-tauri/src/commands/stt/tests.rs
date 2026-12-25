//! A listening session as the page sees it. No microphone opens and no speech model loads.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use hark_bible::{NewHymnal, NewSong, NewSongSection};
use hark_detection::early::EarlyQuotes;
use hark_detection::{DirectDetector, ReadingMode};
use hark_stt::TranscriptEvent;
use serde_json::{json, Value};
use tauri::Manager;

use super::direct::run_direct_detection;
use super::listener::Listener;
use super::meaning::{run_early_quotes, run_semantic_detection};
use super::reading::{check_reading_mode, reset_reading};
use super::session::{reserve_session, Live};
use crate::state::{lock_or_recover, AppState};
use crate::test_app::Hark;

/// A session as `start_transcription` leaves it once the mic is open, with its audio flag.
fn listening(hark: &Hark, session: u64) -> (Live, Arc<AtomicBool>) {
    let state = hark.app.state::<Mutex<AppState>>();
    let (active, audio) = reserve_session(&mut lock_or_recover(&state), session).unwrap();
    (Live { active, session }, audio)
}

fn stop(hark: &Hark, session: Option<u64>) -> Value {
    hark.ask("stop_transcription", json!({ "session": session })).unwrap()
}

/// `session` hears `events`, one after the other. `acts` is false for Test mic.
fn hear(hark: &Hark, live: &Live, acts: bool, log: bool, events: Vec<TranscriptEvent>) {
    let listener = Listener::new(hark.app.handle().clone(), live.clone(), acts, acts, log);
    let (tx, rx) = tokio::sync::mpsc::channel(events.len());
    for event in events {
        tx.try_send(event).unwrap();
    }
    drop(tx);
    tauri::async_runtime::block_on(listener.run(rx));
}

fn partial(words: &str) -> TranscriptEvent {
    TranscriptEvent::Partial { transcript: words.into(), words: Vec::new() }
}

fn said(words: &str) -> TranscriptEvent {
    TranscriptEvent::Final { transcript: words.into(), words: Vec::new(), confidence: 0.5, speech_final: true }
}

/// The references on the next cards, and the session that heard them.
fn cards(events: &crate::test_app::Events) -> (Value, Vec<Value>) {
    let heard = events.next();
    let refs = heard["data"].as_array().unwrap().iter().map(|card| card["verse_ref"].clone()).collect();
    (heard["session"].clone(), refs)
}

/// Open a library with John 3:16 and 3:17. It's gone with what this returns.
fn open_library(hark: &Hark) -> hark_bible::testing::TempDb {
    let (db, file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
    hark_bible::testing::add_john_verse(&file, 1, 3, 17, "For God sent not his Son");
    lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db = Some(Arc::new(db));
    file
}

/// The same library with John 3:19 too, its words ready to search.
fn open_library_to_quote(hark: &Hark) -> hark_bible::testing::TempDb {
    let library = open_library(hark);
    hark_bible::testing::add_john_verse(&library, 1, 3, 19, "men loved darkness rather than light");
    hark_bible::testing::index_words(&library);
    library
}

#[cfg(feature = "whisper")]
#[test]
fn a_start_that_fails_or_comes_too_late_leaves_hark_ready_for_the_next() {
    use super::session::STOPPED_WHILE_STARTING;
    use crate::commands::whisper_model;

    let hark = Hark::new();
    // With a model here, a start would open this computer's microphone.
    if whisper_model::find_model(hark.app.handle()).is_some() {
        return;
    }
    let start = |session| {
        let asked = json!({ "apiKey": "", "provider": "whisper", "session": session });
        hark.ask("start_transcription", asked).unwrap_err()
    };
    let cannot = if whisper_model::processor_supported() { whisper_model::NO_MODEL } else { whisper_model::OLD_PROCESSOR };
    for session in [1, 2] {
        assert_eq!(start(session), cannot, "session {session}");
    }
    // The page gave up on 5 before Hark had even heard of it, so 3 to 5 are over.
    stop(&hark, Some(5));
    assert_eq!(start(4), STOPPED_WHILE_STARTING);
    assert_eq!(start(5), STOPPED_WHILE_STARTING);
    assert_eq!(start(6), cannot);

    listening(&hark, 7);
    assert_eq!(start(8), "Transcription is already running");
}

#[test]
fn a_stop_ends_its_own_session_and_says_which_bible_is_on() {
    let hark = Hark::new();
    let state = hark.app.state::<Mutex<AppState>>();
    lock_or_recover(&state).apply_switch(9, 3);
    let bible = json!({ "translation_id": 3, "revision": 9 });
    let (live, audio) = listening(&hark, 12);

    assert_eq!(stop(&hark, Some(11)), bible);
    assert!(live.active.load(Ordering::SeqCst), "a late stop for the session before ended this one");
    assert_eq!(stop(&hark, Some(12)), bible);
    assert!(!live.active.load(Ordering::SeqCst) && !audio.load(Ordering::SeqCst));
    assert_eq!(stop(&hark, Some(12)), bible, "with nothing to stop");

    // The page reloaded and counts from 1 again.
    let (live, _audio) = listening(&hark, 13);
    stop(&hark, None);
    assert!(!live.active.load(Ordering::SeqCst));
    listening(&hark, 1);
}

#[cfg(feature = "whisper")]
#[test]
fn a_session_that_ends_by_itself_says_so_and_a_stopped_one_does_not() {
    use hark_stt::{SttProvider, WhisperProvider};

    let hark = Hark::new();
    let state = hark.app.state::<Mutex<AppState>>();
    lock_or_recover(&state).apply_switch(4, 2);
    let ended = hark.listen("stt_ended");
    let run = |live: Live, audio| {
        // Whisper ends at once: there's no such model.
        let provider = SttProvider::Whisper(WhisperProvider::new("no-model".into(), None, 1, false));
        let (_mic, frames) = tokio::sync::mpsc::channel(1);
        let (words, _heard) = tokio::sync::mpsc::channel(1);
        let app = hark.app.handle().clone();
        tauri::async_runtime::block_on(super::provider::run_provider(app, live, audio, provider, frames, words));
    };

    let (live, audio) = listening(&hark, 1);
    stop(&hark, Some(1));
    run(live, audio);
    assert_eq!(ended.so_far(), Vec::<Value>::new());

    let (live, audio) = listening(&hark, 2);
    run(live, audio.clone());
    let told = ended.so_far();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["session"], 2);
    assert!(told[0]["data"]["error"].is_string(), "{told:?}");
    assert_eq!((&told[0]["data"]["translation_id"], &told[0]["data"]["revision"]), (&json!(2), &json!(4)));
    assert!(!audio.load(Ordering::SeqCst), "the microphone was left on");
    listening(&hark, 3);
}

#[test]
fn the_page_hears_words_and_what_happens_to_the_speech_with_the_session_they_came_from() {
    let hark = Hark::new();
    let (live, _audio) = listening(&hark, 21);
    let names = [
        "transcript_partial", "transcript_final", "stt_missed", "stt_late", "stt_error", "stt_connected", "stt_disconnected",
    ];
    let heard = names.map(|name| hark.listen(name));
    let events = vec![
        TranscriptEvent::Connected,
        partial(""),
        partial("let us"),
        said(""),
        said("let us pray"),
        TranscriptEvent::Missed("lost some".into()),
        TranscriptEvent::Late("running late".into()),
        TranscriptEvent::Error("the line broke".into()),
        TranscriptEvent::Disconnected,
    ];
    hear(&hark, &live, true, false, events);

    let words = |text: &str, is_final: bool, confidence: f64| {
        json!({ "text": text, "is_final": is_final, "confidence": confidence })
    };
    let expected = [
        words("let us", false, 0.0),
        words("let us pray", true, 0.5),
        json!("lost some"),
        json!("running late"),
        json!("the line broke"),
        Value::Null,
        Value::Null,
    ];
    for ((name, heard), data) in names.iter().zip(&heard).zip(expected) {
        assert_eq!(heard.so_far(), [json!({ "session": 21, "data": data })], "{name}");
    }
}

#[test]
fn a_song_named_with_no_cue_is_heard_once_the_library_has_opened() {
    let hark = Hark::new();
    let songs = hark.listen("song_detections");
    let unread = hark.listen("songs_unread");
    let (live, _audio) = listening(&hark, 41);
    // Only the library's own titles make this a song. Listening can start before it is open.
    let named = || vec![said("The organ carries Amazing Grace.")];
    hear(&hark, &live, true, false, named());
    assert_eq!(songs.so_far(), Vec::<Value>::new());

    let (db, _bundled, _user) = hark_bible::testing::fixture();
    lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db = Some(Arc::new(db));
    hear(&hark, &live, true, false, named());
    let heard = songs.next();
    assert_eq!((&heard["session"], &heard["data"][0]["title"]), (&json!(41), &json!("Amazing Grace")), "{heard}");
    assert_eq!(unread.so_far(), Vec::<Value>::new(), "the songs were read");
}

#[test]
fn a_number_is_found_in_the_book_the_operator_chose() {
    let hark = Hark::new();
    let songs = hark.listen("song_detections");
    let (db, _bundled, _user) = hark_bible::testing::fixture();
    for (slug, first, second) in [("red", "Rock of Ages", "Abide with Me"), ("blue", "Blessed Assurance", "Just as I Am")] {
        let meta = NewHymnal { name: slug.into(), language: "en".into(), family: None, license: String::new() };
        let words = |title: &str| NewSongSection { label: "Verse 1".into(), kind: "verse".into(), text: format!("Words of {title}") };
        let song = |number, title: &str| NewSong { number: Some(number), title: title.into(), sections: vec![words(title)] };
        db.create_user_hymnal(slug, &meta, &[song(1, first), song(2, second)]).unwrap();
    }
    lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db = Some(Arc::new(db));
    let (live, _audio) = listening(&hark, 43);
    for (slug, call, title) in [("blue", "one", "Blessed Assurance"), ("red", "two", "Abide with Me")] {
        hark.ask("set_number_hymnal", json!({ "slug": slug })).unwrap();
        hear(&hark, &live, true, false, vec![said(&format!("Let us sing hymn number {call}."))]);
        let heard = songs.next();
        assert_eq!((&heard["data"][0]["hymnalSlug"], &heard["data"][0]["title"]), (&json!(slug), &json!(title)), "{heard}");
    }
}

/// Look for John 3:19 in a sentence that has ended, or in one still being said.
fn search_quote(hark: &Hark, live: &Live, whole: bool) {
    let (app, sent) = (hark.app.handle(), Mutex::default());
    if whole {
        // Not word for word, and said twice.
        for _ in 0..2 {
            run_semantic_detection(app, live, "Men loved darkness, not light", &sent);
        }
    } else {
        run_early_quotes(app, live, "Men loved darkness rather than light", &mut EarlyQuotes::new(), &sent);
    }
}

#[test]
fn a_verse_quoted_without_its_name_is_found_early_and_by_its_whole_sentence() {
    for whole in [false, true] {
        let hark = Hark::new();
        let _library = open_library_to_quote(&hark);
        let found = hark.listen("verse_detections");
        let (live, _audio) = listening(&hark, 45);
        search_quote(&hark, &live, whole);
        let heard = found.next();
        let card = &heard["data"][0];
        assert_eq!((&heard["session"], &card["verse_ref"]), (&json!(45), &json!("John 3:19")), "{heard}");
        assert!(whole || card["auto_queued"] == false, "an early card is only offered: {heard}");
        assert_eq!(found.so_far(), Vec::<Value>::new(), "once is enough");
    }
}

/// Heard today filled with verses nobody said, five from one sentence about fear.
#[test]
fn a_sentence_that_fits_two_verses_lists_only_the_best() {
    let hark = Hark::new();
    let library = open_library(&hark);
    hark_bible::testing::add_john_verse(&library, 1, 10, 11, "I am the good shepherd: the good shepherd giveth his life for the sheep.");
    hark_bible::testing::add_john_verse(&library, 1, 10, 14, "I am the good shepherd, and know my sheep, and am known of mine.");
    hark_bible::testing::index_words(&library);
    let found = hark.listen("verse_detections");
    let (live, _audio) = listening(&hark, 48);
    let quote = || run_semantic_detection(hark.app.handle(), &live, "I am the good shepherd.", &Mutex::default());
    quote();
    assert_eq!(cards(&found).1, [json!("John 10:11")]);

    // Named first, the quote adds nothing. Its runner-up doesn't take its place.
    assert!(run_direct_detection(hark.app.handle(), &live, "John chapter 10 verse 11."));
    assert_eq!(cards(&found).1, [json!("John 10:11")]);
    quote();
    assert_eq!(found.so_far(), Vec::<Value>::new());
}

#[test]
fn a_search_still_going_at_the_stop_puts_nothing_up() {
    for whole in [false, true] {
        let hark = Hark::new();
        let _library = open_library_to_quote(&hark);
        let found = hark.listen("verse_detections");
        let (live, _audio) = listening(&hark, 47);
        stop(&hark, Some(47));
        search_quote(&hark, &live, whole);
        assert_eq!(found.so_far(), Vec::<Value>::new(), "whole: {whole}");
    }
}

/// Deepgram writes what it is told to listen for, and the detector has to know it.
#[test]
fn deepgram_is_told_every_book_by_the_name_hark_finds_it_by() {
    let told = hark_stt::bible_keyterms();
    for book in hark_detection::direct::books::BOOKS {
        assert!(told.iter().any(|term| term == book.name), "{}", book.name);
    }
}

#[test]
fn a_sentence_heard_is_searched_for_a_verse_once_it_ends() {
    let hark = Hark::new();
    let _library = open_library_to_quote(&hark);
    let found = hark.listen("verse_detections");
    let (live, _audio) = listening(&hark, 46);
    // Not word for word, so the early search leaves it to the whole sentence's.
    hear(&hark, &live, true, false, vec![said("Men loved darkness, not light")]);
    assert_eq!(cards(&found), (json!(46), vec![json!("John 3:19")]));
}

#[test]
fn a_chapter_left_behind_is_not_opened_again_by_words_that_name_none() {
    let hark = Hark::new();
    let _library = open_library(&hark);
    let (live, _audio) = listening(&hark, 44);
    let app = hark.app.handle();
    let reading = hark.app.state::<Mutex<ReadingMode>>();
    let named = !lock_or_recover(&hark.app.state::<Mutex<DirectDetector>>()).detect("John 3:16").is_empty();
    check_reading_mode(app, &live, "John 3:16", named);
    assert!(lock_or_recover(&reading).is_active());

    reset_reading(&reading);
    check_reading_mode(app, &live, "Let us bow our heads and pray.", false);
    assert!(!lock_or_recover(&reading).is_active());
}

/// A song called for loses the reading its place, until a verse is named again.
#[test]
fn a_verse_named_again_finds_a_reading_that_lost_its_place() {
    let hark = Hark::new();
    let _library = open_library(&hark);
    let (live, _audio) = listening(&hark, 45);
    let reading = hark.app.state::<Mutex<ReadingMode>>();
    let say = |words: &str| {
        let detector = hark.app.state::<Mutex<DirectDetector>>();
        let named = !lock_or_recover(&detector).detect(words).is_empty();
        check_reading_mode(hark.app.handle(), &live, words, named);
        let rm = lock_or_recover(&reading);
        (rm.is_lost(), rm.current_verse())
    };
    assert_eq!(say("John 3:16"), (false, Some(16)));
    assert_eq!(say("Let us sing hymn 72."), (true, Some(16)));
    assert_eq!(say("John 3:17"), (false, Some(17)));
}

#[test]
fn a_verse_said_after_next_chapter_is_in_that_chapter() {
    let hark = Hark::new();
    let _library = open_library(&hark);
    let (live, _audio) = listening(&hark, 48);
    let detect = |words: &str| {
        lock_or_recover(&hark.app.state::<Mutex<DirectDetector>>()).detect(words)
    };
    let named = !detect("John 3:16").is_empty();
    check_reading_mode(hark.app.handle(), &live, "John 3:16", named);
    check_reading_mode(hark.app.handle(), &live, "Next chapter.", false);
    let found = detect("Verse 4.");
    let places: Vec<_> =
        found.iter().map(|d| (d.verse_ref.chapter, d.verse_ref.verse_start)).collect();
    assert_eq!(places, [(4, 4)]);
}

#[test]
fn the_last_words_after_a_stop_are_only_written_down() {
    let hark = Hark::new();
    let _library = open_library(&hark);
    let events = ["transcript_partial", "transcript_final", "stt_missed", "stt_error", "stt_disconnected"];
    let heard = events.map(|name| hark.listen(name));
    let found = hark.listen("verse_detections");

    let (live, _audio) = listening(&hark, 31);
    stop(&hark, Some(31));
    let missed = TranscriptEvent::Missed("lost some".into());
    let after = vec![
        partial("John"),
        said("John 3:16"),
        missed,
        TranscriptEvent::Error("closed".into()),
        TranscriptEvent::Disconnected,
    ];
    hear(&hark, &live, true, false, after);
    assert_eq!(heard.each_ref().map(|h| h.so_far().len()), [0, 1, 1, 0, 0]);

    let (live, _audio) = listening(&hark, 32);
    hear(&hark, &live, true, false, vec![said("John 3:17")]);
    assert_eq!(cards(&found), (json!(32), vec![json!("John 3:17")]));
}

#[test]
fn test_mic_shows_the_words_and_acts_on_none_of_them() {
    let hark = Hark::new();
    let _library = open_library(&hark);
    let words = hark.listen("transcript_final");
    let found = hark.listen("verse_detections");

    let (live, _audio) = listening(&hark, 41);
    hear(&hark, &live, false, false, vec![partial("John 3"), said("John 3:16")]);
    assert_eq!(words.so_far().len(), 1);
    stop(&hark, Some(41));

    let (live, _audio) = listening(&hark, 42);
    hear(&hark, &live, true, false, vec![said("John 3:16")]);
    assert_eq!(cards(&found), (json!(42), vec![json!("John 3:16")]));
}

#[test]
fn the_transcript_is_kept_on_disk_only_when_asked() {
    let hark = Hark::new();
    let kept = || std::fs::read_dir(hark.folder.join("transcripts")).map_or(Vec::new(), |files| files.flatten().collect());
    let (live, _audio) = listening(&hark, 51);
    hear(&hark, &live, false, false, vec![said("not kept")]);
    assert!(kept().is_empty());

    hear(&hark, &live, false, true, vec![partial("let"), said("let us pray"), said("amen")]);
    let files = kept();
    assert_eq!(files.len(), 1);
    let text = std::fs::read_to_string(files[0].path()).unwrap();
    let lines: Vec<Value> = text.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(lines.iter().map(|l| &l["text"]).collect::<Vec<_>>(), ["let us pray", "amen"]);
}
