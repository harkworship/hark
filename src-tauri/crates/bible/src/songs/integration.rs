//! End-to-end tests over real temp `SQLite` files. They use a bundled DB and a
//! user DB whose song ids collide with bundled ids on purpose. They cover
//! ATTACH, the uniform-query invariant, hymnal-scoped reads, cross-DB id
//! collisions and the FTS MATCH syntax.

use super::*;
use crate::db::hymnal_schema_ddl;
use crate::hymnals::{HymnalInfo, NewHymnal, NewSong};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Deletes a temp DB file and its WAL and SHM files on drop, best effort. Drop
/// the `BibleDb` holding the connection first.
struct TempDb {
    path: PathBuf,
}

impl TempDb {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let mut path = std::env::temp_dir();
        path.push(format!("hark-bible-test-{tag}-{pid}-{n}.db"));
        // Start from a clean slate in case a previous run was killed.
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

/// Seed the bundled fixture with builtin hymnals `sda` (sort 0) and `popular`
/// (sort 1), each with a few songs, sections and FTS rows. Song ids are fixed,
/// 1 and 2 for sda and 3 for popular, so the user fixture can collide on 1 and 2.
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

    // (id, hymnal, number, title, body, sections[(pos,label,kind,text)])
    seed_song(
        &conn,
        1,
        "sda",
        1,
        "SDA Hymnal",
        "Praise to the Lord the Almighty",
        &[(0, "Verse 1", "verse", "Praise to the Lord the Almighty")],
    );
    seed_song(
        &conn,
        2,
        "sda",
        2,
        "SDA Hymnal",
        "Holy Holy Holy Lord God Almighty",
        &[
            (0, "Verse 1", "verse", "Holy holy holy"),
            (1, "Chorus", "chorus", "Early in the morning"),
            (2, "Verse 2", "verse", "Lord God Almighty"),
        ],
    );
    seed_song(
        &conn,
        3,
        "popular",
        1,
        "Popular Hymns",
        "Amazing Grace how sweet the sound",
        &[(0, "Verse 1", "verse", "Amazing grace how sweet the sound")],
    );
}

/// Seed the user fixture into a user DB that already has its schema. Adds
/// hymnal `user-test` with songs whose ids collide with bundled ids 1 and 2.
fn seed_user(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('user-test', 'My Imported Hymns', 'en', NULL, '', 0, 100);",
    )
    .unwrap();
    // id 1 collides with bundled sda #1; id 2 collides with bundled sda #2.
    seed_song(
        &conn,
        1,
        "user-test",
        10,
        "My Imported Hymns",
        "User Song One distinctiveuserword",
        &[(0, "Verse 1", "verse", "User song one\ndistinctiveuserword")],
    );
    seed_song(
        &conn,
        2,
        "user-test",
        20,
        "My Imported Hymns",
        "Amazing User Tune sweet melody",
        &[(0, "Verse 1", "verse", "Amazing user tune")],
    );
}

