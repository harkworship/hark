//! What the phone's Search sheet looks up, from the same song and Bible code
//! the app's own Search uses.

use std::sync::Mutex;

use hark_api::{Found, Hit, HitKind, SearchError, SearchKind, SearchProvider};
use hark_bible::{parse_typed_reference, BibleDb, SongSummary, Verse};
use tauri::{AppHandle, Manager, Runtime};

use crate::state::{bible_db, lock_or_recover, AppState};

/// The most songs one search sends back.
const SONGS_MAX: usize = 20;
/// How many verses after a reference come with it, so a phone can step on.
const NEXT_VERSES: i32 = 3;

/// Looks up what the phone asks for in the app's databases, in the Bible the
/// operator has chosen.
pub struct AppSearch<R: Runtime> {
    pub app: AppHandle<R>,
}

impl<R: Runtime> SearchProvider for AppSearch<R> {
    fn search(&self, kind: SearchKind, query: &str) -> Result<Found, SearchError> {
        let state = self.app.state::<Mutex<AppState>>();
        let db = bible_db(&state).map_err(SearchError)?;
        let translation = lock_or_recover(&state).active_translation_id;
        find(&db, translation, kind, query)
    }
}

/// The lookup itself, apart from the app, so it can be tested on a fixture.
pub fn find(
    db: &BibleDb,
    translation: i64,
    kind: SearchKind,
    query: &str,
) -> Result<Found, SearchError> {
    match kind {
        SearchKind::Songs => songs(db, query),
        SearchKind::Bible => bible(db, translation, query),
    }
}

fn songs(db: &BibleDb, query: &str) -> Result<Found, SearchError> {
    let (found, previews) = db
        .search_songs_with_previews(query, None, SONGS_MAX)
        .map_err(|e| SearchError(e.to_string()))?;
    // The hits are still right without their first lines, so keep them.
    let mut firsts: std::collections::HashMap<(String, i64), String> = previews
        .unwrap_or_else(|e| {
            log::warn!("[DB] Song previews failed ({e}); sending the hits without them");
            Vec::new()
        })
        .into_iter()
        .map(|p| (p.key, p.first_line))
        .collect();
    let results = found
        .into_iter()
        .map(|song| {
            let first = firsts.remove(&(song.hymnal_slug.clone(), song.id));
            song_hit(song, first.as_deref())
        })
        .collect();
    Ok(Found { results, ..Found::default() })
}

fn song_hit(song: SongSummary, first_line: Option<&str>) -> Hit {
    let first = first_line.map(str::trim).filter(|l| !l.is_empty());
    let (kind, label) = match song.number {
        Some(number) => (HitKind::Hymn, format!("{} {number}", song.collection)),
        None => (HitKind::Song, "Song".to_string()),
    };
    Hit {
        id: format!("{}:{}", song.hymnal_slug, song.id),
        kind,
        title: song.title,
        detail: first.map_or(label.clone(), |line| format!("{label} · {line}")),
        text: None,
    }
}

fn bible(db: &BibleDb, translation: i64, query: &str) -> Result<Found, SearchError> {
    let books = db.list_books(translation).map_err(|e| SearchError(e.to_string()))?;
    let Some(place) = parse_typed_reference(query, &books) else {
        return Ok(Found::default());
    };
    // A chapter alone starts at its first verse.
    let (start, end) = (place.start.unwrap_or(1), place.end.unwrap_or(place.start.unwrap_or(1)));
    let asked = db
        .get_verse_range(translation, place.book.book_number, place.chapter, start, end)
        .map_err(|e| SearchError(e.to_string()))?;
    // A range has to begin on a verse the translation has.
    if asked.first().is_none_or(|v| v.verse != start) {
        return Ok(Found::default());
    }
    let after = db
        .get_verse_range(translation, place.book.book_number, place.chapter, end + 1, end + NEXT_VERSES)
        .map_err(|e| SearchError(e.to_string()))?;
    let version = db
        .list_translations()
        .map_err(|e| SearchError(e.to_string()))?
        .into_iter()
        .find(|t| t.id == translation)
        .map(|t| t.abbreviation);
    let detail = format!("Scripture · {}", version.as_deref().unwrap_or("Bible"));
    Ok(Found {
        results: vec![passage_hit(&asked, &detail)],
        next: after.iter().map(|v| passage_hit(std::slice::from_ref(v), &detail)).collect(),
        version,
    })
}

