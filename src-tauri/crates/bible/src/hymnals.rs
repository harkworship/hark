//! Hymnal collection metadata.
//!
//! A hymnal is a named collection of [`crate::Song`]s (e.g. the SDA Hymnal,
//! a "Popular Hymns" set, or a user-imported collection). Hymnals live in the
//! `hymnals` table of both the bundled (read-only) database and the attached
//! writable user database; this layer presents the two as one corpus.

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::db::{BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;

/// Metadata for one hymnal collection, with its current song count.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HymnalInfo {
    /// Stable identifier, e.g. `"sda"`, `"popular"`, `"user-<uuid>"`.
    pub slug: String,
    /// Display name, e.g. `"SDA Hymnal"`.
    pub name: String,
    /// BCP-47-ish language tag, e.g. `"en"`.
    pub language: String,
    /// Optional family grouping language versions of the same hymnal.
    pub family: Option<String>,
    /// `true` for bundled collections, `false` for user-imported ones.
    pub builtin: bool,
    /// Ascending display order (bundled collections sort first).
    pub sort_order: i64,
    /// Number of songs currently in this hymnal.
    pub song_count: i64,
}

/// New-hymnal metadata for [`BibleDb::create_user_hymnal`].
///
/// Plain input data supplied by the main crate (which also generates the
/// `slug`); this struct deliberately carries no identity or ordering fields —
/// the write layer assigns `slug`, `builtin = 0`, and `sort_order`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewHymnal {
    /// Display name, also stored as each song's `collection`.
    pub name: String,
    /// BCP-47-ish language tag, e.g. `"en"`.
    pub language: String,
    /// Optional family grouping language versions of the same hymnal.
    pub family: Option<String>,
    /// Free-text license / attribution string.
    pub license: String,
}

/// One song to insert via [`BibleDb::create_user_hymnal`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSong {
    /// Optional hymn number (sparse / unset is allowed).
    pub number: Option<i64>,
    pub title: String,
    /// Ordered sections; their index becomes `song_sections.position`.
    pub sections: Vec<NewSongSection>,
}

/// One section of a [`NewSong`].
///
/// `text` is the already-joined lyric block for the section (lines joined by
/// `\n`), mirroring how `song_sections.text` is stored by the bundled-DB build
/// pipeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSongSection {
    /// Display label, e.g. "Verse 1", "Refrain".
    pub label: String,
    /// "verse" | "refrain" | "chorus" | "bridge" | "other".
    pub kind: String,
    /// Lyric lines joined by `\n`.
    pub text: String,
}

