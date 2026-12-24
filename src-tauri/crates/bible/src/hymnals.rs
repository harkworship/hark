//! Hymnal collection metadata.
//!
//! A hymnal is a named collection of [`crate::Song`]s, such as the SDA Hymnal
//! or a user-imported set. Hymnals live in the `hymnals` table of both the
//! read-only bundled database and the attached writable user database. This
//! layer merges the two.

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::db::{BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;

mod replace;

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
    /// Ascending display order. Bundled collections sort first.
    pub sort_order: i64,
    /// Number of songs currently in this hymnal.
    pub song_count: i64,
}

/// The hymnals turned off, as a set for lookups and as a JSON array that song
/// queries bind and read with `json_each`.
#[derive(Debug)]
pub(crate) struct OffHymnals {
    pub(crate) slugs: std::collections::HashSet<String>,
    pub(crate) json: String,
}

impl OffHymnals {
    fn new(slugs: &[String]) -> Self {
        let slugs: std::collections::HashSet<String> = slugs.iter().cloned().collect();
        let json = serde_json::to_string(&slugs).unwrap_or_else(|_| "[]".to_owned());
        Self { slugs, json }
    }
}

impl Default for OffHymnals {
    fn default() -> Self {
        Self::new(&[])
    }
}

/// New-hymnal metadata for [`BibleDb::create_user_hymnal`].
///
/// It has no identity or ordering fields. The caller passes `slug` separately,
/// and the write layer sets `builtin = 0` and `sort_order`.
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
    /// Optional hymn number. Numbers can be sparse or missing.
    pub number: Option<i64>,
    pub title: String,
    /// Ordered sections; their index becomes `song_sections.position`.
    pub sections: Vec<NewSongSection>,
}

