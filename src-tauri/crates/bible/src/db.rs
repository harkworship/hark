use std::path::{Path, PathBuf};
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, RwLock};

use rusqlite::Connection;

use crate::error::BibleError;

/// Schema name for the writable user hymnal database, attached to every
/// bundled connection. Song and hymnal queries can always reference
/// `userdb.*` because [`BibleDb::open`] attaches an in-memory database under
/// this name when there is no user DB on disk.
pub(crate) const USER_DB_SCHEMA: &str = "userdb";

/// Hymnal DDL for the writable user database.
///
/// Keep this in sync with the hymnal part of `data/schema.sql`, which is the
/// `hymnals`, `songs` and `song_sections` tables and their indexes, and with
/// the `songs_fts` FTS5 table that `data/build-bible-db.ts` creates for the
/// bundled DB. That script builds the bundled DB. This constant makes an empty
/// user DB match it so the read layer can `UNION ALL` the two.
///
/// `{prefix}` becomes an empty string when the DDL runs on its own connection,
/// such as a new user DB on disk. It becomes `"userdb."` when it runs against
/// the attached in-memory database on the main connection. `SQLite` accepts a
/// schema prefix on every statement here, the FTS5 table included, so `open()`
/// can build the user schema inside the attached `:memory:` handle without a
/// second connection.
///
/// The `CREATE INDEX` lines put the prefix only on the index name, not on the
/// table in the `ON` clause. `SQLite` rejects `ON userdb.songs` with "near '.'"
/// and looks up the bare table name in the index's own schema.
const USER_DB_DDL_TEMPLATE: &str = "\
CREATE TABLE IF NOT EXISTS {prefix}hymnals (
    slug        TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    language    TEXT NOT NULL DEFAULT 'en',
    family      TEXT,
    license     TEXT NOT NULL DEFAULT '',
    builtin     INTEGER NOT NULL DEFAULT 0,
    sort_order  INTEGER NOT NULL DEFAULT 100,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS {prefix}songs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    hymnal_slug  TEXT NOT NULL DEFAULT 'sda',
    number       INTEGER,
    title        TEXT NOT NULL,
    collection   TEXT NOT NULL DEFAULT 'SDA Hymnal'
);

CREATE INDEX IF NOT EXISTS {prefix}idx_songs_hymnal_number ON songs(hymnal_slug, number);

CREATE TABLE IF NOT EXISTS {prefix}song_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id INTEGER NOT NULL REFERENCES songs(id),
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS {prefix}idx_song_sections_song ON song_sections(song_id, position);

CREATE VIRTUAL TABLE IF NOT EXISTS {prefix}songs_fts USING fts5(title, body, tokenize='unicode61');
";

/// Bible DDL for the user database, which holds the Bibles an operator adds.
///
/// It matches the Bible part of `data/schema.sql`, so a query reads either
/// schema the same way. Ids start high, at [`USER_TRANSLATION_BASE`],
/// [`USER_BOOK_BASE`] and [`USER_VERSE_BASE`], so an id tells which schema
/// holds the row and never clashes with the bundled ones. `AUTOINCREMENT`
/// keeps a removed Bible's ids from being given to the next one, so a
/// schedule that still names it can't show another Bible instead.
///
/// `verses_fts` reads its text from `verses` in the same schema.
const USER_BIBLE_DDL_TEMPLATE: &str = "\
CREATE TABLE IF NOT EXISTS {prefix}translations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    abbreviation TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    language TEXT NOT NULL,
    license TEXT NOT NULL,
    is_copyrighted INTEGER NOT NULL DEFAULT 0,
    is_downloaded INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS {prefix}books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    translation_id INTEGER NOT NULL REFERENCES translations(id),
    book_number INTEGER NOT NULL,
    name TEXT NOT NULL,
    abbreviation TEXT NOT NULL,
    testament TEXT NOT NULL,
    UNIQUE(translation_id, book_number)
);

CREATE TABLE IF NOT EXISTS {prefix}verses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    translation_id INTEGER NOT NULL REFERENCES translations(id),
    book_id INTEGER NOT NULL REFERENCES books(id),
    book_number INTEGER NOT NULL,
    book_name TEXT NOT NULL,
    book_abbreviation TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    verse INTEGER NOT NULL,
    text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS {prefix}idx_verses_lookup ON verses(translation_id, book_number, chapter, verse);

