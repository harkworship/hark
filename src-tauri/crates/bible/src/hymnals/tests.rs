//! Integration tests for the user-hymnal write layer. They use a bundled
//! fixture DB and a writable user DB in temp files, set up like the
//! `integration` module in `songs.rs`.

use super::*;
use crate::db::hymnal_schema_ddl;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

mod replace;

/// Deletes a temp DB file and its WAL and SHM files on drop. Drop the `BibleDb`
/// holding the connection first.
struct TempDb {
    path: PathBuf,
}

impl TempDb {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let mut path = std::env::temp_dir();
        path.push(format!("hark-bible-wtest-{tag}-{pid}-{n}.db"));
        let _ = std::fs::remove_file(&path);
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        for ext in ["-wal", "-shm"] {
            let mut p = self.path.clone();
            p.set_file_name(format!(
                "{}{ext}",
                self.path.file_name().unwrap().to_string_lossy()
            ));
            let _ = std::fs::remove_file(&p);
        }
    }
}

/// Seed the bundled fixture with the two builtins, `sda` at sort 0 and
/// `popular` at sort 1. It needs no songs because the write layer never touches
/// `main`.
fn seed_bundled(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(&hymnal_schema_ddl()).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
             VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0); \
         INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
             VALUES ('popular', 'Popular Hymns', 'en', NULL, '', 1, 1);",
    )
    .unwrap();
}

/// A `BibleDb` over the bundled fixture and an empty user DB, plus the temp
/// guards. Drop the db first.
fn fixture() -> (BibleDb, TempDb, TempDb) {
    let bundled = TempDb::new("bundled");
    let user = TempDb::new("user");
    seed_bundled(bundled.path());
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    (db, bundled, user)
}

fn sample_meta(name: &str) -> NewHymnal {
    NewHymnal {
        name: name.to_string(),
        language: "en".to_string(),
        family: None,
        license: "Test license".to_string(),
    }
}

fn sample_songs() -> Vec<NewSong> {
    vec![
        NewSong {
            number: Some(1),
            title: "First Imported Hymn".to_string(),
            sections: vec![
                NewSongSection {
                    label: "Verse 1".to_string(),
                    kind: "verse".to_string(),
                    text: "Glorious sunshine fills the morning\nuniquelyricword shines".to_string(),
                },
                NewSongSection {
                    label: "Refrain".to_string(),
                    kind: "refrain".to_string(),
                    text: "Sing aloud forever".to_string(),
                },
            ],
        },
        NewSong {
            number: Some(2),
            title: "Second Imported Hymn".to_string(),
            sections: vec![NewSongSection {
                label: "Verse 1".to_string(),
                kind: "verse".to_string(),
                text: "Another melody rising high".to_string(),
            }],
        },
    ]
}

/// Total rows in a userdb table.
fn count_all(db: &BibleDb, table: &str) -> i64 {
    let conn = db.point_conn();
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {USER_DB_SCHEMA}.{table}"),
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// Rows of a userdb table matching `WHERE {col} = slug`.
fn count_where(db: &BibleDb, table: &str, col: &str, slug: &str) -> i64 {
    let conn = db.point_conn();
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {USER_DB_SCHEMA}.{table} WHERE {col} = ?1"),
        rusqlite::params![slug],
        |row| row.get(0),
    )
    .unwrap()
}

/// Songs in a user hymnal (`songs.hymnal_slug = slug`).
fn count_songs(db: &BibleDb, slug: &str) -> i64 {
    count_where(db, "songs", "hymnal_slug", slug)
}

/// `hymnals` rows for a slug (`hymnals.slug = slug`).
fn count_hymnals(db: &BibleDb, slug: &str) -> i64 {
    count_where(db, "hymnals", "slug", slug)
}

fn count_fts(db: &BibleDb) -> i64 {
    count_all(db, "songs_fts")
}

// ── fts_body parity ─────────────────────────────────────────────

