//! `.harkpres` files and the fonts that come with decks. The container work is
//! in the `hark-decks` crate. Each command runs on a blocking thread, so a
//! deck with a big video never stalls the app.

use std::cell::OnceCell;
use std::path::PathBuf;

use hark_decks as decks;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};

use super::decks::{blocking, root};
use super::upload::{body_bytes, in_place};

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
pub async fn harkpres_export<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    deck: String,
) -> Result<decks::ExportReport, String> {
    let root = root(&app)?;
    blocking(move || {
        decks::export_deck(&root, &deck, &PathBuf::from(path), env!("CARGO_PKG_VERSION"), &system_faces())
            .map_err(|e| e.to_string())
    })
    .await
}

fn announce_fonts<R: Runtime>(app: &AppHandle<R>, imported: &decks::Imported) {
    if imported.new_fonts > 0 {
        if let Err(e) = app.emit(FONTS_CHANGED, ()) {
            log::warn!("[harkpres] couldn't tell the windows about new fonts: {e}");
        }
    }
}

/// Open the `.harkpres` file at `path`: pictures and videos go into the deck
/// picture folder and fonts into the deck fonts folder.
#[tauri::command]
pub async fn harkpres_import<R: Runtime>(app: AppHandle<R>, path: String) -> Result<decks::Imported, String> {
    let root = root(&app)?;
    let imported = blocking(move || decks::import_path(&root, &PathBuf::from(path)).map_err(|e| e.to_string())).await?;
    announce_fonts(&app, &imported);
    Ok(imported)
}

