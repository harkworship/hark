use std::path::Path;
use std::ops::{Deref, DerefMut};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

use rusqlite::Connection;

use crate::error::BibleError;

/// Schema name for the writable user hymnal database, attached to the main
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

/// Render [`USER_DB_DDL_TEMPLATE`] for a given schema prefix.
fn user_db_ddl(prefix: &str) -> String {
    USER_DB_DDL_TEMPLATE.replace("{prefix}", prefix)
}

/// The unprefixed hymnal DDL with tables, indexes and `songs_fts`. Tests use it
/// to seed a "bundled" fixture DB from the same DDL as the user DB, so fixtures
/// can't drift from the real schema.
#[cfg(test)]
pub(crate) fn hymnal_schema_ddl() -> String {
    user_db_ddl("")
}

/// Unprefixed hymnal DDL for test fixtures in other crates. Needs the `testing` feature.
#[cfg(feature = "testing")]
pub fn hymnal_schema_ddl_pub() -> String {
    user_db_ddl("")
}

/// Connections when the user database is a file. Operator search can take
/// a few hundred milliseconds on a common word; with its own connections, live
/// detection reads a chapter or a hymn meanwhile instead of waiting. WAL lets
/// them read at once. Each idle connection costs well under a megabyte. Its
/// page cache tops out at [`CACHE_KIB`] for the Bible and the same for the
/// user database, and the most recently used connection is handed out first,
/// so the others stay cold unless reads overlap.
const POOL_SIZE: usize = 4;

/// Connections that long work may hold at once: operator searches and hymnal
/// writes. A finder that has fired several searches from earlier keystrokes
/// could otherwise take every connection. With this cap, the rest of the pool
/// is always free for the short reads live detection makes.
const LONG_MAX: usize = 2;

/// Page cache per database on each pooled connection, in KiB. `SQLite`'s default
/// is 2 MiB, and three connections with two databases each pushed a busy
/// search peak about 15 MB over one connection. At 512 KiB the peak drops to
/// about 5 MB over, and search and chapter-read times don't change.
const CACHE_KIB: u32 = 512;

pub struct BibleDb {
    /// Connections not in use. A checked-out one comes back when its [`Conn`]
    /// drops, even in a panic, so nothing is lost or poisoned.
    pool: Mutex<Pool>,
    freed: Condvar,
    /// Held by a hymnal write for its whole transaction, so writers queue here
    /// instead of timing out on `SQLite`'s own busy wait.
    write: Mutex<()>,
    /// Pool size, only read by tests and the `testing` helpers.
    #[cfg(any(test, feature = "testing"))]
    size: usize,
}

struct Pool {
    free: Vec<Connection>,
    /// Connections out for long work.
    long: usize,
}

