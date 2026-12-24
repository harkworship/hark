//! Deck folders: `decks/index.json` and `decks/<id>/deck.json`.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{DeckError, Result};
use crate::fsx::write_atomic;

/// One line of metadata per deck, so a library can list decks without opening them.
/// The order of the lines is the order of the library.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexEntry {
    pub id: String,
    pub title: String,
    pub slide_count: usize,
    pub updated_at: u64,
    /// `source.kind` of the deck, such as `pptx` for one rendered with `PowerPoint`.
    pub source: Option<String>,
    /// Id of the first slide.
    pub cover: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct IndexFile {
    #[serde(default)]
    decks: Vec<IndexEntry>,
}

/// A deck folder whose deck.json couldn't be read. It is left on disk untouched.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Skipped {
    pub id: String,
    /// The deck's name at its last save, when the index still has it.
    pub title: Option<String>,
}

/// What `load_all` found.
#[derive(Debug, Default)]
pub struct Loaded {
    /// Each deck's JSON as it was saved, in library order.
    pub decks: Vec<String>,
    pub skipped: Vec<Skipped>,
}

/// Index writes take turns, so two saves never read the same old index.
static INDEX_LOCK: Mutex<()> = Mutex::new(());

pub fn decks_dir(root: &Path) -> PathBuf {
    root.join("decks")
}

fn index_path(root: &Path) -> PathBuf {
    decks_dir(root).join("index.json")
}

/// Whether `decks/index.json` exists. It is written last when the old library
/// is moved over, so a half-finished move reads as no.
pub fn has_index(root: &Path) -> bool {
    index_path(root).is_file()
}

pub(crate) fn deck_dir(root: &Path, id: &str) -> Result<PathBuf> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok {
        Ok(decks_dir(root).join(id))
    } else {
        Err(DeckError::BadId)
    }
}