fn seed_song(
    conn: &Connection,
    id: i64,
    hymnal: &str,
    number: i64,
    collection: &str,
    body: &str,
    sections: &[(i32, &str, &str, &str)],
) {
    let title = sections
        .first()
        .map_or("Untitled", |_| body)
        .split_whitespace()
        .take(4)
        .collect::<Vec<_>>()
        .join(" ");
    conn.execute(
        "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![id, hymnal, number, title, collection],
    )
    .unwrap();
    for (pos, label, kind, text) in sections {
        conn.execute(
            "INSERT INTO song_sections (song_id, position, label, kind, text) \
                     VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![id, pos, label, kind, text],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO songs_fts (rowid, title, body) VALUES (?1, ?2, ?3)",
        rusqlite::params![id, title, body],
    )
    .unwrap();
}

/// Build a `BibleDb` with seeded bundled and user DBs. Returns it with both
/// temp-file guards. Drop the db before the guards.
fn fixture() -> (BibleDb, TempDb, TempDb) {
    let bundled = TempDb::new("bundled");
    let user = TempDb::new("user");
    seed_bundled(bundled.path());
    // open_with_user_db creates the user schema; then seed user content.
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    drop(db); // release so we can write user content on a fresh connection
    seed_user(user.path());
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    (db, bundled, user)
}

// ── DB plumbing ─────────────────────────────────────────────────

#[test]
fn open_with_user_db_creates_schema_when_missing() {
    let bundled = TempDb::new("bundled");
    let user = TempDb::new("user");
    seed_bundled(bundled.path());
    assert!(!user.path().exists(), "user db should not exist yet");

    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    // Querying userdb.* must succeed (schema was created), and be empty.
    assert!(db.list_songs(Some("user-test"), 100).unwrap().is_empty());
    drop(db);
    assert!(user.path().exists(), "user db file should now exist");
}

#[test]
fn open_with_user_db_is_idempotent_on_reopen() {
    let (db, _b, user) = {
        let bundled = TempDb::new("bundled");
        let user = TempDb::new("user");
        seed_bundled(bundled.path());
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        drop(db);
        seed_user(user.path());
        // Reopen the existing user DB. The DDL is IF NOT EXISTS, so this must not
        // error or overwrite seeded content.
        let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
        (db, bundled, user)
    };
    let songs = db.list_songs(Some("user-test"), 100).unwrap();
    assert_eq!(songs.len(), 2, "reopen kept the seeded user songs");
    drop(db);
    drop(user);
}

/// An installed Hark can't write its bundled DB: an AppImage is mounted
/// read-only and a system install belongs to root. It must still open,
/// and the user DB beside it must still take writes.
#[cfg(unix)]
#[test]
fn opens_a_bundled_db_it_cannot_write() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("hark-bible-test-ro-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir(&dir).unwrap();
    let bundled = dir.join("hark.db");
    seed_bundled(&bundled);
    let user = TempDb::new("user");
    let lock = |mode| {
        std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(mode & 0o666)).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    lock(0o555);

    let opened = BibleDb::open_with_user_db(&bundled, user.path()).map(|db| {
        let bundled_songs = db.list_songs(None, 100).unwrap().len();
        drop(db);
        seed_user(user.path());
        bundled_songs
    });
    let plain = BibleDb::open(&bundled).map(|db| db.list_hymnals().unwrap().len());

    lock(0o755);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(opened.unwrap(), 3);
    assert_eq!(plain.unwrap(), 2);
}

#[test]
fn plain_open_has_empty_user_corpus() {
    // open() attaches an in-memory userdb so every songs and hymnals query works
    // without a real user DB. This is the uniform-query invariant.
    let bundled = TempDb::new("bundled");
    seed_bundled(bundled.path());
    let db = BibleDb::open(bundled.path()).unwrap();

    // Only the 2 bundled hymnals, no user rows.
    let hymnals = db.list_hymnals().unwrap();
    assert_eq!(hymnals.len(), 2);
    assert!(hymnals.iter().all(|h| h.builtin));

    // Songs scoped to a nonexistent user hymnal are empty, and All is only the
    // bundled songs.
    assert!(db.list_songs(Some("user-test"), 100).unwrap().is_empty());
    assert_eq!(db.list_songs(None, 100).unwrap().len(), 3);

    // FTS over the empty user corpus works without a "no such table" error.
    let hits = db.search_songs("amazing", None, 10).unwrap();
    assert_eq!(hits.len(), 1);
    drop(db);
}

#[test]
fn a_search_with_an_apostrophe_finds_songs_instead_of_failing() {
    let (db, _b, _u) = fixture();
    // "Jesus' Name" and "I'm" once made the full-text query a syntax error.
    for query in [
        "All Hail the Power of Jesus' Name",
        "I'm coming home",
        "Lord's",
    ] {
        assert!(
            db.search_songs_with_previews(query, None, 5).is_ok(),
            "{query}"
        );
    }
    let hits = db.search_songs("Amazing Grace'", None, 5).unwrap();
    assert_eq!(hits.len(), 1);
    drop(db);
}

#[test]
fn a_search_in_capitals_reads_and_or_and_not_as_words() {
    let (db, _b, u) = fixture();
    seed_song(
        &Connection::open(u.path()).unwrap(),
        3,
        "user-test",
        30,
        "My Imported Hymns",
        "Trust and obey or not near",
        &[(0, "Verse 1", "verse", "Trust and obey or not near")],
    );
    for query in ["TRUST AND OBEY", "OBEY OR", "NOT NEAR", "AND", "NEAR"] {
        let hits = db.search_songs(query, None, 5).expect(query);
        let numbers: Vec<_> = hits.iter().map(|s| s.number).collect();
        assert_eq!(numbers, [Some(30)], "{query}");
    }
    drop(db);
}

#[test]
fn title_phrase_search_finds_titles_holding_the_words_in_order() {
    let (db, _b, _u) = fixture();
    let titles = |query: &str| {
        let (hits, previews) = db.search_song_titles_with_previews(query, 5).unwrap();
        assert_eq!(previews.unwrap().len(), hits.len());
        hits.into_iter()
            .map(|s| (s.hymnal_slug, s.number))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        titles("Holy, Holy, Holy Lord"),
        [("sda".to_string(), Some(2))]
    );
    // Words out of order, or only in the lyrics, are no title.
    for query in ["lord holy", "God Almighty", "grace amazing", "  "] {
        assert_eq!(titles(query), Vec::new(), "{query}");
    }
    drop(db);
}

// ── list_hymnals ────────────────────────────────────────────────

#[test]
fn words_phrase_search_finds_songs_whose_words_hold_the_phrase() {
    let (db, _b, _u) = fixture();
    let found = |query: &str, hymnal: Option<&str>| -> Vec<(String, i64)> {
        let (hits, previews) = db
            .search_song_words_with_previews(query, hymnal, 5)
            .unwrap();
        assert_eq!(previews.unwrap().len(), hits.len());
        hits.into_iter().map(|s| (s.hymnal_slug, s.id)).collect()
    };
    assert_eq!(
        found("amazing grace, how sweet", None),
        vec![("popular".to_string(), 3)]
    );
    // The words in another order are no phrase.
    assert_eq!(found("grace amazing", None), vec![]);
    assert_eq!(found("amazing grace how sweet", Some("sda")), vec![]);
    assert_eq!(found("", None), vec![]);
}

#[test]
fn list_hymnals_merges_both_dbs_with_counts() {
    let (db, _b, _u) = fixture();
    let hymnals = db.list_hymnals().unwrap();
    let slugs: Vec<_> = hymnals.iter().map(|h| h.slug.as_str()).collect();
    // Order is builtin DESC, then sort_order, then name: sda(0), popular(1),
    // user-test(builtin 0).
    assert_eq!(slugs, ["sda", "popular", "user-test"]);

    let by_slug = |s: &str| hymnals.iter().find(|h| h.slug == s).unwrap();
    assert_eq!(by_slug("sda").song_count, 2);
    assert_eq!(by_slug("popular").song_count, 1);
    assert_eq!(by_slug("user-test").song_count, 2);

    assert!(by_slug("sda").builtin);
    assert!(by_slug("popular").builtin);
    assert!(!by_slug("user-test").builtin);

    assert_eq!(by_slug("sda").family.as_deref(), Some("sda"));
    assert_eq!(by_slug("popular").family, None);
    drop(db);
}

// ── slug-uniqueness invariant (pinned collision behavior) ────────

/// Seeds a second DB with the same hymnal slug and a song, then attaches it as
/// the user DB. Production never breaks slug uniqueness, but pinning the
/// behavior here catches changes to the query logic.
#[test]
fn colliding_slug_behavior_is_pinned_main_wins_in_get_song() {
    // Build a bundled DB with hymnal 'shared' + song id=1.
    let bundled = TempDb::new("bundled");
    let conn = Connection::open(bundled.path()).unwrap();
    conn.execute_batch(&hymnal_schema_ddl()).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('shared', 'Shared Hymnal (main)', 'en', NULL, '', 1, 0);",
    )
    .unwrap();
    seed_song(
        &conn,
        1,
        "shared",
        1,
        "Shared Hymnal (main)",
        "Main DB song title",
        &[(0, "Verse 1", "verse", "Main DB song text")],
    );
    drop(conn);

    // Build a user DB with the same slug 'shared' and the same song id=1.
    let user = TempDb::new("user");
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    drop(db); // release connection so we can write
    let uconn = Connection::open(user.path()).unwrap();
    uconn
        .execute_batch(
            "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                     VALUES ('shared', 'Shared Hymnal (user)', 'en', NULL, '', 0, 0);",
        )
        .unwrap();
    seed_song(
        &uconn,
        1,
        "shared",
        1,
        "Shared Hymnal (user)",
        "User DB song title",
        &[(0, "Verse 1", "verse", "User DB song text")],
    );
    drop(uconn);

    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();

    // get_song checks main first, so it returns the main-DB row.
    let song = db.get_song("shared", 1).unwrap().unwrap();
    assert_eq!(
        song.sections[0].text, "Main DB song text",
        "get_song must return the main-DB row when slugs collide"
    );

    // list_hymnals uses UNION ALL, so 'shared' appears once per DB.
    let hymnals = db.list_hymnals().unwrap();
    let shared_rows: Vec<_> = hymnals.iter().filter(|h| h.slug == "shared").collect();
    assert_eq!(
        shared_rows.len(),
        2,
        "list_hymnals duplicates colliding slugs (UNION ALL)"
    );

    // list_songs(None) also uses UNION ALL, so both songs appear.
    let all = db.list_songs(None, 100).unwrap();
    let shared_songs: Vec<_> = all.iter().filter(|s| s.hymnal_slug == "shared").collect();
    assert_eq!(
        shared_songs.len(),
        2,
        "list_songs(None) duplicates songs from colliding-slug hymnals"
    );

    drop(db);
    drop(bundled);
    drop(user);
}

// ── list_songs ──────────────────────────────────────────────────

