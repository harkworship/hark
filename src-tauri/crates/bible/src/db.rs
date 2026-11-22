use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};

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
/// them read at once. Each idle connection costs well under a megabyte, and its
/// page cache tops out at 2 MB.
const POOL_SIZE: usize = 3;

pub struct BibleDb {
    conns: Box<[Mutex<Connection>]>,
}

impl std::fmt::Debug for BibleDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BibleDb").finish_non_exhaustive()
    }
}

impl BibleDb {
    /// A free connection, or the first one once every connection is busy.
    ///
    /// A panic mid-query leaves the connection usable (rusqlite rolls back an
    /// open transaction on drop), so a poisoned lock is taken anyway.
    pub(crate) fn conn(&self) -> MutexGuard<'_, Connection> {
        for conn in &*self.conns {
            match conn.try_lock() {
                Ok(guard) => return guard,
                Err(TryLockError::Poisoned(p)) => return p.into_inner(),
                Err(TryLockError::WouldBlock) => {}
            }
        }
        self.conns[0].lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Hold every connection, as long queries would. Needs the `testing` feature.
    #[cfg(feature = "testing")]
    pub fn hold_connection(&self) -> impl Sized + '_ {
        self.conns.iter().map(|c| c.lock().unwrap()).collect::<Vec<_>>()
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

        Ok(Self {
            conns: Box::new([Mutex::new(conn)]),
        })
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
            .map(|_| open_attached(bundled, user_path).map(Mutex::new))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            conns: conns.into_boxed_slice(),
        })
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
    Ok(conn)
}
