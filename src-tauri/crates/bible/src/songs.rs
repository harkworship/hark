//! Songs / hymns query layer.
//!
//! Songs come from two databases that this layer presents as one corpus: the
//! bundled, read-only database (`main`) and the attached writable user
//! database (`userdb`). Each holds tables `hymnals`, `songs`, `song_sections`
//! and an FTS5 index `songs_fts`. A song belongs to exactly one hymnal
//! (`hymnal_slug`) and has ordered [`SongSection`]s — each one is a
//! presentable slide.
//!
//! Because `songs.id` is an autoincrement PK *within each database*, ids
//! collide across `main` and `userdb`. Every public query is therefore keyed
//! by hymnal as well as id, and section loads always read from the same
//! database the song row came from.

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::db::{BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;

/// One presentable section of a song (a stanza, refrain, or chorus).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SongSection {
    pub position: i32,
    /// Display label, e.g. "Verse 1", "Refrain".
    pub label: String,
    /// "verse" | "refrain" | "chorus" | "bridge" | "other".
    pub kind: String,
    /// Lyric lines joined by `\n`.
    pub text: String,
}

/// A full song with all of its sections, for presentation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: i64,
    /// Hymnal this song belongs to (`hymnals.slug`).
    pub hymnal_slug: String,
    pub number: Option<i64>,
    pub title: String,
    /// Hymnal display name (resolved from `hymnals.name`, falling back to the
    /// song's stored `collection` column).
    pub collection: String,
    pub sections: Vec<SongSection>,
}

/// One [`BibleDb::first_lines`] result: a song keyed by its full
/// (`hymnal_slug`, `song_id`) pair mapped to its first lyric line. The key is
/// the *pair* — not the bare id — because `songs.id` collides across the
/// bundled and user databases.
pub type FirstLine = ((String, i64), String);

/// A lightweight song row for list/search results (no sections).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSummary {
    pub id: i64,
    /// Hymnal this song belongs to (`hymnals.slug`).
    pub hymnal_slug: String,
    pub number: Option<i64>,
    pub title: String,
    /// Hymnal display name (resolved from `hymnals.name`, falling back to the
    /// song's stored `collection` column).
    pub collection: String,
}

/// Build an FTS5 prefix query from free text: `"amazing gra"` → `amazing* gra*`.
/// Strips characters that are special to the FTS5 query grammar so user input
/// can never produce a malformed match expression.
fn build_song_fts_query(input: &str) -> String {
    input
        .split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '\'')
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .map(|w| format!("{w}*"))
        .collect::<Vec<_>>()
        .join(" ")
}

/// A summary `SELECT` over one database (`main` or `userdb`).
///
/// `collection` is resolved via a same-DB `LEFT JOIN hymnals` so it always
/// reflects the hymnal's current display name (authoritative even after a
/// future rename), falling back to the song's stored `collection`. The five
/// projected columns are: id, `hymnal_slug`, number, title, collection.
fn summary_select(db: &str) -> String {
    format!(
        "SELECT s.id, s.hymnal_slug, s.number, s.title, COALESCE(h.name, s.collection) \
         FROM {db}.songs s LEFT JOIN {db}.hymnals h ON h.slug = s.hymnal_slug"
    )
}

/// CTE naming every *shadow* hymnal: a family member that is not its family's
/// primary. Primary = first by `(builtin DESC, sort_order, name)` — the same
/// ordering `list_hymnals` and `get_family_sibling` use. Shadows hold language
/// versions reachable through the bilingual switcher, so they get no standalone
/// rows in All-mode lists/searches.
///
/// The returned string begins with `WITH` and ends with the `shadows AS (…)`
/// clause so callers can append additional CTEs with a leading comma.
fn shadows_cte() -> String {
    format!(
        "WITH fam AS ( \
             SELECT slug, family, builtin, sort_order, name \
                 FROM main.hymnals WHERE family IS NOT NULL \
             UNION ALL \
             SELECT slug, family, builtin, sort_order, name \
                 FROM {USER_DB_SCHEMA}.hymnals WHERE family IS NOT NULL \
         ), ranked AS ( \
             SELECT slug, ROW_NUMBER() OVER ( \
                 PARTITION BY family ORDER BY builtin DESC, sort_order, name \
             ) AS rn FROM fam \
         ), shadows AS (SELECT slug FROM ranked WHERE rn > 1)"
    )
}