#[test]
fn fts_body_matches_bundled_pipeline() {
    // The pipeline does sections.flatMap(s => s.lines).join("\n"). Each stored
    // section text is already lines.join("\n"), so joining the texts with "\n"
    // gives the same string.
    let sections = vec![
        NewSongSection {
            label: "V1".into(),
            kind: "verse".into(),
            text: "line a\nline b".into(),
        },
        NewSongSection {
            label: "V2".into(),
            kind: "verse".into(),
            text: "line c".into(),
        },
    ];
    assert_eq!(fts_body(&sections), "line a\nline b\nline c");
    assert_eq!(fts_body(&[]), "");
}

// ── off ─────────────────────────────────────────────────────────

const NO_SONGS: [crate::songs::SongSummary; 0] = [];
#[test]
fn an_off_hymnal_stays_in_the_list_so_it_can_come_back_on() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-aaa", &sample_meta("My Hymns"), &sample_songs()).unwrap();
    db.set_hymnals_off(&["sda".to_string(), "user-aaa".to_string()]);
    assert!(db.hymnal_is_off("sda") && db.hymnal_is_off("user-aaa"));
    assert!(!db.hymnal_is_off("popular"));
    let slugs: Vec<String> = db.list_hymnals().unwrap().into_iter().map(|h| h.slug).collect();
    assert!(slugs.contains(&"sda".to_string()) && slugs.contains(&"user-aaa".to_string()));
    assert_eq!(db.search_songs("uniquelyricword", None, 10).unwrap(), NO_SONGS);
    db.set_hymnals_off(&[]);
    assert!(!db.hymnal_is_off("sda"));
    assert_eq!(db.search_songs("uniquelyricword", None, 10).unwrap().len(), 1);
}

#[test]
fn deleting_an_off_hymnal_leaves_nothing_behind() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-aaa", &sample_meta("My Hymns"), &sample_songs()).unwrap();
    db.set_hymnals_off(&["user-aaa".to_string()]);
    db.delete_user_hymnal("user-aaa").unwrap();
    assert_eq!(count_songs(&db, "user-aaa"), 0);
    // A hymnal added again under the same slug is still off until turned on.
    db.create_user_hymnal("user-aaa", &sample_meta("My Hymns"), &sample_songs()).unwrap();
    assert_eq!(db.search_songs("uniquelyricword", None, 10).unwrap(), NO_SONGS);
}

// ── create ──────────────────────────────────────────────────────

#[test]
fn create_user_hymnal_appears_in_list_and_is_queryable() {
    let (db, _b, _u) = fixture();

    let info = db
        .create_user_hymnal("user-aaa", &sample_meta("My Hymns"), &sample_songs())
        .unwrap();
    assert_eq!(info.slug, "user-aaa");
    assert_eq!(info.name, "My Hymns");
    assert!(!info.builtin);
    assert_eq!(info.song_count, 2);
    // First user hymnal gets sort_order 2 (past builtins 0/1).
    assert_eq!(info.sort_order, 2);

    // list_hymnals puts it after the two builtins.
    let hymnals = db.list_hymnals().unwrap();
    let slugs: Vec<_> = hymnals.iter().map(|h| h.slug.as_str()).collect();
    assert_eq!(slugs, ["sda", "popular", "user-aaa"]);
    let listed = hymnals.iter().find(|h| h.slug == "user-aaa").unwrap();
    assert_eq!(*listed, info, "list_hymnals row must equal the returned info");
    assert_eq!(listed.song_count, 2);

    // get_song reads sections from the same DB, and collection is the hymnal name.
    let summaries = db.list_songs(Some("user-aaa"), 100).unwrap();
    assert_eq!(summaries.len(), 2);
    let first = db.get_song("user-aaa", summaries[0].id).unwrap().unwrap();
    assert_eq!(first.collection, "My Hymns");
    assert_eq!(first.sections.len(), 2);
    assert_eq!(first.sections[0].label, "Verse 1");
    assert_eq!(first.sections[0].position, 0);
    assert_eq!(first.sections[1].position, 1);
    assert_eq!(
        first.sections[0].text,
        "Glorious sunshine fills the morning\nuniquelyricword shines"
    );

    // search_songs finds it through FTS, including by a word that only appears in
    // a section body. That shows the body was indexed.
    let hits = db.search_songs("uniquelyricword", None, 50).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].hymnal_slug, "user-aaa");
    assert_eq!(hits[0].collection, "My Hymns");

    drop(db);
}

