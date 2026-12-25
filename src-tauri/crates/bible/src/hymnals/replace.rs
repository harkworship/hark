//! Putting a corrected file in the place of a hymnal imported before.

use std::collections::{HashMap, HashSet};

use super::{
    begin_user_write, delete_songs, guard_user_hymnal, insert_song, HymnalInfo, NewHymnal, NewSong,
};
use crate::db::{BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;

/// A song as the hymnal held it, to find it again among the new ones.
struct OldSong {
    id: i64,
    number: Option<i64>,
    title: String,
    lines: HashSet<String>,
}

impl BibleDb {
    /// Put `songs` in the place of everything in the user hymnal `slug`, in one
    /// transaction, so a failure leaves the old songs whole.
    ///
    /// The hymnal keeps its slug and its place in the list, and a song keeps its
    /// id when the new file still has it, so schedule rows and links go on
    /// finding it. See [`kept_ids`] for which song is which. Uses the same
    /// guards as [`Self::delete_user_hymnal`].
    pub fn replace_user_hymnal(
        &self,
        slug: &str,
        meta: &NewHymnal,
        songs: &[NewSong],
    ) -> Result<HymnalInfo, BibleError> {
        // Writers queue on this lock, not on SQLite's 5 s busy wait.
        let _write = self.write_lock();
        let mut conn = self.long_conn();
        let tx = begin_user_write(&mut conn)?;
        guard_user_hymnal(&tx, slug)?;

        let ids = kept_ids(&old_songs(&tx, slug)?, songs);
        delete_songs(&tx, slug)?;
        let sort_order = tx.query_row(
            &format!(
                "UPDATE {USER_DB_SCHEMA}.hymnals \
                 SET name = ?2, language = ?3, family = ?4, license = ?5 \
                 WHERE slug = ?1 RETURNING sort_order"
            ),
            rusqlite::params![slug, meta.name, meta.language, meta.family, meta.license],
            |row| row.get(0),
        )?;
        for (song, id) in songs.iter().zip(ids) {
            insert_song(&tx, slug, &meta.name, id, song)?;
        }
        tx.commit()?;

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
}

/// The hymnal's songs as they are now, in id order.
fn old_songs(tx: &rusqlite::Transaction<'_>, slug: &str) -> Result<Vec<OldSong>, BibleError> {
    let mut lines: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut read = tx.prepare(&format!(
        "SELECT song_id, text FROM {USER_DB_SCHEMA}.song_sections \
         WHERE song_id IN (SELECT id FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1)"
    ))?;
    let mut rows = read.query([slug])?;
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        lines.entry(row.get(0)?).or_default().extend(text.lines().map(str::to_owned));
    }
    let mut read = tx.prepare(&format!(
        "SELECT id, number, title FROM {USER_DB_SCHEMA}.songs WHERE hymnal_slug = ?1 ORDER BY id"
    ))?;
    let songs = read.query_map([slug], |row| {
        let id = row.get(0)?;
        Ok(OldSong {
            id,
            number: row.get(1)?,
            title: row.get(2)?,
            lines: lines.remove(&id).unwrap_or_default(),
        })
    })?;
    Ok(songs.collect::<Result<_, _>>()?)
}

/// For each new song, the id of the old song it is, or `None` for a new one.
///
/// The title says which song it is, since a corrected file can number its songs
/// again. One whose title was corrected is known by its number and a line of its
/// words: by the number alone, a schedule row could turn into another song.
fn kept_ids(old: &[OldSong], songs: &[NewSong]) -> Vec<Option<i64>> {
    let titled = |o: &OldSong, n: &NewSong| o.title.trim().eq_ignore_ascii_case(n.title.trim());
    let numbered = |o: &OldSong, n: &NewSong| o.number == n.number;
    let worded = |o: &OldSong, n: &NewSong| {
        n.sections.iter().flat_map(|s| s.text.lines()).any(|line| o.lines.contains(line))
    };
    let mut ids = vec![None; songs.len()];
    let mut taken = HashSet::new();
    for pass in 0..3 {
        for (id, song) in ids.iter_mut().zip(songs).filter(|(id, _)| id.is_none()) {
            let found = old.iter().find(|o| {
                !taken.contains(&o.id)
                    && match pass {
                        0 => titled(o, song) && numbered(o, song),
                        1 => titled(o, song),
                        _ => o.number.is_some() && numbered(o, song) && worded(o, song),
                    }
            });
            if let Some(found) = found {
                taken.insert(found.id);
                *id = Some(found.id);
            }
        }
    }
    ids
}