#[test]
fn list_songs_scoped_to_each_hymnal() {
    let (db, _b, _u) = fixture();

    let sda = db.list_songs(Some("sda"), 100).unwrap();
    assert_eq!(sda.len(), 2);
    assert!(sda.iter().all(|s| s.hymnal_slug == "sda"));
    assert_eq!(sda[0].number, Some(1));
    assert_eq!(sda[1].number, Some(2));

    let popular = db.list_songs(Some("popular"), 100).unwrap();
    assert_eq!(popular.len(), 1);
    assert_eq!(popular[0].hymnal_slug, "popular");

    let user = db.list_songs(Some("user-test"), 100).unwrap();
    assert_eq!(user.len(), 2);
    assert!(user.iter().all(|s| s.hymnal_slug == "user-test"));
    drop(db);
}

#[test]
fn list_songs_all_mode_orders_by_hymnal_then_number() {
    let (db, _b, _u) = fixture();
    let all = db.list_songs(None, 100).unwrap();
    assert_eq!(all.len(), 5);
    // ORDER BY hymnal_slug, number → popular(1), sda(1), sda(2),
    // user-test(10), user-test(20).
    let order: Vec<_> = all
        .iter()
        .map(|s| (s.hymnal_slug.as_str(), s.number))
        .collect();
    assert_eq!(
        order,
        [
            ("popular", Some(1)),
            ("sda", Some(1)),
            ("sda", Some(2)),
            ("user-test", Some(10)),
            ("user-test", Some(20)),
        ]
    );
    drop(db);
}

#[test]
fn list_songs_limit_applies_to_final_union() {
    let (db, _b, _u) = fixture();
    let all = db.list_songs(None, 2).unwrap();
    assert_eq!(all.len(), 2);
    // First two in the All ordering.
    assert_eq!(all[0].hymnal_slug, "popular");
    assert_eq!(all[1].hymnal_slug, "sda");
    drop(db);
}

// ── get_song (id collision + display-name resolution) ───────────

#[test]
fn get_song_resolves_colliding_ids_per_hymnal() {
    let (db, _b, _u) = fixture();

    // id 1 exists in both databases. The hymnal tells them apart.
    let sda1 = db.get_song("sda", 1).unwrap().unwrap();
    assert_eq!(sda1.hymnal_slug, "sda");
    assert_eq!(sda1.title, "Praise to the Lord");
    assert_eq!(sda1.sections.len(), 1);
    assert_eq!(sda1.sections[0].text, "Praise to the Lord the Almighty");

    let user1 = db.get_song("user-test", 1).unwrap().unwrap();
    assert_eq!(user1.hymnal_slug, "user-test");
    assert_eq!(user1.title, "User Song One distinctiveuserword");
    // Sections must come from the user db, not the bundled one.
    assert_eq!(user1.sections.len(), 1);
    assert_eq!(user1.sections[0].text, "User song one\ndistinctiveuserword");

    // id 2 also collides. Bundled sda #2 has three sections and user #2 has one.
    let sda2 = db.get_song("sda", 2).unwrap().unwrap();
    assert_eq!(sda2.sections.len(), 3);
    let user2 = db.get_song("user-test", 2).unwrap().unwrap();
    assert_eq!(user2.sections.len(), 1);
    assert_eq!(user2.sections[0].text, "Amazing user tune");

    // Wrong hymnal for an id → None.
    assert!(db.get_song("popular", 2).unwrap().is_none());
    // popular #3 lives only in bundled.
    assert!(db.get_song("popular", 3).unwrap().is_some());
    drop(db);
}

#[test]
fn collection_reflects_hymnal_display_name_after_rename() {
    let bundled = TempDb::new("bundled");
    let user = TempDb::new("user");
    seed_bundled(bundled.path());
    // Rename the sda hymnal after the songs were seeded, so their stored
    // `collection` still says "SDA Hymnal". The JOIN must win.
    {
        let conn = Connection::open(bundled.path()).unwrap();
        conn.execute(
            "UPDATE hymnals SET name = 'SDA Hymnal (Revised)' WHERE slug = 'sda'",
            [],
        )
        .unwrap();
    }
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();

    let song = db.get_song("sda", 1).unwrap().unwrap();
    assert_eq!(song.collection, "SDA Hymnal (Revised)");

    let summary = &db.list_songs(Some("sda"), 1).unwrap()[0];
    assert_eq!(summary.collection, "SDA Hymnal (Revised)");
    drop(db);
    drop(bundled);
    drop(user);
}

// ── search ──────────────────────────────────────────────────────

#[test]
fn search_numeric_scoped_and_all() {
    let (db, _b, _u) = fixture();

    // The "1" prefix matches sda#1, popular#1 and user#10. Scoped to sda, only one.
    let sda = db.search_songs("1", Some("sda"), 50).unwrap();
    assert_eq!(sda.len(), 1);
    assert_eq!(sda[0].hymnal_slug, "sda");
    assert_eq!(sda[0].number, Some(1));

    // All scope, "1" prefix → sda#1, popular#1, user#10 (number LIKE '1%').
    let all = db.search_songs("1", None, 50).unwrap();
    let nums: Vec<_> = all.iter().map(|s| s.number).collect();
    assert!(nums.contains(&Some(1)));
    assert!(nums.contains(&Some(10)));
    // ordered by number ascending.
    assert_eq!(all.first().unwrap().number, Some(1));

    // "2" prefix → sda#2 and user#20.
    let two = db.search_songs("2", None, 50).unwrap();
    let two_nums: Vec<_> = two.iter().map(|s| s.number).collect();
    assert!(two_nums.contains(&Some(2)));
    assert!(two_nums.contains(&Some(20)));
    drop(db);
}

#[test]
fn search_finds_a_number_typed_the_way_it_is_said() {
    let (db, _b, user) = fixture();
    let conn = Connection::open(user.path()).unwrap();
    for (id, title) in [(901, "Song 1 for the Children"), (902, "Hymn of Joy")] {
        conn.execute(
            "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
                     VALUES (?1, 'user-test', NULL, ?2, 'User')",
            rusqlite::params![id, title],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs_fts (rowid, title, body) VALUES (?1, ?2, 'la')",
            rusqlite::params![id, title],
        )
        .unwrap();
    }
    let titles = |q: &str, scope| -> Vec<String> {
        let hits = db.search_songs(q, scope, 50).unwrap();
        hits.into_iter().map(|h| h.title).collect()
    };
    for typed in [
        "hymn 2", "Hymn 2", "song 2", "no 2", "no. 2", "number 2", "sda 2", "SDAH 2", "hymn no. 2",
        "Hymn #2", "sda hymnal 2",
    ] {
        assert_eq!(titles(typed, None), titles("2", None), "{typed}");
        assert_eq!(titles(typed, Some("sda")), titles("2", Some("sda")), "{typed}");
    }
    // A title that holds what was typed comes first, and the numbers follow.
    let song = titles("song 1", None);
    assert_eq!(song[0], "Song 1 for the Children");
    assert_eq!(song[1..], titles("1", None));
    assert_eq!(titles("hymn", None), ["Hymn of Joy"]);
    let capped = db.search_songs("song 1", None, 1).unwrap();
    assert_eq!(capped.len(), 1);
    // Any other word is a word to look for, and so is one after the number.
    assert_eq!(titles("song 1 la", None), ["Song 1 for the Children"]);
    assert_eq!(titles("grace 2", None), Vec::<String>::new());
    drop(db);
}