/// One result for a run of verses in one chapter.
fn passage_hit(verses: &[Verse], detail: &str) -> Hit {
    let (first, last) = (&verses[0], &verses[verses.len() - 1]);
    let numbers = if first.verse == last.verse {
        first.verse.to_string()
    } else {
        format!("{}\u{2013}{}", first.verse, last.verse)
    };
    let id_numbers = if first.verse == last.verse {
        first.verse.to_string()
    } else {
        format!("{}-{}", first.verse, last.verse)
    };
    let text = verses.iter().map(|v| v.text.trim()).collect::<Vec<_>>().join(" ");
    Hit {
        id: format!("{}:{}:{}:{id_numbers}", first.translation_id, first.book_number, first.chapter),
        kind: HitKind::Verse,
        title: format!("{} {}:{numbers}", first.book_name, first.chapter),
        detail: detail.to_string(),
        text: Some(text),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hark_bible::testing::{add_john_verse, bible_with, fixture};

    #[test]
    fn a_hymn_number_finds_the_hymn_and_says_which_book_it_is_in() {
        let (db, _bundled, _user) = fixture();
        let found = find(&db, 1, SearchKind::Songs, "1").unwrap();
        let hit = &found.results[0];
        assert_eq!(hit.id, "sda:1");
        assert_eq!(hit.kind, HitKind::Hymn);
        assert_eq!(hit.title, "Amazing Grace");
        assert_eq!(hit.detail, "SDA Hymnal 1 \u{b7} Amazing grace how sweet the sound");
        assert!(found.next.is_empty() && found.version.is_none());
    }

    #[test]
    fn words_find_a_song_by_title_or_first_line() {
        let (db, _bundled, _user) = fixture();
        let by_title = find(&db, 1, SearchKind::Songs, "holy").unwrap();
        assert_eq!(by_title.results.len(), 1);
        assert_eq!(by_title.results[0].id, "sda:2");
        let by_line = find(&db, 1, SearchKind::Songs, "sweet sound").unwrap();
        assert_eq!(by_line.results[0].id, "sda:1");
        assert!(find(&db, 1, SearchKind::Songs, "zzzz").unwrap().results.is_empty());
    }

    #[test]
    fn a_reference_finds_the_verse_in_the_chosen_bible_and_says_which() {
        let (db, _file) = bible_with(&[(1, "KJV"), (2, "NIV")]);
        let kjv = find(&db, 1, SearchKind::Bible, "john 3:16").unwrap();
        assert_eq!(kjv.results.len(), 1);
        let hit = &kjv.results[0];
        assert_eq!((hit.id.as_str(), hit.title.as_str()), ("1:43:3:16", "John 3:16"));
        assert_eq!(hit.detail, "Scripture \u{b7} KJV");
        assert_eq!(hit.text.as_deref(), Some("For God so loved the world (KJV)"));
        assert_eq!(kjv.version.as_deref(), Some("KJV"));
        // Verses after it are none, since the fixture has only the one.
        assert!(kjv.next.is_empty());
        let niv = find(&db, 2, SearchKind::Bible, "jn 3.16").unwrap();
        assert_eq!(niv.results[0].id, "2:43:3:16");
        assert_eq!(niv.version.as_deref(), Some("NIV"));
    }

    #[test]
    fn a_range_comes_as_one_passage_and_the_next_three_verses_follow() {
        let (db, file) = bible_with(&[(1, "KJV")]);
        for n in [17, 18, 19, 20, 21] {
            add_john_verse(&file, 1, 3, n, &format!("verse {n}"));
        }
        let found = find(&db, 1, SearchKind::Bible, "john 3:16-17").unwrap();
        let hit = &found.results[0];
        assert_eq!((hit.id.as_str(), hit.title.as_str()), ("1:43:3:16-17", "John 3:16\u{2013}17"));
        assert_eq!(hit.text.as_deref(), Some("For God so loved the world (KJV) verse 17"));
        let next: Vec<_> = found.next.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(next, ["John 3:18", "John 3:19", "John 3:20"]);
        assert_eq!(found.next[0].text.as_deref(), Some("verse 18"));
        // A range that begins on a verse the Bible doesn't have is no place.
        assert!(find(&db, 1, SearchKind::Bible, "john 3:30-31").unwrap().results.is_empty());
    }

    #[test]
    fn something_that_is_not_a_place_or_is_not_there_finds_nothing() {
        let (db, _file) = bible_with(&[(1, "KJV")]);
        for q in ["amazing grace", "john 3:17", "john 9:1", "john 0:1", "100", "xyz 1:1"] {
            let found = find(&db, 1, SearchKind::Bible, q).unwrap();
            assert!(found.results.is_empty(), "{q}");
        }
    }
}