#[test]
fn create_two_hymnals_increments_sort_order() {
    let (db, _b, _u) = fixture();
    let a = db
        .create_user_hymnal("user-a", &sample_meta("A"), &[])
        .unwrap();
    let b = db
        .create_user_hymnal("user-b", &sample_meta("B"), &[])
        .unwrap();
    assert_eq!(a.sort_order, 2);
    assert_eq!(b.sort_order, 3, "second user hymnal sorts after the first");

    let hymnals = db.list_hymnals().unwrap();
    let slugs: Vec<_> = hymnals.iter().map(|h| h.slug.as_str()).collect();
    assert_eq!(slugs, ["sda", "popular", "user-a", "user-b"]);
    drop(db);
}

#[test]
fn create_empty_hymnal_has_count_zero() {
    let (db, _b, _u) = fixture();
    let info = db
        .create_user_hymnal("user-empty", &sample_meta("Empty Set"), &[])
        .unwrap();
    assert_eq!(info.song_count, 0);

    let hymnals = db.list_hymnals().unwrap();
    let listed = hymnals.iter().find(|h| h.slug == "user-empty").unwrap();
    assert_eq!(listed.song_count, 0);
    assert!(db.list_songs(Some("user-empty"), 100).unwrap().is_empty());
    drop(db);
}

#[test]
fn create_rejects_collision_with_builtin_slug() {
    let (db, _b, _u) = fixture();
    // 'sda' is a builtin in main, so this must fail without writing anything.
    let err = db
        .create_user_hymnal("sda", &sample_meta("Fake SDA"), &sample_songs())
        .unwrap_err();
    assert!(
        matches!(err, BibleError::InvalidReference(_)),
        "expected InvalidReference, got {err:?}"
    );
    // Nothing landed in userdb.
    assert_eq!(count_all(&db, "hymnals"), 0);
    assert_eq!(count_all(&db, "songs"), 0);
    assert_eq!(count_fts(&db), 0);
    drop(db);
}

#[test]
fn create_rejects_collision_with_existing_user_slug() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-dup", &sample_meta("Original"), &sample_songs())
        .unwrap();

    let before_hymnals = count_all(&db, "hymnals");
    let before_songs = count_all(&db, "songs");
    let before_fts = count_fts(&db);

    let err = db
        .create_user_hymnal("user-dup", &sample_meta("Dup"), &sample_songs())
        .unwrap_err();
    assert!(matches!(err, BibleError::InvalidReference(_)));

    // No second hymnal, songs or FTS rows.
    assert_eq!(count_all(&db, "hymnals"), before_hymnals);
    assert_eq!(count_all(&db, "songs"), before_songs);
    assert_eq!(count_fts(&db), before_fts);
    drop(db);
}

#[test]
fn a_book_in_two_languages_goes_in_together() {
    let (db, _b, _u) = fixture();
    let songs = sample_songs();
    let en = NewHymnal { family: Some("pcg".into()), ..sample_meta("Presbyterian Hymnal") };
    let tw = NewHymnal { language: "tw".into(), ..en.clone() };
    let added = db
        .create_user_hymnals(&[("pcg", &en, &songs), ("pcg-twi", &tw, &songs)])
        .unwrap();
    assert_eq!(added.iter().map(|h| h.sort_order).collect::<Vec<_>>(), [2, 3]);
    let listed = db.list_hymnals().unwrap();
    let slugs: Vec<_> = listed.iter().filter(|h| !h.builtin).map(|h| h.slug.as_str()).collect();
    assert_eq!(slugs, ["pcg", "pcg-twi"]);
    assert_eq!(count_songs(&db, "pcg-twi"), 2);
    drop(db);
}

