#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Song and hymn commands.
//!
//! Hymns share the SQLite file with the Bible, so they reuse
//! `AppState.bible_db`. They are still a separate feature, with this command
//! module and their own query module in `hark_bible::songs`.

use std::sync::Mutex;

use tauri::State;

use crate::state::AppState;
use serde::Serialize;

use hark_bible::{HymnalInfo, Song, SongSummary};

/// List all hymnal collections from both the bundled and user databases.
#[tauri::command]
pub fn list_hymnals(
    state: State<'_, Mutex<AppState>>,
) -> Result<Vec<HymnalInfo>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    db.list_hymnals().map_err(|e| e.to_string())
}

/// List hymns ordered by number.
///
/// `hymnal = Some(slug)` limits the list to that hymnal. `hymnal = None`
/// covers every hymnal, ordered by hymnal and then number.
#[tauri::command]
pub fn list_songs(
    state: State<'_, Mutex<AppState>>,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongSummary>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    db.list_songs(hymnal.as_deref(), limit).map_err(|e| e.to_string())
}

/// Fetch one song with all of its sections.
///
/// The hymnal slug is required with the id because each database has its own
/// autoincrement ids, so the bundled and user DBs reuse the same numbers.
#[tauri::command]
pub fn get_song(
    state: State<'_, Mutex<AppState>>,
    hymnal: String,
    id: i64,
) -> Result<Option<Song>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    db.get_song(&hymnal, id).map_err(|e| e.to_string())
}

/// Fetch the family sibling of a hymn. That is the song with the same number
/// in another hymnal of the same `family`, such as the Twi version of an
/// English SDA hymn. Returns `None` when the hymnal has no family or no
/// sibling has that number.
#[tauri::command]
pub fn get_family_sibling(
    state: State<'_, Mutex<AppState>>,
    hymnal: String,
    number: i64,
) -> Result<Option<Song>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    db.get_family_sibling(&hymnal, number).map_err(|e| e.to_string())
}

/// Search songs by number when the query is numeric, otherwise by title and
/// lyrics with FTS5.
///
/// `hymnal = Some(slug)` limits the search to that hymnal. `hymnal = None`
/// searches every hymnal.
#[tauri::command]
pub fn search_songs(
    state: State<'_, Mutex<AppState>>,
    query: String,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongSummary>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    db.search_songs(&query, hymnal.as_deref(), limit).map_err(|e| e.to_string())
}

/// A song search result with what the finder shows under the title.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongHit {
    #[serde(flatten)]
    pub summary: SongSummary,
    /// The first line of the first section, if the song has any.
    pub first_line: Option<String>,
    /// How many sections (slides) the song has.
    pub sections: i64,
}

/// Search songs like [`search_songs`], adding each hit's first line and section count.
#[tauri::command]
pub fn find_songs(
    state: State<'_, Mutex<AppState>>,
    query: String,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongHit>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .bible_db
        .as_ref()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    let found = db
        .search_songs(&query, hymnal.as_deref(), limit)
        .map_err(|e| e.to_string())?;
    let keys: Vec<(String, i64)> = found
        .iter()
        .map(|s| (s.hymnal_slug.clone(), s.id))
        .collect();
    let mut previews: std::collections::HashMap<(String, i64), (String, i64)> = db
        .song_previews(&keys)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|p| (p.key, (p.first_line, p.sections)))
        .collect();
    Ok(found
        .into_iter()
        .map(|summary| {
            let preview = previews.remove(&(summary.hymnal_slug.clone(), summary.id));
            SongHit {
                first_line: preview.as_ref().map(|p| p.0.clone()),
                sections: preview.map_or(0, |p| p.1),
                summary,
            }
        })
        .collect())
}