/// One section of a [`NewSong`].
///
/// `text` holds the section's lyric lines joined by `\n`, the same format the
/// bundled-DB build pipeline stores in `song_sections.text`.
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
/// The pipeline computes `hymn.sections.flatMap(s => s.lines).join("\n")`,
/// which is every lyric line of every section joined by one newline. Each
/// stored section `text` is already `lines.join("\n")`, so joining the section
/// texts with `\n` gives the same string for non-empty sections. The import
/// paths drop empty sections, because an empty `text` would add a blank line
/// the TS pipeline never produces. That keeps user-hymnal FTS bodies identical
/// to the bundled ones.
fn fts_body(sections: &[NewSongSection]) -> String {
    sections
        .iter()
        .map(|s| s.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

impl BibleDb {
    /// Turn these hymnals off and every other one on. An off hymnal stays in
    /// [`Self::list_hymnals`] and its songs still open by id, so what was already chosen
    /// keeps working, but lists, searches, numbers, codes and titles leave it out.
    /// A slug that isn't installed is harmless.
    pub fn set_hymnals_off(&self, slugs: &[String]) {
        let off = OffHymnals::new(slugs);
        *self.off.write().unwrap_or_else(std::sync::PoisonError::into_inner) = std::sync::Arc::new(off);
    }

    /// Whether the operator turned this hymnal off.
    pub fn hymnal_is_off(&self, slug: &str) -> bool {
        self.hymnals_off().slugs.contains(slug)
    }

    pub(crate) fn hymnals_off(&self) -> std::sync::Arc<OffHymnals> {
        self.off.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// List every hymnal from both the bundled and user databases.
    ///
    /// Each row has a live song count from its own database. Builtins come first,
    /// then rows sort by `sort_order` and name.
    ///
    /// Slugs are unique across both databases. If that ever breaks, this returns
    /// duplicate rows because the query uses UNION ALL.
    pub fn list_hymnals(&self) -> Result<Vec<HymnalInfo>, BibleError> {
        let conn = self.point_conn();

        // Count songs from the same database as the hymnal, so user songs only count
        // toward user hymnals.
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

    /// Create a user-imported hymnal and all its songs in the writable user
    /// database, in one transaction.
    ///
    /// The caller generates `slug`. User hymnals use `user-<uuid>` and builtins
    /// such as `sda` and `popular` live only in `main`. A slug already present in
    /// either database is rejected and nothing is written.
    ///
    /// Everything goes to `userdb`:
    /// - a `hymnals` row with `builtin = 0` and `sort_order` one past the current
    ///   user-hymnal max. Bundled rows use 0 and 1 in `main`, so the first user
    ///   hymnal gets 2.
    /// - per song, a `songs` row with `collection` set to `meta.name`, its
    ///   `song_sections` with `position` set to the index, and a `songs_fts` row
    ///   whose `rowid` is the new `songs.id` and whose `body` comes from
    ///   [`fts_body`].
    ///
    /// An empty `songs` slice is allowed and creates a hymnal with count 0. Any
    /// failure rolls back the whole transaction, so no partial hymnal is left.
    ///
    /// Returns the new hymnal as [`Self::list_hymnals`] would report it.
    pub fn create_user_hymnal(
        &self,
        slug: &str,
        meta: &NewHymnal,
        songs: &[NewSong],
    ) -> Result<HymnalInfo, BibleError> {
        let mut added = self.create_user_hymnals(&[(slug, meta, songs)])?;
        added
            .pop()
            .ok_or_else(|| BibleError::Internal("no hymnal written".to_string()))
    }

    /// Create several user hymnals in one transaction, so either all of them
    /// are added or none are. A downloaded pack uses this for a book that comes
    /// in more than one language. Each slug follows [`Self::create_user_hymnal`]'s
    /// rules, and the hymnals take sort orders in the order given.
    pub fn create_user_hymnals(
        &self,
        hymnals: &[(&str, &NewHymnal, &[NewSong])],
    ) -> Result<Vec<HymnalInfo>, BibleError> {
        if hymnals.iter().any(|(slug, _, _)| slug.is_empty()) {
            return Err(BibleError::InvalidReference(
                "hymnal slug must not be empty".to_string(),
            ));
        }
        // Writers queue on this lock, not on SQLite's 5 s busy wait.
        let _write = self.write_lock();
        let mut conn = self.long_conn();
        let tx = begin_user_write(&mut conn)?;
        let mut added = Vec::with_capacity(hymnals.len());
        for &(slug, meta, songs) in hymnals {
            added.push(insert_user_hymnal(&tx, slug, meta, songs)?);
        }
        tx.commit()?;
        Ok(added)
    }

    /// Give the user hymnals in `slugs` their sort orders again, in the order
    /// given, using the sort orders they already hold. A pack added again puts
    /// back a language deleted from it after the ones still here, so this puts
    /// the pack's first language first again, and with it the family primary.
    /// Slugs that aren't user hymnals are left out.
    pub fn order_user_hymnals(&self, slugs: &[&str]) -> Result<(), BibleError> {
        let _write = self.write_lock();
        let mut conn = self.long_conn();
        let tx = begin_user_write(&mut conn)?;
        let mut found: Vec<(&str, i64)> = Vec::with_capacity(slugs.len());
        for &slug in slugs {
            let order: Option<i64> = tx
                .query_row(
                    &format!("SELECT sort_order FROM {USER_DB_SCHEMA}.hymnals WHERE slug = ?1"),
                    [slug],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(order) = order {
                found.push((slug, order));
            }
        }
        let mut orders: Vec<i64> = found.iter().map(|&(_, order)| order).collect();
        orders.sort_unstable();
        for (&(slug, _), order) in found.iter().zip(orders) {
            tx.execute(
                &format!("UPDATE {USER_DB_SCHEMA}.hymnals SET sort_order = ?1 WHERE slug = ?2"),
                rusqlite::params![order, slug],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Delete a user-imported hymnal and all its songs in one transaction.
    ///
    /// A slug found in `main.hymnals` is a builtin and is rejected. A slug missing
    /// from `userdb.hymnals` returns a not-found error. On success the hymnal's
    /// `songs_fts`, `song_sections`, `songs` and `hymnals` rows are all removed.
    pub fn delete_user_hymnal(&self, slug: &str) -> Result<(), BibleError> {
        // Writers queue on this lock, not on SQLite's 5 s busy wait.
        let _write = self.write_lock();
        let mut conn = self.long_conn();
        // Check inside the write lock. Checked before it, a delete racing this
        // call could remove the hymnal and leave an Ok that changed nothing.
        let tx = begin_user_write(&mut conn)?;
        guard_user_hymnal(&tx, slug)?;

        delete_songs(&tx, slug)?;
        tx.execute(
            &format!("DELETE FROM {USER_DB_SCHEMA}.hymnals WHERE slug = ?1"),
            rusqlite::params![slug],
        )?;

        tx.commit()?;
        Ok(())
    }

    /// Rename a user-imported hymnal.
    ///
    /// Uses the same guards as [`Self::delete_user_hymnal`]. Builtins in `main` are
    /// rejected and an unknown user slug is a not-found error. The new `name` must
    /// be non-empty.
    ///
    /// The read layer takes a song's display `collection` from the joined hymnal
    /// name, so a stale `songs.collection` would never show. This still updates it
    /// in the same transaction for any code that reads `songs.collection` directly.
    pub fn rename_user_hymnal(&self, slug: &str, name: &str) -> Result<(), BibleError> {
        if name.is_empty() {
            return Err(BibleError::InvalidReference(
                "hymnal name must not be empty".to_string(),
            ));
        }

        // Writers queue on this lock, not on SQLite's 5 s busy wait.
        let _write = self.write_lock();
        let mut conn = self.long_conn();
        // Check inside the write lock. Checked before it, a delete racing this
        // call could remove the hymnal and leave an Ok that changed nothing.
        let tx = begin_user_write(&mut conn)?;
        guard_user_hymnal(&tx, slug)?;
        tx.execute(
            &format!("UPDATE {USER_DB_SCHEMA}.hymnals SET name = ?2 WHERE slug = ?1"),
            rusqlite::params![slug, name],
        )?;
        // Keep the denormalized songs.collection in sync. The read layer uses the
        // joined hymnal name, so this is cosmetic.
        tx.execute(
            &format!("UPDATE {USER_DB_SCHEMA}.songs SET collection = ?2 WHERE hymnal_slug = ?1"),
            rusqlite::params![slug, name],
        )?;
        tx.commit()?;
        Ok(())
    }
}

/// Whether a hymnal with `slug` exists in schema `db`, either `main` or `userdb`.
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

/// A transaction that holds the user db's write lock before it reads anything.
/// BEGIN IMMEDIATE would also lock the attached Bible file and fail when its
/// folder is read-only, so a no-op write takes the user db's lock alone. Taken
/// first, it waits on the busy timeout while another process writes; after a
/// read it would fail at once instead. `write_lock` orders writers in this one.
fn begin_user_write(
    conn: &mut rusqlite::Connection,
) -> Result<rusqlite::Transaction<'_>, BibleError> {
    let tx = conn.transaction()?;
    tx.execute(&format!("UPDATE {USER_DB_SCHEMA}.hymnals SET name = name WHERE 0"), [])?;
    Ok(tx)
}

/// Guard for changing an existing user hymnal. Rejects builtins, which live in
/// `main`, and slugs missing from `userdb`.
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

/// Write one user hymnal and its songs inside the caller's transaction.
fn insert_user_hymnal(
    tx: &rusqlite::Transaction<'_>,
    slug: &str,
    meta: &NewHymnal,
    songs: &[NewSong],
) -> Result<HymnalInfo, BibleError> {
    // A slug in either database fails the call, and the caller's transaction
    // takes back anything already written.
    if hymnal_exists(tx, "main", slug)? || hymnal_exists(tx, USER_DB_SCHEMA, slug)? {
        return Err(BibleError::InvalidReference(format!(
            "hymnal slug already exists: {slug}"
        )));
    }

    // One past the highest user-hymnal sort_order, starting at 2. Builtins use 0
    // and 1 in main and don't share this counter.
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
        insert_song(tx, slug, &meta.name, None, song)?;
    }

    Ok(HymnalInfo {
        slug: slug.to_string(),
        name: meta.name.clone(),
        language: meta.language.clone(),
        family: meta.family.clone(),
        builtin: false,
        sort_order,
        song_count: i64::try_from(songs.len())
            .map_err(|e| BibleError::Internal(e.to_string()))?,
    })
}

/// Remove a user hymnal's songs, with their sections and search rows, inside the
/// caller's transaction.
///
/// FTS rows go first by song id, then children, then parents. No foreign keys
/// enforce this order. `songs_fts` is a standalone FTS5 table that owns its
/// content, so a plain `DELETE ... WHERE rowid IN (...)` removes its rows. The
/// `INSERT ... VALUES('delete', ...)` command is only for external-content or
/// contentless tables.
fn delete_songs(tx: &rusqlite::Transaction<'_>, slug: &str) -> Result<(), BibleError> {
    for (table, id) in [("songs_fts", "rowid"), ("song_sections", "song_id")] {
        tx.execute(
            &format!(
                "DELETE FROM {USER_DB_SCHEMA}.{table} \
                 WHERE {id} IN (SELECT id FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1)"
            ),
            rusqlite::params![slug],
        )?;
    }
    tx.execute(
        &format!("DELETE FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1"),
        rusqlite::params![slug],
    )?;
    Ok(())
}

/// Write one song of a user hymnal inside the caller's transaction, under `id`,
/// or a new one when that is `None`.
fn insert_song(
    tx: &rusqlite::Transaction<'_>,
    slug: &str,
    collection: &str,
    id: Option<i64>,
    song: &NewSong,
) -> Result<(), BibleError> {
    tx.execute(
        &format!(
            "INSERT INTO {USER_DB_SCHEMA}.songs (id, hymnal_slug, number, title, collection) \
             VALUES (?1, ?2, ?3, ?4, ?5)"
        ),
        rusqlite::params![id, slug, song.number, song.title, collection],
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

    // The FTS rowid must equal songs.id. See `fts_body` for the body format.
    tx.execute(
        &format!(
            "INSERT INTO {USER_DB_SCHEMA}.songs_fts (rowid, title, body) \
             VALUES (?1, ?2, ?3)"
        ),
        rusqlite::params![song_id, song.title, fts_body(&song.sections)],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
