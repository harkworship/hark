//! Moving the old single-file library into deck folders, and turning embedded
//! pictures into files in the shared picture store.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde_json::{Map, Value};

use crate::error::{DeckError, Result};
use crate::media::put_data_url;
use crate::store::{entry_of, first_duplicate, write_deck_file, write_index};

/// What `move_library` did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Moved {
    pub decks: usize,
    pub pictures: usize,
    /// Where the old file went.
    pub backup: Option<PathBuf>,
}

/// Replace every `data:image/...` string in `value` with the ref of a file in
/// the picture store. A picture Hark can't store keeps its data URL. Returns
/// how many were replaced.
pub fn externalize(root: &Path, value: &mut Value) -> usize {
    match value {
        Value::String(s) if s.starts_with("data:image/") => match put_data_url(root, s) {
            Ok(r) => {
                *s = r;
                1
            }
            Err(_) => 0,
        },
        Value::Array(items) => items.iter_mut().map(|v| externalize(root, v)).sum(),
        Value::Object(map) => map.values_mut().map(|v| externalize(root, v)).sum(),
        _ => 0,
    }
}

fn backup_path(legacy: &Path) -> PathBuf {
    let dir = legacy.parent().unwrap_or_else(|| Path::new("."));
    let plain = dir.join("presentations-library.v2.json");
    if !plain.exists() {
        return plain;
    }
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    dir.join(format!("presentations-library.v2-{stamp}.json"))
}

/// The decks in the old library file, or none when the file is missing, empty
/// or holds no decks. A file that can't be read or parsed is an error.
fn legacy_decks(legacy: &Path) -> Result<Vec<Value>> {
    let bytes = match fs::read(legacy) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(DeckError::io("read the old presentations file", e)),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Vec::new());
    }
    let mut map: Map<String, Value> =
        serde_json::from_slice(&bytes).map_err(|e| DeckError::BadLibrary(e.to_string()))?;
    Ok(match map.remove("items") {
        Some(Value::Array(items)) => items,
        _ => Vec::new(),
    })
}

/// Whether the old library file is there, so a finished move can set it aside.
pub fn legacy_exists(legacy: &Path) -> bool {
    legacy.is_file()
}

/// Set the old library file aside as `presentations-library.v2.json`.
pub fn retire_legacy(legacy: &Path) -> Result<Option<PathBuf>> {
    if !legacy.is_file() {
        return Ok(None);
    }
    let backup = backup_path(legacy);
    fs::rename(legacy, &backup).map_err(|e| DeckError::io("set the old presentations file aside", e))?;
    Ok(Some(backup))
}