CREATE VIRTUAL TABLE IF NOT EXISTS {prefix}verses_fts USING fts5(text, content='verses', content_rowid='id', tokenize='unicode61');
";

/// The first id an added Bible gets. Bundled Bibles count up from 1.
pub const USER_TRANSLATION_BASE: i64 = 1_000;
/// The first id an added Bible's books get.
pub(crate) const USER_BOOK_BASE: i64 = 1_000_000;
/// The first id an added Bible's verses get. The bundled Bibles hold about
/// 31,000 verses each, so they stay far below it.
pub(crate) const USER_VERSE_BASE: i64 = 100_000_000;

/// The schema that holds translation `translation_id`.
pub(crate) fn translation_schema(translation_id: i64) -> &'static str {
    if translation_id >= USER_TRANSLATION_BASE {
        USER_DB_SCHEMA
    } else {
        "main"
    }
}

/// The schema that holds verse `id`.
pub(crate) fn verse_schema(id: i64) -> &'static str {
    if id >= USER_VERSE_BASE {
        USER_DB_SCHEMA
    } else {
        "main"
    }
}

/// Render [`USER_DB_DDL_TEMPLATE`] and [`USER_BIBLE_DDL_TEMPLATE`] for a
/// given schema prefix.
fn user_db_ddl(prefix: &str) -> String {
    format!("{USER_DB_DDL_TEMPLATE}\n{USER_BIBLE_DDL_TEMPLATE}").replace("{prefix}", prefix)
}

/// Only the hymnal part, for test fixtures that stand in for the bundled DB.
#[cfg(any(test, feature = "testing"))]
fn hymnal_ddl(prefix: &str) -> String {
    USER_DB_DDL_TEMPLATE.replace("{prefix}", prefix)
}

/// The unprefixed hymnal DDL with tables, indexes and `songs_fts`. Tests use it
/// to seed a "bundled" fixture DB from the same DDL as the user DB, so fixtures
/// can't drift from the real schema.
#[cfg(test)]
pub(crate) fn hymnal_schema_ddl() -> String {
    hymnal_ddl("")
}

/// Unprefixed hymnal DDL for test fixtures in other crates. Needs the `testing` feature.
#[cfg(feature = "testing")]
pub fn hymnal_schema_ddl_pub() -> String {
    hymnal_ddl("")
}

/// Connections when the user database is a file. Operator search can take
/// a few hundred milliseconds on a common word; with its own connections, live
/// detection reads a chapter or a hymn meanwhile instead of waiting. WAL lets
/// them read at once. Each idle connection costs well under a megabyte. Its
/// page cache tops out at [`CACHE_KIB`] for the Bible and the same for the
/// user database, and the most recently used connection is handed out first,
/// so the others stay cold unless reads overlap.
const POOL_SIZE: usize = 5;

/// Connections that long work may hold at once: operator searches, translation
/// loads and hymnal writes. A finder that has fired several searches from
/// earlier keystrokes could otherwise take every connection.
const LONG_MAX: usize = 2;

/// Connections the live lane may hold at once. It serves live detection's
/// verse search and the song lookups: detection's song match, and the
/// operator's song finder (list, search and previews). Detection's searches
/// take 5 to 60 ms under load, so they get a lane apart from the point reads.
/// The finder's song queries take about 1 ms each, so sharing the lane costs
/// detection nothing, and it keeps the finder from waiting behind imports on
/// the long lane.
const LIVE_MAX: usize = 2;

// The two capped lanes can never hold every connection, so a point read never
// waits behind them. It can wait, for well under a millisecond, on another
// point read when those hold all the connections.
const _: () = assert!(LONG_MAX + LIVE_MAX < POOL_SIZE);

/// Page cache per database on each pooled connection, in KiB. `SQLite`'s default
/// is 2 MiB, and three connections with two databases each pushed a busy
/// search peak about 15 MB over one connection. At 512 KiB the peak is 7 to
/// 9.5 MB over with three searches, and about 14 MB over with every
/// connection busy (four finders plus live reads, 24.8 against 11.3 MB), and
/// search and chapter-read times don't change.
const CACHE_KIB: u32 = 512;

