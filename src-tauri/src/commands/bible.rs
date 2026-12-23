#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

//! Bible commands. The ones that read the database run off the main thread
//! (`async`) and take the database out of `AppState` before reading. A read
//! that waits behind a slow search then blocks neither the window nor
//! detection, which takes `AppState` too.

use std::sync::Mutex;
use serde::Serialize;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{Manager, Runtime, State};

use crate::library::LibraryFault;
use crate::state::{
    bible_change, bible_db, lock_or_recover, number_switch, off_workers, ActiveTranslation,
    AppState,
};
use hark_bible::{Book, CrossReference, Translation, Verse};

/// What went wrong when the library opened, so the main window can say so.
#[tauri::command]
pub fn library_fault(state: State<'_, Mutex<AppState>>) -> Option<LibraryFault> {
    lock_or_recover(&state).library_fault
}

#[tauri::command(async)]
pub fn list_translations(
    state: State<'_, Mutex<AppState>>,
) -> Result<Vec<Translation>, String> {
    let db = bible_db(&state)?;
    db.list_translations().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn list_books(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
) -> Result<Vec<Book>, String> {
    let db = bible_db(&state)?;
    db.list_books(translation_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_chapter(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
    book_number: i32,
    chapter: i32,
) -> Result<Vec<Verse>, String> {
    let db = bible_db(&state)?;
    db.get_chapter(translation_id, book_number, chapter)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_verse(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
    book_number: i32,
    chapter: i32,
    verse: i32,
) -> Result<Option<Verse>, String> {
    let db = bible_db(&state)?;
    db.get_verse(translation_id, book_number, chapter, verse)
        .map_err(|e| e.to_string())
}

/// Runs off the main thread, so a Take pressed while the finder types never
/// waits behind a query.
#[tauri::command]
pub async fn search_verses(
    state: State<'_, Mutex<AppState>>,
    query: String,
    translation_id: i64,
    limit: usize,
) -> Result<Vec<Verse>, String> {
    let db = bible_db(&state)?;
    off_workers(move || db.search_verses(&query, translation_id, limit)).await
}

#[tauri::command(async)]
pub fn get_cross_references(
    state: State<'_, Mutex<AppState>>,
    book_number: i32,
    chapter: i32,
    verse: i32,
) -> Result<Vec<CrossReference>, String> {
    let db = bible_db(&state)?;
    db.get_cross_references(book_number, chapter, verse)
        .map_err(|e| e.to_string())
}

/// Get the active translation ID
#[tauri::command]
pub fn get_active_translation(state: State<'_, Mutex<AppState>>) -> i64 {
    lock_or_recover(&state).active_translation_id
}

/// Put switch `revision` in force, unless a newer one already is. Returns what
/// is in force afterwards, which is the newer switch if this one was overtaken.
pub(crate) fn apply_switch(
    state: &Mutex<AppState>,
    revision: u64,
    translation_id: i64,
) -> ActiveTranslation {
    lock_or_recover(state).apply_switch(revision, translation_id)
}

/// Set the active translation by ID, for `set_active_translation`. The
/// invoke handler calls it as the request arrives, so the switch is numbered
/// then, in the order the requests came. The check and the switch run off the
/// main thread. Replies with the Bible in force afterwards, which a newer
/// switch, such as a voice command, may have set instead.
pub fn set_active_translation<R: Runtime>(invoke: Invoke<R>) -> bool {
    let Invoke {
        message, resolver, ..
    } = invoke;
    match receive_switch(message.payload()) {
        Ok(switch) => {
            let app = message.webview().app_handle().clone();
            // Off the async workers, since it may wait for a Bible being removed.
            resolver.respond_async(async move {
                off_workers(move || switch.finish(&app.state::<Mutex<AppState>>()))
                    .await
                    .map_err(InvokeError::from)
            });
        }
        Err(err) => resolver.reject(err),
    }
    true
}

/// A Bible switch that has its number and waits to be checked and set.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Switch {
    revision: u64,
    translation_id: i64,
}

/// Read a switch request's translation ID and number the switch now.
pub(crate) fn receive_switch(args: &InvokeBody) -> Result<Switch, String> {
    let translation_id = match args {
        InvokeBody::Json(args) => args
            .get("translationId")
            .and_then(serde_json::Value::as_i64),
        InvokeBody::Raw(_) => None,
    }
    .ok_or("set_active_translation needs a numeric translationId")?;
    Ok(Switch {
        revision: number_switch(),
        translation_id,
    })
}

impl Switch {
    /// Check the ID against the database without holding `AppState`, then
    /// set it if no newer switch came in meanwhile. A Bible being removed is
    /// either gone before the check or stays until the switch is in.
    pub(crate) fn finish(self, state: &Mutex<AppState>) -> Result<ActiveTranslation, String> {
        let Self {
            revision,
            translation_id,
        } = self;
        let _change = bible_change();
        // No database yet means nothing to check against.
        if let Ok(db) = bible_db(state) {
            let translations = db.list_translations().map_err(|e| e.to_string())?;
            if !translations.iter().any(|t| t.id == translation_id) {
                return Err(format!("Translation ID {translation_id} not found"));
            }
        }
        let won = apply_switch(state, revision, translation_id);
        if won.revision == revision {
            log::info!("[BIBLE] Active translation set to ID {translation_id}");
        } else {
            log::info!(
                "[BIBLE] Switch to ID {translation_id} overtaken by ID {}",
                won.translation_id
            );
        }
        Ok(won)
    }
}

/// Number a switch and finish it at once, as a request that runs at once would.
#[cfg(test)]
pub(crate) fn switch_translation(
    state: &Mutex<AppState>,
    translation_id: i64,
) -> Result<ActiveTranslation, String> {
    Switch {
        revision: number_switch(),
        translation_id,
    }
    .finish(state)
}

#[derive(Serialize)]
pub struct VerseSearchRow {
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
    pub text: String,
}

/// Every verse of a translation, for the finder's fuzzy match. It reads and
/// sends a whole Bible, so it runs off the main thread and holds only the
/// database, never `AppState`.
#[tauri::command]
pub async fn get_translation_verses_for_search(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
) -> Result<Vec<VerseSearchRow>, String> {
    let db = bible_db(&state)?;
    off_workers(move || translation_rows(&db, translation_id)).await
}

fn translation_rows(
    db: &hark_bible::BibleDb,
    translation_id: i64,
) -> Result<Vec<VerseSearchRow>, String> {
    db.load_translation_verses_for_search(translation_id)
        .map(|rows| {
            rows.into_iter()
                .map(|v| VerseSearchRow {
                    book_number: v.book_number,
                    book_name: v.book_name,
                    chapter: v.chapter,
                    verse: v.verse,
                    text: v.text,
                })
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::state::testing::stuck_on_the_library;
    use std::sync::Arc;
    use std::time::Duration;

    /// A state whose database is busy, as during a ranked search.
    fn busy_state() -> (
        Arc<Mutex<AppState>>,
        Arc<hark_bible::BibleDb>,
        hark_bible::testing::TempDb,
    ) {
        let (db, file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let db = Arc::new(db);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::clone(&db));
        (state, db, file)
    }

    #[test]
    fn the_verses_for_search_are_that_translations_own() {
        let (_state, db, _file) = busy_state();
        let rows = translation_rows(&db, 2).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, "For God so loved the world (NIV)");
    }

    #[test]
    fn a_bible_switch_checks_the_id_without_holding_app_state() {
        let (state, db, _file) = busy_state();
        let scan = db.hold_connection();
        let rx = stuck_on_the_library(&state, &db, |state| switch_translation(state, 2));
        drop(scan);
        let won = rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        assert_eq!(won.translation_id, 2);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
        assert!(switch_translation(&state, 9).is_err());
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
    }

    #[test]
    fn an_older_switch_that_lands_late_leaves_the_newer_one_in_force() {
        let (state, db, _file) = busy_state();
        // The picker's switch to NIV arrives first, and its check is slow.
        let scan = db.hold_connection();
        let rx = stuck_on_the_library(&state, &db, |state| switch_translation(state, 2));
        // A voice switch back to KJV arrives after it and goes in first.
        let voice = apply_switch(&state, number_switch(), 1);
        assert_eq!(voice.translation_id, 1);
        drop(scan);
        let picker = rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        // The older switch changes nothing and reports the one that won.
        assert_eq!(picker, voice);
        assert_eq!(state.lock().unwrap().active_translation_id, 1);
        // A switch that comes after both goes in.
        let next = switch_translation(&state, 2).unwrap();
        assert_eq!(next.translation_id, 2);
        assert!(next.revision > voice.revision);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
    }

    #[test]
    fn two_quick_switches_keep_the_order_they_arrived_in() {
        let (state, _db, _file) = busy_state();
        let ask = |id: i64| InvokeBody::Json(serde_json::json!({ "translationId": id }));
        // The switch to NIV arrives, then the one back to KJV.
        let niv = receive_switch(&ask(2)).unwrap();
        let kjv = receive_switch(&ask(1)).unwrap();
        // The later request's task runs first.
        assert_eq!(kjv.finish(&state).unwrap().translation_id, 1);
        // The earlier one lands late, changes nothing and reports the newer one.
        assert_eq!(niv.finish(&state).unwrap().translation_id, 1);
        assert_eq!(state.lock().unwrap().active_translation_id, 1);
    }

    #[test]
    fn a_switch_request_without_a_numeric_id_is_refused() {
        let ask = |args| receive_switch(&InvokeBody::Json(args));
        assert!(ask(serde_json::json!({})).is_err());
        assert!(ask(serde_json::json!({ "translationId": "2" })).is_err());
        assert!(receive_switch(&InvokeBody::Raw(vec![2])).is_err());
    }

    #[test]
    fn each_bible_answers_with_its_own_words() {
        let (db, file) = hark_bible::testing::bible_with_words(&[(1, "KJV"), (2, "NIV")]);
        hark_bible::testing::add_john_verse(&file, 2, 3, 17, "For God did not send his Son");
        let hark = crate::test_app::Hark::new();
        assert_eq!(hark.ask("list_translations", json!({})).unwrap_err(), crate::state::NO_LIBRARY);
        lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db = Some(Arc::new(db));

        let john = |command: &str, id: i64, verse: i32| {
            let place = json!({ "translationId": id, "bookNumber": 43, "chapter": 3, "verse": verse });
            hark.ask(command, place).unwrap()
        };
        assert_eq!(john("get_verse", 1, 16)["text"], "For God so loved the world (KJV)");
        assert_eq!(john("get_verse", 2, 16)["text"], "For God so loved the world (NIV)");
        assert_eq!(john("get_verse", 1, 17), json!(null), "not the other Bible's verse");
        let verses = |id| john("get_chapter", id, 0).as_array().unwrap().len();
        assert_eq!((verses(1), verses(2)), (1, 2));

        let named: Vec<_> = hark.ask("list_translations", json!({})).unwrap().as_array().unwrap()
            .iter().map(|t| t["abbreviation"].clone()).collect();
        assert_eq!(named, ["KJV", "NIV"]);
        assert_eq!(hark.ask("set_active_translation", json!({ "translationId": 2 })).unwrap()["translation_id"], 2);
        assert_eq!(hark.ask("get_active_translation", json!({})).unwrap(), 2);
        let why = hark.ask("set_active_translation", json!({ "translationId": 9 })).unwrap_err();
        assert_eq!(why, "Translation ID 9 not found");
        assert_eq!(hark.ask("get_active_translation", json!({})).unwrap(), 2);
    }
}
