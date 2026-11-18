use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::error::BibleError;

/// Schema name under which the writable user hymnal database is attached to
/// the main (bundled) connection. Every song/hymnal query can reference
/// `userdb.*` unconditionally because [`BibleDb::open`] attaches an in-memory
/// database under this name when no on-disk user DB is supplied.
pub(crate) const USER_DB_SCHEMA: &str = "userdb";

/// Hymnal-side DDL for the writable **user** database.
///
/// This MUST stay in sync with the hymnal portion of `data/schema.sql`
/// (tables `hymnals`, `songs`, `song_sections`, their indexes) plus the
/// `songs_fts` FTS5 virtual table that `data/build-bible-db.ts` creates for
/// the bundled DB. The bundled DB is built by that script; this constant is
/// what guarantees an *empty* user DB exposes the identical shape so the read
/// layer can `UNION ALL` the two corpora.
///
/// `{prefix}` is substituted with either an empty string (when run against a
/// dedicated connection, e.g. a freshly created on-disk user DB) or
/// `"userdb."` (when run against the attached in-memory database on the main
/// connection). Schema-qualifying the DDL — including the FTS5 virtual table
/// (`CREATE VIRTUAL TABLE IF NOT EXISTS userdb.songs_fts …` is accepted) — lets
/// `open()` build the user schema inside the attached `:memory:` handle without
/// a second connection.
///
/// Note the `CREATE INDEX` lines schema-qualify only the **index name**, not
/// the table in the `ON` clause: `SQLite` rejects `ON userdb.songs` ("near '.'")
/// and instead resolves the unqualified table within the index's own schema.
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

/// The unprefixed hymnal DDL (tables + indexes + `songs_fts`), exposed so the
/// crate's tests can seed a "bundled" fixture DB from the exact same source of
/// truth the user DB is built from (no schema drift between fixtures and prod).
#[cfg(test)]
pub(crate) fn hymnal_schema_ddl() -> String {
    user_db_ddl("")
}

/// Unprefixed hymnal DDL exposed for cross-crate test fixtures (feature `testing`).
#[cfg(feature = "testing")]
pub fn hymnal_schema_ddl_pub() -> String {
    user_db_ddl("")
}

pub struct BibleDb {
    pub(crate) conn: Mutex<Connection>,
}

impl std::fmt::Debug for BibleDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BibleDb").finish_non_exhaustive()
    }
}

impl BibleDb {
    /// Open the bundled, read-only database.
    ///
    /// To keep every song/hymnal query uniform (they all reference
    /// `userdb.*`), an empty in-memory user database is attached under the
    /// [`USER_DB_SCHEMA`] name and seeded with the hymnal schema. Callers that
    /// only touch Bible tables (verses, books, …) are unaffected — those
    /// queries resolve against `main.*` implicitly.
    pub fn open(path: &Path) -> Result<Self, BibleError> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;

        // Attach an in-memory database and build the hymnal schema inside it,
        // so an `open()`-ed DB exposes an empty `userdb` corpus.
        conn.execute_batch(&format!("ATTACH DATABASE ':memory:' AS {USER_DB_SCHEMA};"))?;
        conn.execute_batch(&user_db_ddl(&format!("{USER_DB_SCHEMA}.")))?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Open the bundled database with a persistent, writable user database
    /// attached as [`USER_DB_SCHEMA`].
    ///
    /// The user DB is created (with the hymnal schema and WAL mode) if it does
    /// not yet exist, via a short-lived dedicated connection; the DDL is
    /// idempotent (`CREATE … IF NOT EXISTS`) so reopening an existing user DB
    /// is a no-op. The bundled DB is then opened and the user DB is `ATTACH`ed
    /// by path.
    pub fn open_with_user_db(bundled: &Path, user: &Path) -> Result<Self, BibleError> {
        // 1. Ensure the user DB file exists with the hymnal schema, on its own
        //    short-lived connection. WAL is a per-database setting, so applying
        //    it here (before the file is attached) gives the user DB its own WAL
        //    journal; the connection is dropped before we ATTACH by path.
        {
            let user_conn = Connection::open(user)?;
            user_conn.execute_batch("PRAGMA journal_mode=WAL;")?;
            user_conn.execute_batch(&user_db_ddl(""))?;
        }

        // 2. Open the bundled DB and attach the (now-existing) user DB.
        let conn = Connection::open(bundled)?;
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;

        let user_path = user.to_str().ok_or_else(|| {
            BibleError::Internal(format!("user db path is not valid UTF-8: {}", user.display()))
        })?;
        // Bind the path as a parameter so quotes/backslashes in the path are
        // handled correctly (Windows paths contain backslashes).
        conn.execute(
            &format!("ATTACH DATABASE ?1 AS {USER_DB_SCHEMA}"),
            rusqlite::params![user_path],
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}