#[test]
fn search_fts_scoped_and_all_with_user_db_hit() {
    let (db, _b, _u) = fixture();

    // A word only in the user db must be found through FTS. This shows
    // userdb.songs_fts MATCH works through the attached schema.
    let hit = db.search_songs("distinctiveuserword", None, 50).unwrap();
    assert_eq!(hit.len(), 1);
    assert_eq!(hit[0].hymnal_slug, "user-test");

    // "amazing" appears in bundled popular#1 and user#2. All mode merges and
    // ranks both.
    let amazing = db.search_songs("amazing", None, 50).unwrap();
    let slugs: Vec<_> = amazing.iter().map(|s| s.hymnal_slug.as_str()).collect();
    assert!(slugs.contains(&"popular"));
    assert!(slugs.contains(&"user-test"));
    assert_eq!(amazing.len(), 2);

    // Scoped to user-test → only the user hit for "amazing".
    let scoped = db.search_songs("amazing", Some("user-test"), 50).unwrap();
    assert_eq!(scoped.len(), 1);
    assert_eq!(scoped[0].hymnal_slug, "user-test");

    // Prefix matching still works ("ama" → "amazing").
    let prefix = db.search_songs("ama", None, 50).unwrap();
    assert_eq!(prefix.len(), 2);
    drop(db);
}

#[test]
fn a_song_code_finds_that_song_first() {
    let (db, bundled, user) = fixture();
    drop(db);
    // A supplement known by codes, with no numbers. N3 has the longest words, so
    // a plain prefix search ranks it below N30 to N39.
    let conn = Connection::open(user.path()).unwrap();
    conn.execute(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('nk', 'Nkekaho', 'tw', NULL, '', 0, 101)",
        [],
    )
    .unwrap();
    let long = "Nyame ayɛ adɛ ".repeat(40);
    for (id, code) in (3..=3).chain(30..=39).map(|n| (100 + n, format!("N{n}"))) {
        let title = format!("{code} · Song {id}");
        let body: &str = if code == "N3" { &long } else { "Yɛn Nyame" };
        conn.execute(
            "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
                     VALUES (?1, 'nk', NULL, ?2, 'Nkekaho')",
            rusqlite::params![id, title],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs_fts (rowid, title, body) VALUES (?1, ?2, ?3)",
            rusqlite::params![id, title, body],
        )
        .unwrap();
    }
    drop(conn);
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    let first = |q: &str, scope| {
        let hits = db.search_songs(q, scope, 8).unwrap();
        hits.first().map_or_else(String::new, |h| h.title.clone())
    };
    assert_eq!(first("N3", None), "N3 · Song 103");
    assert_eq!(first("n3", Some("nk")), "N3 · Song 103");
    assert_eq!(first("N 3", None), "N3 · Song 103");
    // Still a prefix search after the code: N30 to N39 follow.
    assert_eq!(db.search_songs("N3", None, 20).unwrap().len(), 11);
    assert_eq!(first("N31", None), "N31 · Song 131");
    drop(db);
}

#[test]
fn search_empty_or_garbage_is_empty() {
    let (db, _b, _u) = fixture();
    assert!(db.search_songs("", None, 50).unwrap().is_empty());
    assert!(db.search_songs("   ", None, 50).unwrap().is_empty());
    // Punctuation-only → FTS query builds to empty → no results.
    assert!(db.search_songs("***", None, 50).unwrap().is_empty());
    // A real word with no match → empty (not an error).
    assert!(db
        .search_songs("zzzznotfoundzzz", None, 50)
        .unwrap()
        .is_empty());
    drop(db);
}

// ── get_family_sibling (cross-hymnal, cross-DB pairing) ─────────

/// Seed a bundled fixture for family-sibling tests. It has two
/// `family = 'sda'` hymnals, `sda` in English and `sda-twi` in Twi, both with
/// hymn numbers 1 and 2, plus `popular` with no family. All three are in one
/// DB, so their `songs.id`s must differ: sda 1,2, sda-twi 3,4 and popular 5.
///
/// The trap here is number versus id. sda#1 has id 1 while its Twi sibling
/// sda-twi#1 has id 3. A section load keyed by the queried number (1) instead
/// of the matched row's id (3) would return sda#1's sections, and the
/// assertions on the Twi text catch that. `sibling_found_across_databases`
/// covers two rows in different DBs that share id 1.
fn seed_family_bundled(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(&hymnal_schema_ddl()).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0); \
             INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('popular', 'Popular Hymns', 'en', NULL, '', 1, 1); \
             INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda-twi', 'SDA Hymnal (Twi)', 'tw', 'sda', '', 1, 2);",
    )
    .unwrap();

    // English sda: ids 1,2 → numbers 1,2.
    seed_song(
        &conn,
        1,
        "sda",
        1,
        "SDA Hymnal",
        "Praise to the Lord the Almighty",
        &[(0, "Verse 1", "verse", "Praise to the Lord the Almighty")],
    );
    seed_song(
        &conn,
        2,
        "sda",
        2,
        "SDA Hymnal",
        "Holy Holy Holy Lord God",
        &[
            (0, "Verse 1", "verse", "Holy holy holy"),
            (1, "Verse 2", "verse", "Lord God Almighty"),
        ],
    );

    // Twi sda-twi has the same numbers 1,2 but ids 3,4, so sda#1.id (1) differs
    // from sda-twi#1.id (3). Each Twi song has one section, so a number/id mix-up
    // in the section load gets caught.
    seed_song(
        &conn,
        3,
        "sda-twi",
        1,
        "SDA Hymnal (Twi)",
        "Ayeyi nka Nyame Tumfo",
        &[(0, "Verse 1", "verse", "Ayeyi nka Nyame Tumfo")],
    );
    seed_song(
        &conn,
        4,
        "sda-twi",
        2,
        "SDA Hymnal (Twi)",
        "Kronkron Kronkron Kronkron",
        &[(0, "Verse 1", "verse", "Kronkron, Kronkron, Kronkron")],
    );

    // popular has no family but also has a hymn #1. It must never be a sibling.
    seed_song(
        &conn,
        5,
        "popular",
        1,
        "Popular Hymns",
        "Amazing Grace how sweet",
        &[(0, "Verse 1", "verse", "Amazing grace how sweet the sound")],
    );
}

/// Bundled-only family fixture. `open` attaches an in-memory userdb, so
/// cross-DB queries still work.
fn family_fixture() -> (BibleDb, TempDb) {
    let bundled = TempDb::new("family");
    seed_family_bundled(bundled.path());
    let db = BibleDb::open(bundled.path()).unwrap();
    (db, bundled)
}