pub(crate) fn entry_of(deck: &Value) -> Option<IndexEntry> {
    let slides = deck.get("slides").and_then(Value::as_array);
    Some(IndexEntry {
        id: deck.get("id")?.as_str()?.to_owned(),
        title: deck.get("title").and_then(Value::as_str).unwrap_or("Untitled").to_owned(),
        slide_count: slides.map_or(0, Vec::len),
        updated_at: deck.get("updatedAt").and_then(Value::as_u64).unwrap_or(0),
        source: deck.pointer("/source/kind").and_then(Value::as_str).map(str::to_owned),
        cover: slides
            .and_then(|s| s.first())
            .and_then(|s| s.get("id"))
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

fn read_index(root: &Path) -> Vec<IndexEntry> {
    fs::read(index_path(root))
        .ok()
        .and_then(|b| serde_json::from_slice::<IndexFile>(&b).ok())
        .map_or_else(Vec::new, |f| f.decks)
}

pub(crate) fn write_index(root: &Path, decks: &[IndexEntry]) -> Result<()> {
    let bytes = serde_json::to_vec(&serde_json::json!({ "version": 1, "decks": decks }))?;
    write_atomic(&index_path(root), &bytes)
}

/// The index as saved, or an empty list when there is none.
pub fn index(root: &Path) -> Vec<IndexEntry> {
    read_index(root)
}

/// Write one deck's file, atomically, and say what its index line is. The
/// index is not touched. `json` must be a deck whose `id` is `id`.
pub(crate) fn write_deck_file(root: &Path, id: &str, json: &str) -> Result<IndexEntry> {
    let dir = deck_dir(root, id)?;
    let value: Value = serde_json::from_str(json)?;
    let entry = entry_of(&value).filter(|e| e.id == id).ok_or(DeckError::BadId)?;
    write_atomic(&dir.join("deck.json"), json.as_bytes())?;
    Ok(entry)
}

/// Write one deck and its index line.
pub fn write_deck(root: &Path, id: &str, json: &str) -> Result<()> {
    let entry = write_deck_file(root, id, json)?;
    commit_index(root, vec![entry], &[], None)
}

/// Remove a deck's folder. A deck that isn't there is fine. The index is not touched.
pub(crate) fn remove_deck_dir(root: &Path, id: &str) -> Result<()> {
    let dir = deck_dir(root, id)?;
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(DeckError::io("delete a deck", e)),
    }
}

/// Remove a deck's folder and its index line.
pub fn delete_deck(root: &Path, id: &str) -> Result<()> {
    remove_deck_dir(root, id)?;
    commit_index(root, Vec::new(), &[id.to_owned()], None)
}

/// Apply changes to the index in one write: `updated` lines replace or join
/// the ones with the same id, `removed` ids go, and `order`, when given, puts
/// the library in that order (ids it doesn't name keep their place after).
pub fn commit_index(root: &Path, updated: Vec<IndexEntry>, removed: &[String], order: Option<&[String]>) -> Result<()> {
    let _guard = INDEX_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let before = read_index(root);
    let mut entries = before.clone();
    entries.retain(|e| !removed.contains(&e.id));
    for entry in updated {
        match entries.iter_mut().find(|e| e.id == entry.id) {
            Some(slot) => *slot = entry,
            None => entries.push(entry),
        }
    }
    if let Some(order) = order {
        entries = ordered(entries, order);
    }
    if entries != before || !has_index(root) {
        write_index(root, &entries)?;
    }
    Ok(())
}

/// `entries` in the order of `order`, with the ones it leaves out kept after, in their own order.
fn ordered(entries: Vec<IndexEntry>, order: &[String]) -> Vec<IndexEntry> {
    let mut rest = entries;
    let mut out = Vec::with_capacity(rest.len());
    for id in order {
        if let Some(at) = rest.iter().position(|e| &e.id == id) {
            out.push(rest.remove(at));
        }
    }
    out.extend(rest);
    out
}

/// Read every deck folder, in the order of the index. The index is rewritten
/// from what was found if it differs and every folder loaded, so a lost or
/// stale index heals itself. A folder that can't be read is skipped and left alone.
pub fn load_all(root: &Path) -> Result<Loaded> {
    let mut loaded = Loaded::default();
    let read = match fs::read_dir(decks_dir(root)) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(loaded),
        Err(e) => return Err(DeckError::io("read the decks folder", e)),
    };
    let mut dirs: Vec<_> = read.filter_map(std::result::Result::ok).collect();
    dirs.sort_by_key(fs::DirEntry::file_name);
    let mut found: Vec<(String, IndexEntry)> = Vec::new();
    let known = read_index(root);
    for dir in dirs {
        let name = dir.file_name().to_string_lossy().into_owned();
        // A folder with no deck.json never held a saved deck. A first save cut
        // short leaves one with only deck.json.tmp. It isn't a deck that failed
        // to load, so it doesn't block saving or count as skipped.
        if !dir.path().is_dir() || !dir.path().join("deck.json").exists() {
            continue;
        }
        let parsed = fs::read_to_string(dir.path().join("deck.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok().map(|v| (text, v)))
            .and_then(|(text, v)| entry_of(&v).filter(|e| e.id == name).map(|e| (text, e)));
        match parsed {
            Some((text, entry)) => found.push((text, entry)),
            None => {
                let title = known.iter().find(|e| e.id == name).map(|e| e.title.clone());
                loaded.skipped.push(Skipped { id: name, title });
            }
        }
    }
    let (texts, entries): (Vec<_>, Vec<_>) = found.into_iter().unzip();
    let mut pairs: Vec<_> = texts.into_iter().zip(entries).collect();
    let rank = |id: &str| known.iter().position(|e| e.id == id).unwrap_or(usize::MAX);
    pairs.sort_by_key(|(_, e)| rank(&e.id));
    let (texts, entries): (Vec<_>, Vec<_>) = pairs.into_iter().unzip();
    loaded.decks = texts;
    if loaded.skipped.is_empty() {
        let _guard = INDEX_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if read_index(root) != entries {
            write_index(root, &entries)?;
        }
    }
    Ok(loaded)
}

/// What `write_many` did.
#[derive(Debug, Default)]
pub struct Saved {
    /// Decks that didn't save, each with the reason in words. The others did.
    pub failed: Vec<(String, String)>,
    /// Why the index couldn't be written, if it couldn't. Deck files that were written stay.
    pub index_error: Option<String>,
}

/// Write the decks that changed, remove the ones that were deleted and put the
/// index in `order`. One deck that won't save never holds back the others.
pub fn write_many(root: &Path, saves: &[(String, String)], deletes: &[String], order: &[String]) -> Saved {
    let mut out = Saved::default();
    let mut entries = Vec::with_capacity(saves.len());
    for (id, json) in saves {
        match write_deck_file(root, id, json) {
            Ok(entry) => entries.push(entry),
            Err(e) => out.failed.push((id.clone(), e.to_string())),
        }
    }
    let mut removed = Vec::with_capacity(deletes.len());
    for id in deletes {
        match remove_deck_dir(root, id) {
            Ok(()) => removed.push(id.clone()),
            Err(e) => out.failed.push((id.clone(), e.to_string())),
        }
    }
    if let Err(e) = commit_index(root, entries, &removed, Some(order)) {
        out.index_error = Some(e.to_string());
    }
    out
}

/// Ids in `ids` that appear twice, which a library must not hold.
pub(crate) fn first_duplicate(ids: &[String]) -> Option<&String> {
    let mut seen = HashSet::new();
    ids.iter().find(|id| !seen.insert(id.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn deck(id: &str, title: &str, slides: usize) -> String {
        let slides: Vec<_> = (0..slides).map(|i| json!({ "id": format!("s{i}") })).collect();
        json!({ "id": id, "title": title, "updatedAt": 42, "slides": slides, "source": { "kind": "pptx" } }).to_string()
    }

    #[test]
    fn index_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        write_deck(dir.path(), "a", &deck("a", "Easter", 3)).unwrap();
        write_deck(dir.path(), "b", &deck("b", "Hymns", 1)).unwrap();
        write_deck(dir.path(), "a", &deck("a", "Easter 2", 4)).unwrap();
        let idx = index(dir.path());
        assert_eq!(idx.len(), 2);
        assert_eq!(
            idx[0],
            IndexEntry {
                id: "a".into(),
                title: "Easter 2".into(),
                slide_count: 4,
                updated_at: 42,
                source: Some("pptx".into()),
                cover: Some("s0".into()),
            }
        );
        assert_eq!(load_all(dir.path()).unwrap().decks.len(), 2);
        delete_deck(dir.path(), "a").unwrap();
        assert_eq!(index(dir.path()).len(), 1);
        assert!(!decks_dir(dir.path()).join("a").exists());
        delete_deck(dir.path(), "a").unwrap();
    }

    #[test]
    fn a_failed_write_keeps_the_old_deck() {
        let dir = tempfile::tempdir().unwrap();
        write_deck(dir.path(), "a", &deck("a", "Old", 1)).unwrap();
        // A folder where the temp file goes makes the write fail.
        fs::create_dir(decks_dir(dir.path()).join("a").join("deck.json.tmp")).unwrap();
        assert!(write_deck(dir.path(), "a", &deck("a", "New", 1)).is_err());
        let text = fs::read_to_string(decks_dir(dir.path()).join("a").join("deck.json")).unwrap();
        assert!(text.contains("Old"));
        assert_eq!(index(dir.path())[0].title, "Old");
    }

    #[test]
    fn rejects_bad_ids_and_mismatched_decks() {
        let dir = tempfile::tempdir().unwrap();
        let long = "a".repeat(65);
        for id in ["../x", "", ".", "..", "a/b", "a\\b", "C:x", "a b", &long] {
            assert!(matches!(write_deck(dir.path(), id, &deck(id, "t", 1)), Err(DeckError::BadId)), "{id}");
            assert!(matches!(delete_deck(dir.path(), id), Err(DeckError::BadId)), "{id}");
        }
        assert!(matches!(write_deck(dir.path(), "a", &deck("b", "t", 1)), Err(DeckError::BadId)));
        assert!(write_deck(dir.path(), "a", "not json").is_err());
        assert!(!decks_dir(dir.path()).join("a").exists());
    }

    #[test]
    fn load_returns_library_order_and_heals_the_index() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["a", "b", "c"] {
            write_deck(dir.path(), id, &deck(id, id, 1)).unwrap();
        }
        let order = ["c".to_owned(), "a".to_owned(), "b".to_owned()];
        commit_index(dir.path(), Vec::new(), &[], Some(&order)).unwrap();
        let ids = |l: &Loaded| l.decks.iter().map(|t| serde_json::from_str::<Value>(t).unwrap()["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(ids(&load_all(dir.path()).unwrap()), ["c", "a", "b"]);
        // A deck saved again keeps its place, and one the order doesn't name goes after.
        write_deck(dir.path(), "c", &deck("c", "c", 2)).unwrap();
        write_deck(dir.path(), "d", &deck("d", "d", 1)).unwrap();
        commit_index(dir.path(), Vec::new(), &[], Some(&["b".to_owned(), "c".to_owned()])).unwrap();
        assert_eq!(index(dir.path()).into_iter().map(|e| e.id).collect::<Vec<_>>(), ["b", "c", "a", "d"]);
        assert_eq!(ids(&load_all(dir.path()).unwrap()), ["b", "c", "a", "d"]);
        delete_deck(dir.path(), "d").unwrap();
        fs::remove_file(index_path(dir.path())).unwrap();
        assert_eq!(ids(&load_all(dir.path()).unwrap()), ["a", "b", "c"]);
        assert_eq!(index(dir.path()).len(), 3);
    }

    #[test]
    fn an_unreadable_deck_is_skipped_untouched_and_blocks_no_other() {
        let dir = tempfile::tempdir().unwrap();
        write_deck(dir.path(), "a", &deck("a", "A", 1)).unwrap();
        let broken = decks_dir(dir.path()).join("broken");
        fs::create_dir_all(&broken).unwrap();
        fs::write(broken.join("deck.json"), "{oops").unwrap();
        let loaded = load_all(dir.path()).unwrap();
        assert_eq!(loaded.decks.len(), 1);
        assert_eq!(loaded.skipped, [Skipped { id: "broken".into(), title: None }]);
        assert_eq!(fs::read_to_string(broken.join("deck.json")).unwrap(), "{oops");
        // Saving another deck leaves the broken one alone.
        write_deck(dir.path(), "b", &deck("b", "B", 1)).unwrap();
        assert_eq!(fs::read_to_string(broken.join("deck.json")).unwrap(), "{oops");
    }

    #[test]
    fn an_unreadable_deck_keeps_its_place_in_the_order() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["c", "b", "a"] {
            write_deck(dir.path(), id, &deck(id, id, 1)).unwrap();
        }
        let order = index(dir.path());
        assert_eq!(order.len(), 3);
        let file = decks_dir(dir.path()).join("b").join("deck.json");
        fs::write(&file, "{oops").unwrap();
        // The index still knows the title, so the operator can be told which deck it is.
        assert_eq!(load_all(dir.path()).unwrap().skipped, [Skipped { id: "b".into(), title: Some("b".into()) }]);
        assert_eq!(index(dir.path()), order);
    }

    #[test]
    fn a_first_save_cut_short_is_not_a_skipped_deck() {
        let dir = tempfile::tempdir().unwrap();
        write_deck(dir.path(), "a", &deck("a", "A", 1)).unwrap();
        let half = decks_dir(dir.path()).join("half");
        fs::create_dir_all(&half).unwrap();
        fs::write(half.join("deck.json.tmp"), "{\"id\":\"ha").unwrap();
        let loaded = load_all(dir.path()).unwrap();
        assert_eq!(loaded.decks.len(), 1);
        assert_eq!(loaded.skipped, []);
    }

    #[test]
    fn write_many_saves_deletes_orders_and_reports_each_failure() {
        let dir = tempfile::tempdir().unwrap();
        write_deck(dir.path(), "old", &deck("old", "Old", 1)).unwrap();
        let saves = vec![
            ("a".to_owned(), deck("a", "A", 1)),
            ("bad".to_owned(), deck("other", "B", 1)),
            ("b".to_owned(), deck("b", "B", 2)),
        ];
        let order: Vec<String> = ["b", "a"].iter().map(|s| (*s).to_owned()).collect();
        let result = write_many(dir.path(), &saves, &["old".to_owned()], &order);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].0, "bad");
        assert!(result.index_error.is_none());
        let ids: Vec<_> = index(dir.path()).into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["b", "a"]);
        assert!(!decks_dir(dir.path()).join("old").exists());
        // Only the order changed: no deck file is rewritten.
        let before = fs::metadata(decks_dir(dir.path()).join("a/deck.json")).unwrap().modified().unwrap();
        write_many(dir.path(), &[], &[], &["a".to_owned(), "b".to_owned()]);
        let after = fs::metadata(decks_dir(dir.path()).join("a/deck.json")).unwrap().modified().unwrap();
        assert_eq!(before, after);
        assert_eq!(index(dir.path())[0].id, "a");
    }

    #[test]
    fn no_decks_folder_loads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = load_all(dir.path()).unwrap();
        assert!(loaded.decks.is_empty() && loaded.skipped.is_empty());
        assert!(!has_index(dir.path()));
    }
}
