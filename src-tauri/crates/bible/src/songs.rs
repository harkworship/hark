//! Songs and hymns query layer.
//!
//! Songs come from two databases that this layer merges. `main` is the
//! read-only bundled database and `userdb` is the attached writable user
//! database. Each has the tables `hymnals`, `songs` and `song_sections` plus an
//! FTS5 index `songs_fts`. A song belongs to one hymnal (`hymnal_slug`) and has
//! ordered [`SongSection`]s, one per slide.
//!
//! `songs.id` is an autoincrement key within each database, so ids collide
//! across `main` and `userdb`. Every public query takes the hymnal as well as
//! the id, and sections always load from the database the song row came from.

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::db::{BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;
use crate::hymnals::OffHymnals;

/// One section of a song, such as a stanza or refrain. Each section is one slide.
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
    /// Hymnal display name. Comes from `hymnals.name`, or from the song's stored
    /// `collection` column if the hymnal row is missing.
    pub collection: String,
    pub sections: Vec<SongSection>,
}

/// The hits of [`BibleDb::search_songs_with_previews`] and their previews. The
/// previews have their own `Result`, so a caller can keep the hits without them.
pub type SongsWithPreviews = (Vec<SongSummary>, Result<Vec<SongPreview>, BibleError>);

/// One hit's preview, from [`BibleDb::search_songs_with_previews`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongPreview {
    /// The song's (`hymnal_slug`, `song_id`) pair.
    pub key: (String, i64),
    /// The first line of its first section.
    pub first_line: String,
    /// How many verses it has. A chorus isn't one.
    pub verses: i64,
}

/// A song row without sections, for list and search results.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSummary {
    pub id: i64,
    /// Hymnal this song belongs to (`hymnals.slug`).
    pub hymnal_slug: String,
    pub number: Option<i64>,
    pub title: String,
    /// Hymnal display name. Comes from `hymnals.name`, or from the song's stored
    /// `collection` column if the hymnal row is missing.
    pub collection: String,
}

/// Build an FTS5 prefix query from free text, so `"amazing gra"` becomes
/// `"amazing"* "gra"*`. Strips FTS5 syntax characters so user input can't produce a
/// malformed match expression. "Oh come" finds "O Come" too: hymnals write "O".
fn build_song_fts_query(input: &str) -> String {
    let words: Vec<String> = input
        .split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '\'')
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        // Quoted, since FTS5 reads a bare AND, OR, NOT or NEAR as an instruction and
        // takes an apostrophe only inside quotes: "jesus'"* matches "Jesus'".
        .map(|w| {
            let word = format!("\"{w}\"*");
            if w.eq_ignore_ascii_case("oh") { format!("({word} OR \"o\")") } else { word }
        })
        .collect();
    // A bracketed group needs its AND written out.
    words.join(if words.iter().any(|w| w.starts_with('(')) { " AND " } else { " " })
}

/// A song code typed as "N31", "n 31" or "NG3", as the one word a title holds it as.
/// Supplements like the Twi SDA Nkekaho are known by these codes, not by numbers.
fn song_code(input: &str) -> Option<String> {
    let lower = input.to_lowercase();
    let (letters, digits) = lower.split_at(lower.find(|c: char| c.is_ascii_digit())?);
    let letters = letters.trim_end();
    (matches!(letters, "n" | "ng") && digits.chars().all(|c| c.is_ascii_digit()))
        .then(|| format!("{letters}{digits}"))
}

/// The number in "hymn 108", "no. 86" or "SDAH 86", typed the way it is said.
fn said_number(input: &str) -> Option<&str> {
    const SAID: &[&str] = &["hymn", "hymnal", "song", "no", "number", "sda", "sdah"];
    let (said, number) = input.split_at(input.find(|c: char| c.is_ascii_digit())?);
    let mut words = said.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty());
    let plain = words.all(|word| SAID.iter().any(|known| word.eq_ignore_ascii_case(known)));
    (plain && number.chars().all(|c| c.is_ascii_digit())).then_some(number)
}

