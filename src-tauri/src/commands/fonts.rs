//! System font enumeration for the presentation editor's font picker.
//!
//! Returns the font family names installed on the machine. The webview can use
//! any of them in CSS `font-family` because the OS exposes installed fonts to it.

use std::collections::BTreeSet;

/// All unique font-family names installed on the system, sorted.
#[tauri::command]
pub fn list_system_fonts() -> Vec<String> {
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
    families.into_iter().collect()
}
