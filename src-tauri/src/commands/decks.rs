#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Deck storage commands. The work is in the `hark-decks` crate. Each command
//! runs on a blocking thread, so a big deck never stalls the app.

use std::path::{Path, PathBuf};
use std::time::Duration;

use hark_decks as decks;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const SWEEP_AGE: Duration = Duration::from_secs(24 * 60 * 60);
const LEGACY_LIBRARY: &str = "presentations-library.json";

/// The app's local data folder. Decks live in `decks/` and their pictures in `deck-media/`.
pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

pub async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Hark's deck storage stopped unexpectedly: {e}"))?
}

/// The app's local data folder, which holds `deck-media/`.
#[tauri::command]
pub fn media_root(app: AppHandle) -> Result<String, String> {
    Ok(root(&app)?.to_string_lossy().into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecksOpened {
    /// Each deck's JSON, in library order.
    decks: Vec<String>,
    /// Ids of deck folders that couldn't be read. They stay on disk, untouched.
    skipped: Vec<String>,
    /// How many decks were moved out of the old single-file library on this start.
    moved: usize,
}

/// Load the decks. The first time, the old single-file library is moved into
/// deck folders first. The old file is renamed only once every deck is written.
#[tauri::command]
pub async fn decks_open(app: AppHandle) -> Result<DecksOpened, String> {
    let root = root(&app)?;
    let legacy = tauri_plugin_store::resolve_store_path(&app, LEGACY_LIBRARY).map_err(|e| e.to_string())?;
    blocking(move || {
        let mut moved = 0;
        if !decks::has_index(&root) {
            let m = decks::move_library(&root, &legacy).map_err(|e| e.to_string())?;
            moved = m.decks;
            if m.decks > 0 {
                log::info!("[decks] moved {} decks and {} pictures out of the old library", m.decks, m.pictures);
            }
        }
        let loaded = decks::load_all(&root).map_err(|e| e.to_string())?;
        // An old file that is still here next to a finished store is set aside, never read again.
        if decks::has_index(&root) && decks::legacy_exists(&legacy) {
            if let Err(e) = decks::retire_legacy(&legacy) {
                log::warn!("[decks] the old presentations file stayed where it was: {e}");
            }
        }
        Ok(DecksOpened {
            decks: loaded.decks,
            skipped: loaded.skipped,
            moved,
        })
    })
    .await
}

#[derive(Deserialize)]
pub struct DeckSave {
    id: String,
    json: String,
}

#[derive(Serialize)]
pub struct DeckFailure {
    id: String,
    error: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecksWritten {
    /// Decks that didn't save. The rest did.
    failed: Vec<DeckFailure>,
    index_error: Option<String>,
}

/// Write the decks that changed, remove the ones that were deleted and keep
/// the library in `order`. Resolves once all of it is on disk.
#[tauri::command]
pub async fn decks_write(
    app: AppHandle,
    saves: Vec<DeckSave>,
    deletes: Vec<String>,
    order: Vec<String>,
) -> Result<DecksWritten, String> {
    let root = root(&app)?;
    blocking(move || {
        let saves: Vec<_> = saves.into_iter().map(|s| (s.id, s.json)).collect();
        let result = decks::write_many(&root, &saves, &deletes, &order);
        Ok(DecksWritten {
            failed: result
                .failed
                .into_iter()
                .map(|(id, error)| DeckFailure { id, error })
                .collect(),
            index_error: result.index_error,
        })
    })
    .await
}

/// Store each data URL as a picture file. The answer at each place is the ref,
/// or null for a URL Hark can't store, which the caller leaves as it is.
#[tauri::command]
pub async fn media_from_data_urls(app: AppHandle, urls: Vec<String>) -> Result<Vec<Option<String>>, String> {
    let root = root(&app)?;
    blocking(move || {
        Ok(urls
            .iter()
            .map(|u| {
                decks::put_data_url(&root, u)
                    .map_err(|e| log::warn!("[decks] a data URL was not stored: {e}"))
                    .ok()
            })
            .collect())
    })
    .await
}

/// Store pictures from the media library, named by file name, for a deck to
/// use. The answer at each place is the ref, or null for a file Hark couldn't
/// store.
#[tauri::command]
pub async fn media_from_library(app: AppHandle, names: Vec<String>) -> Result<Vec<Option<String>>, String> {
    let root = root(&app)?;
    let library = root.join("media");
    blocking(move || {
        Ok(names
            .iter()
            .map(|n| {
                decks::put_library_picture(&root, &library, n)
                    .map_err(|e| log::warn!("[decks] a library picture was not stored: {e}"))
                    .ok()
            })
            .collect())
    })
    .await
}

/// Read stored pictures back as data URLs, for a file that has to carry them.
/// The answer at each place is null for a ref whose file is missing.
#[tauri::command]
pub async fn media_inline(app: AppHandle, refs: Vec<String>) -> Result<Vec<Option<String>>, String> {
    let root = root(&app)?;
    blocking(move || {
        Ok(refs
            .iter()
            .map(|r| {
                decks::inline_data_url(&root, r)
                    .map_err(|e| log::warn!("[decks] a picture was not read: {e}"))
                    .ok()
            })
            .collect())
    })
    .await
}

/// Remove deck pictures nothing names and nothing recent made. Returns how many went.
#[tauri::command]
pub async fn media_sweep(app: AppHandle) -> Result<usize, String> {
    let root = root(&app)?;
    let extra = roaming(&app, &root);
    let shown = super::live_output::shown_text(&app);
    blocking(move || Ok(decks::sweep_media(&root, &extra, &shown, SWEEP_AGE).removed)).await
}

/// Which of these files, removed from the media library, nothing saved or on
/// screen names, so they can be deleted.
#[tauri::command]
pub async fn unused_media(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    let root = root(&app)?;
    let extra = roaming(&app, &root);
    let shown = super::live_output::shown_text(&app);
    blocking(move || Ok(decks::unused_media(&root, &extra, &shown, paths))).await
}

/// The store plugin keeps schedules and themes in the roaming folder on Windows.
fn roaming(app: &AppHandle, root: &Path) -> Vec<PathBuf> {
    app.path().app_data_dir().into_iter().filter(|d| d != root).collect()
}