#[test]
fn sibling_pairs_sda_to_twi_with_its_own_sections() {
    let (db, _b) = family_fixture();

    // sda #1 maps to Twi song #1. Its sections must be the Twi ones, not sda#1's.
    // The two songs share number 1 but have different ids.
    let twi = db.get_family_sibling("sda", 1).unwrap().unwrap();
    assert_eq!(twi.hymnal_slug, "sda-twi");
    assert_eq!(twi.number, Some(1));
    assert_eq!(twi.id, 3, "sda-twi#1 has id 3 (≠ sda#1's id 1)");
    assert_eq!(twi.collection, "SDA Hymnal (Twi)");
    assert_eq!(twi.title, "Ayeyi nka Nyame Tumfo");
    assert_eq!(twi.sections.len(), 1, "Twi sections, not sda#1's two");
    assert_eq!(twi.sections[0].text, "Ayeyi nka Nyame Tumfo");

    // sda #2 maps to Twi #2. sda#2 has two sections and the Twi sibling has one.
    let twi2 = db.get_family_sibling("sda", 2).unwrap().unwrap();
    assert_eq!(twi2.hymnal_slug, "sda-twi");
    assert_eq!(twi2.sections.len(), 1);
    assert_eq!(twi2.sections[0].text, "Kronkron, Kronkron, Kronkron");
    drop(db);
}

#[test]
fn sibling_pairs_twi_to_sda_other_direction() {
    let (db, _b) = family_fixture();

    // sda-twi #1 maps back to English sda #1 with sda's own sections. This guards
    // the same number/id mix-up.
    let eng = db.get_family_sibling("sda-twi", 1).unwrap().unwrap();
    assert_eq!(eng.hymnal_slug, "sda");
    assert_eq!(eng.number, Some(1));
    assert_eq!(eng.id, 1);
    // seed_song derives the title from the first 4 body words.
    assert_eq!(eng.title, "Praise to the Lord");
    assert_eq!(eng.sections.len(), 1);
    assert_eq!(eng.sections[0].text, "Praise to the Lord the Almighty");

    // Other direction on #2: English sda#2 has two sections.
    let eng2 = db.get_family_sibling("sda-twi", 2).unwrap().unwrap();
    assert_eq!(eng2.hymnal_slug, "sda");
    assert_eq!(eng2.sections.len(), 2);
    drop(db);
}

#[test]
fn sibling_none_for_familyless_hymnal() {
    let (db, _b) = family_fixture();
    // popular has no family, so it never has a sibling, even though sda and
    // sda-twi also have a #1.
    assert!(db.get_family_sibling("popular", 1).unwrap().is_none());
    drop(db);
}

#[test]
fn sibling_none_for_nonexistent_number() {
    let (db, _b) = family_fixture();
    // sda has a family, but no sibling holds #999.
    assert!(db.get_family_sibling("sda", 999).unwrap().is_none());
    // An unknown hymnal slug has no family, so None.
    assert!(db
        .get_family_sibling("does-not-exist", 1)
        .unwrap()
        .is_none());
    drop(db);
}

#[test]
fn sibling_found_across_databases() {
    // A user-DB hymnal in family 'sda' must be found as the sibling of a bundled
    // hymnal. This shows the candidate query spans both DBs and the section load
    // follows into userdb.
    let bundled = TempDb::new("family");
    let user = TempDb::new("family-user");
    seed_family_bundled(bundled.path());
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    drop(db); // release to write user content

    let uconn = Connection::open(user.path()).unwrap();
    uconn
        .execute_batch(
            "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                     VALUES ('sda-fr', 'SDA Hymnal (French)', 'fr', 'sda', '', 0, 100);",
        )
        .unwrap();
    // User hymn #3 is a number the bundled hymnals lack, so only this user hymnal
    // can match a sibling lookup for #3.
    seed_song(
        &uconn,
        1, // id collides with bundled sda#1 / sda-twi#1 → cross-DB trap
        "sda-fr",
        3,
        "SDA Hymnal (French)",
        "Louez le Seigneur tout-puissant",
        &[(0, "Verse 1", "verse", "Louez le Seigneur")],
    );
    drop(uconn);

    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();

    // From the bundled sda, #3 exists only in the user-DB French sibling.
    let fr = db.get_family_sibling("sda", 3).unwrap().unwrap();
    assert_eq!(fr.hymnal_slug, "sda-fr");
    assert_eq!(fr.number, Some(3));
    assert_eq!(fr.collection, "SDA Hymnal (French)");
    assert_eq!(fr.sections.len(), 1);
    assert_eq!(
        fr.sections[0].text, "Louez le Seigneur",
        "sections must load from userdb (id 1 collides with bundled rows)"
    );

    // In reverse, #1 from the user French hymnal finds the first bundled sibling
    // by (builtin DESC, sort_order, name). That's sda (sort 0) over sda-twi
    // (sort 2).
    let back = db.get_family_sibling("sda-fr", 1).unwrap().unwrap();
    assert_eq!(back.hymnal_slug, "sda");
    drop(db);
    drop(bundled);
    drop(user);
}

#[test]
fn sibling_determinism_with_three_language_family() {
    // Three bundled hymnals in one family share hymn #1. The sibling of the first
    // must be the earlier of the other two by (builtin DESC, sort_order, name).
    // Here sort_order decides, so the sibling of 'sda'(0) is 'sda-twi'(2), not
    // 'sda-de'(5).
    let bundled = TempDb::new("family3");
    let conn = Connection::open(bundled.path()).unwrap();
    conn.execute_batch(&hymnal_schema_ddl()).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0); \
             INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda-twi', 'SDA Hymnal (Twi)', 'tw', 'sda', '', 1, 2); \
             INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda-de', 'SDA Hymnal (German)', 'de', 'sda', '', 1, 5);",
    )
    .unwrap();
    seed_song(
        &conn,
        1,
        "sda",
        1,
        "SDA Hymnal",
        "English one",
        &[(0, "V1", "verse", "English one")],
    );
    seed_song(
        &conn,
        2,
        "sda-twi",
        1,
        "SDA Hymnal (Twi)",
        "Twi one",
        &[(0, "V1", "verse", "Twi one")],
    );
    seed_song(
        &conn,
        3,
        "sda-de",
        1,
        "SDA Hymnal (German)",
        "German one",
        &[(0, "V1", "verse", "German one")],
    );
    drop(conn);

    let db = BibleDb::open(bundled.path()).unwrap();
    // From 'sda', the documented winner is the lower sort_order sibling.
    let s = db.get_family_sibling("sda", 1).unwrap().unwrap();
    assert_eq!(
        s.hymnal_slug, "sda-twi",
        "sibling of sda#1 is the earliest-ordered other family member (sort_order 2 < 5)"
    );
    // From 'sda-twi', the candidates are sda(0) and sda-de(5) → sda wins.
    let s2 = db.get_family_sibling("sda-twi", 1).unwrap().unwrap();
    assert_eq!(s2.hymnal_slug, "sda");
    drop(db);
    drop(bundled);
}

// ── family shadow folding ───────────────────────────────────────

