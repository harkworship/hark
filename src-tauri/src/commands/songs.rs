#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Songs / hymns commands.
//!
//! Hymns are bundled, read-only content. They happen to share the SQLite file
//! with the Bible (so they reuse `AppState.bible_db`), but they are a distinct
//! feature and live in their own command + query (`hark_bible::songs`) modules.

use std::sync::Mutex;

use tauri::State;

use crate::state::AppState;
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

/// List songs (hymns), ordered by number.
///
/// With `hymnal = Some(slug)` the result is scoped to that hymnal; with
/// `hymnal = None` it spans every hymnal, ordered by hymnal then number.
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
/// The hymnal slug is required alongside the id because song ids are
/// autoincrement per-database and collide across the bundled and user DBs.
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

/// Fetch the family sibling of a hymn: the song with the same number in a
/// different hymnal that shares the same `family` (e.g. the Twi version of an
/// English SDA hymn). Returns `None` when the hymnal has no family or no
/// sibling holds that number.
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

/// Search songs by number (numeric query) or title/lyrics (FTS5).
///
/// With `hymnal = Some(slug)` the search is scoped to that hymnal; with
/// `hymnal = None` it spans every hymnal.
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