/// Who is asking for a connection. Each kind of work gets its own lane, so a
/// slow one can't make a quick one wait.
#[derive(Clone, Copy, PartialEq)]
enum Lane {
    /// A chapter, verse, hymn or list, usually under a millisecond. Takes any
    /// free connection and never waits behind the other two lanes. It waits
    /// only when other point reads hold every connection.
    Point,
    /// Live detection's searches and the song finder's queries. At most
    /// [`LIVE_MAX`] out at once.
    Live,
    /// Operator searches, translation loads and writes. At most [`LONG_MAX`]
    /// out at once, served first come, first served.
    Long,
}

pub struct BibleDb {
    /// Connections not in use. A checked-out one comes back when its [`Conn`]
    /// drops, even in a panic, so nothing is lost or poisoned.
    pool: Mutex<Pool>,
    freed: Condvar,
    /// Held by a hymnal write for its whole transaction, so writers queue here
    /// instead of timing out on `SQLite`'s own busy wait.
    write: Mutex<()>,
    /// Writers that have asked for `write`, so a test knows when one stands in line.
    #[cfg(test)]
    pub(crate) writers: std::sync::atomic::AtomicUsize,
    /// The paths to open a replacement connection from. `None` for
    /// [`Self::open`], whose in-memory user database exists on one connection only.
    reopen: Option<(PathBuf, String)>,
    /// The hymnals the operator turned off. Song lists, searches and lookups leave them out.
    pub(crate) off: RwLock<Arc<crate::hymnals::OffHymnals>>,
    /// Pool size, only read by tests and the `testing` helpers.
    #[cfg(any(test, feature = "testing"))]
    size: usize,
}

struct Pool {
    free: Vec<Connection>,
    /// Connections out for live work.
    live: usize,
    /// Connections out for long work.
    long: usize,
    /// The next ticket to hand a long waiter, and the ticket being served.
    next_ticket: u64,
    serving: u64,
}

/// A connection checked out of the pool. Goes back when dropped.
pub(crate) struct Conn<'a> {
    db: &'a BibleDb,
    inner: Option<Connection>,
    lane: Lane,
}

impl Deref for Conn<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.inner.as_ref().expect("a checked-out connection is held until drop")
    }
}

impl DerefMut for Conn<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.inner.as_mut().expect("a checked-out connection is held until drop")
    }
}

impl Drop for Conn<'_> {
    fn drop(&mut self) {
        if let Some(conn) = self.inner.take() {
            let conn = self.db.sound(conn, "ROLLBACK");
            let mut pool = self.db.pool.lock().unwrap_or_else(PoisonError::into_inner);
            pool.free.push(conn);
            match self.lane {
                Lane::Point => {}
                Lane::Live => pool.live -= 1,
                Lane::Long => pool.long -= 1,
            }
            drop(pool);
            // The lanes wait on different things, so wake them all.
            self.db.freed.notify_all();
        }
    }
}

impl std::fmt::Debug for BibleDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BibleDb").finish_non_exhaustive()
    }
}

impl BibleDb {
    /// A connection fit for the pool. One left in a transaction would hold a
    /// read snapshot or a write lock for whoever gets it next, so roll it
    /// back, and if that fails swap in a fresh one. A failed swap, or a pool
    /// with no paths to reopen from, keeps the old connection: a pool one
    /// short breaks the lane limits, and the sole connection of
    /// [`Self::open`] can't be lost. `rollback` is a parameter so a test can
    /// make it fail.
    fn sound(&self, conn: Connection, rollback: &str) -> Connection {
        if conn.is_autocommit() {
            return conn;
        }
        let rolled_back = conn.execute_batch(rollback).is_ok() && conn.is_autocommit();
        if rolled_back {
            return conn;
        }
        log::warn!("[BIBLE-DB] A connection came back in a transaction and wouldn't roll back");
        match &self.reopen {
            Some((bundled, user)) => match open_attached(bundled, user) {
                Ok(fresh) => fresh,
                Err(e) => {
                    log::warn!("[BIBLE-DB] Couldn't replace it, keeping it: {e}");
                    conn
                }
            },
            None => conn,
        }
    }

    fn from_connections(conns: Vec<Connection>, reopen: Option<(PathBuf, String)>) -> Self {
        Self {
            #[cfg(any(test, feature = "testing"))]
            size: conns.len(),
            pool: Mutex::new(Pool { free: conns, live: 0, long: 0, next_ticket: 0, serving: 0 }),
            freed: Condvar::new(),
            write: Mutex::new(()),
            #[cfg(test)]
            writers: std::sync::atomic::AtomicUsize::new(0),
            reopen,
            off: RwLock::default(),
        }
    }