#[test]
fn a_language_put_back_takes_its_place_in_the_book_again() {
    let (db, _b, _u) = fixture();
    let songs = sample_songs();
    let en = NewHymnal { family: Some("pcg".into()), ..sample_meta("Presbyterian Hymnal") };
    let tw = NewHymnal { language: "tw".into(), ..en.clone() };
    db.create_user_hymnals(&[("pcg", &en, &songs), ("pcg-twi", &tw, &songs)])
        .unwrap();
    db.delete_user_hymnal("pcg").unwrap();
    db.create_user_hymnals(&[("pcg", &en, &songs)]).unwrap();

    db.order_user_hymnals(&["pcg", "pcg-twi", "not-here"]).unwrap();

    let listed = db.list_hymnals().unwrap();
    let slugs: Vec<_> = listed.iter().filter(|h| !h.builtin).map(|h| h.slug.as_str()).collect();
    assert_eq!(slugs, ["pcg", "pcg-twi"]);
    drop(db);
}

#[test]
fn a_book_in_four_languages_keeps_the_order_asked_for() {
    let (db, _b, _u) = fixture();
    let songs = sample_songs();
    let meta = NewHymnal { family: Some("pcg".into()), ..sample_meta("Presbyterian Hymnal") };
    for slug in ["pcg-ga", "pcg", "pcg-ewe", "pcg-twi"] {
        db.create_user_hymnal(slug, &meta, &songs).unwrap();
    }
    let asked = ["pcg", "pcg-twi", "pcg-ga", "pcg-ewe"];

    db.order_user_hymnals(&asked).unwrap();

    let listed = db.list_hymnals().unwrap();
    let slugs: Vec<_> = listed.iter().filter(|h| !h.builtin).map(|h| h.slug.as_str()).collect();
    assert_eq!(slugs, asked);
    drop(db);
}

#[test]
fn a_book_whose_second_language_fails_leaves_nothing() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("pcg-twi", &sample_meta("Already here"), &sample_songs())
        .unwrap();
    let before = (count_all(&db, "hymnals"), count_all(&db, "songs"), count_fts(&db));

    let songs = sample_songs();
    let meta = sample_meta("Presbyterian Hymnal");
    let err = db
        .create_user_hymnals(&[("pcg", &meta, &songs), ("pcg-twi", &meta, &songs)])
        .unwrap_err();
    assert!(matches!(err, BibleError::InvalidReference(_)));
    // The first one was written, then taken back with the second.
    assert_eq!((count_all(&db, "hymnals"), count_all(&db, "songs"), count_fts(&db)), before);
    assert_eq!(count_where(&db, "hymnals", "slug", "pcg"), 0);
    drop(db);
}

#[test]
fn create_rejects_empty_slug() {
    let (db, _b, _u) = fixture();
    let err = db
        .create_user_hymnal("", &sample_meta("Nameless"), &[])
        .unwrap_err();
    assert!(matches!(err, BibleError::InvalidReference(_)));
    assert_eq!(count_all(&db, "hymnals"), 0);
    drop(db);
}

