//! System font enumeration for the presentation editor's font picker.
//!
//! Returns the font family names installed on the machine. The webview can use
//! any of them in CSS `font-family` because the OS exposes installed fonts to it.
//! Fonts that came with decks are listed too: Hark loads them into every window.

use std::collections::BTreeSet;

/// All unique font-family names installed on the system, sorted.
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn list_system_fonts(app: tauri::AppHandle) -> Vec<String> {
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
    if let Ok(root) = super::decks::root(&app) {
        for (entry, _) in hark_decks::app_fonts(&root) {
            families.insert(entry.family);
        }
    }
    families.into_iter().collect()
}