    fn checkout(&self, lane: Lane) -> Conn<'_> {
        let mut pool = self.pool.lock().unwrap_or_else(PoisonError::into_inner);
        // A long waiter queues by ticket, so new searches can't pass a writer
        // that has waited longer.
        let ticket = pool.next_ticket;
        if lane == Lane::Long {
            pool.next_ticket += 1;
        }
        loop {
            let open = match lane {
                Lane::Point => true,
                Lane::Live => pool.live < LIVE_MAX,
                Lane::Long => pool.long < LONG_MAX && pool.serving == ticket,
            };
            if open {
                if let Some(conn) = pool.free.pop() {
                    match lane {
                        Lane::Point => {}
                        Lane::Live => pool.live += 1,
                        Lane::Long => {
                            pool.long += 1;
                            pool.serving += 1;
                        }
                    }
                    drop(pool);
                    // The next ticket may be able to go now.
                    if lane == Lane::Long {
                        self.freed.notify_all();
                    }
                    return Conn { db: self, inner: Some(conn), lane };
                }
            }
            pool = self.freed.wait(pool).unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// A free connection for a point read: a chapter, verse, hymn, list or
    /// cross reference. The two other lanes together leave a connection free,
    /// so this waits only for other point reads.
    pub(crate) fn point_conn(&self) -> Conn<'_> {
        self.checkout(Lane::Point)
    }

    /// A connection for live detection's searches and the song finder. Waits
    /// when [`LIVE_MAX`] such queries are already running.
    pub(crate) fn live_conn(&self) -> Conn<'_> {
        self.checkout(Lane::Live)
    }

    /// A connection for long work, such as an operator search. Waits its turn
    /// when [`LONG_MAX`] such connections are already out.
    pub(crate) fn long_conn(&self) -> Conn<'_> {
        self.checkout(Lane::Long)
    }

    /// The write lock. Take it before [`Self::long_conn`] and keep it until
    /// the transaction ends.
    pub(crate) fn write_lock(&self) -> MutexGuard<'_, ()> {
        #[cfg(test)]
        self.writers.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.write.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether what goes into the user database is still there after a
    /// restart. Not when it couldn't be opened and an in-memory one stands in.
    pub fn keeps_additions(&self) -> bool {
        self.reopen.is_some()
    }

    /// Hold every connection, as long queries would. Needs the `testing` feature.
    #[cfg(feature = "testing")]
    pub fn hold_connection(&self) -> impl Sized + '_ {
        (0..self.size).map(|_| self.point_conn()).collect::<Vec<_>>()
    }

    /// Open the bundled, read-only database.
    ///
    /// Nothing here writes to it. An installed Hark can't: an AppImage is
    /// mounted read-only, and a system install belongs to root or the
    /// administrator. SQLite opens a file it can't write read-only, so the
    /// bundled DB keeps the journal mode it was built with. Switching it to
    /// WAL is a write, and failed on every installed copy.
    ///
    /// Song and hymnal queries all reference `userdb.*`, so this attaches an
    /// empty in-memory user database as [`USER_DB_SCHEMA`] and gives it the
    /// hymnal schema. Queries on Bible tables such as verses and books still
    /// resolve against `main.*`.
    ///
    /// It keeps one connection: each would get its own in-memory `userdb`, and
    /// a hymnal imported through one would be missing from the others.
    pub fn open(path: &Path) -> Result<Self, BibleError> {
        let conn = Connection::open(path)?;

        // Attach an in-memory database with the hymnal schema so a DB from
        // `open()` has an empty `userdb` corpus.
        conn.execute_batch(&format!("ATTACH DATABASE ':memory:' AS {USER_DB_SCHEMA};"))?;
        conn.execute_batch(&user_db_ddl(&format!("{USER_DB_SCHEMA}.")))?;
        limit_memory(&conn)?;
        add_vocab(&conn);

        Ok(Self::from_connections(vec![conn], None))
    }

    /// Open the bundled database with a persistent, writable user database
    /// attached as [`USER_DB_SCHEMA`].
    ///
    /// If the user DB doesn't exist yet, a short-lived connection creates it
    /// with the hymnal schema and WAL mode. The DDL uses `IF NOT EXISTS`, so
    /// reopening an existing user DB changes nothing. Then the bundled DB is
    /// opened and the user DB is attached by path.
    pub fn open_with_user_db(bundled: &Path, user: &Path) -> Result<Self, BibleError> {
        // Make sure the user DB file exists with the hymnal schema, using its
        // own short-lived connection. WAL is set per database, so turning it on
        // here, before the attach, gives the user DB its own WAL journal. The
        // connection is dropped before the ATTACH.
        {
            let user_conn = Connection::open(user)?;
            user_conn.execute_batch("PRAGMA journal_mode=WAL;")?;
            user_conn.execute_batch(&user_db_ddl(""))?;
        }

        let user_path = user.to_str().ok_or_else(|| {
            BibleError::Internal(format!("user db path is not valid UTF-8: {}", user.display()))
        })?;
        let conns = (0..POOL_SIZE)
            .map(|_| open_attached(bundled, user_path))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self::from_connections(conns, Some((bundled.to_path_buf(), user_path.to_owned()))))
    }
}