/// An FTS5 query for titles that hold `input` as a phrase, as in
/// `title : "to god be the glory"`. Empty when `input` has no words.
fn build_title_phrase_query(input: &str) -> String {
    build_phrase_query("title", input)
}

/// An FTS5 query for `column` holding `input` as a phrase. Empty when `input` has no words.
/// "Oh come" and "O come" are the same phrase, so words with either look for both.
fn build_phrase_query(column: &str, input: &str) -> String {
    let words: Vec<String> = input
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    if words.is_empty() {
        return String::new();
    }
    let phrase = words.join(" ");
    if !words.iter().any(|w| w == "o" || w == "oh") {
        return format!("{column} : \"{phrase}\"");
    }
    let written = |from: &str, to: &str| {
        words.iter().map(|w| if w == from { to } else { w }).collect::<Vec<_>>().join(" ")
    };
    format!("{column} : (\"{}\" OR \"{}\")", written("oh", "o"), written("o", "oh"))
}

/// `found`, then what `more` adds to it, `limit` in all.
fn with_more(
    mut found: Vec<SongSummary>,
    more: Vec<SongSummary>,
    limit: usize,
) -> Vec<SongSummary> {
    for song in more {
        let key = (&song.hymnal_slug, song.id);
        if !found.iter().any(|f| (&f.hymnal_slug, f.id) == key) {
            found.push(song);
        }
    }
    found.truncate(limit);
    found
}

/// A summary `SELECT` over one database, `main` or `userdb`.
///
/// `collection` comes from a same-DB `LEFT JOIN hymnals`, so it shows the
/// hymnal's current name even after a rename. It falls back to the song's
/// stored `collection`. The five columns are id, `hymnal_slug`, number, title
/// and collection.
fn summary_select(db: &str) -> String {
    format!(
        "SELECT s.id, s.hymnal_slug, s.number, s.title, COALESCE(h.name, s.collection) \
         FROM {db}.songs s LEFT JOIN {db}.hymnals h ON h.slug = s.hymnal_slug"
    )
}

