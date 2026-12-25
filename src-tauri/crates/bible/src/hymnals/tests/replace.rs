//! A corrected file taking the place of a hymnal imported before.

use super::*;

fn song(number: Option<i64>, title: &str, text: &str) -> NewSong {
    NewSong {
        number,
        title: title.to_string(),
        sections: vec![NewSongSection {
            label: "Verse 1".to_string(),
            kind: "verse".to_string(),
            text: text.to_string(),
        }],
    }
}

/// Every song of the hymnal: id, number, title and words.
fn held(db: &BibleDb, slug: &str) -> Vec<(i64, Option<i64>, String, String)> {
    let conn = db.point_conn();
    let mut read = conn
        .prepare(&format!(
            "SELECT s.id, s.number, s.title, x.text FROM {USER_DB_SCHEMA}.songs s \
             JOIN {USER_DB_SCHEMA}.song_sections x ON x.song_id = s.id \
             WHERE s.hymnal_slug = ?1 ORDER BY s.id"
        ))
        .unwrap();
    let rows = read
        .query_map([slug], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

/// Schedule rows and links hold a song's id, so it has to stay with the same song.
#[test]
fn a_corrected_song_keeps_its_id() {
    let (db, _b, _u) = fixture();
    let meta = sample_meta("Our songs");
    let old = [
        song(Some(1), "Morning Song", "Morning breks"),
        song(Some(2), "Evning Song", "Evening falls\nThe day is done"),
        song(Some(3), "Noon Song", "Noon is here"),
        song(None, "Chorus", "Sing it once"),
        song(None, "Chorus", "Sing it twice"),
    ];
    db.create_user_hymnal("user-ours", &meta, &old).unwrap();
    db.create_user_hymnal("user-next", &sample_meta("Next"), &sample_songs()).unwrap();
    let ids: Vec<i64> = held(&db, "user-ours").iter().map(|s| s.0).collect();
    let next = held(&db, "user-next");

    let info = db
        .replace_user_hymnal(
            "user-ours",
            &sample_meta("Our Songs"),
            &[
                song(Some(3), "Another Song", "Nothing like the old one"),
                song(Some(2), "Evening Song", "Evening falls\nThe day is over"),
                song(Some(7), "Morning Song", "Morning breaks"),
                song(None, "Chorus", "Sing it once more"),
            ],
        )
        .unwrap();
    assert_eq!((info.name.as_str(), info.song_count, info.sort_order), ("Our Songs", 4, 2));

    let now = held(&db, "user-ours");
    let words = |id: i64| now.iter().find(|s| s.0 == id).map(|s| s.3.as_str());
    assert_eq!(words(ids[0]), Some("Morning breaks"), "numbered again");
    assert_eq!(words(ids[1]), Some("Evening falls\nThe day is over"), "its title corrected");
    assert_eq!(words(ids[2]), None, "another song took its number, not its id");
    assert_eq!(words(ids[3]), Some("Sing it once more"));
    assert_eq!(words(ids[4]), None);
    assert!(!ids.contains(&now.last().unwrap().0), "a new song has a new id");

    // The words are searched as they are now, and the hymnal beside it is untouched.
    assert_eq!(count_fts(&db), 6);
    let finds = |words: &str| db.search_songs(words, Some("user-ours"), 10).unwrap().len();
    assert_eq!((finds("breaks"), finds("breks")), (1, 0));
    assert_eq!(held(&db, "user-next"), next);
}

/// Two tunes of one hymn share its title, so only the number says which is which.
#[test]
fn songs_with_one_title_each_keep_their_own_id() {
    let (db, _b, _u) = fixture();
    let first = song(Some(1), "Abide with Me", "Fast falls the eventide");
    let second = song(Some(2), "Abide with Me", "The darkness deepens");
    db.create_user_hymnal("user-ours", &sample_meta("Our songs"), &[first, second]).unwrap();
    let ids: Vec<i64> = held(&db, "user-ours").iter().map(|s| s.0).collect();

    // The corrected file lists them the other way round, with one more.
    let songs = [
        song(Some(3), "Abide with Me", "Help of the helpless"),
        song(Some(2), "Abide with Me", "The darkness deepens, Lord"),
        song(Some(1), "Abide with Me", "Fast falls the even tide"),
    ];
    db.replace_user_hymnal("user-ours", &sample_meta("Our songs"), &songs).unwrap();

    let now = held(&db, "user-ours");
    let number = |id: i64| now.iter().find(|s| s.0 == id).and_then(|s| s.1);
    assert_eq!((now.len(), number(ids[0]), number(ids[1])), (3, Some(1), Some(2)));
}

/// A replacement that stops part way leaves the hymnal as it was, name and all.
#[test]
fn a_replacement_that_fails_leaves_the_old_hymnal_whole() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-ours", &sample_meta("Our songs"), &sample_songs()).unwrap();
    let before = held(&db, "user-ours");
    db.point_conn()
        .execute_batch(&format!(
            "CREATE TRIGGER {USER_DB_SCHEMA}.boom_guard \
             BEFORE INSERT ON songs WHEN NEW.title = '__BOOM__' \
             BEGIN SELECT RAISE(ABORT, 'boom'); END;"
        ))
        .unwrap();

    let songs = [song(Some(1), "First Imported Hymn", "New words"), song(Some(2), "__BOOM__", "x")];
    let err = db.replace_user_hymnal("user-ours", &sample_meta("New name"), &songs).unwrap_err();
    assert!(matches!(err, BibleError::DatabaseError(_)), "{err:?}");
    assert_eq!(held(&db, "user-ours"), before);
    assert_eq!(count_fts(&db), 2);
    let listed = db.list_hymnals().unwrap();
    assert_eq!(listed.iter().find(|h| h.slug == "user-ours").unwrap().name, "Our songs");
}

#[test]
fn a_built_in_or_missing_hymnal_is_never_replaced() {
    let (db, _b, _u) = fixture();
    let replace = |slug| db.replace_user_hymnal(slug, &sample_meta("Mine"), &sample_songs());
    assert!(matches!(replace("sda"), Err(BibleError::InvalidReference(_))));
    assert!(matches!(replace("user-gone"), Err(BibleError::NotFound(_))));
    assert_eq!(count_all(&db, "songs"), 0);
}
