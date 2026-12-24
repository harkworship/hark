//! Bible database access for the Hark application.
//!
//! Stores and reads Bible translations, books, verses and cross-references
//! in `SQLite`. Full-text search uses FTS5 with BM25 ranking.
//!
//! # Key types
//!
//! - [`BibleDb`] wraps the `SQLite` connection.
//! - [`Verse`], [`Book`] and [`Translation`] are the data models.
//! - [`BibleError`] is the error type for every database operation.

pub mod models;
pub mod error;
pub mod db;
pub mod lookup;
pub mod search;
pub mod crossref;
pub mod songs;
pub mod hymnals;
pub mod reference;
pub mod packs;

pub use models::*;
pub use error::*;
pub use db::*;
pub use search::{
    distinct_significant_word_count, significant_word_count, Bm25Result, FtsTier, TieredBm25Result,
};
pub use songs::{Song, SongPreview, SongSection, SongSummary};
pub use hymnals::{HymnalInfo, NewHymnal, NewSong, NewSongSection};
pub use reference::{parse_typed_reference, TypedReference};
pub use packs::BiblePack;

/// Test fixture helpers, available with the `testing` feature. Integration
/// tests in other crates, such as `hark`, use them to get a seeded `BibleDb`
/// without copying the fixture SQL.
#[cfg(feature = "testing")]
pub mod testing {
    use crate::db::BibleDb;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Deletes a temp DB file and its WAL and SHM sidecars on drop.
    pub struct TempDb {
        pub path: PathBuf,
    }

    impl TempDb {
        pub fn new(tag: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let mut path = std::env::temp_dir();
            path.push(format!("hark-bible-test-{tag}-{pid}-{n}.db"));
            let _ = std::fs::remove_file(&path);
            Self { path }
        }

        pub fn path(&self) -> &Path {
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

    /// Seed a "bundled" fixture DB with hymnal `sda`, two songs and an FTS5
    /// index. Song 1 is Amazing Grace and song 2 is Holy Holy Holy.
    pub fn seed_bundled(path: &Path) {
        let ddl = crate::db::hymnal_schema_ddl_pub();
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(&ddl).unwrap();
        conn.execute_batch(
            "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
             VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0);",
        )
        .unwrap();
        // Song 1, Amazing Grace.
        conn.execute(
            "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
             VALUES (1, 'sda', 1, 'Amazing Grace', 'SDA Hymnal')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO song_sections (song_id, position, label, kind, text) \
             VALUES (1, 0, 'Verse 1', 'verse', 'Amazing grace how sweet the sound')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs_fts (rowid, title, body) \
             VALUES (1, 'Amazing Grace', 'Amazing grace how sweet the sound')",
            [],
        )
        .unwrap();
        // Song 2, Holy Holy Holy.
        conn.execute(
            "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
             VALUES (2, 'sda', 2, 'Holy Holy Holy', 'SDA Hymnal')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO song_sections (song_id, position, label, kind, text) \
             VALUES (2, 0, 'Verse 1', 'verse', 'Holy holy holy Lord God Almighty')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs_fts (rowid, title, body) \
             VALUES (2, 'Holy Holy Holy', 'Holy holy holy Lord God Almighty')",
            [],
        )
        .unwrap();
    }

    /// A Bible from the real schema with one translation per `(id, abbreviation)`.
    /// Each has John 3:16, its text naming the translation. Drop the db before
    /// the guard.
    pub fn bible_with(translations: &[(i64, &str)]) -> (BibleDb, TempDb) {
        let file = TempDb::new("translations");
        let conn = Connection::open(file.path()).unwrap();
        conn.execute_batch(include_str!("../../../../data/schema.sql")).unwrap();
        for &(id, abbreviation) in translations {
            conn.execute(
                "INSERT INTO translations (id, abbreviation, title, language, license) \
                 VALUES (?1, ?2, ?2, 'en', 'PD')",
                rusqlite::params![id, abbreviation],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO books (id, translation_id, book_number, name, abbreviation, testament) \
                 VALUES (?1, ?2, 43, 'John', 'Joh', 'NT')",
                rusqlite::params![id * 100 + 43, id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) \
                 VALUES (?1, ?2, 43, 'John', 'Joh', 3, 16, ?3)",
                rusqlite::params![id, id * 100 + 43, format!("For God so loved the world ({abbreviation})")],
            )
            .unwrap();
        }
        drop(conn);
        let db = BibleDb::open(file.path()).unwrap();
        (db, file)
    }