/// CTEs naming the hymnals song lists and searches leave out. `off` holds the
/// ones the operator turned off, read from the JSON array bound at `?{off_param}`.
/// `shadows` holds every family member that isn't its family's primary among the
/// hymnals still on. The primary is the first by `(builtin DESC, sort_order,
/// name)`, the same order `list_hymnals` and `get_family_sibling` use. Shadows
/// are language versions reached through the bilingual switcher, so All-mode
/// lists and searches skip them. With the English SDA Hymnal off, its Twi
/// version is the family's primary and shows on its own. `hidden` is both.
///
/// The string starts with `WITH` and ends with the `hidden AS (...)` clause,
/// so callers can append more CTEs after a comma.
fn hidden_cte(off_param: usize) -> String {
    format!(
        "WITH off AS (SELECT value AS slug FROM json_each(?{off_param})), \
         fam AS ( \
             SELECT slug, family, builtin, sort_order, name \
                 FROM main.hymnals WHERE family IS NOT NULL \
                 AND slug NOT IN (SELECT slug FROM off) \
             UNION ALL \
             SELECT slug, family, builtin, sort_order, name \
                 FROM {USER_DB_SCHEMA}.hymnals WHERE family IS NOT NULL \
                 AND slug NOT IN (SELECT slug FROM off) \
         ), ranked AS ( \
             SELECT slug, ROW_NUMBER() OVER ( \
                 PARTITION BY family ORDER BY builtin DESC, sort_order, name \
             ) AS rn FROM fam \
         ), shadows AS (SELECT slug FROM ranked WHERE rn > 1), \
         hidden AS (SELECT slug FROM shadows UNION ALL SELECT slug FROM off)"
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
    /// `hymnal = Some(slug)` limits the result to that hymnal. `hymnal = None`
    /// covers every hymnal, ordered by `hymnal_slug` then number. `limit` applies
    /// to the merged result.
    ///
    /// Slugs are unique across both databases. If that ever breaks, this returns
    /// duplicate rows because the query uses UNION ALL.
    pub fn list_songs(
        &self,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        let off = self.hymnals_off();
        if hymnal.is_some_and(|slug| off.slugs.contains(slug)) {
            return Ok(vec![]);
        }
        let conn = self.live_conn();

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
            // All hymnals. Skip off hymnals, and shadow hymnals, since their songs show
            // up through the bilingual switcher and would duplicate rows here.
            let cte = hidden_cte(2);
            let sql = format!(
                "{cte} \
                 {main} WHERE s.hymnal_slug NOT IN (SELECT slug FROM hidden) \
                 UNION ALL \
                 {user} WHERE s.hymnal_slug NOT IN (SELECT slug FROM hidden) \
                 ORDER BY 2, 3 LIMIT ?1"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(rusqlite::params![limit as i64, off.json], map_summary)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        }
    }

    /// Every installed song title across both databases, once each, so live detection can
    /// hear a title said with no cue. Off and shadow hymnals are left out, as in
    /// [`Self::list_songs`].
    pub fn song_titles(&self) -> Result<Vec<String>, BibleError> {
        let off = self.hymnals_off();
        let conn = self.point_conn();
        let cte = hidden_cte(1);
        let sql = format!(
            "{cte} \
             SELECT title FROM main.songs WHERE hymnal_slug NOT IN (SELECT slug FROM hidden) \
             UNION \
             SELECT title FROM {USER_DB_SCHEMA}.songs \
                 WHERE hymnal_slug NOT IN (SELECT slug FROM hidden)"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([&off.json], |row| row.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Every installed song's title with the first two lines of its first verse, from the same
    /// hymnals [`Self::song_titles`] reads. A song with no verses is left out.
    pub fn song_openings(&self) -> Result<Vec<(String, String)>, BibleError> {
        let off = self.hymnals_off();
        let conn = self.point_conn();
        let cte = hidden_cte(1);
        let first = |db: &str| {
            format!(
                "SELECT title, (SELECT text FROM {db}.song_sections ss WHERE ss.song_id = s.id \
                     ORDER BY position ASC LIMIT 1) AS text \
                 FROM {db}.songs s WHERE s.hymnal_slug NOT IN (SELECT slug FROM hidden)"
            )
        };
        let sql = format!("{cte} SELECT title, text FROM ({} UNION ALL {}) WHERE text IS NOT NULL", first("main"), first(USER_DB_SCHEMA));
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([&off.json], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        let mut openings = Vec::new();
        for row in rows {
            let (title, text) = row?;
            let lines: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).take(2).collect();
            if !lines.is_empty() {
                openings.push((title, lines.join("\n")));
            }
        }
        openings.sort_unstable();
        openings.dedup();
        Ok(openings)
    }

    /// Fetch one song by hymnal and id, with its sections in order.
    ///
    /// Looks in `main` first, then `userdb`. Sections load from the database the
    /// row was found in, because `songs.id` collides across the two.
    ///
    /// If a slug ever exists in both databases, `main` wins.
    pub fn get_song(&self, hymnal: &str, id: i64) -> Result<Option<Song>, BibleError> {
        let conn = self.point_conn();
        // One snapshot for every read here, so a hymnal imported or deleted on
        // another connection can't land between the song row and its lyrics.
        let conn = conn.unchecked_transaction()?;
        // Ids collide across DBs, so match the id within the hymnal. `s.id` is the
        // column and `id` is the bound value.
        Self::find_song_in_dbs(&conn, "s.id", hymnal, id)
    }

    /// Look in `main`, then `userdb`, for the song row matching
    /// `s.hymnal_slug = ?1 AND {match_col} = ?2`. On the first hit, load its
    /// sections from that same database, since ids collide across DBs. `main` wins
    /// if both have a row. Returns `Ok(None)` if neither matches.
    ///
    /// [`Self::get_song`] matches on `s.id` and [`Self::get_family_sibling`]
    /// matches on `s.number`. Both use this to find the row, load its sections and
    /// build the [`Song`].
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

            // Load sections by the matched row's id, from the same db.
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

    /// Find the family sibling of (`hymnal`, `number`). That is the song with the
    /// same hymn number in another hymnal with the same non-null `family`. This
    /// pairs language versions of one hymnal, such as English SDA hymn 1 and Twi
    /// SDA hymn 1, both with `family = 'sda'`.
    ///
    /// Returns `Ok(None)` when the hymnal has no family or doesn't exist, or when
    /// no sibling hymnal has that number.
    ///
    /// When a family has three or more languages, the sibling hymnals from both
    /// databases are sorted the way [`Self::list_hymnals`] sorts them,
    /// `builtin DESC, sort_order, name`. The first one that has the number wins.
    pub fn get_family_sibling(
        &self,
        hymnal: &str,
        number: i64,
    ) -> Result<Option<Song>, BibleError> {
        let conn = self.point_conn();
        // One snapshot for every read here, so a hymnal imported or deleted on
        // another connection can't land between the song row and its lyrics.
        let conn = conn.unchecked_transaction()?;

        // 1. Look up this hymnal's family in main, then userdb. A NULL family or a
        //    missing hymnal means no sibling.
        let Some(family) = Self::hymnal_family(&conn, hymnal)? else {
            return Ok(None);
        };

        // 2. Candidates share the family but not the slug, merged across both DBs in
        //    list_hymnals order (builtin DESC, sort_order, name). UNION ALL keeps
        //    duplicate slugs, but slug != ?1 already excludes this hymnal.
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

        // 3. The first candidate still on that has the number wins. The shared probe
        //    loads sections from the right DB.
        let off = self.hymnals_off();
        for slug in sibling_slugs.into_iter().filter(|slug| !off.slugs.contains(slug)) {
            if let Some(song) = Self::find_song_in_dbs(&conn, "s.number", &slug, number)? {
                return Ok(Some(song));
            }
        }

        Ok(None)
    }

    /// Look up a hymnal's `family` in `main`, then `userdb`. `Ok(None)` means
    /// either the hymnal is missing or its family is NULL. Neither has a sibling.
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
            // Found the hymnal here. Its family is final even when NULL, so don't check
            // the other DB.
            if let Some(family) = row {
                return Ok(family);
            }
        }
        Ok(None)
    }

    /// Search songs by hymn number when the query is all digits, otherwise by
    /// title and lyrics with FTS5 prefix matching. Optionally scoped to one hymnal.
    pub fn search_songs(
        &self,
        query: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        if query.trim().is_empty() {
            return Ok(vec![]);
        }
        let off = self.hymnals_off();
        let conn = self.live_conn();
        // One snapshot for every read here, so a hymnal imported or deleted on
        // another connection can't land between the song row and its lyrics.
        let conn = conn.unchecked_transaction()?;
        Self::search_songs_on(&conn, &off, query, hymnal, limit)
    }

    /// [`Self::search_songs`] and the first line of each hit, on one read
    /// snapshot, so a hymnal removed between the two can't leave a hit without
    /// its lyrics. A hit with no lyrics has no preview. The previews come back
    /// as their own `Result`, so a caller that can do without them keeps the hits.
    pub fn search_songs_with_previews(
        &self,
        query: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<SongsWithPreviews, BibleError> {
        if query.trim().is_empty() {
            return Ok((vec![], Ok(vec![])));
        }
        let off = self.hymnals_off();
        let conn = self.live_conn();
        let conn = conn.unchecked_transaction()?;
        let found = Self::search_songs_on(&conn, &off, query, hymnal, limit)?;
        let keys: Vec<_> = found.iter().map(|s| (s.hymnal_slug.clone(), s.id)).collect();
        let previews = Self::song_previews_on(&conn, &keys);
        Ok((found, previews))
    }

    /// Songs whose title holds `query` as a whole phrase, with their first lines, as
    /// [`Self::search_songs_with_previews`] gives them. A spoken title is looked up this
    /// way too, so the song it names exactly is never ranked out by songs that share
    /// its common words.
    pub fn search_song_titles_with_previews(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<SongsWithPreviews, BibleError> {
        self.search_phrase_with_previews(&build_title_phrase_query(query), None, limit)
    }

    /// Songs whose words hold `query` as a whole phrase, in `hymnal` or all, with their
    /// first lines. A first line said word for word finds its song this way, where the
    /// full-text search ranks songs that share its common words above it.
    pub fn search_song_words_with_previews(
        &self,
        query: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<SongsWithPreviews, BibleError> {
        self.search_phrase_with_previews(&build_phrase_query("body", query), hymnal, limit)
    }

    fn search_phrase_with_previews(
        &self,
        fts: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<SongsWithPreviews, BibleError> {
        if fts.is_empty() {
            return Ok((vec![], Ok(vec![])));
        }
        let off = self.hymnals_off();
        let conn = self.live_conn();
        let conn = conn.unchecked_transaction()?;
        let found = Self::search_songs_fts(&conn, &off, fts, hymnal, limit)?;
        let keys: Vec<_> = found.iter().map(|s| (s.hymnal_slug.clone(), s.id)).collect();
        let previews = Self::song_previews_on(&conn, &keys);
        Ok((found, previews))
    }

    fn search_songs_on(
        conn: &rusqlite::Connection,
        off: &OffHymnals,
        query: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        let q = query.trim();
        if q.is_empty() || hymnal.is_some_and(|slug| off.slugs.contains(slug)) {
            return Ok(vec![]);
        }
        if q.chars().all(|c| c.is_ascii_digit()) {
            return Self::search_songs_numeric(conn, off, q, hymnal, limit);
        }
        if let Some(code) = song_code(q) {
            // "N3" is the song coded N3, so it comes before N30 to N39.
            let exact = format!("title : {code}");
            let found = Self::search_songs_fts(conn, off, &exact, hymnal, limit)?;
            let starting = Self::search_songs_fts(conn, off, &format!("{code}*"), hymnal, limit)?;
            return Ok(with_more(found, starting, limit));
        }

        let fts = build_song_fts_query(q);
        if fts.is_empty() {
            return Ok(vec![]);
        }
        if let Some(number) = said_number(q) {
            // "Song 1 for the Children" is a title that holds what was typed.
            let titled = format!("title : ({fts})");
            let found = Self::search_songs_fts(conn, off, &titled, hymnal, limit)?;
            let numbered = Self::search_songs_numeric(conn, off, number, hymnal, limit)?;
            return Ok(with_more(found, numbered, limit));
        }
        Self::search_songs_fts(conn, off, &fts, hymnal, limit)
    }

    /// Numeric search. Matches by hymn-number prefix, so "7" finds 7, 70 to 79,
    /// 700 and so on, merged across both DBs and ordered by number.
    ///
    /// Unscoped (All mode) searches skip off and shadow hymnals via [`hidden_cte`]
    /// for the same reason as [`Self::list_songs`]. A scoped search already names
    /// one hymnal that is on, so family membership doesn't matter.
    fn search_songs_numeric(
        conn: &rusqlite::Connection,
        off: &OffHymnals,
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
            // All: exclude off and shadow hymnals so numeric search mirrors list_songs.
            let cte = hidden_cte(3);
            let sql = format!(
                "{cte} \
                 {main} WHERE CAST(s.number AS TEXT) LIKE ?1 \
                     AND s.hymnal_slug NOT IN (SELECT slug FROM hidden) \
                 UNION ALL \
                 {user} WHERE CAST(s.number AS TEXT) LIKE ?1 \
                     AND s.hymnal_slug NOT IN (SELECT slug FROM hidden) \
                 ORDER BY 3 LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params![pattern, limit as i64, off.json], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        }
    }

    /// Exact hymn-number lookup within one hymnal.
    ///
    /// The numeric path in [`BibleDb::search_songs`] uses `LIKE '<n>%'` for
    /// type-ahead. This returns only the song whose `number` equals `number`.
    /// Checks `main` first, then `userdb`, and returns the first match, like
    /// [`BibleDb::get_song`]. A hymnal that is off has no numbers.
    pub fn get_song_by_number(
        &self,
        hymnal: &str,
        number: i64,
    ) -> Result<Option<SongSummary>, BibleError> {
        if self.hymnal_is_off(hymnal) {
            return Ok(None);
        }
        let conn = self.point_conn();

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

    /// The songs, in any hymnal, whose title starts with `code`, a space, a middle dot and a
    /// space, as the Twi SDA hymnal's supplement writes "N31 · Title". The match is exact,
    /// so N3 never finds N31. `main` comes before `userdb`. Hymnals that are off are left out.
    pub fn songs_by_code(&self, code: &str) -> Result<Vec<SongSummary>, BibleError> {
        let off = self.hymnals_off();
        let mut found = self.coded_songs(code)?;
        found.retain(|song| !off.slugs.contains(&song.hymnal_slug));
        Ok(found)
    }

    /// The slug of a hymnal that is off and has a song under `code`, to say why
    /// [`BibleDb::songs_by_code`] found nothing.
    pub fn off_hymnal_with_code(&self, code: &str) -> Result<Option<String>, BibleError> {
        let off = self.hymnals_off();
        let found = self.coded_songs(code)?;
        Ok(found.into_iter().map(|song| song.hymnal_slug).find(|slug| off.slugs.contains(slug)))
    }

    /// The songs under `code` in every hymnal, on or off.
    fn coded_songs(&self, code: &str) -> Result<Vec<SongSummary>, BibleError> {
        let conn = self.point_conn();
        let mut found = Vec::new();
        for db in ["main", USER_DB_SCHEMA] {
            let sql = format!(
                "{} WHERE substr(s.title, 1, length(?1) + 3) = ?1 || ' \u{b7} ' ORDER BY s.hymnal_slug",
                summary_select(db)
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(rusqlite::params![code], map_summary)?;
            for song in rows {
                found.push(song?);
            }
        }
        Ok(found)
    }

    /// The first lyric line and verse count of each song, for search results.
    ///
    /// Each pair checks `main` first, then `userdb`, and a song with no sections
    /// or no row is left out. Results are keyed by the full pair, since `songs.id`
    /// collides across the two databases.
    fn song_previews_on(
        conn: &rusqlite::Connection,
        songs: &[(String, i64)],
    ) -> Result<Vec<SongPreview>, BibleError> {
        let mut results = Vec::with_capacity(songs.len());
        for (hymnal_slug, song_id) in songs {
            for db in ["main", USER_DB_SCHEMA] {
                // The song row says which database owns the song. Its sections
                // come from that same database.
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
                    "SELECT text, (SELECT COUNT(*) FROM {db}.song_sections \
                                   WHERE song_id = ?1 AND kind = 'verse') \
                     FROM {db}.song_sections \
                     WHERE song_id = ?1 \
                     ORDER BY position ASC LIMIT 1"
                );
                let first: Option<(String, i64)> = conn
                    .query_row(&section_sql, rusqlite::params![song_id], |row| {
                        Ok((row.get(0)?, row.get(1)?))
                    })
                    .optional()?;
                if let Some((text, verses)) = first {
                    results.push(SongPreview {
                        key: (hymnal_slug.clone(), *song_id),
                        first_line: text.split('\n').next().unwrap_or(&text).to_owned(),
                        verses,
                    });
                }
                break;
            }
        }

        Ok(results)
    }

    /// Map of shadow slug to its family primary's slug, across both DBs.
    ///
    /// A hymnal is a shadow if it isn't first among its family's hymnals that are on,
    /// by `(builtin DESC, sort_order, name)`, the order `list_hymnals` and
    /// `get_family_sibling` use. The map only holds shadows. Primaries, hymnals
    /// with no family and hymnals that are off are absent.
    fn shadow_primary_map(
        conn: &rusqlite::Connection,
        off: &OffHymnals,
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
        for (slug, family) in rows.into_iter().filter(|(slug, _)| !off.slugs.contains(slug)) {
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

    /// Look up the summary of (`hymnal`, `number`) in `main`, then `userdb`.
    /// Returns the first match, or `Ok(None)` if neither has it.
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

    /// FTS search. Runs `songs_fts MATCH` per database, joins to `songs`, and
    /// selects the FTS `rank` so the merged union can sort by it.
    ///
    /// FTS5 needs the table's real unqualified name in the MATCH operand
    /// (`songs_fts MATCH ?`), even when the table is aliased in `FROM` and lives in
    /// an attached schema. Tested against an attached schema, the alias form
    /// `f MATCH ?` parses as a column and fails with "no such column: f", and
    /// `userdb.songs_fts MATCH ?` fails too. So the alias `f` is only used for
    /// `f.rowid` and `f.rank`. Each UNION branch is its own SELECT, so the bare
    /// name resolves to that branch's `{db}.songs_fts`.
    ///
    /// The merged `ORDER BY rank` compares BM25 scores from two indexes with
    /// different corpus statistics. We accept that approximation. The numeric
    /// search orders by hymn number and isn't affected.
    ///
    /// With a slug, the `scope` CTE widens the query to the whole family, so lyrics
    /// in a shadow language show up when the user searches the primary hymnal.
    /// Post-processing folds shadow hits into the primary row with the same number
    /// and drops hits with no primary counterpart.
    ///
    /// `?2` is bound to `limit * 4` before folding, because shadow hits collapse
    /// into their primary. A factor of 4 covers realistic family sizes without an
    /// unbounded fetch.
    fn search_songs_fts(
        conn: &rusqlite::Connection,
        off: &OffHymnals,
        fts: &str,
        hymnal: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SongSummary>, BibleError> {
        // Per-DB SELECT with the five summary columns plus rank. Joins FTS to songs
        // and LEFT JOINs hymnals for the display name. `?1` is the MATCH query.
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

        // Fetch 4x `limit` because shadow hits fold into their primary. A query that
        // matches many shadow rows could still push real top-`limit` primaries past
        // the cut. We accept that, as with the cross-index rank merge above.
        let fetch_limit = (limit * 4) as i64;

        let raw_rows: Vec<SongSummary> = if let Some(slug) = hymnal {
            // Scoped to one hymnal. Widen to the full family so shadow-language lyrics are
            // searched, then fold shadow hits back to the primary. For a hymnal with no
            // family the `scope` CTE is just {slug}. Members that are off are left out.
            let hidden = hidden_cte(4);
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
            let slug_filter = " AND s.hymnal_slug IN (SELECT slug FROM scope) \
                 AND s.hymnal_slug NOT IN (SELECT slug FROM off)";
            let main_b = fts_branch("main", slug_filter);
            let user_b = fts_branch(USER_DB_SCHEMA, slug_filter);
            let sql = format!("{hidden}{scope_cte} {main_b} UNION ALL {user_b} ORDER BY r LIMIT ?2");
            let mut stmt = conn.prepare(&sql)?;
            // Bind to a named variable so the borrow of `stmt` ends before the block
            // closes. In tail position the `?` creates a temporary that outlives the block
            // and triggers E0597.
            let rows = stmt
                .query_map(rusqlite::params![fts, fetch_limit, slug, off.json], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        } else {
            // All mode leaves out only the hymnals that are off. The folding step
            // below removes shadow duplicates.
            let off_filter = " AND s.hymnal_slug NOT IN (SELECT value FROM json_each(?3))";
            let main_b = fts_branch("main", off_filter);
            let user_b = fts_branch(USER_DB_SCHEMA, off_filter);
            let sql = format!("{main_b} UNION ALL {user_b} ORDER BY r LIMIT ?2");
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(rusqlite::params![fts, fetch_limit, off.json], map_summary)?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };

        // Walk hits in rank order. Fold shadow hits to their primary song, and drop
        // shadows with no number or with a number the primary doesn't have.
        let map = Self::shadow_primary_map(conn, off)?;
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for row in raw_rows {
            let mapped = if let Some(primary) = map.get(&row.hymnal_slug) {
                // Fold a shadow hit to the primary song with the same number.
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
mod tests;

#[cfg(test)]
mod integration;