#[test]
fn create_rolls_back_atomically_on_midwrite_failure() {
    let (db, _b, _u) = fixture();

    // Install a temporary trigger on userdb.songs that aborts when a song titled
    // "__BOOM__" is inserted. Triggers aren't transaction-scoped, so it fires
    // inside create_user_hymnal's transaction. The sentinel is on the second song,
    // so the hymnal row and song 1 with its sections and FTS row are already
    // written when the abort hits. That tests rollback of a partly built hymnal
    // instead of a pre-flight check.
    {
        let conn = db.point_conn();
        conn.execute_batch(&format!(
            "CREATE TRIGGER {USER_DB_SCHEMA}.boom_guard \
             BEFORE INSERT ON songs WHEN NEW.title = '__BOOM__' \
             BEGIN SELECT RAISE(ABORT, 'boom'); END;"
        ))
        .unwrap();
    }

    let songs = vec![
        NewSong {
            number: Some(1),
            title: "Good Song".to_string(),
            sections: vec![NewSongSection {
                label: "Verse 1".to_string(),
                kind: "verse".to_string(),
                text: "all fine here".to_string(),
            }],
        },
        NewSong {
            number: Some(2),
            title: "__BOOM__".to_string(),
            sections: vec![NewSongSection {
                label: "Verse 1".to_string(),
                kind: "verse".to_string(),
                text: "never lands".to_string(),
            }],
        },
    ];

    let err = db
        .create_user_hymnal("user-rollback", &sample_meta("Rollback"), &songs)
        .unwrap_err();
    // The RAISE(ABORT) surfaces as a rusqlite DatabaseError.
    assert!(
        matches!(err, BibleError::DatabaseError(_)),
        "expected DatabaseError from the trigger abort, got {err:?}"
    );

    // Drop the trigger so the post-rollback usability check can write.
    {
        let conn = db.point_conn();
        conn.execute_batch(&format!("DROP TRIGGER {USER_DB_SCHEMA}.boom_guard;"))
            .unwrap();
    }

    // Rollback left no hymnal, songs, sections or FTS rows, even though song 1 was
    // inserted before the abort.
    assert_eq!(count_hymnals(&db, "user-rollback"), 0, "hymnal rolled back");
    assert_eq!(count_all(&db, "songs"), 0, "songs rolled back");
    assert_eq!(count_all(&db, "song_sections"), 0, "sections rolled back");
    assert_eq!(count_fts(&db), 0, "fts rolled back");

    // The DB still works afterwards and no sort_order gap is left behind.
    let info = db
        .create_user_hymnal("user-after", &sample_meta("After"), &[])
        .unwrap();
    assert_eq!(info.sort_order, 2, "rolled-back create left no sort_order gap");
    drop(db);
}

// ── delete ──────────────────────────────────────────────────────

#[test]
fn delete_removes_all_four_tables_and_fts() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-del", &sample_meta("To Delete"), &sample_songs())
        .unwrap();
    // It exists and is searchable.
    assert!(!db.search_songs("uniquelyricword", None, 50).unwrap().is_empty());
    assert_eq!(count_songs(&db, "user-del"), 2);

    db.delete_user_hymnal("user-del").unwrap();

    // Gone from all four tables.
    assert_eq!(count_hymnals(&db, "user-del"), 0);
    assert_eq!(count_songs(&db, "user-del"), 0);
    assert_eq!(count_fts(&db), 0, "fts rows removed");
    assert_eq!(count_all(&db, "song_sections"), 0, "sections removed");
    // FTS search no longer finds it.
    assert!(db.search_songs("uniquelyricword", None, 50).unwrap().is_empty());
    // And it's gone from list_hymnals.
    let hymnals = db.list_hymnals().unwrap();
    assert!(hymnals.iter().all(|h| h.slug != "user-del"));
    drop(db);
}

#[test]
fn delete_only_targets_the_named_hymnal() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-keep", &sample_meta("Keep"), &sample_songs())
        .unwrap();
    db.create_user_hymnal("user-drop", &sample_meta("Drop"), &sample_songs())
        .unwrap();

    db.delete_user_hymnal("user-drop").unwrap();

    // The other user hymnal and its songs/fts survive.
    assert_eq!(count_songs(&db, "user-keep"), 2);
    assert_eq!(count_fts(&db), 2, "only the dropped hymnal's fts rows went");
    assert!(!db.search_songs("uniquelyricword", Some("user-keep"), 50).unwrap().is_empty());
    drop(db);
}

#[test]
fn delete_refuses_builtin() {
    let (db, _b, _u) = fixture();
    let err = db.delete_user_hymnal("sda").unwrap_err();
    assert!(
        matches!(err, BibleError::InvalidReference(_)),
        "deleting a builtin must be InvalidReference, got {err:?}"
    );
    // The builtin in main is untouched.
    assert!(db.list_hymnals().unwrap().iter().any(|h| h.slug == "sda"));
    drop(db);
}

