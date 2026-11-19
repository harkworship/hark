#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

//! Bible commands. The ones that read the database run off the main thread
//! (`async`) and take the database out of `AppState` before reading. A read
//! that waits behind a slow search then blocks neither the window nor
//! detection's `try_lock` on `AppState`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use serde::Serialize;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{Manager, Runtime, State};

use crate::state::{bible_db, lock_or_recover, AppState};
use hark_bible::{Book, CrossReference, Translation, Verse};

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
#[tauri::command(async)]
pub fn search_verses(
    state: State<'_, Mutex<AppState>>,
    query: String,
    translation_id: i64,
    limit: usize,
) -> Result<Vec<Verse>, String> {
    bible_db(&state)?
        .search_verses(&query, translation_id, limit)
        .map_err(|e| e.to_string())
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
pub fn get_active_translation(
    state: State<'_, Mutex<AppState>>,
) -> Result<i64, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    Ok(app_state.active_translation_id)
}

/// The Bible in force after a switch, and the number of the switch that set it.
/// The frontend shows a switch only if its number is newer than the last one
/// it showed, so a reply or event that arrives late changes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ActiveTranslation {
    pub translation_id: i64,
    pub seq: u64,
}

/// How many Bible switches have been numbered. It sits outside `AppState`,
/// so a switch is numbered the moment it is asked for, even while something
/// else holds that lock.
static SWITCHES: AtomicU64 = AtomicU64::new(0);

/// Number a Bible switch as it is asked for. A higher number is a newer switch.
pub(crate) fn number_switch() -> u64 {
    SWITCHES.fetch_add(1, Ordering::SeqCst) + 1
}

/// Put switch `seq` in force, unless a newer one already is. Returns what is
/// in force afterwards, which is the newer switch if this one was overtaken.
pub(crate) fn apply_switch(
    state: &Mutex<AppState>,
    seq: u64,
    translation_id: i64,
) -> ActiveTranslation {
    let mut app_state = lock_or_recover(state);
    if seq > app_state.translation_seq {
        app_state.active_translation_id = translation_id;
        app_state.translation_seq = seq;
    }
    ActiveTranslation {
        translation_id: app_state.active_translation_id,
        seq: app_state.translation_seq,
    }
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
            resolver.respond_async(async move {
                let state = app.state::<Mutex<AppState>>();
                switch.finish(&state).map_err(InvokeError::from)
            });
        }
        Err(err) => resolver.reject(err),
    }
    true
}

/// A Bible switch that has its number and waits to be checked and set.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Switch {
    seq: u64,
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
        seq: number_switch(),
        translation_id,
    })
}

impl Switch {
    /// Check the ID against the database without holding `AppState`, then
    /// set it if no newer switch came in meanwhile.
    pub(crate) fn finish(self, state: &Mutex<AppState>) -> Result<ActiveTranslation, String> {
        let Self {
            seq,
            translation_id,
        } = self;
        // No database yet means nothing to check against.
        if let Ok(db) = bible_db(state) {
            let translations = db.list_translations().map_err(|e| e.to_string())?;
            if !translations.iter().any(|t| t.id == translation_id) {
                return Err(format!("Translation ID {translation_id} not found"));
            }
        }
        let won = apply_switch(state, seq, translation_id);
        if won.seq == seq {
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
        seq: number_switch(),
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
#[tauri::command(async)]
pub fn get_translation_verses_for_search(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
) -> Result<Vec<VerseSearchRow>, String> {
    translation_rows(&state, translation_id)
}

fn translation_rows(
    state: &Mutex<AppState>,
    translation_id: i64,
) -> Result<Vec<VerseSearchRow>, String> {
    bible_db(state)?
        .load_translation_verses_for_search(translation_id)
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
    use super::*;
    use std::sync::mpsc;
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
    fn the_verses_for_search_load_without_holding_app_state() {
        let (state, db, _file) = busy_state();
        let scan = db.hold_connection();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn({
            let state = Arc::clone(&state);
            move || {
                let _ = tx.send(translation_rows(&state, 2));
            }
        });
        std::thread::sleep(Duration::from_millis(100));
        // Detection reads verse text meanwhile, and gets AppState at once.
        drop(state.try_lock().expect("AppState is free while the verses load"));
        drop(scan);
        let rows = rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, "For God so loved the world (NIV)");
    }

    #[test]
    fn a_bible_switch_checks_the_id_without_holding_app_state() {
        let (state, db, _file) = busy_state();
        let scan = db.hold_connection();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn({
            let state = Arc::clone(&state);
            move || {
                let _ = tx.send(switch_translation(&state, 2));
            }
        });
        std::thread::sleep(Duration::from_millis(100));
        drop(state.try_lock().expect("AppState is free while the switch checks the id"));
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
        let (tx, rx) = mpsc::channel();
        std::thread::spawn({
            let state = Arc::clone(&state);
            move || {
                let _ = tx.send(switch_translation(&state, 2));
            }
        });
        std::thread::sleep(Duration::from_millis(100));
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
        assert!(next.seq > voice.seq);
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
}