/// Build the `songs_fts.body` text for a song the same way the bundled-DB
/// build pipeline (`data/build-bible-db.ts`) does.
///
/// The pipeline computes `hymn.sections.flatMap(s => s.lines).join("\n")` —
/// i.e. every lyric line across every section, joined by a single newline.
/// Because each stored section `text` is itself `lines.join("\n")`, joining the
/// section texts with `\n` is equivalent to flattening the lines and rejoining
/// for sections with non-empty text. The import paths drop empty sections (an
/// empty `text` would otherwise inject a stray blank line that the TS pipeline's
/// `flatMap` over zero lines never produces), so user-hymnal FTS bodies match
/// the bundled ones for every section we actually store.
fn fts_body(sections: &[NewSongSection]) -> String {
    sections
        .iter()
        .map(|s| s.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

impl BibleDb {
    /// List every hymnal from both the bundled and user databases.
    ///
    /// Each row carries a live song count (correlated subquery against the
    /// matching database). Ordered builtin-first, then by `sort_order`, then
    /// name.
    ///
    /// Hymnal slugs are unique across the bundled and user DBs by construction;
    /// if violated, rows duplicate here (UNION ALL, no deduplication).
    pub fn list_hymnals(&self) -> Result<Vec<HymnalInfo>, BibleError> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        // UNION ALL of main.hymnals + userdb.hymnals, each with a correlated
        // song count from the *same* database so user songs are counted
        // against user hymnals only. Ordering is applied to the union.
        let sql = format!(
            "SELECT slug, name, language, family, builtin, sort_order, song_count FROM ( \
                 SELECT h.slug AS slug, h.name AS name, h.language AS language, \
                        h.family AS family, h.builtin AS builtin, h.sort_order AS sort_order, \
                        (SELECT COUNT(*) FROM main.songs s WHERE s.hymnal_slug = h.slug) AS song_count \
                 FROM main.hymnals h \
                 UNION ALL \
                 SELECT h.slug, h.name, h.language, h.family, h.builtin, h.sort_order, \
                        (SELECT COUNT(*) FROM {USER_DB_SCHEMA}.songs s WHERE s.hymnal_slug = h.slug) \
                 FROM {USER_DB_SCHEMA}.hymnals h \
             ) \
             ORDER BY builtin DESC, sort_order, name"
        );

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| {
            let builtin_int: i64 = row.get(4)?;
            Ok(HymnalInfo {
                slug: row.get(0)?,
                name: row.get(1)?,
                language: row.get(2)?,
                family: row.get(3)?,
                builtin: builtin_int != 0,
                sort_order: row.get(5)?,
                song_count: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Create a user-imported hymnal (with all of its songs) in the writable
    /// user database, atomically.
    ///
    /// `slug` is generated by the caller (the main crate) and must be globally
    /// unique across `main` + `userdb`; builtins (`sda`, `popular`) live only
    /// in `main`, user hymnals use `user-<uuid>`. This layer *enforces* the
    /// uniqueness invariant rather than assuming it: a slug already present in
    /// either database is rejected and nothing is written.
    ///
    /// Everything is written to `userdb` only:
    /// - a `hymnals` row with `builtin = 0` and `sort_order` one past the
    ///   current user-hymnal max (bundled rows are 0/1 in `main`; ordering only
    ///   matters among user hymnals, so the first user hymnal starts at 2);
    /// - per song: a `songs` row (`collection` = `meta.name`), its
    ///   `song_sections` (`position` = index), and a `songs_fts` row whose
    ///   `rowid` is the new `songs.id` and whose `body` is built by [`fts_body`]
    ///   to match the bundled build pipeline exactly.
    ///
    /// An empty `songs` slice is allowed (an importable empty hymnal, count 0).
    /// All inserts run in a single transaction; any failure rolls the whole
    /// thing back, leaving no partial hymnal.
    ///
    /// Returns the new hymnal exactly as [`Self::list_hymnals`] would report it.
    pub fn create_user_hymnal(
        &self,
        slug: &str,
        meta: NewHymnal,
        songs: &[NewSong],
    ) -> Result<HymnalInfo, BibleError> {
        if slug.is_empty() {
            return Err(BibleError::InvalidReference(
                "hymnal slug must not be empty".to_string(),
            ));
        }

        let mut conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        // Enforce the global slug-uniqueness invariant up front.
        if hymnal_exists(&conn, "main", slug)? || hymnal_exists(&conn, USER_DB_SCHEMA, slug)? {
            return Err(BibleError::InvalidReference(format!(
                "hymnal slug already exists: {slug}"
            )));
        }

        let tx = conn.transaction()?;

        // sort_order: one past the current max among USER hymnals, starting at
        // 2 (builtins occupy 0/1 in main and never share this counter).
        let sort_order: i64 = tx.query_row(
            &format!(
                "SELECT COALESCE(MAX(sort_order) + 1, 2) FROM {USER_DB_SCHEMA}.hymnals"
            ),
            [],
            |row| row.get(0),
        )?;

        tx.execute(
            &format!(
                "INSERT INTO {USER_DB_SCHEMA}.hymnals \
                     (slug, name, language, family, license, builtin, sort_order) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)"
            ),
            rusqlite::params![
                slug,
                meta.name,
                meta.language,
                meta.family,
                meta.license,
                sort_order
            ],
        )?;

        for song in songs {
            tx.execute(
                &format!(
                    "INSERT INTO {USER_DB_SCHEMA}.songs (hymnal_slug, number, title, collection) \
                     VALUES (?1, ?2, ?3, ?4)"
                ),
                rusqlite::params![slug, song.number, song.title, meta.name],
            )?;
            let song_id = tx.last_insert_rowid();

            for (idx, section) in song.sections.iter().enumerate() {
                tx.execute(
                    &format!(
                        "INSERT INTO {USER_DB_SCHEMA}.song_sections \
                             (song_id, position, label, kind, text) \
                         VALUES (?1, ?2, ?3, ?4, ?5)"
                    ),
                    rusqlite::params![
                        song_id,
                        i64::try_from(idx).map_err(|e| BibleError::Internal(e.to_string()))?,
                        section.label,
                        section.kind,
                        section.text
                    ],
                )?;
            }

            // FTS row: rowid == songs.id, body built to match the bundled
            // pipeline exactly (see `fts_body`).
            tx.execute(
                &format!(
                    "INSERT INTO {USER_DB_SCHEMA}.songs_fts (rowid, title, body) \
                     VALUES (?1, ?2, ?3)"
                ),
                rusqlite::params![song_id, song.title, fts_body(&song.sections)],
            )?;
        }

        tx.commit()?;

        Ok(HymnalInfo {
            slug: slug.to_string(),
            name: meta.name,
            language: meta.language,
            family: meta.family,
            builtin: false,
            sort_order,
            song_count: i64::try_from(songs.len())
                .map_err(|e| BibleError::Internal(e.to_string()))?,
        })
    }

    /// Delete a user-imported hymnal and all of its songs, atomically.
    ///
    /// Refuses to touch bundled collections: a slug found in `main.hymnals` is
    /// rejected (builtins cannot be deleted), and a slug absent from
    /// `userdb.hymnals` is a not-found error. On success the hymnal's
    /// `songs_fts`, `song_sections`, `songs`, and `hymnals` rows are all
    /// removed in one transaction.
    pub fn delete_user_hymnal(&self, slug: &str) -> Result<(), BibleError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        guard_user_hymnal(&conn, slug)?;

        let tx = conn.transaction()?;

        // Order matters only loosely (no FKs are enforced cross-table here),
        // but delete FTS first via the song ids, then children, then parents.
        //
        // `songs_fts` is a *standalone* FTS5 table (it owns its own content, as
        // opposed to an external-`content=`/`content=''` table). For that mode
        // a plain `DELETE ... WHERE rowid IN (...)` is the correct way to remove
        // rows — the special `INSERT … VALUES('delete', …)` shadow-row command
        // is only needed for external/contentless content tables, not here.
        tx.execute(
            &format!(
                "DELETE FROM {USER_DB_SCHEMA}.songs_fts \
                 WHERE rowid IN (SELECT id FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1)"
            ),
            rusqlite::params![slug],
        )?;
        tx.execute(
            &format!(
                "DELETE FROM {USER_DB_SCHEMA}.song_sections \
                 WHERE song_id IN (SELECT id FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1)"
            ),
            rusqlite::params![slug],
        )?;
        tx.execute(
            &format!("DELETE FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1"),
            rusqlite::params![slug],
        )?;
        tx.execute(
            &format!("DELETE FROM {USER_DB_SCHEMA}.hymnals WHERE slug = ?1"),
            rusqlite::params![slug],
        )?;

        tx.commit()?;
        Ok(())
    }

    /// Rename a user-imported hymnal's display name.
    ///
    /// Same guards as [`Self::delete_user_hymnal`]: builtins (present in
    /// `main`) are rejected and an unknown user slug is a not-found error. The
    /// new `name` must be non-empty.
    ///
    /// Only `userdb.hymnals.name` is updated. The read layer resolves a song's
    /// display `collection` via `LEFT JOIN hymnals COALESCE(h.name, …)`, so the
    /// per-song `songs.collection` column going stale is cosmetically
    /// irrelevant — but we update it too, in the same transaction, so the
    /// stored denormalized value stays consistent with the hymnal name even for
    /// any code path that reads `songs.collection` directly.
    pub fn rename_user_hymnal(&self, slug: &str, name: &str) -> Result<(), BibleError> {
        if name.is_empty() {
            return Err(BibleError::InvalidReference(
                "hymnal name must not be empty".to_string(),
            ));
        }

        let mut conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        guard_user_hymnal(&conn, slug)?;

        let tx = conn.transaction()?;
        tx.execute(
            &format!("UPDATE {USER_DB_SCHEMA}.hymnals SET name = ?2 WHERE slug = ?1"),
            rusqlite::params![slug, name],
        )?;
        // Keep the denormalized songs.collection in sync (cosmetic; the read
        // layer prefers the JOINed hymnal name).
        tx.execute(
            &format!("UPDATE {USER_DB_SCHEMA}.songs SET collection = ?2 WHERE hymnal_slug = ?1"),
            rusqlite::params![slug, name],
        )?;
        tx.commit()?;
        Ok(())
    }
}

/// Does a hymnal with `slug` exist in the given schema (`main` / `userdb`)?
fn hymnal_exists(
    conn: &rusqlite::Connection,
    db: &str,
    slug: &str,
) -> Result<bool, BibleError> {
    let found: Option<i64> = conn
        .query_row(
            &format!("SELECT 1 FROM {db}.hymnals WHERE slug = ?1"),
            rusqlite::params![slug],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

/// Shared guard for mutating an existing user hymnal: reject builtins (present
/// in `main`) and unknown slugs (absent from `userdb`).
fn guard_user_hymnal(conn: &rusqlite::Connection, slug: &str) -> Result<(), BibleError> {
    if hymnal_exists(conn, "main", slug)? {
        return Err(BibleError::InvalidReference(format!(
            "builtin hymnal cannot be modified: {slug}"
        )));
    }
    if !hymnal_exists(conn, USER_DB_SCHEMA, slug)? {
        return Err(BibleError::NotFound(format!("hymnal not found: {slug}")));
    }
    Ok(())
}

#[cfg(test)]
mod write_tests {
    //! Integration tests for the user-hymnal write layer over real temp-file
    //! DBs (a "bundled" fixture + a writable user DB), mirroring the harness in
    //! `songs.rs`'s `integration` module.

    use super::*;
    use crate::db::hymnal_schema_ddl;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Deletes a temp DB file (and its WAL/SHM sidecars) on drop. The `BibleDb`
    /// holding the connection must be dropped first.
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

    /// Seed the bundled fixture: the two builtins (`sda` sort 0, `popular`
    /// sort 1). No songs needed — the write layer never touches `main`.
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

    /// A bundled + (empty) user `BibleDb`, plus the temp guards (drop db first).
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

    /// Total rows in a userdb table (whole-table count, no filter).
    fn count_all(db: &BibleDb, table: &str) -> i64 {
        let conn = db.conn.lock().unwrap();
        conn.query_row(
            &format!("SELECT COUNT(*) FROM {USER_DB_SCHEMA}.{table}"),
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    /// Rows of a userdb table matching `WHERE {col} = slug`.
    fn count_where(db: &BibleDb, table: &str, col: &str, slug: &str) -> i64 {
        let conn = db.conn.lock().unwrap();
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
        // Pipeline: sections.flatMap(s => s.lines).join("\n"). Each stored
        // section text is lines.join("\n"), so joining section texts with "\n"
        // is identical to flattening lines and rejoining.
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

    // ── create ──────────────────────────────────────────────────────

    #[test]
    fn create_user_hymnal_appears_in_list_and_is_queryable() {
        let (db, _b, _u) = fixture();

        let info = db
            .create_user_hymnal("user-aaa", sample_meta("My Hymns"), &sample_songs())
            .unwrap();
        assert_eq!(info.slug, "user-aaa");
        assert_eq!(info.name, "My Hymns");
        assert!(!info.builtin);
        assert_eq!(info.song_count, 2);
        // First user hymnal gets sort_order 2 (past builtins 0/1).
        assert_eq!(info.sort_order, 2);

        // list_hymnals: appears after the two builtins.
        let hymnals = db.list_hymnals().unwrap();
        let slugs: Vec<_> = hymnals.iter().map(|h| h.slug.as_str()).collect();
        assert_eq!(slugs, ["sda", "popular", "user-aaa"]);
        let listed = hymnals.iter().find(|h| h.slug == "user-aaa").unwrap();
        assert_eq!(*listed, info, "list_hymnals row must equal the returned info");
        assert_eq!(listed.song_count, 2);

        // get_song works via the same-DB section path; collection = hymnal name.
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

        // search_songs finds it via FTS — including a word that only lives in
        // the section *body*, proving the body was indexed.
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
            .create_user_hymnal("user-a", sample_meta("A"), &[])
            .unwrap();
        let b = db
            .create_user_hymnal("user-b", sample_meta("B"), &[])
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
            .create_user_hymnal("user-empty", sample_meta("Empty Set"), &[])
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
        // 'sda' is a builtin living in main → must be rejected, nothing written.
        let err = db
            .create_user_hymnal("sda", sample_meta("Fake SDA"), &sample_songs())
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
        db.create_user_hymnal("user-dup", sample_meta("Original"), &sample_songs())
            .unwrap();

        let before_hymnals = count_all(&db, "hymnals");
        let before_songs = count_all(&db, "songs");
        let before_fts = count_fts(&db);

        let err = db
            .create_user_hymnal("user-dup", sample_meta("Dup"), &sample_songs())
            .unwrap_err();
        assert!(matches!(err, BibleError::InvalidReference(_)));

        // No second hymnal / no extra songs / no extra FTS rows.
        assert_eq!(count_all(&db, "hymnals"), before_hymnals);
        assert_eq!(count_all(&db, "songs"), before_songs);
        assert_eq!(count_fts(&db), before_fts);
        drop(db);
    }

    #[test]
    fn create_rejects_empty_slug() {
        let (db, _b, _u) = fixture();
        let err = db
            .create_user_hymnal("", sample_meta("Nameless"), &[])
            .unwrap_err();
        assert!(matches!(err, BibleError::InvalidReference(_)));
        assert_eq!(count_all(&db, "hymnals"), 0);
        drop(db);
    }

    #[test]
    fn create_rolls_back_atomically_on_midwrite_failure() {
        let (db, _b, _u) = fixture();

        // Deterministic mid-write failure: install a temporary trigger on
        // userdb.songs that ABORTs when a song titled "__BOOM__" is inserted.
        // The trigger is a schema object (not transaction-scoped), so it fires
        // inside create_user_hymnal's transaction. Putting the sentinel on the
        // *second* song means song 1 (+ its sections + its FTS row) and the
        // hymnal row are already written when the abort hits — so we genuinely
        // exercise rollback of a partially-built hymnal, not a pre-flight check.
        {
            let conn = db.conn.lock().unwrap();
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
            .create_user_hymnal("user-rollback", sample_meta("Rollback"), &songs)
            .unwrap_err();
        // The RAISE(ABORT) surfaces as a rusqlite DatabaseError.
        assert!(
            matches!(err, BibleError::DatabaseError(_)),
            "expected DatabaseError from the trigger abort, got {err:?}"
        );

        // Drop the trigger so the post-rollback usability check can write.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(&format!("DROP TRIGGER {USER_DB_SCHEMA}.boom_guard;"))
                .unwrap();
        }

        // Atomic rollback: NO hymnal, NO songs, NO sections, NO FTS rows —
        // even though song 1 had been inserted before the abort.
        assert_eq!(count_hymnals(&db, "user-rollback"), 0, "hymnal rolled back");
        assert_eq!(count_all(&db, "songs"), 0, "songs rolled back");
        assert_eq!(count_all(&db, "song_sections"), 0, "sections rolled back");
        assert_eq!(count_fts(&db), 0, "fts rolled back");

        // And the DB is still usable afterwards (transaction cleanly aborted),
        // with no sort_order gap left behind.
        let info = db
            .create_user_hymnal("user-after", sample_meta("After"), &[])
            .unwrap();
        assert_eq!(info.sort_order, 2, "rolled-back create left no sort_order gap");
        drop(db);
    }

    // ── delete ──────────────────────────────────────────────────────

    #[test]
    fn delete_removes_all_four_tables_and_fts() {
        let (db, _b, _u) = fixture();
        db.create_user_hymnal("user-del", sample_meta("To Delete"), &sample_songs())
            .unwrap();
        // Sanity: it's there and searchable.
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
        db.create_user_hymnal("user-keep", sample_meta("Keep"), &sample_songs())
            .unwrap();
        db.create_user_hymnal("user-drop", sample_meta("Drop"), &sample_songs())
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
        // Untouched (builtin lives in main, not affected regardless).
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
        db.create_user_hymnal("user-ren", sample_meta("Old Name"), &sample_songs())
            .unwrap();

        db.rename_user_hymnal("user-ren", "Brand New Name").unwrap();

        // list_hymnals shows the new name.
        let hymnals = db.list_hymnals().unwrap();
        let h = hymnals.iter().find(|h| h.slug == "user-ren").unwrap();
        assert_eq!(h.name, "Brand New Name");

        // SongSummary.collection (read layer JOIN) reflects the new name.
        let summaries = db.list_songs(Some("user-ren"), 100).unwrap();
        assert!(summaries.iter().all(|s| s.collection == "Brand New Name"));
        // get_song too.
        let song = db.get_song("user-ren", summaries[0].id).unwrap().unwrap();
        assert_eq!(song.collection, "Brand New Name");

        // The denormalized songs.collection column was updated as well.
        {
            let conn = db.conn.lock().unwrap();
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
        db.create_user_hymnal("user-r2", sample_meta("Name"), &[])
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
}