#[test]
fn delete_unknown_is_not_found() {
    let (db, _b, _u) = fixture();
    let err = db.delete_user_hymnal("user-nope").unwrap_err();
    assert!(
        matches!(err, BibleError::NotFound(_)),
        "deleting an unknown user hymnal must be NotFound, got {err:?}"
    );
    drop(db);
}

// ── rename ──────────────────────────────────────────────────────

#[test]
fn rename_reflects_in_list_and_song_collection() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-ren", &sample_meta("Old Name"), &sample_songs())
        .unwrap();

    db.rename_user_hymnal("user-ren", "Brand New Name").unwrap();

    // list_hymnals shows the new name.
    let hymnals = db.list_hymnals().unwrap();
    let h = hymnals.iter().find(|h| h.slug == "user-ren").unwrap();
    assert_eq!(h.name, "Brand New Name");

    // SongSummary.collection comes from the read layer's join and shows the new name.
    let summaries = db.list_songs(Some("user-ren"), 100).unwrap();
    assert!(summaries.iter().all(|s| s.collection == "Brand New Name"));
    // get_song too.
    let song = db.get_song("user-ren", summaries[0].id).unwrap().unwrap();
    assert_eq!(song.collection, "Brand New Name");

    // The denormalized songs.collection column was updated as well.
    {
        let conn = db.point_conn();
        let stored: String = conn
            .query_row(
                &format!(
                    "SELECT collection FROM {USER_DB_SCHEMA}.songs \
                     WHERE hymnal_slug = 'user-ren' LIMIT 1"
                ),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, "Brand New Name");
    }
    drop(db);
}

#[test]
fn rename_refuses_builtin_and_unknown_and_empty() {
    let (db, _b, _u) = fixture();
    db.create_user_hymnal("user-r2", &sample_meta("Name"), &[])
        .unwrap();

    let builtin = db.rename_user_hymnal("sda", "Nope").unwrap_err();
    assert!(matches!(builtin, BibleError::InvalidReference(_)));

    let unknown = db.rename_user_hymnal("user-ghost", "Nope").unwrap_err();
    assert!(matches!(unknown, BibleError::NotFound(_)));

    let empty = db.rename_user_hymnal("user-r2", "").unwrap_err();
    assert!(matches!(empty, BibleError::InvalidReference(_)));
    // Name unchanged after the failed empty-rename.
    let hymnals = db.list_hymnals().unwrap();
    let h = hymnals.iter().find(|h| h.slug == "user-r2").unwrap();
    assert_eq!(h.name, "Name");
    drop(db);
}

/// Waits until `count` writers have asked for the write lock since the database opened.
fn wait_for_writers(db: &BibleDb, count: usize) {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while db.writers.load(std::sync::atomic::Ordering::SeqCst) < count {
        assert!(std::time::Instant::now() < end, "no writer asked for the lock");
        std::thread::yield_now();
    }
}

#[test]
fn a_writer_waits_on_the_write_lock_instead_of_the_busy_timeout() {
    let (db, _b, _u) = fixture();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|s| {
        let lock = db.write_lock();
        s.spawn(|| {
            db.create_user_hymnal("user-queued", &sample_meta("Queued"), &[]).unwrap();
            tx.send(()).unwrap();
        });
        wait_for_writers(&db, 2);
        assert!(rx.try_recv().is_err(), "the writer queues behind the lock");
        drop(lock);
        rx.recv_timeout(std::time::Duration::from_secs(60)).expect("the writer ran");
    });
}