/// Add the Twi shadow hymnal `sda-twi` (family 'sda', sort 2) to a seeded
/// bundled DB. It has the same numbers as `sda`, plus number 3 that the primary
/// lacks and one song with no number. Song ids continue from the bundled
/// fixture as 4, 5, 6 and 7.
fn seed_twi(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                 VALUES ('sda-twi', 'SDA Hymnal (Twi)', 'tw', 'sda', '', 1, 2);",
    )
    .unwrap();
    seed_song(
        &conn,
        4,
        "sda-twi",
        1,
        "SDA Hymnal (Twi)",
        "Ayeyi Nka Nyame Tumfo",
        &[(0, "Verse 1", "verse", "Ayeyi nka Nyame Tumfo")],
    );
    seed_song(
        &conn,
        5,
        "sda-twi",
        2,
        "SDA Hymnal (Twi)",
        "Kronkron Kronkron Kronkron",
        &[(0, "Verse 1", "verse", "Kronkron kronkron kronkron")],
    );
    // Number 3 exists only in the shadow, so it has no primary and must be dropped.
    seed_song(
        &conn,
        6,
        "sda-twi",
        3,
        "SDA Hymnal (Twi)",
        "Orphanstanza Twi Only",
        &[(0, "Verse 1", "verse", "Orphanstanza twi only")],
    );
    // A shadow song with no number can't be mapped and must be dropped.
    conn.execute(
        "INSERT INTO songs (id, hymnal_slug, number, title, collection) \
                 VALUES (7, 'sda-twi', NULL, 'Numberless Twi Chant', 'SDA Hymnal (Twi)')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO songs_fts (rowid, title, body) \
                 VALUES (7, 'Numberless Twi Chant', 'Numberless twi chant')",
        [],
    )
    .unwrap();
}

/// Fixture with the bundled and user DBs plus the Twi shadow.
///
/// Returns a 3-tuple so callers keep every temp-file guard alive for the test.
/// `family_fixture` is a separate fixture for `get_family_sibling` tests built
/// on `seed_family_bundled`. This one is for shadow-folding tests and uses
/// `seed_bundled`, `seed_twi` and `seed_user`.
fn shadow_family_fixture() -> (BibleDb, TempDb, TempDb) {
    let bundled = TempDb::new("bundled-fam");
    let user = TempDb::new("user-fam");
    seed_bundled(bundled.path());
    seed_twi(bundled.path());
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    drop(db);
    seed_user(user.path());
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    (db, bundled, user)
}

#[test]
fn all_mode_list_excludes_shadow_hymnals() {
    let (db, _b, _u) = shadow_family_fixture();
    let all = db.list_songs(None, 100).unwrap();
    assert!(
        all.iter().all(|s| s.hymnal_slug != "sda-twi"),
        "shadow songs must not appear in All mode: {all:?}"
    );
    // sda(2) + popular(1) + user-test(2), the same as without the shadow.
    assert_eq!(all.len(), 5);
}

#[test]
fn scoped_list_of_shadow_slug_still_works_directly() {
    // Not reachable from the picker, but the API stays truthful.
    let (db, _b, _u) = shadow_family_fixture();
    let twi = db.list_songs(Some("sda-twi"), 100).unwrap();
    assert_eq!(twi.len(), 4);
}

#[test]
fn all_mode_numeric_search_excludes_shadows() {
    let (db, _b, _u) = shadow_family_fixture();
    let hits = db.search_songs("1", None, 50).unwrap();
    assert!(hits.iter().all(|s| s.hymnal_slug != "sda-twi"), "{hits:?}");
}

#[test]
fn scoped_fts_finds_sibling_text_mapped_to_primary() {
    let (db, _b, _u) = shadow_family_fixture();
    // "Ayeyi" only exists in the Twi shadow. Scoped to the primary, it must return
    // the primary's entry for the same number. seed_song takes the title from the
    // first 4 words of the body, so "Praise to the Lord the Almighty" becomes
    // "Praise to the Lord".
    let hits = db.search_songs("ayeyi", Some("sda"), 50).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].hymnal_slug, "sda");
    assert_eq!(hits[0].number, Some(1));
    assert_eq!(hits[0].title, "Praise to the Lord");
}

#[test]
fn all_mode_fts_maps_shadow_hits_to_primary() {
    let (db, _b, _u) = shadow_family_fixture();
    let hits = db.search_songs("kronkron", None, 50).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].hymnal_slug, "sda");
    assert_eq!(hits[0].number, Some(2));
}

#[test]
fn scoped_fts_within_family_returns_one_row_per_song() {
    let (db, _b, _u) = shadow_family_fixture();
    // The family scope includes the shadow corpus. A token only in the primary
    // must still return exactly one row, with no duplicate or shadow row.
    let hits = db.search_songs("praise", Some("sda"), 50).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].hymnal_slug, "sda");
}

#[test]
fn unmappable_shadow_hits_are_dropped() {
    let (db, _b, _u) = shadow_family_fixture();
    // Number 3 exists only in the shadow → no primary counterpart.
    let orphan = db.search_songs("orphanstanza", Some("sda"), 50).unwrap();
    assert!(orphan.is_empty(), "{orphan:?}");
    // Number-less shadow song → unmappable.
    let chant = db.search_songs("numberless", Some("sda"), 50).unwrap();
    assert!(chant.is_empty(), "{chant:?}");
}

#[test]
fn familyless_hymnal_search_unaffected() {
    let (db, _b, _u) = shadow_family_fixture();
    let hits = db.search_songs("amazing", Some("popular"), 50).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].hymnal_slug, "popular");
}

// ── hymnals turned off ──────────────────────────────────────────

const NO_SONGS: [crate::songs::SongSummary; 0] = [];
fn off(db: &BibleDb, slugs: &[&str]) {
    db.set_hymnals_off(&slugs.iter().map(ToString::to_string).collect::<Vec<_>>());
}

#[test]
fn an_off_hymnal_leaves_lists_and_searches() {
    let (db, _b, _u) = fixture();
    off(&db, &["popular"]);
    let all = db.list_songs(None, 100).unwrap();
    assert!(all.iter().all(|s| s.hymnal_slug != "popular"), "{all:?}");
    assert_eq!(all.len(), 4);
    assert_eq!(db.list_songs(Some("popular"), 100).unwrap(), NO_SONGS);
    // "amazing" is in Popular Hymns and in the user hymnal.
    let hits = db.search_songs("amazing", None, 50).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].hymnal_slug, "user-test");
    assert_eq!(
        db.search_songs("amazing", Some("popular"), 50).unwrap(),
        NO_SONGS
    );
    let numbers = db.search_songs("1", None, 50).unwrap();
    assert!(
        numbers.iter().all(|s| s.hymnal_slug != "popular"),
        "{numbers:?}"
    );
    assert_eq!(db.search_songs("1", Some("popular"), 50).unwrap(), NO_SONGS);
    let (found, _) = db.search_songs_with_previews("amazing", None, 50).unwrap();
    assert!(
        found.iter().all(|s| s.hymnal_slug != "popular"),
        "{found:?}"
    );
    assert!(db.get_song_by_number("popular", 1).unwrap().is_none());
    assert!(!db
        .song_titles()
        .unwrap()
        .iter()
        .any(|t| t.starts_with("Amazing Grace")));
}

