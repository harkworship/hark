//! Bible database access for the Hark application.
//!
//! Provides SQLite-backed storage and retrieval for Bible translations,
//! books, verses, and cross-references. Supports full-text search via
//! FTS5 with BM25 ranking.
//!
//! # Key types
//!
//! - [`BibleDb`] — connection wrapper for the `SQLite` database
//! - [`Verse`], [`Book`], [`Translation`] — data models
//! - [`BibleError`] — error type for all database operations

pub mod models;
pub mod error;
pub mod db;
pub mod lookup;
pub mod search;
pub mod crossref;
pub mod songs;
pub mod hymnals;

pub use models::*;
pub use error::*;
pub use db::*;
pub use search::{Bm25Result, FtsTier, TieredBm25Result, significant_word_count};
pub use songs::{FirstLine, Song, SongSection, SongSummary};
pub use hymnals::{HymnalInfo, NewHymnal, NewSong, NewSongSection};

/// Test-fixture helpers exposed only when the `testing` feature is enabled.
/// Use this from integration tests in other crates (e.g. `hark`) that need
/// a seeded `BibleDb` without duplicating the fixture SQL.
#[cfg(feature = "testing")]
pub mod testing {
    use crate::db::BibleDb;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Deletes a temp DB file (and its WAL/SHM sidecars) on drop.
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

    /// Seed a "bundled" fixture DB: hymnal `sda` with two songs (#1 Amazing
    /// Grace, #2 Holy Holy Holy) and an FTS5 index.
    pub fn seed_bundled(path: &Path) {
        let ddl = crate::db::hymnal_schema_ddl_pub();
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(&ddl).unwrap();
        conn.execute_batch(
            "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
             VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0);",
        )
        .unwrap();
        // Song 1 — Amazing Grace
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
        // Song 2 — Holy Holy Holy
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

    /// Build a fully seeded bundled-only `BibleDb` (no user DB) for tests.
    /// Returns the db plus the temp-file guard (drop the db before the guard).
    pub fn fixture() -> (BibleDb, TempDb, TempDb) {
        let bundled = TempDb::new("bundled");
        let user = TempDb::new("user");
        seed_bundled(bundled.path());
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        (db, bundled, user)
    }

    /// Insert one song (+ a single first section + an FTS row) into `conn`.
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

    /// Build a bundled + user `BibleDb` where song id=1 COLLIDES across two
    /// hymnals (`sda` in the bundled DB, `userx` in the user DB), each with a
    /// *different* first lyric line but both FTS-matching the shared phrase
    /// `"praise the eternal shepherd king"` so a single title search returns
    /// both. Exercises the (hymnal, id)-keyed first-line scoring path.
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

        // Attach a user DB (creates its schema), then write the colliding id=1
        // song into hymnal 'userx' with a DIFFERENT first line that also
        // FTS-matches "shepherd".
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
            // FTS body repeats the full query phrase so this song is ALSO
            // returned by the title search (forcing the id=1 collision into one
            // hits batch), while its FIRST LINE stays distinct so scoring must
            // use the correct per-hymnal line.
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
