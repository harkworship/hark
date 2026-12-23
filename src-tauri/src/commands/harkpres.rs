//! `.harkpres` files and the fonts that come with decks. The container work is
//! in the `hark-decks` crate. Each command runs on a blocking thread, so a
//! deck with a big video never stalls the app.

use std::cell::OnceCell;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;

use hark_decks as decks;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::decks::{blocking, root};

/// Windows tell each other when a deck brings new fonts.
pub(crate) const FONTS_CHANGED: &str = "deck-fonts-changed";

/// The faces of `family` that fontdb finds on this computer.
pub(crate) fn system_faces() -> impl Fn(&str) -> Vec<decks::FaceFile> {
    let db: OnceCell<fontdb::Database> = OnceCell::new();
    move |family| {
        let db = db.get_or_init(|| {
            let mut db = fontdb::Database::new();
            db.load_system_fonts();
            db
        });
        db.faces()
            .filter(|f| f.families.iter().any(|(name, _)| name.trim().eq_ignore_ascii_case(family)))
            .filter_map(|f| {
                let path = match &f.source {
                    fontdb::Source::File(p) | fontdb::Source::SharedFile(p, _) => p.clone(),
                    fontdb::Source::Binary(_) => return None,
                };
                Some(decks::FaceFile {
                    weight: f.weight.0,
                    style: match f.style {
                        fontdb::Style::Normal => "normal",
                        fontdb::Style::Italic => "italic",
                        fontdb::Style::Oblique => "oblique",
                    }
                    .to_owned(),
                    path,
                    index: f.index,
                })
            })
            .collect()
    }
}

/// Write the deck at `path` as a `.harkpres` file. The answer says which fonts
/// stayed behind and how many files the deck names that aren't in the file.
#[tauri::command]
pub async fn harkpres_export(app: AppHandle, path: String, deck: String) -> Result<decks::ExportReport, String> {
    let root = root(&app)?;
    blocking(move || {
        decks::export_deck(&root, &deck, &PathBuf::from(path), env!("CARGO_PKG_VERSION"), &system_faces())
            .map_err(|e| e.to_string())
    })
    .await
}

fn announce_fonts(app: &AppHandle, imported: &decks::Imported) {
    if imported.new_fonts > 0 {
        if let Err(e) = app.emit(FONTS_CHANGED, ()) {
            log::warn!("[harkpres] couldn't tell the windows about new fonts: {e}");
        }
    }
}

/// Open the `.harkpres` file at `path`: pictures and videos go into the deck
/// picture folder and fonts into the deck fonts folder.
#[tauri::command]
pub async fn harkpres_import(app: AppHandle, path: String) -> Result<decks::Imported, String> {
    let root = root(&app)?;
    let imported = blocking(move || decks::import_path(&root, &PathBuf::from(path)).map_err(|e| e.to_string())).await?;
    announce_fonts(&app, &imported);
    Ok(imported)
}

/// The same for a file dropped on the window, which has no path. The bytes
/// arrive as the raw request body, not as base64 text.
#[tauri::command(async)]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn harkpres_import_bytes(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<decks::Imported, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Hark didn't receive the file. Try dropping it again.".to_owned());
    };
    let root = root(&app)?;
    // Read where they are. A copy would hold a deck with a video in memory twice.
    let work = || decks::import_bytes(&root, bytes).map_err(|e| e.to_string());
    let imported = tokio::task::block_in_place(|| catch_unwind(AssertUnwindSafe(work)))
        .map_err(|_| "Hark's deck storage stopped unexpectedly. Try dropping the file again.")??;
    announce_fonts(&app, &imported);
    Ok(imported)
}

#[derive(Serialize)]
pub struct DeckFont {
    family: String,
    weight: u16,
    style: String,
    path: String,
}

/// The fonts that came with decks, with the file each one is in.
#[tauri::command]
pub async fn deck_fonts(app: AppHandle) -> Result<Vec<DeckFont>, String> {
    let root = root(&app)?;
    blocking(move || {
        Ok(decks::app_fonts(&root)
            .into_iter()
            .map(|(e, path)| DeckFont {
                family: e.family,
                weight: e.weight,
                style: e.style,
                path: path.to_string_lossy().into_owned(),
            })
            .collect())
    })
    .await
}