#[test]
fn an_off_hymnal_leaves_openings_and_the_words_phrase_search() {
    let (db, _b, _u) = fixture();
    off(&db, &["popular"]);
    let lines = db.song_openings().unwrap();
    assert!(!lines.iter().any(|(_, l)| l.starts_with("Amazing grace")), "{lines:?}");
    assert!(lines.iter().any(|(_, l)| l == "Amazing user tune"), "{lines:?}");
    let (hits, _) = db.search_song_words_with_previews("amazing grace, how sweet", None, 5).unwrap();
    assert_eq!(hits, NO_SONGS);
    off(&db, &[]);
    assert!(db.song_openings().unwrap().iter().any(|(_, l)| l.starts_with("Amazing grace")));
}

#[test]
fn an_off_added_hymnal_leaves_lists_and_searches() {
    let (db, _b, _u) = fixture();
    off(&db, &["user-test"]);
    assert_eq!(
        db.search_songs("distinctiveuserword", None, 50).unwrap(),
        NO_SONGS
    );
    assert!(db
        .list_songs(None, 100)
        .unwrap()
        .iter()
        .all(|s| s.hymnal_slug != "user-test"));
    assert!(db.get_song_by_number("user-test", 10).unwrap().is_none());
}

#[test]
fn a_song_from_an_off_hymnal_still_opens() {
    // Schedules, decks and On screen keep the songs already chosen.
    let (db, _b, _u) = fixture();
    off(&db, &["popular"]);
    let song = db.get_song("popular", 3).unwrap().unwrap();
    assert_eq!(song.title, "Amazing Grace how sweet");
}

#[test]
fn turning_a_hymnal_back_on_brings_it_back() {
    let (db, _b, _u) = fixture();
    off(&db, &["popular"]);
    off(&db, &[]);
    assert_eq!(db.list_songs(None, 100).unwrap().len(), 5);
    assert_eq!(db.search_songs("amazing", None, 50).unwrap().len(), 2);
    assert!(db.get_song_by_number("popular", 1).unwrap().is_some());
}

#[test]
fn a_deleted_hymnal_left_off_is_harmless() {
    let (db, _b, _u) = fixture();
    off(&db, &["gone", "it's \"quoted\""]);
    assert_eq!(db.list_songs(None, 100).unwrap().len(), 5);
    assert_eq!(db.search_songs("amazing", None, 50).unwrap().len(), 2);
}

#[test]
fn with_the_english_sda_off_its_twi_version_shows_on_its_own() {
    let (db, _b, _u) = shadow_family_fixture();
    off(&db, &["sda"]);
    let all = db.list_songs(None, 100).unwrap();
    assert!(all.iter().all(|s| s.hymnal_slug != "sda"), "{all:?}");
    assert_eq!(all.iter().filter(|s| s.hymnal_slug == "sda-twi").count(), 4);
    // Twi words find Twi songs, no longer folded into the English hymnal.
    let hits = db.search_songs("kronkron", None, 50).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].hymnal_slug, "sda-twi");
    // English words that live only in the off hymnal find nothing.
    assert_eq!(db.search_songs("praise", None, 50).unwrap(), NO_SONGS);
    assert!(db
        .song_titles()
        .unwrap()
        .iter()
        .any(|t| t == "Kronkron Kronkron Kronkron"));
    assert!(!db
        .song_titles()
        .unwrap()
        .iter()
        .any(|t| t == "Praise to the Lord"));
}

#[test]
fn with_the_twi_version_off_the_english_sda_skips_its_words() {
    let (db, _b, _u) = shadow_family_fixture();
    off(&db, &["sda-twi"]);
    assert_eq!(db.search_songs("ayeyi", Some("sda"), 50).unwrap(), NO_SONGS);
    assert_eq!(db.search_songs("kronkron", None, 50).unwrap(), NO_SONGS);
    assert_eq!(db.search_songs("praise", Some("sda"), 50).unwrap().len(), 1);
    assert!(db.get_family_sibling("sda", 1).unwrap().is_none());
}

#[test]
fn songs_by_code_skips_off_hymnals() {
    let (db, _b, _u) = fixture();
    let meta = NewHymnal {
        name: "Nkekaho".into(),
        language: "tw".into(),
        family: None,
        license: String::new(),
    };
    let coded = NewSong {
        number: None,
        title: "N3 \u{b7} Three".into(),
        sections: Vec::new(),
    };
    db.create_user_hymnal("nk", &meta, &[coded]).unwrap();
    assert_eq!(db.songs_by_code("N3").unwrap().len(), 1);
    assert_eq!(db.off_hymnal_with_code("N3").unwrap(), None);
    off(&db, &["nk"]);
    assert_eq!(db.songs_by_code("N3").unwrap(), NO_SONGS);
    assert_eq!(
        db.off_hymnal_with_code("N3").unwrap().as_deref(),
        Some("nk")
    );
    assert_eq!(db.search_songs("N3", None, 8).unwrap(), NO_SONGS);
}

// ── serde wire shape ────────────────────────────────────────────

#[test]
fn song_summary_serializes_camel_case() {
    let s = SongSummary {
        id: 7,
        hymnal_slug: "sda".into(),
        number: Some(1),
        title: "Test".into(),
        collection: "SDA Hymnal".into(),
    };
    let v = serde_json::to_value(&s).unwrap();
    let obj = v.as_object().unwrap();
    assert!(
        obj.contains_key("hymnalSlug"),
        "expected camelCase hymnalSlug"
    );
    assert!(!obj.contains_key("hymnal_slug"));
    // single-word fields stay as-is.
    assert!(obj.contains_key("collection"));
}

#[test]
fn hymnal_info_serializes_camel_case() {
    let h = HymnalInfo {
        slug: "sda".into(),
        name: "SDA Hymnal".into(),
        language: "en".into(),
        family: Some("sda".into()),
        builtin: true,
        sort_order: 0,
        song_count: 42,
    };
    let v = serde_json::to_value(&h).unwrap();
    let obj = v.as_object().unwrap();
    assert!(obj.contains_key("sortOrder"));
    assert!(obj.contains_key("songCount"));
    assert!(!obj.contains_key("sort_order"));
    assert!(!obj.contains_key("song_count"));
}

// ── get_song_by_number ──────────────────────────────────────────

#[test]
fn get_song_by_number_is_exact_not_prefix() {
    // Seed songs #1 and #10 in the same hymnal to confirm that asking for number 1
    // doesn't return #10.
    let bundled = TempDb::new("bundled");
    let user = TempDb::new("user");
    {
        let conn = Connection::open(bundled.path()).unwrap();
        conn.execute_batch(&hymnal_schema_ddl()).unwrap();
        conn.execute_batch(
            "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) \
                     VALUES ('sda', 'SDA Hymnal', 'en', 'sda', '', 1, 0);",
        )
        .unwrap();
        seed_song(
            &conn,
            1,
            "sda",
            1,
            "SDA Hymnal",
            "Song Number One",
            &[(0, "Verse 1", "verse", "Song one text")],
        );
        seed_song(
            &conn,
            10,
            "sda",
            10,
            "SDA Hymnal",
            "Song Number Ten",
            &[(0, "Verse 1", "verse", "Song ten text")],
        );
    }
    let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
    let result = db.get_song_by_number("sda", 1).unwrap();
    let song = result.expect("song #1 should be found");
    assert_eq!(song.number, Some(1), "must return #1, not #10");
    assert_eq!(song.hymnal_slug, "sda");
    drop(db);
    drop(bundled);
    drop(user);
}