/// Word counts for the OR search, one temp table per connection. A bundled DB
/// without the FTS table, as in some test fixtures, can't have it, and an OR
/// search on one fails with "no such table" instead.
fn add_vocab(conn: &Connection) {
    if let Err(e) = conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS temp.verses_vocab \
         USING fts5vocab(main, verses_fts, row);",
    ) {
        log::debug!("[BIBLE-DB] No word counts for the OR search: {e}");
    }
}

/// Open the bundled DB and attach the user DB by path.
fn open_attached(bundled: &Path, user_path: &str) -> Result<Connection, BibleError> {
    // No journal mode for the bundled DB: see [`BibleDb::open`].
    let conn = Connection::open(bundled)?;
    // Bind the path as a parameter so quotes and backslashes in it, such as
    // in Windows paths, can't break the SQL.
    conn.execute(
        &format!("ATTACH DATABASE ?1 AS {USER_DB_SCHEMA}"),
        rusqlite::params![user_path],
    )?;
    limit_memory(&conn)?;
    add_vocab(&conn);
    Ok(conn)
}

/// Cap the page cache and keep temp data in memory. Reads shuffle across the
/// pool, so every connection gets the cap, not just the spare ones. See
/// [`CACHE_KIB`]. A sort that spills on disk got its own 2 MiB page cache per
/// connection, which was 10 MB of peak under busy searches. Run it after the
/// `ATTACH`, since the user schema has to exist.
fn limit_memory(conn: &Connection) -> Result<(), BibleError> {
    conn.execute_batch(&format!(
        "PRAGMA main.cache_size=-{CACHE_KIB}; PRAGMA {USER_DB_SCHEMA}.cache_size=-{CACHE_KIB}; \
         PRAGMA temp_store=MEMORY;"
    ))?;
    Ok(())
}

#[cfg(test)]
mod pool_tests {
    use super::BibleDb;
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::time::Duration;

    /// A pool over throwaway files, removed on drop.
    struct Pool {
        db: Option<BibleDb>,
        files: [PathBuf; 2],
    }

    impl Pool {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir();
            let pid = std::process::id();
            let files = [
                dir.join(format!("hark-pool-{tag}-{pid}-bundled.db")),
                dir.join(format!("hark-pool-{tag}-{pid}-user.db")),
            ];
            let db = BibleDb::open_with_user_db(&files[0], &files[1]).unwrap();
            Self { db: Some(db), files }
        }