/// A connection checked out of the pool. Goes back when dropped.
pub(crate) struct Conn<'a> {
    db: &'a BibleDb,
    inner: Option<Connection>,
    long: bool,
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
            let mut pool = self.db.pool.lock().unwrap_or_else(PoisonError::into_inner);
            pool.free.push(conn);
            pool.long -= usize::from(self.long);
            drop(pool);
            // Short and long waiters wait on different things, so wake them all.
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
    fn from_connections(conns: Vec<Connection>) -> Self {
        Self {
            #[cfg(any(test, feature = "testing"))]
            size: conns.len(),
            pool: Mutex::new(Pool { free: conns, long: 0 }),
            freed: Condvar::new(),
            write: Mutex::new(()),
        }
    }

    fn checkout(&self, long: bool) -> Conn<'_> {
        let mut pool = self.pool.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if !(long && pool.long >= LONG_MAX) {
                if let Some(conn) = pool.free.pop() {
                    pool.long += usize::from(long);
                    return Conn { db: self, inner: Some(conn), long };
                }
            }
            pool = self.freed.wait(pool).unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// A free connection for a short read, waiting for whichever frees first
    /// when all are busy. Long work never holds more than [`LONG_MAX`], so a
    /// short read doesn't wait behind it.
    pub(crate) fn conn(&self) -> Conn<'_> {
        self.checkout(false)
    }

    /// A connection for long work, such as an operator search. It waits when
    /// [`LONG_MAX`] such connections are already out.
    pub(crate) fn long_conn(&self) -> Conn<'_> {
        self.checkout(true)
    }

    /// The write lock. Take it before [`Self::long_conn`] and keep it until
    /// the transaction ends.
    pub(crate) fn write_lock(&self) -> MutexGuard<'_, ()> {
        self.write.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Hold every connection, as long queries would. Needs the `testing` feature.
    #[cfg(feature = "testing")]
    pub fn hold_connection(&self) -> impl Sized + '_ {
        (0..self.size).map(|_| self.conn()).collect::<Vec<_>>()
    }

    /// Open the bundled, read-only database.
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
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;

        // Attach an in-memory database with the hymnal schema so a DB from
        // `open()` has an empty `userdb` corpus.
        conn.execute_batch(&format!("ATTACH DATABASE ':memory:' AS {USER_DB_SCHEMA};"))?;
        conn.execute_batch(&user_db_ddl(&format!("{USER_DB_SCHEMA}.")))?;
        add_vocab(&conn);

        Ok(Self::from_connections(vec![conn]))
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
        Ok(Self::from_connections(conns))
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
    let conn = Connection::open(bundled)?;
    conn.execute_batch("PRAGMA journal_mode=WAL;")?;
    // Bind the path as a parameter so quotes and backslashes in it, such as
    // in Windows paths, can't break the SQL.
    conn.execute(
        &format!("ATTACH DATABASE ?1 AS {USER_DB_SCHEMA}"),
        rusqlite::params![user_path],
    )?;
    // Reads shuffle across the pool, so every connection gets the cap, not
    // just the spare ones. See [`CACHE_KIB`]. Temp data, such as a sort that
    // spills, stays in memory. On disk it got its own 2 MiB page cache per
    // connection, which was 10 MB of peak under busy searches.
    conn.execute_batch(&format!(
        "PRAGMA main.cache_size=-{CACHE_KIB}; PRAGMA {USER_DB_SCHEMA}.cache_size=-{CACHE_KIB}; \
         PRAGMA temp_store=MEMORY;"
    ))?;
    add_vocab(&conn);
    Ok(conn)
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
        let mut held: Vec<_> = (0..db.size).map(|_| db.conn()).collect();
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            s.spawn(move || {
                let conn = db.conn();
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
    fn long_work_cannot_take_the_connections_short_reads_need() {
        let pool = Pool::new("long");
        let db = pool.db();
        let held: Vec<_> = (0..super::LONG_MAX).map(|_| db.long_conn()).collect();
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            s.spawn(move || {
                let _conn = db.long_conn();
                tx.send(()).unwrap();
            });
            std::thread::sleep(Duration::from_millis(50));
            assert!(rx.try_recv().is_err(), "a third long query waits");
            // Short reads still get connections while the long query waits.
            let shorts: Vec<_> = (0..db.size - super::LONG_MAX).map(|_| db.conn()).collect();
            assert!(rx.try_recv().is_err());
            drop(shorts);
            drop(held);
            rx.recv_timeout(Duration::from_secs(5)).expect("the long query ran once one freed");
        });
        assert_eq!(db.pool.lock().unwrap().long, 0);
    }

    #[test]
    fn a_panic_mid_query_gives_the_connection_back() {
        let pool = Pool::new("panic");
        let db = pool.db();
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let conn = db.conn();
            let _tx = conn.unchecked_transaction().unwrap();
            panic!("mid-query");
        }));
        assert!(panicked.is_err());
        assert_eq!(db.pool.lock().unwrap().free.len(), db.size);
        let one: i64 = db.conn().query_row("SELECT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(one, 1);
    }
}