/// Map a row of the [`summary_select`] projection into a [`SongSummary`].
fn map_summary(row: &rusqlite::Row) -> rusqlite::Result<SongSummary> {
    Ok(SongSummary {
        id: row.get(0)?,
        hymnal_slug: row.get(1)?,
        number: row.get(2)?,
        title: row.get(3)?,
        collection: row.get(4)?,
    })
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "limit is a small page-size value that fits in i64"
)]
impl BibleDb {
    /// List songs across both databases.
    ///
    /// With `hymnal = Some(slug)` the result is scoped to that hymnal; with
    /// `hymnal = None` it spans every hymnal, ordered by `hymnal_slug` then
    /// number. `limit` is applied to the final, merged result.
    ///
    /// Hymnal slugs are unique across the bundled and user DBs by construction;
    /// if violated, rows duplicate here (UNION ALL, no deduplication).
    pub fn list_songs(
        &self,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        let main = summary_select("main");
        let user = summary_select(USER_DB_SCHEMA);

        if let Some(slug) = hymnal {
            // Scoped: filter both DBs by slug, merge, order by number.
            let sql = format!(
                "{main} WHERE s.hymnal_slug = ?1 \
                 UNION ALL \
                 {user} WHERE s.hymnal_slug = ?1 \
                 ORDER BY 3 LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(rusqlite::params![slug, limit as i64], map_summary)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        } else {
            // All: merge both DBs, excluding shadow hymnals (language versions
            // within a family — their songs surface through the bilingual
            // switcher, not as duplicate rows in the full listing).
            let cte = shadows_cte();
            let sql = format!(
                "{cte} \
                 {main} WHERE s.hymnal_slug NOT IN (SELECT slug FROM shadows) \
                 UNION ALL \
                 {user} WHERE s.hymnal_slug NOT IN (SELECT slug FROM shadows) \
                 ORDER BY 2, 3 LIMIT ?1"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(rusqlite::params![limit as i64], map_summary)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        }
    }

    /// Fetch one song (by hymnal + id) with all of its sections in order.
    ///
    /// The song row is looked up in `main` first, then `userdb`. Sections are
    /// always loaded from the **same** database the row was found in, since
    /// `songs.id` collides across the two databases.
    ///
    /// Hymnal slugs are unique across the bundled and user DBs by construction;
    /// if violated, main wins here (main is probed first and returned on match).
    pub fn get_song(&self, hymnal: &str, id: i64) -> Result<Option<Song>, BibleError> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;
        // Match on the song's id within the hymnal (ids collide across DBs, so
        // hymnal disambiguates). `s.id` is the column; `id` is the bound value.
        Self::find_song_in_dbs(&conn, "s.id", hymnal, id)
    }

    /// Probe `main` then `userdb` for the single song row matching
    /// `s.hymnal_slug = ?1 AND {match_col} = ?2`, and on the first hit load its
    /// sections **from the same database** (ids collide across DBs, so sections
    /// must come from wherever the row was found). `main` wins if a row exists
    /// in both (it is probed first). Returns `Ok(None)` if no DB matches.
    ///
    /// Shared by [`Self::get_song`] (matching `s.id`) and
    /// [`Self::get_family_sibling`] (matching `s.number`); both lookups are the
    /// same two-parameter shape, so this is the one place the probe + same-DB
    /// section-load + [`Song`] assembly lives.
    fn find_song_in_dbs(
        conn: &rusqlite::Connection,
        match_col: &str,
        hymnal: &str,
        match_value: i64,
    ) -> Result<Option<Song>, BibleError> {
        for db in ["main", USER_DB_SCHEMA] {
            let sql = format!(
                "{} WHERE s.hymnal_slug = ?1 AND {match_col} = ?2",
                summary_select(db)
            );
            let summary = conn
                .query_row(&sql, rusqlite::params![hymnal, match_value], map_summary)
                .optional()?;

            let Some(summary) = summary else {
                continue;
            };

            // Sections load by the matched row's *id* from the SAME db.
            let sections_sql = format!(
                "SELECT position, label, kind, text FROM {db}.song_sections \
                 WHERE song_id = ?1 ORDER BY position"
            );
            let mut stmt = conn.prepare(&sections_sql)?;
            let sections = stmt
                .query_map(rusqlite::params![summary.id], |row| {
                    Ok(SongSection {
                        position: row.get(0)?,
                        label: row.get(1)?,
                        kind: row.get(2)?,
                        text: row.get(3)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            return Ok(Some(Song {
                id: summary.id,
                hymnal_slug: summary.hymnal_slug,
                number: summary.number,
                title: summary.title,
                collection: summary.collection,
                sections,
            }));
        }

        Ok(None)
    }

    /// Find the family sibling of (`hymnal`, `number`): the song with the SAME
    /// hymn number in a DIFFERENT hymnal that shares the same non-null
    /// `family`. This pairs language versions of one hymnal (e.g. the English
    /// SDA hymn 1 ↔ the Twi SDA hymn 1, both `family = 'sda'`).
    ///
    /// Returns `Ok(None)` when the hymnal has no family (or does not exist), or
    /// when no sibling hymnal holds that number.
    ///
    /// **Multiple siblings (3+ language family):** the sibling hymnal is chosen
    /// by the same ordering [`Self::list_hymnals`] uses — `builtin DESC, then
    /// sort_order, then name` — and the FIRST such hymnal that actually contains
    /// the number wins. Hymnals are ordered globally (across main+userdb)
    /// first, then probed in that order for the number, so the winner is the
    /// earliest-ordered sibling hymnal that has the song.
    pub fn get_family_sibling(
        &self,
        hymnal: &str,
        number: i64,
    ) -> Result<Option<Song>, BibleError> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        // 1. Resolve this hymnal's family (probe main then userdb). No family
        //    (NULL) or no such hymnal → no sibling.
        let Some(family) = Self::hymnal_family(&conn, hymnal)? else {
            return Ok(None);
        };

        // 2. Candidate sibling hymnals: same family, different slug, ordered as
        //    list_hymnals orders (builtin DESC, sort_order, name), merged across
        //    both DBs. UNION ALL keeps any colliding-slug duplicates, but the
        //    slug != ?1 filter already excludes the hymnal itself.
        let sibling_sql = format!(
            "SELECT slug FROM ( \
                 SELECT slug, builtin, sort_order, name FROM main.hymnals \
                     WHERE family = ?1 AND slug != ?2 \
                 UNION ALL \
                 SELECT slug, builtin, sort_order, name FROM {USER_DB_SCHEMA}.hymnals \
                     WHERE family = ?1 AND slug != ?2 \
             ) ORDER BY builtin DESC, sort_order, name"
        );
        let mut stmt = conn.prepare(&sibling_sql)?;
        let sibling_slugs = stmt
            .query_map(rusqlite::params![family, hymnal], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);

        // 3. First sibling hymnal (in that order) that actually has the number
        //    wins. Reuse the shared probe so sections load from the right DB.
        for slug in sibling_slugs {
            if let Some(song) = Self::find_song_in_dbs(&conn, "s.number", &slug, number)? {
                return Ok(Some(song));
            }
        }

        Ok(None)
    }

    /// Resolve a hymnal's `family`, probing `main` then `userdb`. Returns the
    /// inner `Option<String>` flattened: `Ok(None)` covers both "hymnal absent"
    /// and "hymnal present but family is NULL" — neither yields a sibling.
    fn hymnal_family(
        conn: &rusqlite::Connection,
        hymnal: &str,
    ) -> Result<Option<String>, BibleError> {
        for db in ["main", USER_DB_SCHEMA] {
            let sql = format!("SELECT family FROM {db}.hymnals WHERE slug = ?1");
            let row: Option<Option<String>> = conn
                .query_row(&sql, rusqlite::params![hymnal], |r| {
                    r.get::<_, Option<String>>(0)
                })
                .optional()?;
            // Found the hymnal in this DB: its family (possibly NULL) is
            // authoritative — don't fall through to the other DB.
            if let Some(family) = row {
                return Ok(family);
            }
        }
        Ok(None)
    }

    /// Search songs by hymn number (when the query is all digits) or by
    /// title/lyrics via FTS5 prefix matching, optionally scoped to one hymnal.
    pub fn search_songs(
        &self,
        query: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(vec![]);
        }
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        if q.chars().all(|c| c.is_ascii_digit()) {
            return Self::search_songs_numeric(&conn, q, hymnal, limit);
        }

        let fts = build_song_fts_query(q);
        if fts.is_empty() {
            return Ok(vec![]);
        }
        Self::search_songs_fts(&conn, &fts, hymnal, limit)
    }

    /// Numeric branch: match by hymn-number prefix (e.g. "7" → 7, 70-79, 700…),
    /// merged across both DBs and ordered by number.
    ///
    /// Unscoped (All mode): shadow hymnals are suppressed via [`shadows_cte`]
    /// for the same reason as [`Self::list_songs`] — their songs are reachable
    /// through the bilingual switcher and must not duplicate primary rows.
    /// Scoped queries are unchanged: the caller already names one hymnal, so
    /// family membership is not relevant.
    fn search_songs_numeric(
        conn: &rusqlite::Connection,
        q: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        let pattern = format!("{q}%");
        let main = summary_select("main");
        let user = summary_select(USER_DB_SCHEMA);

        if let Some(slug) = hymnal {
            // Scoped: ?1 = pattern, ?2 = limit, ?3 = slug.
            let sql = format!(
                "{main} WHERE CAST(s.number AS TEXT) LIKE ?1 AND s.hymnal_slug = ?3 \
                 UNION ALL \
                 {user} WHERE CAST(s.number AS TEXT) LIKE ?1 AND s.hymnal_slug = ?3 \
                 ORDER BY 3 LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params![pattern, limit as i64, slug], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        } else {
            // All: exclude shadow hymnals so numeric search mirrors list_songs.
            let cte = shadows_cte();
            let sql = format!(
                "{cte} \
                 {main} WHERE CAST(s.number AS TEXT) LIKE ?1 \
                     AND s.hymnal_slug NOT IN (SELECT slug FROM shadows) \
                 UNION ALL \
                 {user} WHERE CAST(s.number AS TEXT) LIKE ?1 \
                     AND s.hymnal_slug NOT IN (SELECT slug FROM shadows) \
                 ORDER BY 3 LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params![pattern, limit as i64], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        }
    }

    /// Exact hymn-number lookup within one hymnal.
    ///
    /// Unlike the numeric search path in [`BibleDb::search_songs`] (which uses
    /// `LIKE '<n>%'` for type-ahead prefix matching), this returns only the
    /// song whose `number` column equals `number` exactly. Probes `main` first,
    /// then `userdb`; returns on the first match (same main-wins semantic as
    /// [`BibleDb::get_song`]).
    pub fn get_song_by_number(
        &self,
        hymnal: &str,
        number: i64,
    ) -> Result<Option<SongSummary>, BibleError> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        for db in ["main", USER_DB_SCHEMA] {
            let sql = format!(
                "{} WHERE s.hymnal_slug = ?1 AND s.number = ?2",
                summary_select(db)
            );
            let result = conn
                .query_row(&sql, rusqlite::params![hymnal, number], map_summary)
                .optional()?;
            if result.is_some() {
                return Ok(result);
            }
        }

        Ok(None)
    }

    /// First lyric line for each given (`hymnal_slug`, `song_id`) pair.
    ///
    /// "First lyric line" = the `song_sections` row with the lowest `position`
    /// for that song, with the section `text` truncated at the first `'\n'`.
    /// Songs that have no sections are omitted from the result (they are not
    /// errors). Result order is unspecified.
    ///
    /// Each result is keyed by the **full** (`hymnal_slug`, `song_id`) pair, not
    /// by id alone: `songs.id` collides across `main` and `userdb`, so a bare-id
    /// key would let a caller score one hymnal's song against another's first
    /// line. Callers must look up using the same pair shape.
    ///
    /// Because `songs.id` collides across `main` and `userdb`, we probe each
    /// database separately: we query `main.song_sections` for every (hymnal,
    /// id) pair where the hymnal belongs to `main`, then repeat the query
    /// against `userdb.song_sections` for the remainder. Membership is tested
    /// by attempting to read the summary row — the same two-DB probe used by
    /// [`BibleDb::get_song`] — so no additional schema-awareness is needed.
    ///
    /// The signature `songs: &[(String, i64)]` (`hymnal_slug`, `song_id`) lets the
    /// caller supply a heterogeneous batch — the typical case for the resolver,
    /// which scores ~5 FTS hits that may span hymnals and databases.
    pub fn first_lines(&self, songs: &[(String, i64)]) -> Result<Vec<FirstLine>, BibleError> {
        if songs.is_empty() {
            return Ok(vec![]);
        }

        let conn = self
            .conn
            .lock()
            .map_err(|e| BibleError::Internal(e.to_string()))?;

        let mut results: Vec<FirstLine> = Vec::with_capacity(songs.len());

        // For each (hymnal, id) pair probe main first, then userdb (mirroring
        // get_song). The probe is a single MIN(position) query for one song so
        // the per-song overhead is two round-trips in the worst case (main miss
        // + userdb hit), which is fine for the small batch sizes (~5) the
        // resolver produces.
        for (hymnal_slug, song_id) in songs {
            let mut found = false;
            for db in ["main", USER_DB_SCHEMA] {
                // Verify the song row exists in this db first (hymnal-scoped),
                // then fetch the first section. This reuses the same two-DB
                // ownership rule as get_song: sections come from the same DB as
                // the song row.
                let song_sql = format!(
                    "{} WHERE s.hymnal_slug = ?1 AND s.id = ?2",
                    summary_select(db)
                );
                let exists = conn
                    .query_row(&song_sql, rusqlite::params![hymnal_slug, song_id], |_| Ok(()))
                    .optional()?;
                if exists.is_none() {
                    continue;
                }

                let section_sql = format!(
                    "SELECT text FROM {db}.song_sections \
                     WHERE song_id = ?1 \
                     ORDER BY position ASC LIMIT 1"
                );
                let text: Option<String> = conn
                    .query_row(&section_sql, rusqlite::params![song_id], |row| row.get(0))
                    .optional()?;

                if let Some(full_text) = text {
                    let first_line = full_text
                        .split('\n')
                        .next()
                        .unwrap_or(&full_text)
                        .to_owned();
                    results.push(((hymnal_slug.clone(), *song_id), first_line));
                }
                // Song found in this db (even if it had no sections) — stop
                // probing the other db for this song.
                found = true;
                break;
            }
            let _ = found; // suppress unused-variable lint; the loop already breaks
        }

        Ok(results)
    }

    /// Map of shadow slug → its family primary's slug, across both DBs.
    ///
    /// A hymnal is a shadow if it is not the first in its family when ordered
    /// by `(builtin DESC, sort_order, name)` — the canonical ordering shared by
    /// `list_hymnals` and `get_family_sibling`. The returned map contains only
    /// shadow entries; hymnals with no family and primary hymnals are absent.
    fn shadow_primary_map(
        conn: &rusqlite::Connection,
    ) -> Result<std::collections::HashMap<String, String>, BibleError> {
        let sql = format!(
            "SELECT slug, family FROM ( \
                 SELECT slug, family, builtin, sort_order, name \
                     FROM main.hymnals WHERE family IS NOT NULL \
                 UNION ALL \
                 SELECT slug, family, builtin, sort_order, name \
                     FROM {USER_DB_SCHEMA}.hymnals WHERE family IS NOT NULL \
             ) ORDER BY builtin DESC, sort_order, name"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut primary_of_family = std::collections::HashMap::new();
        let mut map = std::collections::HashMap::new();
        for (slug, family) in rows {
            match primary_of_family.entry(family) {
                std::collections::hash_map::Entry::Vacant(e) => {
                    e.insert(slug); // first in order = primary
                }
                std::collections::hash_map::Entry::Occupied(e) => {
                    map.insert(slug, e.get().clone());
                }
            }
        }
        Ok(map)
    }

    /// Look up the summary of (`hymnal`, `number`), probing `main` then
    /// `userdb`. Returns the first match or `Ok(None)` if neither DB has it.
    fn find_summary_by_number(
        conn: &rusqlite::Connection,
        hymnal: &str,
        number: i64,
    ) -> Result<Option<SongSummary>, BibleError> {
        for db in ["main", USER_DB_SCHEMA] {
            let sql = format!(
                "{} WHERE s.hymnal_slug = ?1 AND s.number = ?2",
                summary_select(db)
            );
            if let Some(s) = conn
                .query_row(&sql, rusqlite::params![hymnal, number], map_summary)
                .optional()?
            {
                return Ok(Some(s));
            }
        }
        Ok(None)
    }

    /// FTS branch: per-DB `songs_fts MATCH`, joined to `songs`, with the FTS
    /// `rank` selected as a column so the merged union can be ordered by it.
    ///
    /// FTS5 MATCH operand syntax (verified empirically across an attached
    /// schema): the whole-table form must name the FTS table by its **real,
    /// unqualified name** (`songs_fts MATCH ?`) even when the table is aliased
    /// in `FROM` and lives in another schema. The bare alias (`f MATCH ?`) is
    /// parsed as a column reference and fails ("no such column: f"), and a
    /// schema-qualified operand (`userdb.songs_fts MATCH ?`) also fails — so we
    /// keep the alias `f` only for `f.rowid` / `f.rank` and match on the table
    /// name. Each UNION branch is its own SELECT, so the unqualified name
    /// resolves to that branch's `{db}.songs_fts`.
    ///
    /// The merged `ORDER BY rank` compares BM25 scores from two independent FTS
    /// indexes with different corpus statistics; this is an accepted
    /// approximation for merged search results. The numeric branch is unaffected
    /// (it orders by hymn number, not rank).
    ///
    /// **Family scope + shadow→primary mapping (scoped path):**
    /// When a slug is given, the query is expanded to cover the entire family
    /// (via the `scope` CTE) so that shadow-language lyrics surface when the
    /// user searches within the primary hymnal. Shadow hits are then folded into
    /// their primary row (same number, primary slug) by post-processing; hits
    /// whose number has no primary counterpart are dropped (unmappable).
    ///
    /// **Over-fetch:** `?2` is bound to `limit * 4` before folding, because
    /// shadow hits collapse into their primary — a factor of 4 covers realistic
    /// family sizes without fetching an unbounded result set.
    fn search_songs_fts(
        conn: &rusqlite::Connection,
        fts: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        // Per-DB SELECT: same five summary columns plus rank, joined FTS→songs
        // and LEFT JOIN hymnals for the display name. `?1` is the MATCH query.
        let fts_branch = |db: &str, slug_filter: &str| -> String {
            format!(
                "SELECT s.id, s.hymnal_slug, s.number, s.title, \
                        COALESCE(h.name, s.collection), f.rank AS r \
                 FROM {db}.songs_fts f \
                 JOIN {db}.songs s ON s.id = f.rowid \
                 LEFT JOIN {db}.hymnals h ON h.slug = s.hymnal_slug \
                 WHERE songs_fts MATCH ?1{slug_filter}"
            )
        };

        // Over-fetch multiplier: shadow hits fold into their primary, so we
        // retrieve more rows than `limit` before collapsing. 4× the requested
        // limit bounds how many raw hits we fold; a pathological query that
        // matches many shadow rows could still push true top-`limit` primaries
        // past the cut — accepted approximation, consistent with the
        // cross-index rank merge above.
        let fetch_limit = (limit * 4) as i64;

        let raw_rows: Vec<SongSummary> = if let Some(slug) = hymnal {
            // Scoped to one hymnal: expand to the full family so shadow-language
            // lyrics are searched, then fold shadow hits back to the primary.
            // The `scope` CTE resolves to just {slug} for family-less hymnals.
            let shadows = shadows_cte();
            let scope_cte = format!(
                ", hyms AS ( \
                     SELECT slug, family FROM main.hymnals \
                     UNION ALL \
                     SELECT slug, family FROM {USER_DB_SCHEMA}.hymnals \
                 ), scope AS ( \
                     SELECT ?3 AS slug \
                     UNION \
                     SELECT h2.slug FROM hyms h1 JOIN hyms h2 \
                         ON h1.slug = ?3 AND h1.family IS NOT NULL \
                         AND h2.family = h1.family \
                 )"
            );
            let slug_filter = " AND s.hymnal_slug IN (SELECT slug FROM scope)";
            let main_b = fts_branch("main", slug_filter);
            let user_b = fts_branch(USER_DB_SCHEMA, slug_filter);
            let sql = format!("{shadows}{scope_cte} {main_b} UNION ALL {user_b} ORDER BY r LIMIT ?2");
            let mut stmt = conn.prepare(&sql)?;
            // Bind to a named variable so the borrow of `stmt` ends before the
            // block closes (the `?` operator creates a temporary that outlives
            // the block in a tail-position expression, triggering E0597).
            let rows = stmt
                .query_map(rusqlite::params![fts, fetch_limit, slug], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        } else {
            // All mode: no per-row slug filter. Shadow→primary folding in the
            // post-processing step below handles deduplication.
            let main_b = fts_branch("main", "");
            let user_b = fts_branch(USER_DB_SCHEMA, "");
            let sql = format!("{main_b} UNION ALL {user_b} ORDER BY r LIMIT ?2");
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params![fts, fetch_limit], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };

        // Post-process in rank order: fold shadow hits to their primary song,
        // drop unmappable shadows (no number, or number absent in primary).
        let map = Self::shadow_primary_map(conn)?;
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for row in raw_rows {
            let mapped = if let Some(primary) = map.get(&row.hymnal_slug) {
                // Shadow hit → fold to the primary song with the same number.
                let Some(number) = row.number else { continue };
                let Some(primary_row) = Self::find_summary_by_number(conn, primary, number)? else {
                    continue; // no counterpart in the primary → drop
                };
                primary_row
            } else {
                row
            };
            if seen.insert((mapped.hymnal_slug.clone(), mapped.id)) {
                out.push(mapped);
            }
            if out.len() == limit {
                break;
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fts_query_adds_prefix_wildcards() {
        assert_eq!(build_song_fts_query("amazing gra"), "amazing* gra*");
    }

    #[test]
    fn fts_query_strips_special_chars() {
        assert_eq!(build_song_fts_query("holy, holy*"), "holy* holy*");
    }

    #[test]
    fn fts_query_empty() {
        assert_eq!(build_song_fts_query("  "), String::new());
    }
}

#[cfg(test)]
mod integration {
    //! End-to-end tests over real temp `SQLite` files: a "bundled" DB plus a
    //! "user" DB whose song ids deliberately collide with bundled ids. These
    //! exercise the ATTACH plumbing, the uniform-query invariant, hymnal-scoped
    //! reads, the cross-DB id-collision handling, and the FTS MATCH syntax.

    use super::*;
    use crate::db::hymnal_schema_ddl;
    use crate::hymnals::HymnalInfo;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Deletes a temp DB file (and its WAL/SHM sidecars) on drop. Best effort:
    /// the `BibleDb` holding the connection must be dropped first.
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

    /// Seed the "bundled" fixture: hymnals `sda` (sort 0) + `popular` (sort 1),
    /// both builtin, with a few songs/sections/FTS rows each. Song ids are
    /// fixed (1,2 = sda; 3 = popular) so the user fixture can collide on 1,2.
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
                (1, "Verse 2", "verse", "Lord God Almighty"),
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

    /// Seed the user fixture into an already-schema'd user DB: hymnal
    /// `user-test`, songs whose ids COLLIDE with bundled ids (1, 2).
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

    /// Build a fully-seeded bundled+user `BibleDb`. Returns the db plus both
    /// temp-file guards (drop the db before the guards).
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
            // Reopen the existing user DB — DDL is IF NOT EXISTS, must not error
            // and must not clobber seeded content.
            let db = BibleDb::open_with_user_db(bundled.path(), user.path()).unwrap();
            (db, bundled, user)
        };
        let songs = db.list_songs(Some("user-test"), 100).unwrap();
        assert_eq!(songs.len(), 2, "reopen kept the seeded user songs");
        drop(db);
        drop(user);
    }

    #[test]
    fn plain_open_has_empty_user_corpus() {
        // The uniform-query invariant: open() attaches an in-memory userdb so
        // every songs/hymnals query works without a real user DB.
        let bundled = TempDb::new("bundled");
        seed_bundled(bundled.path());
        let db = BibleDb::open(bundled.path()).unwrap();

        // Hymnals: only the 2 bundled ones; no user rows.
        let hymnals = db.list_hymnals().unwrap();
        assert_eq!(hymnals.len(), 2);
        assert!(hymnals.iter().all(|h| h.builtin));

        // Songs: scoped to a (nonexistent) user hymnal is empty; All is just
        // the bundled songs.
        assert!(db.list_songs(Some("user-test"), 100).unwrap().is_empty());
        assert_eq!(db.list_songs(None, 100).unwrap().len(), 3);

        // FTS over the empty user corpus still resolves (no "no such table").
        let hits = db.search_songs("amazing", None, 10).unwrap();
        assert_eq!(hits.len(), 1);
        drop(db);
    }

    // ── list_hymnals ────────────────────────────────────────────────

    #[test]
    fn list_hymnals_merges_both_dbs_with_counts() {
        let (db, _b, _u) = fixture();
        let hymnals = db.list_hymnals().unwrap();
        let slugs: Vec<_> = hymnals.iter().map(|h| h.slug.as_str()).collect();
        // Order: builtin DESC then sort_order then name → sda(0), popular(1),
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

    /// Seeds a second DB with the SAME hymnal slug and a song, then attaches
    /// it as the "user" DB. This violates the slug-uniqueness invariant that
    /// holds in production, but pinning the behavior here prevents silent
    /// regressions if the query logic ever changes.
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

        // Build a user DB with the SAME slug 'shared' + same song id=1.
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

        // get_song: main wins (probed first); returns the main-DB row.
        let song = db.get_song("shared", 1).unwrap().unwrap();
        assert_eq!(
            song.sections[0].text, "Main DB song text",
            "get_song must return the main-DB row when slugs collide"
        );

        // list_hymnals: UNION ALL → 2 rows for 'shared' (one per DB).
        let hymnals = db.list_hymnals().unwrap();
        let shared_rows: Vec<_> = hymnals.iter().filter(|h| h.slug == "shared").collect();
        assert_eq!(
            shared_rows.len(),
            2,
            "list_hymnals duplicates colliding slugs (UNION ALL)"
        );

        // list_songs(None): UNION ALL → both songs appear.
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

        // id 1 exists in BOTH databases; the hymnal disambiguates.
        let sda1 = db.get_song("sda", 1).unwrap().unwrap();
        assert_eq!(sda1.hymnal_slug, "sda");
        assert_eq!(sda1.title, "Praise to the Lord");
        assert_eq!(sda1.sections.len(), 1);
        assert_eq!(sda1.sections[0].text, "Praise to the Lord the Almighty");

        let user1 = db.get_song("user-test", 1).unwrap().unwrap();
        assert_eq!(user1.hymnal_slug, "user-test");
        assert_eq!(user1.title, "User Song One distinctiveuserword");
        // Sections must come from the USER db, not bundled.
        assert_eq!(user1.sections.len(), 1);
        assert_eq!(user1.sections[0].text, "User song one\ndistinctiveuserword");

        // id 2 likewise collides: bundled sda #2 has TWO sections, user #2 one.
        let sda2 = db.get_song("sda", 2).unwrap().unwrap();
        assert_eq!(sda2.sections.len(), 2);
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
        // Rename the sda hymnal AFTER songs were seeded (their stored
        // `collection` still says "SDA Hymnal"). The JOIN must win.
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

        // "1" prefix: matches sda#1, popular#1, user#10. Scoped to sda → only 1.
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
    fn search_fts_scoped_and_all_with_user_db_hit() {
        let (db, _b, _u) = fixture();

        // A word unique to the USER db must be findable via FTS (proves the
        // userdb.songs_fts MATCH works through the attached schema).
        let hit = db.search_songs("distinctiveuserword", None, 50).unwrap();
        assert_eq!(hit.len(), 1);
        assert_eq!(hit[0].hymnal_slug, "user-test");

        // "amazing" appears in bundled popular#1 AND user#2 — All mode merges
        // both, ranked.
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

    /// Seed a "bundled" fixture for family-sibling tests: two `family = 'sda'`
    /// hymnals (`sda` English, `sda-twi` Twi) sharing hymn numbers 1 & 2, plus
    /// `popular` (family NULL). All three live in the one bundled DB, so their
    /// `songs.id`s must be distinct (id is a PK there) — sda 1,2; sda-twi 3,4;
    /// popular 5.
    ///
    /// The id-collision TRAP here is *number vs id*: sda#1 has id 1 while its
    /// Twi sibling sda-twi#1 has id 3, and sda#2 has id 2. So a naive section
    /// load keyed by the queried number (1) instead of the matched row's id (3)
    /// would wrongly return sda#1's sections — which the assertions on the Twi
    /// text catch. The cross-*database* id collision (two rows sharing id 1 in
    /// different DBs) is exercised by `sibling_found_across_databases`.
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

        // Twi sda-twi: SAME numbers 1,2 but ids 3,4 — note sda#1.id (1) differs
        // from sda-twi#1.id (3), and a distinct one-section Twi shape so any
        // number/id section mix-up is caught.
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

        // popular: family NULL, also has a hymn #1 (must never be a sibling).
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

    /// Bundled-only family fixture (no user content): an in-memory userdb is
    /// attached by `open`, so cross-DB queries still resolve.
    fn family_fixture() -> (BibleDb, TempDb) {
        let bundled = TempDb::new("family");
        seed_family_bundled(bundled.path());
        let db = BibleDb::open(bundled.path()).unwrap();
        (db, bundled)
    }

    #[test]
    fn sibling_pairs_sda_to_twi_with_its_own_sections() {
        let (db, _b) = family_fixture();

        // sda #1 → the Twi song #1. Critically its sections must be the TWI
        // ones, NOT sda#1's — both rows share songs.id = 1 (collision trap).
        let twi = db.get_family_sibling("sda", 1).unwrap().unwrap();
        assert_eq!(twi.hymnal_slug, "sda-twi");
        assert_eq!(twi.number, Some(1));
        assert_eq!(twi.id, 3, "sda-twi#1 has id 3 (≠ sda#1's id 1)");
        assert_eq!(twi.collection, "SDA Hymnal (Twi)");
        assert_eq!(twi.title, "Ayeyi nka Nyame Tumfo");
        assert_eq!(twi.sections.len(), 1, "Twi sections, not sda#1's two");
        assert_eq!(twi.sections[0].text, "Ayeyi nka Nyame Tumfo");

        // sda #2 → Twi #2 (sda#2 has TWO sections; the Twi sibling has ONE).
        let twi2 = db.get_family_sibling("sda", 2).unwrap().unwrap();
        assert_eq!(twi2.hymnal_slug, "sda-twi");
        assert_eq!(twi2.sections.len(), 1);
        assert_eq!(twi2.sections[0].text, "Kronkron, Kronkron, Kronkron");
        drop(db);
    }

    #[test]
    fn sibling_pairs_twi_to_sda_other_direction() {
        let (db, _b) = family_fixture();

        // sda-twi #1 → the English sda song #1, with sda's own (English)
        // sections — again guarding the id=1 collision.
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
        // popular has family NULL → never has a sibling, even though sda/sda-twi
        // also have a #1.
        assert!(db.get_family_sibling("popular", 1).unwrap().is_none());
        drop(db);
    }

    #[test]
    fn sibling_none_for_nonexistent_number() {
        let (db, _b) = family_fixture();
        // sda has a family, but no sibling holds #999.
        assert!(db.get_family_sibling("sda", 999).unwrap().is_none());
        // And an unknown hymnal slug → None (no family resolved).
        assert!(db.get_family_sibling("does-not-exist", 1).unwrap().is_none());
        drop(db);
    }

    #[test]
    fn sibling_found_across_databases() {
        // A USER-DB hymnal sharing family 'sda' must be discoverable as the
        // sibling of a BUNDLED hymnal (proves the candidate query spans both
        // DBs and the section load follows into userdb).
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
        // User hymn #3 — a number the bundled hymnals do NOT have, so only this
        // user hymnal can satisfy a sibling lookup for #3.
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

        // And the reverse: from the user French hymnal, #1 finds a bundled
        // sibling — the first in (builtin DESC, sort_order, name) order, i.e.
        // sda (sort 0) over sda-twi (sort 2).
        let back = db.get_family_sibling("sda-fr", 1).unwrap().unwrap();
        assert_eq!(back.hymnal_slug, "sda");
        drop(db);
        drop(bundled);
        drop(user);
    }

    #[test]
    fn sibling_determinism_with_three_language_family() {
        // Three bundled hymnals in one family share hymn #1; the sibling of the
        // first must be the EARLIEST of the remaining two by the documented
        // ordering (builtin DESC, sort_order, name). sort_order picks the winner
        // here: 'sda'(0) → sibling is 'sda-twi'(2), not 'sda-de'(5).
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
        seed_song(&conn, 1, "sda", 1, "SDA Hymnal", "English one", &[(0, "V1", "verse", "English one")]);
        seed_song(&conn, 2, "sda-twi", 1, "SDA Hymnal (Twi)", "Twi one", &[(0, "V1", "verse", "Twi one")]);
        seed_song(&conn, 3, "sda-de", 1, "SDA Hymnal (German)", "German one", &[(0, "V1", "verse", "German one")]);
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

    /// Extend an already-seeded bundled DB with the Twi shadow hymnal:
    /// `sda-twi` (family 'sda', sort 2) holding the same numbers as `sda`
    /// plus one number (3) the primary does NOT have, and one number-less
    /// song. Song ids continue from the bundled fixture (4, 5, 6, 7).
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
        // Number 3 exists ONLY in the shadow → unmappable, must be dropped.
        seed_song(
            &conn,
            6,
            "sda-twi",
            3,
            "SDA Hymnal (Twi)",
            "Orphanstanza Twi Only",
            &[(0, "Verse 1", "verse", "Orphanstanza twi only")],
        );
        // Number-less shadow song → unmappable, must be dropped.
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

    /// Bundled + user + Twi shadow.
    ///
    /// Returns a 3-tuple so callers can hold all temp-file guards alive for
    /// the duration of the test. The existing `family_fixture` (for
    /// `get_family_sibling` tests) is a distinct fixture that uses
    /// `seed_family_bundled`; this one is for shadow-folding tests and uses
    /// the standard `seed_bundled` + `seed_twi` + `seed_user`.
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
        // sda(2) + popular(1) + user-test(2) — same as without the shadow.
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
        // "Ayeyi" only exists in the Twi shadow; scoped to the PRIMARY it must
        // surface the primary's entry for the same number.
        // seed_song derives title from the first 4 words of the body param:
        // "Praise to the Lord the Almighty" → "Praise to the Lord"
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
        // The family scope includes the shadow corpus; a primary-only token must
        // still return exactly one row (no duplicate / no shadow row).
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
        assert!(obj.contains_key("hymnalSlug"), "expected camelCase hymnalSlug");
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
        // Seed a fresh fixture with songs #1 and #10 in the same hymnal so we
        // can confirm that asking for number 1 does NOT return #10.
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
        // user-test hymnal has songs #10 and #20 — both live in the user DB.
        let (db, _b, _u) = fixture();
        let song = db.get_song_by_number("user-test", 10).unwrap().unwrap();
        assert_eq!(song.hymnal_slug, "user-test");
        assert_eq!(song.number, Some(10));
        drop(db);
    }

    // ── first_lines ─────────────────────────────────────────────────

    #[test]
    fn first_line_returns_text_up_to_newline() {
        // sda song id=1 has section text "Praise to the Lord the Almighty" (no
        // newline) → the whole text is the first line.
        // user-test song id=1 has section text "User song one\ndistinctiveuserword"
        // → first line is "User song one".
        let (db, _b, _u) = fixture();
        let pairs = vec![("user-test".to_string(), 1i64)];
        let lines = db.first_lines(&pairs).unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].0, ("user-test".to_string(), 1));
        assert_eq!(lines[0].1, "User song one");
        drop(db);
    }

    #[test]
    fn first_line_uses_lowest_position() {
        // sda song id=2 has two sections:
        //   position 0: "Holy holy holy"
        //   position 1: "Lord God Almighty"
        // lowest-position section is 0 → first line is "Holy holy holy".
        let (db, _b, _u) = fixture();
        let pairs = vec![("sda".to_string(), 2i64)];
        let lines = db.first_lines(&pairs).unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].0, ("sda".to_string(), 2));
        assert_eq!(lines[0].1, "Holy holy holy");
        drop(db);
    }

    #[test]
    fn first_line_absent_song_omitted() {
        // song id=9999 does not exist → it is omitted from results (not an
        // error, not a None entry).
        let (db, _b, _u) = fixture();
        let pairs = vec![("sda".to_string(), 9999i64)];
        let lines = db.first_lines(&pairs).unwrap();
        assert!(lines.is_empty(), "absent song must be omitted");
        drop(db);
    }

    #[test]
    fn first_lines_batches_across_both_dbs() {
        // Mix of bundled (sda id=1) and user-db (user-test id=1) songs — both
        // resolved in a single call. id=1 collides across the two DBs, so the
        // result MUST key each entry by its full (hymnal_slug, id) pair, not by
        // id alone, and carry the first line from the correct database.
        let (db, _b, _u) = fixture();
        let pairs = vec![
            ("sda".to_string(), 1i64),
            ("user-test".to_string(), 1i64),
        ];
        let lines = db.first_lines(&pairs).unwrap();
        assert_eq!(lines.len(), 2);
        // Both id=1, distinguished only by slug — each keyed distinctly and
        // resolved against ITS OWN section text.
        let sda = lines
            .iter()
            .find(|(key, _)| key == &("sda".to_string(), 1))
            .expect("sda id=1 entry");
        assert_eq!(sda.1, "Praise to the Lord the Almighty");
        let user = lines
            .iter()
            .find(|(key, _)| key == &("user-test".to_string(), 1))
            .expect("user-test id=1 entry");
        assert_eq!(user.1, "User song one");
        drop(db);
    }
}