/// The same for a file dropped on the window, which has no path. The bytes
/// arrive as the raw request body, not as base64 text.
#[tauri::command(async)]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn harkpres_import_bytes<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<decks::Imported, String> {
    let bytes = body_bytes(request.body())?;
    let root = root(&app)?;
    let imported = in_place("Hark's deck storage stopped unexpectedly. Try dropping the file again.", || {
        decks::import_bytes(&root, bytes).map_err(|e| e.to_string())
    })?;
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
pub async fn deck_fonts<R: Runtime>(app: AppHandle<R>) -> Result<Vec<DeckFont>, String> {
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

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};
    use tauri::http::HeaderMap;
    use tauri::ipc::InvokeBody;

    use super::*;
    use crate::test_app::{send, Hark};

    const FACE: &[u8] = include_bytes!("../../crates/decks/tests/fixtures/HarkTestSans.ttf");

    /// Reads the fonts of the computer the tests run on, so it says nothing on one with none.
    #[test]
    fn a_font_of_this_computer_is_found_however_the_deck_writes_its_name() {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let in_a_file = |f: &&fontdb::FaceInfo| !matches!(f.source, fontdb::Source::Binary(_));
        let Some(face) = db.faces().find(in_a_file) else { return };
        let name = face.families[0].0.trim();
        let faces = system_faces();
        let files = |name: &str| faces(name).into_iter().map(|f| (f.path, f.index)).collect::<Vec<_>>();
        let found = files(name);
        assert!(!found.is_empty(), "{name}");
        assert_eq!(files(&name.to_ascii_uppercase()), found, "{name}");
        assert_eq!(files(&name.to_ascii_lowercase()), found, "{name}");
        assert!(files("No Such Font").is_empty());
    }

    fn drop_in(hark: &Hark, file: InvokeBody) -> Result<Value, Value> {
        send(&hark.main, "harkpres_import_bytes", file, HeaderMap::default())
    }

    /// A deck with one picture and one font, saved as a file by the computer it was made on.
    fn shared_deck(hark: &Hark) -> (String, String) {
        let fonts = decks::fonts_dir(&hark.folder);
        std::fs::create_dir_all(&fonts).unwrap();
        std::fs::write(fonts.join("sans.ttf"), FACE).unwrap();
        let face = json!([{ "family": "Hark Test Sans", "weight": 400, "style": "normal", "file": "sans.ttf" }]);
        std::fs::write(fonts.join("index.json"), face.to_string()).unwrap();
        let picture = json!({ "urls": ["data:image/png;base64,aGk="] });
        let stored = hark.ask("media_from_data_urls", picture).unwrap()[0].as_str().unwrap().to_owned();

        let path = hark.folder.join("Sunday.harkpres").to_string_lossy().into_owned();
        let gone = "deck-media/0123456789abcdef.png";
        let words = json!({ "type": "text", "fontFamily": "Hark Test Sans" });
        let pictures = [&*stored, gone].map(|src| json!({ "type": "image", "src": src }));
        let slides = json!([{ "id": "s1", "elements": [words, pictures[0], pictures[1]] }]);
        let deck = json!({ "id": "a", "title": "Sunday", "slides": slides }).to_string();
        let report = hark.ask("harkpres_export", json!({ "path": path, "deck": deck })).unwrap();
        assert_eq!(report, json!({ "fontsPacked": ["Hark Test Sans"], "fontsLeftOut": [], "missing": 1 }));
        (path, stored)
    }

    #[test]
    fn a_shared_deck_opens_with_its_picture_and_font_on_another_computer() {
        let made_on = Hark::new();
        let (path, picture) = shared_deck(&made_on);
        let hark = Hark::new();
        let fonts = hark.listen(FONTS_CHANGED);
        let opened = hark.ask("harkpres_import", json!({ "path": path })).unwrap();
        let deck: Value = serde_json::from_str(opened["deck"].as_str().unwrap()).unwrap();
        assert_eq!(deck["slides"][0]["elements"][1]["src"], picture);
        assert_eq!(std::fs::read(hark.folder.join(&picture)).unwrap(), b"hi");
        assert_eq!((&opened["fonts"], &opened["newFonts"]), (&json!(["Hark Test Sans"]), &json!(1)));
        assert_eq!(fonts.so_far().len(), 1, "the other windows load the font");

        let kept = hark.ask("deck_fonts", json!({})).unwrap();
        assert_eq!((&kept[0]["family"], &kept[0]["weight"], &kept[0]["style"]), (&json!("Hark Test Sans"), &json!(400), &json!("normal")));
        assert_eq!(std::fs::read(kept[0]["path"].as_str().unwrap()).unwrap(), FACE);

        // Dropped on the window it opens the same, and its font is already here.
        let dropped = drop_in(&hark, InvokeBody::Raw(std::fs::read(&path).unwrap())).unwrap();
        assert_eq!((&dropped["deck"], &dropped["newFonts"]), (&opened["deck"], &json!(0)));
        assert!(fonts.so_far().is_empty());
        drop(hark);
        let hark = Hark::new();
        let fonts = hark.listen(FONTS_CHANGED);
        drop_in(&hark, InvokeBody::Raw(std::fs::read(&path).unwrap())).unwrap();
        assert_eq!(fonts.so_far().len(), 1);
    }

    #[test]
    fn a_file_that_can_not_be_opened_says_why() {
        let hark = Hark::new();
        let not_a_deck = drop_in(&hark, InvokeBody::Raw(b"hello".to_vec())).unwrap_err();
        assert_eq!(not_a_deck, decks::DeckError::NotADeck.to_string());
        let empty_handed = drop_in(&hark, InvokeBody::Json(json!({}))).unwrap_err();
        assert_eq!(empty_handed, "Hark didn't receive the file. Try dropping it again.");
        let path = hark.folder.join("gone.harkpres");
        let gone = hark.ask("harkpres_import", json!({ "path": path })).unwrap_err();
        assert!(gone.as_str().unwrap().contains("gone.harkpres"), "{gone}");
        let nowhere = hark.folder.join("no-folder").join("a.harkpres");
        hark.ask("harkpres_export", json!({ "path": nowhere, "deck": "{}" })).unwrap_err();
    }
}
