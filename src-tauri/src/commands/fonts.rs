//! System font enumeration for the presentation editor's font picker.
//!
//! Returns the font family names installed on the machine. The webview can use
//! any of them in CSS `font-family` because the OS exposes installed fonts to it.
//! Fonts that came with decks are listed too: Hark loads them into every window.

use std::collections::BTreeSet;
use std::path::PathBuf;

use crate::state::off_main;

/// All unique font-family names installed on the system, sorted. Reading them
/// opens every font file on the computer, so it runs off the main thread.
#[tauri::command]
pub async fn list_system_fonts<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<Vec<String>, String> {
    let root = super::decks::root(&app).ok();
    off_main("Hark couldn't read this computer's fonts.", move || Ok(families(root))).await
}

fn families(root: Option<PathBuf>) -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();

    let mut families: BTreeSet<String> = BTreeSet::new();
    for face in db.faces() {
        if let Some((name, _)) = face.families.first() {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                families.insert(trimmed.to_string());
            }
        }
    }
    if let Some(root) = root {
        for (entry, _) in hark_decks::app_fonts(&root) {
            families.insert(entry.family);
        }
    }
    families.into_iter().collect()
}