/// Split the old library file into deck folders, turning every embedded
/// picture into a file. Order of work: every deck file, then the index, then
/// the old file is renamed. Nothing is deleted, and a move that stops half way
/// does it all again next time, since the index it is judged by comes last and
/// pictures that are already stored are left alone.
pub fn move_library(root: &Path, legacy: &Path) -> Result<Moved> {
    let items = legacy_decks(legacy)?;
    if items.is_empty() {
        return Ok(Moved::default());
    }
    let ids: Vec<String> = items
        .iter()
        .map(|d| d.get("id").and_then(Value::as_str).unwrap_or_default().to_owned())
        .collect();
    if let Some(i) = ids.iter().position(String::is_empty) {
        return Err(DeckError::BadLibrary(format!("deck {} has no id", i + 1)));
    }
    if let Some(id) = first_duplicate(&ids) {
        return Err(DeckError::BadLibrary(format!("two decks share the id {id}")));
    }
    let mut moved = Moved::default();
    let mut entries = Vec::with_capacity(items.len());
    for mut deck in items {
        moved.pictures += externalize(root, &mut deck);
        let id = entry_of(&deck).map_or_else(String::new, |e| e.id);
        let json = serde_json::to_string(&deck)?;
        entries.push(write_deck_file(root, &id, &json)?);
        moved.decks += 1;
    }
    write_index(root, &entries)?;
    moved.backup = retire_legacy(legacy)?;
    Ok(moved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::{media_dir, MEDIA_FOLDER};
    use crate::store::{has_index, index, load_all};
    use serde_json::json;

    const PNG: &str = "data:image/png;base64,aGk=";

    fn deck(id: &str, pic: &str) -> Value {
        json!({
            "id": id, "title": id, "updatedAt": 1,
            "master": { "background": { "type": "image", "image": { "src": pic } } },
            "slides": [{ "id": "s1", "elements": [{ "type": "image", "src": pic }, { "type": "image", "src": "asset://localhost/x.png" }] }],
        })
    }

    fn write_legacy(path: &Path, decks: &[Value]) {
        fs::write(path, json!({ "items": decks }).to_string()).unwrap();
    }

    #[test]
    fn externalize_replaces_pictures_and_dedupes_by_content() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = deck("a", PNG);
        assert_eq!(externalize(dir.path(), &mut v), 2);
        let text = v.to_string();
        assert!(!text.contains("data:image"));
        assert!(text.contains("asset://localhost/x.png"));
        assert_eq!(fs::read_dir(media_dir(dir.path())).unwrap().count(), 1);
        let mut odd = json!({ "src": "data:image/x-unknown;base64,aGk=" });
        assert_eq!(externalize(dir.path(), &mut odd), 0);
        assert_eq!(odd["src"], "data:image/x-unknown;base64,aGk=");
    }

    #[test]
    fn moves_the_library_in_order_and_keeps_the_old_file_as_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("presentations-library.json");
        write_legacy(&legacy, &[deck("b", PNG), deck("a", PNG)]);
        let moved = move_library(dir.path(), &legacy).unwrap();
        assert_eq!((moved.decks, moved.pictures), (2, 4));
        assert!(!legacy.exists());
        assert!(dir.path().join("presentations-library.v2.json").is_file());
        let ids: Vec<_> = index(dir.path()).into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["b", "a"]);
        let loaded = load_all(dir.path()).unwrap();
        assert_eq!(loaded.decks.len(), 2);
        assert!(loaded.decks.iter().all(|t| t.contains(MEDIA_FOLDER) && !t.contains("data:image")));
    }

    #[test]
    fn a_move_that_stops_half_way_is_redone_and_the_old_file_is_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("presentations-library.json");
        // The second deck has no id, so the move stops before it writes anything.
        write_legacy(&legacy, &[deck("a", PNG), json!({ "title": "no id" })]);
        assert!(move_library(dir.path(), &legacy).is_err());
        assert!(legacy.is_file() && !has_index(dir.path()));

        // A deck that fails to write half way: a file sits where its folder goes.
        write_legacy(&legacy, &[deck("a", PNG), deck("b", PNG)]);
        fs::create_dir_all(dir.path().join("decks")).unwrap();
        fs::write(dir.path().join("decks/b"), "in the way").unwrap();
        assert!(move_library(dir.path(), &legacy).is_err());
        assert!(legacy.is_file(), "the old file stays until every deck is written");
        assert!(!has_index(dir.path()), "no index means the move is not finished");

        fs::remove_file(dir.path().join("decks/b")).unwrap();
        let moved = move_library(dir.path(), &legacy).unwrap();
        assert_eq!(moved.decks, 2);
        assert!(has_index(dir.path()) && !legacy.exists());
        assert_eq!(fs::read_dir(media_dir(dir.path())).unwrap().count(), 1);
    }

    /// One of two decks with the same id would write over the other.
    #[test]
    fn two_decks_with_one_id_stop_the_move_before_either_is_written() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("presentations-library.json");
        write_legacy(&legacy, &[deck("a", PNG), deck("b", PNG), deck("a", PNG)]);
        let why = move_library(dir.path(), &legacy).unwrap_err();
        assert!(matches!(&why, DeckError::BadLibrary(told) if told.ends_with("id a")), "{why:?}");
        assert!(legacy.is_file() && !has_index(dir.path()));
        assert!(!dir.path().join("decks").exists());
    }

    #[test]
    fn nothing_to_move_leaves_everything_alone() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("presentations-library.json");
        assert_eq!(move_library(dir.path(), &legacy).unwrap(), Moved::default());
        write_legacy(&legacy, &[]);
        assert_eq!(move_library(dir.path(), &legacy).unwrap(), Moved::default());
        assert!(legacy.is_file() && !has_index(dir.path()));
    }

    #[test]
    fn an_existing_backup_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("presentations-library.json");
        fs::write(dir.path().join("presentations-library.v2.json"), "first").unwrap();
        write_legacy(&legacy, &[deck("a", PNG)]);
        move_library(dir.path(), &legacy).unwrap();
        assert_eq!(fs::read_to_string(dir.path().join("presentations-library.v2.json")).unwrap(), "first");
        assert!(!legacy.exists());
    }
}