        fn db(&self) -> &BibleDb {
            self.db.as_ref().unwrap()
        }
    }

    impl Drop for Pool {
        fn drop(&mut self) {
            self.db.take();
            for file in &self.files {
                for ext in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(format!("{}{ext}", file.display()));
                }
            }
        }
    }

    #[test]
    fn a_waiter_takes_whichever_connection_frees_first() {
        let pool = Pool::new("waiter");
        let db = pool.db();
        let mut held: Vec<_> = (0..db.size).map(|_| db.point_conn()).collect();
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            s.spawn(move || {
                let conn = db.point_conn();
                tx.send(()).unwrap();
                drop(conn);
            });
            std::thread::sleep(Duration::from_millis(50));
            assert!(rx.try_recv().is_err(), "every connection is busy");
            // Free the last one taken, not the first.
            held.pop();
            rx.recv_timeout(Duration::from_secs(5)).expect("the waiter got the freed connection");
        });
        drop(held);
        assert_eq!(db.pool.lock().unwrap().free.len(), db.size);
    }

    #[test]
    fn long_and_live_work_cannot_take_the_connections_point_reads_need() {
        let pool = Pool::new("lanes");
        let db = pool.db();
        let long: Vec<_> = (0..super::LONG_MAX).map(|_| db.long_conn()).collect();
        let live: Vec<_> = (0..super::LIVE_MAX).map(|_| db.live_conn()).collect();
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            let tx2 = tx.clone();
            s.spawn(move || {
                let _conn = db.long_conn();
                tx.send("long").unwrap();
            });
            s.spawn(move || {
                let _conn = db.live_conn();
                tx2.send("live").unwrap();
            });
            std::thread::sleep(Duration::from_millis(50));
            assert!(rx.try_recv().is_err(), "a third long and a third live query wait");
            // Point reads still get a connection while both lanes are full.
            drop(db.point_conn());
            assert!(rx.try_recv().is_err());
            drop(long);
            drop(live);
            rx.recv_timeout(Duration::from_secs(5)).expect("both ran once connections freed");
            rx.recv_timeout(Duration::from_secs(5)).expect("both ran once connections freed");
        });
        let pool = db.pool.lock().unwrap();
        assert_eq!((pool.long, pool.live), (0, 0));
    }

    #[test]
    fn long_work_is_served_in_the_order_it_asked() {
        let pool = Pool::new("fifo");
        let db = pool.db();
        let mut held: Vec<_> = (0..super::LONG_MAX).map(|_| db.long_conn()).collect();
        let order = std::sync::Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for n in 0..4 {
                let queued = || db.pool.lock().unwrap().next_ticket;
                let before = queued();
                s.spawn({
                    let order = &order;
                    move || {
                        let _conn = db.long_conn();
                        order.lock().unwrap().push(n);
                    }
                });
                // Each thread is in the queue before the next one starts.
                let asked = std::time::Instant::now();
                while queued() == before {
                    assert!(asked.elapsed().as_secs() < 30, "thread {n} never joined the queue");
                    std::thread::yield_now();
                }
            }
            // One slot between them, so they go one at a time. This asks the moment it frees,
            // before anyone waiting has woken, and still goes last.
            held.pop();
            let _conn = db.long_conn();
            order.lock().unwrap().push(4);
        });
        assert_eq!(*order.lock().unwrap(), [0, 1, 2, 3, 4]);
    }

    #[test]
    fn a_panic_mid_query_gives_the_connection_back() {
        let pool = Pool::new("panic");
        let db = pool.db();
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let conn = db.point_conn();
            let _tx = conn.unchecked_transaction().unwrap();
            panic!("mid-query");
        }));
        assert!(panicked.is_err());
        assert_eq!(db.pool.lock().unwrap().free.len(), db.size);
        let one: i64 = db.point_conn().query_row("SELECT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(one, 1);
    }

    #[test]
    fn a_connection_dropped_in_a_transaction_comes_back_clean() {
        let pool = Pool::new("open-tx");
        let db = pool.db();
        {
            let conn = db.point_conn();
            conn.execute_batch("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);").unwrap();
            conn.execute_batch("BEGIN; INSERT INTO t VALUES (2);").unwrap();
            assert!(!conn.is_autocommit());
        }
        // Every connection is in autocommit and sees only the committed row.
        let all: Vec<_> = (0..db.size).map(|_| db.point_conn()).collect();
        for conn in &all {
            assert!(conn.is_autocommit());
            let rows: i64 = conn.query_row("SELECT count(*) FROM t", [], |r| r.get(0)).unwrap();
            assert_eq!(rows, 1);
        }
        drop(all);
        assert_eq!(db.pool.lock().unwrap().free.len(), db.size);
    }

    #[test]
    fn a_connection_that_wont_roll_back_is_replaced() {
        let pool = Pool::new("bad-rollback");
        let db = pool.db();
        let conn = db.point_conn().inner.take().unwrap();
        conn.execute_batch("BEGIN").unwrap();
        // Rolling back to a savepoint that doesn't exist fails and leaves the transaction open.
        assert!(conn.execute_batch("ROLLBACK TO nowhere").is_err());
        let fresh = db.sound(conn, "ROLLBACK TO nowhere");
        assert!(fresh.is_autocommit());
    }
}
