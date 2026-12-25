//! Reading mode: follows the preacher through a chapter, verse by verse.

use std::sync::atomic::Ordering;
use std::sync::{Mutex, MutexGuard};

use hark_bible::BibleError;
use hark_detection::{ChapterChange, ReadingAdvance, ReadingMode};
use tauri::{AppHandle, Manager, Runtime, State};

use super::session::{bible_read_failed, emit_if_live, Live};
use crate::state::{lock_or_recover, AppState};

/// Clear the reading cursor for a new session.
pub(super) fn reset_reading(rm: &Mutex<ReadingMode>) {
    *lock_or_recover(rm) = ReadingMode::new();
}

/// Lock the reading cursor to change it, but only while `live` is running.
/// A worker can still be in a chapter lookup when its session stops. Checking
/// under the lock means it either changes the cursor before the next session
/// resets it, or sees the stop and leaves the cursor alone.
pub(super) fn reading_if_live<'a>(
    rm: &'a Mutex<ReadingMode>,
    live: &Live,
) -> Option<MutexGuard<'a, ReadingMode>> {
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
        verses
            .iter()
            .find(|(_, text)| !text.trim().is_empty())
            .map_or(1, |(verse, _)| *verse)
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
    if started {
        cursor.current()
    } else {
        None
    }
}

/// A chapter's verses, as `(verse_number, text)`.
type Chapter = Vec<(i32, String)>;

/// A whole chapter in the active translation, with that translation's ID. It's
/// empty when the translation doesn't have the chapter.
fn read_chapter(
    state: &Mutex<AppState>,
    book_number: i32,
    chapter: i32,
) -> (i64, Result<Chapter, BibleError>) {
    // A blocking lock is fine inside spawn_blocking. It drops before the read.
    let (translation_id, db) = {
        let app_state = lock_or_recover(state);
        (app_state.active_translation_id, app_state.bible_db.clone())
    };
    let verses = db.map_or(Ok(vec![]), |db| {
        db.get_chapter(translation_id, book_number, chapter)
    });
    let verses = verses.map(|found| found.into_iter().map(|v| (v.verse, v.text)).collect());
    (translation_id, verses)
}

/// [`read_chapter`], empty too when the read failed, which the operator is told.
fn load_chapter<R: Runtime>(
    app: &AppHandle<R>,
    live: &Live,
    book_number: i32,
    chapter: i32,
) -> (i64, Chapter) {
    let t_db = std::time::Instant::now();
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let (translation_id, verses) = read_chapter(&app_managed, book_number, chapter);
    log::info!("[READING] get_chapter took {:?}", t_db.elapsed());
    let verses = verses.unwrap_or_else(|e| {
        bible_read_failed(app, live, "Reading a chapter", &e);
        vec![]
    });
    (translation_id, verses)
}

