#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Song and hymn commands.
//!
//! Hymns share the SQLite file with the Bible, so they reuse
//! `AppState.bible_db`. They are still a separate feature, with this command
//! module and their own query module in `hark_bible::songs`.
//!
//! Every command here runs off the main thread (`async`) and takes the
//! database out of `AppState` before it reads, as the Bible commands do. A
//! read that waits behind a slow Bible search then blocks neither the window
//! nor anything else that needs `AppState`. The finder's queries, which can
//! wait behind detection's searches, run on a blocking thread too.

use std::sync::Mutex;

use tauri::State;

use crate::state::{bible_db, off_workers, AppState};
use serde::Serialize;

use hark_bible::{HymnalInfo, Song, SongSummary};

/// List all hymnal collections from both the bundled and user databases.
#[tauri::command(async)]
pub fn list_hymnals(
    state: State<'_, Mutex<AppState>>,
) -> Result<Vec<HymnalInfo>, String> {
    bible_db(&state)?.list_hymnals().map_err(|e| e.to_string())
}

/// List hymns ordered by number.
///
/// `hymnal = Some(slug)` limits the list to that hymnal. `hymnal = None`
/// covers every hymnal, ordered by hymnal and then number.
#[tauri::command]
pub async fn list_songs(
    state: State<'_, Mutex<AppState>>,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongSummary>, String> {
    let db = bible_db(&state)?;
    off_workers(move || db.list_songs(hymnal.as_deref(), limit)).await
}

/// Fetch one song with all of its sections.
///
/// The hymnal slug is required with the id because each database has its own
/// autoincrement ids, so the bundled and user DBs reuse the same numbers.
/// It runs off the main thread, as the finder's send loads the hymn while
/// `find_songs` may still hold the database.
#[tauri::command(async)]
pub fn get_song(
    state: State<'_, Mutex<AppState>>,
    hymnal: String,
    id: i64,
) -> Result<Option<Song>, String> {
    bible_db(&state)?.get_song(&hymnal, id).map_err(|e| e.to_string())
}

/// Fetch the family sibling of a hymn. That is the song with the same number
/// in another hymnal of the same `family`, such as the Twi version of an
/// English SDA hymn. Returns `None` when the hymnal has no family or no
/// sibling has that number. A send loads it, so it runs off the main thread
/// and never holds `AppState` while it reads.
#[tauri::command(async)]
pub fn get_family_sibling(
    state: State<'_, Mutex<AppState>>,
    hymnal: String,
    number: i64,
) -> Result<Option<Song>, String> {
    family_sibling(&state, &hymnal, number)
}

fn family_sibling(
    state: &Mutex<AppState>,
    hymnal: &str,
    number: i64,
) -> Result<Option<Song>, String> {
    bible_db(state)?
        .get_family_sibling(hymnal, number)
        .map_err(|e| e.to_string())
}

/// Search songs by number when the query is numeric, otherwise by title and
/// lyrics with FTS5.
///
/// `hymnal = Some(slug)` limits the search to that hymnal. `hymnal = None`
/// searches every hymnal.
#[tauri::command]
pub async fn search_songs(
    state: State<'_, Mutex<AppState>>,
    query: String,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongSummary>, String> {
    let db = bible_db(&state)?;
    off_workers(move || db.search_songs(&query, hymnal.as_deref(), limit)).await
}

/// A song search result with what the finder shows under the title.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongHit {
    #[serde(flatten)]
    pub summary: SongSummary,
    /// The first line of the first section, if the song has any.
    pub first_line: Option<String>,
    /// How many verses the song has. A chorus isn't one.
    pub verses: i64,
}

/// Search songs like [`search_songs`], adding each hit's first line and section count.
/// Runs off the main thread, so a Take pressed while the finder types never
/// waits behind a query.
#[tauri::command]
pub async fn find_songs(
    state: State<'_, Mutex<AppState>>,
    query: String,
    hymnal: Option<String>,
    limit: usize,
) -> Result<Vec<SongHit>, String> {
    let db = bible_db(&state)?;
    let (found, previews) = off_workers(move || {
        db.search_songs_with_previews(&query, hymnal.as_deref(), limit)
    })
    .await?;
    // The hits are still right without their first lines, so keep them.
    let previews = previews.unwrap_or_else(|e| {
        log::warn!("[DB] Song previews failed ({e}); showing the hits without them");
        Vec::new()
    });
    let mut previews: std::collections::HashMap<(String, i64), (String, i64)> =
        previews.into_iter().map(|p| (p.key, (p.first_line, p.verses))).collect();
    Ok(found
        .into_iter()
        .map(|summary| {
            let preview = previews.remove(&(summary.hymnal_slug.clone(), summary.id));
            SongHit {
                first_line: preview.as_ref().map(|p| p.0.clone()),
                verses: preview.map_or(0, |p| p.1),
                summary,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tauri::Manager;

    use super::*;
    use crate::state::lock_or_recover;
    use crate::state::testing::stuck_on_the_library;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn a_family_sibling_loads_without_holding_app_state() {
        let (db, _bundled, _user) = hark_bible::testing::fixture();
        let db = Arc::new(db);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::clone(&db));
        let expected = db.get_family_sibling("sda", 1).unwrap().map(|s| s.id);
        // A long Bible read holds the database.
        let scan = db.hold_connection();
        let rx = stuck_on_the_library(&state, &db, |state| family_sibling(state, "sda", 1));
        assert!(rx.try_recv().is_err(), "the sibling waits for the database");
        drop(scan);
        let got = rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        assert_eq!(got.map(|s| s.id), expected);
    }

    /// Two hymnals that both have a song 1, as an added hymnal and Hark's own can.
    #[test]
    fn a_hymn_is_opened_from_the_hymnal_it_was_found_in() {
        let (db, _bundled, _user) = hark_bible::testing::colliding_first_line_fixture();
        let hark = crate::test_app::Hark::new();
        lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db = Some(Arc::new(db));

        let found = hark.ask("find_songs", json!({ "query": "shepherd", "limit": 10 })).unwrap();
        let found = found.as_array().unwrap();
        assert_eq!(found.len(), 2);
        for hit in found {
            let (hymnal, id) = (&hit["hymnalSlug"], &hit["id"]);
            let song = hark.ask("get_song", json!({ "hymnal": hymnal, "id": id })).unwrap();
            assert_eq!(song["title"], hit["title"]);
            assert_eq!(song["sections"][0]["text"], hit["firstLine"], "{hit}");
            assert_eq!(hit["verses"], 1);
            let only = json!({ "query": "shepherd", "hymnal": hymnal, "limit": 10 });
            assert_eq!(hark.ask("find_songs", only.clone()).unwrap(), json!([hit]));
            assert_eq!(hark.ask("search_songs", only).unwrap()[0]["hymnalSlug"], *hymnal);
            let listed = hark.ask("list_songs", json!({ "hymnal": hymnal, "limit": 10 })).unwrap();
            assert_eq!(listed.as_array().unwrap().len(), 1);
        }
        assert_eq!(hark.ask("get_song", json!({ "hymnal": "sda", "id": 7 })).unwrap(), json!(null));
        assert_eq!(hark.ask("list_songs", json!({ "limit": 1 })).unwrap().as_array().unwrap().len(), 1);
    }
}