    /// Add John `chapter`:`verse` to a translation made by [`bible_with`].
    pub fn add_john_verse(file: &TempDb, translation: i64, chapter: i32, verse: i32, text: &str) {
        let conn = Connection::open(file.path()).unwrap();
        conn.execute(
            "INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) \
             VALUES (?1, ?2, 43, 'John', 'Joh', ?3, ?4, ?5)",
            rusqlite::params![translation, translation * 100 + 43, chapter, verse, text],
        )
        .unwrap();
    }

    /// [`bible_with`] plus the word index, so live word search can find John 3:16.
    pub fn bible_with_words(translations: &[(i64, &str)]) -> (BibleDb, TempDb) {
        let (db, file) = bible_with(translations);
        index_words(&file);
        (db, file)
    }

    /// Make the word index of a Bible from [`bible_with`], once all its verses are in.
    pub fn index_words(file: &TempDb) {
        let conn = Connection::open(file.path()).unwrap();
        conn.execute_batch(
            "CREATE VIRTUAL TABLE verses_fts USING fts5(text); \
             INSERT INTO verses_fts (rowid, text) SELECT id, text FROM verses;",
        )
        .unwrap();
    }

    /// Build a seeded `BibleDb` for tests with only the bundled DB attached.
    /// Returns the db and the temp file guard. Drop the db before the guard.
    pub fn fixture() -> (BibleDb, TempDb, TempDb) {
        let bundled = TempDb::new("bundled");
        let user = TempDb::new("user");
        seed_bundled(bundled.path());
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        (db, bundled, user)
    }

    /// [`fixture`] with a bundled DB that lost its song tables, so every song read fails.
    pub fn fixture_with_unreadable_songs() -> (BibleDb, TempDb, TempDb) {
        let bundled = TempDb::new("bundled");
        let user = TempDb::new("user");
        seed_bundled(bundled.path());
        let conn = Connection::open(bundled.path()).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=OFF; DROP TABLE songs; DROP TABLE hymnals;").unwrap();
        drop(conn);
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        (db, bundled, user)
    }

    /// Insert one song into `conn` with one section and an FTS row.
    #[expect(
        clippy::too_many_arguments,
        reason = "test-fixture seeder maps 1:1 to the songs/song_sections/songs_fts columns"
    )]
    fn seed_one_song(
        conn: &Connection,
        id: i64,
        slug: &str,
        number: i64,
        collection: &str,
        title: &str,
        first_line: &str,
        fts_body: &str,
    ) {
        conn.execute(
            "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![id, slug, number, title, collection],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO song_sections (song_id, position, label, kind, text) \
             VALUES (?1, 0, 'Verse 1', 'verse', ?2)",
            rusqlite::params![id, first_line],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs_fts (rowid, title, body) VALUES (?1, ?2, ?3)",
            rusqlite::params![id, title, fts_body],
        )
        .unwrap();
    }

    /// Build a `BibleDb` with bundled and user DBs where song id=1 exists in
    /// two hymnals, `sda` in the bundled DB and `userx` in the user DB. Their
    /// first lyric lines differ, but both match the phrase
    /// `"praise the eternal shepherd king"` in FTS, so one title search returns
    /// both. This tests first-line scoring keyed on (hymnal, id).
    ///
    /// Bundled `sda` id=1: first line `"praise the eternal shepherd king"`.
    /// User `userx` id=1: first line `"the gentle shepherd leads me on"`.
    pub fn colliding_first_line_fixture() -> (BibleDb, TempDb, TempDb) {
        let bundled = TempDb::new("collide-bundled");
        let user = TempDb::new("collide-user");

        {
            let conn = Connection::open(bundled.path()).unwrap();
            conn.execute_batch(&crate::db::hymnal_schema_ddl_pub()).unwrap();
            conn.execute_batch(
                "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0);",
            )
            .unwrap();
            seed_one_song(
                &conn,
                1,
                "sda",
                1,
                "SDA Hymnal",
                "Shepherd King",
                "praise the eternal shepherd king",
                "praise the eternal shepherd king",
            );
        }

        // Attach a user DB, which creates its schema. Then write the second
        // id=1 song into hymnal 'userx' with a different first line that also
        // matches "shepherd" in FTS.
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        drop(db); // release the connection so we can write user content
        {
            let uconn = Connection::open(user.path()).unwrap();
            uconn
                .execute_batch(
                    "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                     VALUES ('userx', 'User Hymns', 'en', NULL, '', 0, 100);",
                )
                .unwrap();
            // The FTS body repeats the whole query phrase so the title search
            // returns this song too, putting both id=1 songs in one batch of
            // hits. Its first line is different, so scoring has to use the
            // line from the right hymnal.
            seed_one_song(
                &uconn,
                1,
                "userx",
                50,
                "User Hymns",
                "Gentle Shepherd",
                "the gentle shepherd leads me on",
                "praise the eternal shepherd king gently",
            );
        }

        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        (db, bundled, user)
    }
}