/// Handle reading mode. If it's active, test the transcript against the
/// expected verse. If direct detection just found a new verse, start or
/// restart reading mode. Returns `true` when reading mode handled the
/// transcript, which skips semantic handling.
pub(super) fn check_reading_mode<R: Runtime>(
    app: &AppHandle<R>,
    live: &Live,
    transcript: &str,
    direct_found: bool,
) -> bool {
    let rm_managed: &Mutex<ReadingMode> = app.state::<Mutex<ReadingMode>>().inner();

    // When direct detection finds a verse, maybe start or restart reading mode.
    // If reading mode is already on a book and chapter, don't jump to a
    // different book on a weak match. Bare numbers cause false positives, like
    // "verse 5" read as "Job 3:5", and those would hijack the reading session.
    if direct_found {
        let (verse_info, whole_chapter) = {
            let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
            let detector = lock_or_recover(&detector_state);
            (
                detector.recent_detections().front().cloned(),
                detector.named_whole_chapter(),
            )
        };

        if let Some(recent) = verse_info {
            // Hark is already following this book and chapter, unless it stopped or
            // lost its place. Any other clear reference moves the reading.
            let should_start = {
                let rm = lock_or_recover(rm_managed);
                !rm.is_active()
                    || rm.is_lost()
                    || rm.current_book() != recent.book_number
                    || rm.current_chapter() != recent.chapter
            };

            if should_start {
                let (translation_id, verses) =
                    load_chapter(app, live, recent.book_number, recent.chapter);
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
                log::debug!("[READING] Checking chapter command for: {transcript:?}");
                let change = rm.check_chapter_command(transcript);
                let to_come = rm.chapter_to_come().map(|chapter| (rm.current_book(), chapter));
                drop(rm);
                if let Some((book, chapter)) = to_come {
                    let detector: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
                    lock_or_recover(&detector).open_chapter(book, chapter);
                }
                change
            }
        };

        if let Some(change) = chapter_change {
            let (translation_id, verses) =
                load_chapter(app, live, change.book_number, change.new_chapter);
            if let Some(advance) = enter_chapter(rm_managed, live, &change, translation_id, verses)
            {
                emit_if_live(app, live, "reading_mode_verse", &advance);
                follow_reading(app, &advance);
            }
            // Handled even when refused. The numbers aren't for the old chapter.
            return true;
        }
    }

    // Check for verse advancement. This also runs while paused (has_verses but
    // not active) so "verse N" can resume the reading after a timeout, unless a
    // song was called for since.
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
fn follow_reading<R: Runtime>(app: &AppHandle<R>, advance: &ReadingAdvance) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    lock_or_recover(&detector_state).follow_reading(
        advance.book_number,
        advance.chapter,
        advance.verse,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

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
        let live = Live {
            active: Arc::new(AtomicBool::new(true)),
            session: 1,
        };

        let advance = enter_chapter(&rm, &live, &to_john_4(), 3, john_4()).unwrap();

        assert_eq!(advance.reference, "John 4:2");
        assert_eq!(advance.verse_text, "second");
        assert_eq!(advance.translation_id, 3);
        assert_eq!(lock_or_recover(&rm).current_chapter(), 4);
    }

    #[test]
    fn a_chapter_command_for_a_missing_or_blank_verse_shows_nothing() {
        let live = Live {
            active: Arc::new(AtomicBool::new(true)),
            session: 1,
        };
        let chapters = [
            vec![(1, "first".to_string())],
            vec![(1, "first".into()), (3, "third".into())],
            vec![(1, "first".into()), (2, "  ".into()), (3, "third".into())],
            vec![],
        ];
        for verses in chapters {
            let rm = reading_john_3();

            assert_eq!(
                enter_chapter(&rm, &live, &to_john_4(), 3, verses.clone()),
                None,
                "{verses:?}"
            );

            let mut cursor = lock_or_recover(&rm);
            assert_eq!(
                (cursor.current_chapter(), cursor.current_verse()),
                (3, Some(1))
            );
            // The speaker is in John 4, so a verse number isn't one in John 3.
            assert_eq!(cursor.check_transcript("verse 2"), None, "{verses:?}");
        }
    }

    #[test]
    fn a_chapter_that_cannot_be_read_is_not_one_the_bible_lacks() {
        let state = Mutex::new(AppState::new());
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        lock_or_recover(&state).bible_db = Some(Arc::new(db));
        assert_eq!(read_chapter(&state, 43, 3).1.unwrap().len(), 1);
        assert_eq!(read_chapter(&state, 43, 7).1.unwrap(), []);

        // A library with its hymns but no Bible tables.
        let (db, _bundled, _user) = hark_bible::testing::fixture();
        lock_or_recover(&state).bible_db = Some(Arc::new(db));
        assert!(read_chapter(&state, 43, 7).1.is_err());
    }

    #[test]
    fn a_chapter_without_a_verse_opens_at_the_first_one_it_has() {
        let live = Live {
            active: Arc::new(AtomicBool::new(true)),
            session: 1,
        };
        let rm = reading_john_3();
        let change = ChapterChange {
            start_verse: None,
            ..to_john_4()
        };
        let verses = vec![
            (1, String::new()),
            (2, "second".into()),
            (3, "third".into()),
        ];

        let advance = enter_chapter(&rm, &live, &change, 3, verses).unwrap();

        assert_eq!(advance.reference, "John 4:2");
        assert_eq!((advance.verse, advance.verse_text.as_str()), (2, "second"));
        assert_eq!(lock_or_recover(&rm).current_verse(), Some(2));
    }

    #[test]
    fn a_stopped_worker_leaves_the_cursor_alone() {
        let rm = reading_john_3();
        // The stop landed while this worker was looking up the chapter.
        let live = Live {
            active: Arc::new(AtomicBool::new(false)),
            session: 1,
        };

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
}