#[test]
fn get_song_by_number_scoped_to_hymnal() {
    // Same number (1) exists in both 'sda' and 'popular'; each slug returns
    // its own song.
    let (db, _b, _u) = fixture();
    let sda = db.get_song_by_number("sda", 1).unwrap().unwrap();
    assert_eq!(sda.hymnal_slug, "sda");
    let popular = db.get_song_by_number("popular", 1).unwrap().unwrap();
    assert_eq!(popular.hymnal_slug, "popular");
    drop(db);
}

#[test]
fn get_song_by_number_absent_is_none() {
    let (db, _b, _u) = fixture();
    // Number 999 does not exist in any fixture hymnal.
    assert!(db.get_song_by_number("sda", 999).unwrap().is_none());
    drop(db);
}

#[test]
fn get_song_by_number_probes_user_db() {
    // user-test has songs #10 and #20, both in the user DB.
    let (db, _b, _u) = fixture();
    let song = db.get_song_by_number("user-test", 10).unwrap().unwrap();
    assert_eq!(song.hymnal_slug, "user-test");
    assert_eq!(song.number, Some(10));
    drop(db);
}

#[test]
fn songs_by_code_matches_the_whole_code() {
    let (db, _b, _u) = fixture();
    let meta = NewHymnal {
        name: "SDA Hymnal (Twi)".into(),
        language: "tw".into(),
        family: Some("sda".into()),
        license: String::new(),
    };
    let coded = |title: &str| NewSong {
        number: None,
        title: title.into(),
        sections: Vec::new(),
    };
    db.create_user_hymnal(
        "sda-twi",
        &meta,
        &[
            coded("N3 \u{b7} Three"),
            coded("N31 \u{b7} Thirty One"),
            coded("NG3 \u{b7} Gee Three"),
        ],
    )
    .unwrap();
    let titles = |code: &str| -> Vec<String> {
        db.songs_by_code(code)
            .unwrap()
            .into_iter()
            .map(|s| s.title)
            .collect()
    };
    assert_eq!(titles("N3"), ["N3 \u{b7} Three"]);
    assert_eq!(titles("N31"), ["N31 \u{b7} Thirty One"]);
    assert_eq!(titles("NG3"), ["NG3 \u{b7} Gee Three"]);
    assert_eq!(titles("N4"), Vec::<String>::new());
    let song = db.songs_by_code("N31").unwrap().remove(0);
    assert_eq!((song.hymnal_slug.as_str(), song.number), ("sda-twi", None));
    drop(db);
}

// ── search_songs_with_previews ──────────────────────────────────

/// The first two lines of each song's first verse, from both databases, beside its title.
#[test]
fn openings_are_each_songs_first_two_lines_from_both_dbs() {
    let (db, _b, _u) = fixture();
    let openings = db.song_openings().unwrap();
    let mut lines: Vec<&str> = openings.iter().map(|(_, lines)| lines.as_str()).collect();
    lines.sort_unstable();
    assert_eq!(
        lines,
        vec![
            "Amazing grace how sweet the sound",
            "Amazing user tune",
            "Holy holy holy",
            "Praise to the Lord the Almighty",
            "User song one\ndistinctiveuserword",
        ]
    );
    let titles = db.song_titles().unwrap();
    assert!(openings.iter().all(|(title, _)| titles.contains(title)), "{openings:?}");
}

/// A shadow hymnal's openings are left out, as its titles are.
#[test]
fn openings_leave_out_shadow_hymnals() {
    let (db, _b, _u) = shadow_family_fixture();
    let lines = db.song_openings().unwrap();
    assert!(!lines.iter().any(|(_, l)| l.contains("Ayeyi") || l.contains("Orphanstanza")), "{lines:?}");
    assert_eq!(lines.len(), 5);
}

/// The previews of `query`'s hits, as `(key, first line, verses)`.
fn previews_of(db: &BibleDb, query: &str) -> Vec<((String, i64), String, i64)> {
    let (_, previews) = db.search_songs_with_previews(query, None, 5).unwrap();
    previews
        .unwrap()
        .into_iter()
        .map(|p| (p.key, p.first_line, p.verses))
        .collect()
}

#[test]
fn preview_is_the_first_line_and_counts_the_verses_without_the_chorus() {
    // sda #2 has two verses with a chorus between them.
    let (db, _b, _u) = fixture();
    assert_eq!(
        previews_of(&db, "holy"),
        [(("sda".to_string(), 2), "Holy holy holy".to_string(), 2)]
    );
    drop(db);
}

#[test]
fn preview_comes_from_the_hits_own_database() {
    // The bundled sda song and the user song both have id 1. Each hit must get
    // its own lyrics, cut at the first newline.
    let (db, _b, _u) = fixture();
    let sda = previews_of(&db, "praise");
    assert_eq!(sda[0].0, ("sda".to_string(), 1));
    assert_eq!(sda[0].1, "Praise to the Lord the Almighty");
    let user = previews_of(&db, "distinctiveuserword");
    assert_eq!(user[0].0, ("user-test".to_string(), 1));
    assert_eq!(user[0].1, "User song one");
    drop(db);
}

#[test]
fn hit_without_sections_has_no_preview() {
    // The hit stays and its preview is left out. It isn't an error.
    let (db, bundled, _u) = fixture();
    let conn = Connection::open(bundled.path()).unwrap();
    conn.execute_batch("DELETE FROM song_sections WHERE song_id = 1")
        .unwrap();
    drop(conn);
    let (hits, previews) = db.search_songs_with_previews("praise", None, 5).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(previews.unwrap(), []);
    drop(db);
}

#[test]
fn search_with_previews_gives_each_hit_its_first_line() {
    let (db, _b, _u) = fixture();
    let (hits, previews) = db.search_songs_with_previews("holy", None, 5).unwrap();
    let previews = previews.unwrap();
    assert_ne!(hits.len(), 0);
    for hit in &hits {
        let key = (hit.hymnal_slug.clone(), hit.id);
        assert!(
            previews.iter().any(|p| p.key == key),
            "no preview for {}",
            hit.title
        );
    }
    let (none, no_previews) = db.search_songs_with_previews("  ", None, 5).unwrap();
    assert!(none.is_empty() && no_previews.unwrap().is_empty());
    drop(db);
}

#[test]
fn search_with_previews_keeps_the_hits_when_the_previews_fail() {
    let (db, bundled, _u) = fixture();
    let conn = Connection::open(bundled.path()).unwrap();
    conn.execute_batch("DROP TABLE song_sections").unwrap();
    drop(conn);
    let (hits, previews) = db.search_songs_with_previews("holy", None, 5).unwrap();
    assert_ne!(hits.len(), 0);
    assert!(previews.is_err());
    drop(db);
}