#[cfg(unix)]
#[test]
fn writes_work_when_the_bible_folder_is_read_only() {
    use std::os::unix::fs::PermissionsExt;
    let user = TempDb::new("ro-user");
    let mut dir = std::env::temp_dir();
    dir.push(format!("hark-bible-ro-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir(&dir).unwrap();
    let bible = dir.join("bible.db");
    // Leave -wal and -shm beside the Bible, as a crash does: copy them
    // while the connection that wrote them is still open.
    let src = TempDb::new("ro-src");
    seed_bundled(src.path());
    let conn = Connection::open(src.path()).unwrap();
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;").unwrap();
    conn.execute_batch("UPDATE hymnals SET name = 'SDA' WHERE slug = 'sda';").unwrap();
    for ext in ["", "-wal", "-shm"] {
        let from = format!("{}{ext}", src.path().display());
        let to = format!("{}{ext}", bible.display());
        std::fs::copy(from, &to).unwrap();
    }
    // SQLite then opens the Bible for writing but can't write its -shm.
    let shm = format!("{}-shm", bible.display());
    std::fs::set_permissions(shm, std::fs::Permissions::from_mode(0o444)).unwrap();
    drop(conn);
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let result = BibleDb::open_with_user_db(&bible, user.path())
        .and_then(|db| db.create_user_hymnal("user-ro", &sample_meta("Mine"), &sample_songs()));
    // Put the folder back first, so the cleanup works even if this fails.
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    result.unwrap();
}

#[test]
fn writes_wait_for_another_process_writing_the_user_db() {
    for change in ["create", "rename", "delete"] {
        let (db, _b, user) = fixture();
        db.create_user_hymnal("user-wait", &sample_meta("Name"), &sample_songs()).unwrap();
        // Another process holds the user db's write lock and then commits.
        let other = Connection::open(user.path()).unwrap();
        other.execute_batch("BEGIN IMMEDIATE; UPDATE hymnals SET name = name;").unwrap();
        std::thread::scope(|s| {
            let call = s.spawn(|| match change {
                "create" => db
                    .create_user_hymnal("user-2", &sample_meta("Two"), &sample_songs())
                    .map(drop),
                "rename" => db.rename_user_hymnal("user-wait", "New name"),
                _ => db.delete_user_hymnal("user-wait"),
            });
            wait_for_writers(&db, 2);
            // SQLite doesn't say when it starts to wait. A slow computer only makes this
            // test check less, it can't make it fail.
            std::thread::sleep(std::time::Duration::from_millis(300));
            other.execute_batch("COMMIT;").unwrap();
            call.join().unwrap().unwrap_or_else(|e| panic!("{change}: {e}"));
        });
    }
}

#[test]
fn rename_and_delete_check_the_hymnal_inside_the_write_lock() {
    for change in ["rename", "delete"] {
        let (db, _b, _u) = fixture();
        db.create_user_hymnal("user-race", &sample_meta("Name"), &sample_songs()).unwrap();
        std::thread::scope(|s| {
            // Hold the write lock, so the call below passes any check made
            // before the lock and then waits on it.
            let lock = db.write_lock();
            let mut conn = db.point_conn();
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            let call = s.spawn(|| match change {
                "rename" => db.rename_user_hymnal("user-race", "New name"),
                _ => db.delete_user_hymnal("user-race"),
            });
            wait_for_writers(&db, 3);
            tx.execute_batch(&format!(
                "DELETE FROM {USER_DB_SCHEMA}.song_sections; \
                 DELETE FROM {USER_DB_SCHEMA}.songs; \
                 DELETE FROM {USER_DB_SCHEMA}.hymnals;"
            ))
            .unwrap();
            tx.commit().unwrap();
            drop(conn);
            drop(lock);
            let err = call.join().unwrap().unwrap_err();
            assert!(matches!(err, BibleError::NotFound(_)), "{change} said {err:?}");
        });
    }
}

fn check_previews(
    db: &BibleDb,
    slug: &str,
    torn: &std::sync::atomic::AtomicUsize,
) -> Result<(), BibleError> {
    let (hits, previews) = db.search_songs_with_previews("uniquestressword", Some(slug), 50)?;
    let previews = previews?;
    if hits.len() != previews.len() {
        torn.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    Ok(())
}

/// Writers import, rename and delete hymnals while readers list, search and
/// open songs. Every call must succeed, and a song must never come back
/// half there. It runs for about a second and a half.
#[test]
fn writers_and_readers_share_the_pool_without_errors_or_torn_songs() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    const SECTIONS: usize = 4;
    fn song(n: i64) -> NewSong {
        NewSong {
            number: Some(n),
            title: format!("Stress song {n}"),
            sections: (0..SECTIONS)
                .map(|i| NewSongSection {
                    label: format!("Verse {i}"),
                    kind: "verse".to_string(),
                    text: format!("line one of {n} {i}\nline two uniquestressword"),
                })
                .collect(),
        }
    }

    let (db, _b, _u) = fixture();
    let stop = AtomicBool::new(false);
    let errors = AtomicUsize::new(0);
    let torn = AtomicUsize::new(0);
    let reads = AtomicUsize::new(0);
    let rounds = AtomicUsize::new(0);
    let fail = |what: &str, e: &BibleError| {
        errors.fetch_add(1, Ordering::Relaxed);
        eprintln!("{what}: {e}");
    };

    std::thread::scope(|s| {
        for w in 0..2 {
            let (db, stop, rounds, fail) = (&db, &stop, &rounds, &fail);
            s.spawn(move || {
                let mut n = 0;
                while !stop.load(Ordering::Relaxed) {
                    let slug = format!("user-stress-{w}-{n}");
                    let songs: Vec<_> = (1..=10).map(song).collect();
                    if let Err(e) = db.create_user_hymnal(&slug, &sample_meta(&slug), &songs) {
                        fail("create", &e);
                    }
                    if let Err(e) = db.rename_user_hymnal(&slug, "Renamed") {
                        fail("rename", &e);
                    }
                    if n % 2 == 0 {
                        if let Err(e) = db.delete_user_hymnal(&slug) {
                            fail("delete", &e);
                        }
                    }
                    n += 1;
                    rounds.fetch_add(1, Ordering::Relaxed);
                }
            });
        }
        for _ in 0..3 {
            let (db, stop, torn, reads, fail) = (&db, &stop, &torn, &reads, &fail);
            s.spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let hymnals = match db.list_hymnals() {
                        Ok(h) => h,
                        Err(e) => {
                            fail("list", &e);
                            continue;
                        }
                    };
                    for h in hymnals.iter().filter(|h| !h.builtin).take(3) {
                        let found = match db.search_songs("uniquestressword", Some(&h.slug), 50)
                        {
                            Ok(f) => f,
                            Err(e) => {
                                fail("search", &e);
                                continue;
                            }
                        };
                        // Hits and first lines share a snapshot, even as a delete runs.
                        let _ = check_previews(db, &h.slug, torn).map_err(|e| fail("previews", &e));
                        for hit in found.iter().take(3) {
                            match db.get_song(&hit.hymnal_slug, hit.id) {
                                // Gone since the search is fine, a delete ran.
                                Ok(None) => {}
                                Ok(Some(song)) => {
                                    let title = song.number.map(|n| format!("Stress song {n}"));
                                    let whole = song.sections.len() == SECTIONS
                                        && Some(&song.title) == title.as_ref();
                                    if !whole {
                                        torn.fetch_add(1, Ordering::Relaxed);
                                    }
                                }
                                Err(e) => fail("get_song", &e),
                            }
                        }
                        reads.fetch_add(1, Ordering::Relaxed);
                    }
                }
            });
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(1500) {
            std::thread::sleep(Duration::from_millis(50));
        }
        stop.store(true, Ordering::Relaxed);
    });

    assert_eq!(errors.load(Ordering::Relaxed), 0, "calls failed, see stderr");
    assert_eq!(torn.load(Ordering::Relaxed), 0, "a song came back half there");
    assert!(rounds.load(Ordering::Relaxed) > 0, "the writers never ran");
    assert!(reads.load(Ordering::Relaxed) > 0, "the readers never found a hymnal");
}
