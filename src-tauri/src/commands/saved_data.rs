#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Runtime, State};
use tauri_plugin_store::StoreExt;

/// Check that a saved data file parses before tauri-plugin-store opens it.
///
/// The plugin ignores a file it cannot parse and opens an empty store, and the
/// next save would then write over the operator's data. This runs first. A
/// file that does not parse is copied next to itself with a `.corrupt` name,
/// and the error tells the frontend not to open the store, so nothing saves
/// over it. A missing or empty file is fine: the store starts empty as normal.
#[tauri::command(async)]
pub fn check_saved_file<R: Runtime>(app: AppHandle<R>, name: String) -> Result<(), String> {
    check_file(&store_path(&app, &name)?, now_ms())
}

/// Where a store file lives. Only plain names from the app's own stores, never a path.
fn store_path<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err(format!("Not a saved data file name: {name}"));
    }
    tauri_plugin_store::resolve_store_path(app, name).map_err(|e| e.to_string())
}

/// Keep a copy of a saved data file that parses but holds nothing the
/// frontend can use, before the frontend writes over it. The copy goes to
/// `<file>.corrupt`, as for a file that does not parse. A missing file needs
/// no copy.
#[tauri::command(async)]
pub fn keep_saved_copy<R: Runtime>(app: AppHandle<R>, name: String) -> Result<(), String> {
    copy_file(&store_path(&app, &name)?, now_ms())
}

/// The order number of the last value written to each key of each store.
#[derive(Default)]
pub struct SaveOrder(Mutex<HashMap<(String, String), f64>>);

impl SaveOrder {
    /// Run `write` only when `order` is above the last one written to this
    /// key, so an older value that lands late never replaces a newer one.
    /// Returns the order number the key holds after the call: `order` when
    /// `write` ran, or the higher number that kept it from running.
    fn write_if_newer(&self, name: &str, key: &str, order: f64, write: impl FnOnce()) -> f64 {
        let mut last = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let slot = (name.to_owned(), key.to_owned());
        if let Some(&held) = last.get(&slot).filter(|&&l| order <= l) {
            return held;
        }
        write();
        last.insert(slot, order);
        order
    }

    /// The order number the key holds, or 0 when nothing was written to it.
    fn held(&self, name: &str, key: &str) -> f64 {
        let last = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        last.get(&(name.to_owned(), key.to_owned())).copied().unwrap_or(0.0)
    }
}

/// The order number of the last value set to a key since Hark started. A
/// reloaded page numbers past it, so a set it sends before hearing back from
/// any other, as one sent while the page reloads, is not dropped when the
/// clock was set back since the last one.
#[tauri::command]
pub fn saved_order(order_state: State<'_, SaveOrder>, name: String, key: String) -> f64 {
    order_state.held(&name, &key)
}

/// Set one key in a store the frontend has open, unless a value with a
/// higher `order` was already written to it. The file is written a moment later.
///
/// The store plugin runs each set as its own async command, so two sets can
/// land in either order, and a set sent just before a reload can land after
/// the reloaded page's set. The frontend numbers each value with a number
/// that only grows, across reloads too, and this drops the older one.
/// Returns the order number the key holds after the call. A number above
/// `order` means the value was dropped. That number outlives a page reload,
/// so a page whose clock is behind the last one can number past it and set
/// again. `order` must be a whole number: a fraction can be read back one step
/// high, which looks like a higher save.
#[tauri::command]
pub fn set_saved_value<R: Runtime>(
    app: AppHandle<R>,
    order_state: State<'_, SaveOrder>,
    name: String,
    key: String,
    value: serde_json::Value,
    order: f64,
) -> Result<f64, String> {
    store_path(&app, &name)?;
    if !order.is_finite() {
        return Err(format!("Not a save order: {order}"));
    }
    let store = app.get_store(&name).ok_or_else(|| format!("{name} is not open"))?;
    let held = order_state.write_if_newer(&name, &key, order, || store.set(key.clone(), value));
    // The page may be gone before it can ask for a save.
    crate::saved_files::save_soon(&app, &name);
    Ok(held)
}

fn copy_file(path: &Path, now: u128) -> Result<(), String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    let copy = keep_copy(path, &bytes, now)
        .map_err(|e| format!("{} could not be copied: {e}", path.display()))?;
    log::warn!("[saved-data] {} holds nothing usable. Copy kept at {}", path.display(), copy.display());
    Ok(())
}

/// Read one key from a saved data file without the store plugin, for code
/// that runs before the frontend has checked the file. A missing or
/// unreadable file gives `None` and is left as it is.
pub fn read_saved_value<R: Runtime>(app: &AppHandle<R>, name: &str, key: &str) -> Option<serde_json::Value> {
    let path = tauri_plugin_store::resolve_store_path(app, name).ok()?;
    read_key(&path, key)
}

fn read_key(path: &Path, key: &str) -> Option<serde_json::Value> {
    let bytes = std::fs::read(path).ok()?;
    let mut map = serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&bytes).ok()?;
    map.remove(key)
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

/// The check itself. `now` names a second copy when `<file>.corrupt` already
/// holds a different file.
fn check_file(path: &Path, now: u128) -> Result<(), String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    // A write cut off by a crash or a full disk left nothing, in a Hark from before
    // `saved_files.rs`. There is nothing in it to keep, so it counts as missing and the store starts empty.
    if bytes.iter().all(u8::is_ascii_whitespace) {
        log::warn!("[saved-data] {} was empty, so it starts again", path.display());
        return Ok(());
    }
    // The plugin reads a store as one JSON object of keys to values.
    let Err(parse) = serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&bytes)
    else {
        return Ok(());
    };
    let copy = keep_copy(path, &bytes, now)
        .map_err(|e| format!("{} does not parse ({parse}) and could not be copied: {e}", path.display()))?;
    log::error!("[saved-data] {} does not parse: {parse}. Copy kept at {}", path.display(), copy.display());
    Err(format!(
        "{} does not parse ({parse}). It was not loaded, and a copy is kept at {}",
        path.display(),
        copy.display()
    ))
}

/// Copy the unreadable file to `<file>.corrupt`, or reuse that copy if it
/// holds the same bytes. An older, different copy is never overwritten: the
/// new one gets a timestamp instead.
fn keep_copy(path: &Path, bytes: &[u8], now: u128) -> std::io::Result<PathBuf> {
    let with_suffix = |suffix: &str| {
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(suffix);
        path.with_file_name(name)
    };
    let plain = with_suffix(".corrupt");
    let target = match std::fs::read(&plain) {
        Ok(existing) if existing == bytes => return Ok(plain),
        Ok(_) => with_suffix(&format!(".{now}.corrupt")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => plain,
        Err(e) => return Err(e),
    };
    // create_new refuses to replace a file that is already there.
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .and_then(|mut f| std::io::Write::write_all(&mut f, bytes))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::test_app::Hark;

    /// A fresh folder for one test.
    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hark-saved-data-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_older_value_never_replaces_a_newer_one() {
        let order = SaveOrder::default();
        let mut written = Vec::new();
        let mut set =
            |name, key, n, label| order.write_if_newer(name, key, n, || written.push(label));
        assert_eq!(set("desks.json", "saved", 20.0, "new"), 20.0);
        // Sent before the one above, but landed after it.
        assert_eq!(set("desks.json", "saved", 10.0, "old"), 20.0);
        assert_eq!(set("desks.json", "saved", 20.0, "same"), 20.0);
        // Other keys and files keep their own order.
        assert_eq!(set("desks.json", "other", 5.0, "other key"), 5.0);
        assert_eq!(set("settings.json", "saved", 5.0, "other file"), 5.0);
        assert_eq!(set("desks.json", "saved", 20.5, "newer"), 20.5);
        assert_eq!(written, ["new", "other key", "other file", "newer"]);
    }

    #[test]
    fn a_dropped_value_hears_the_number_that_beat_it() {
        // A page from before a reload numbered its last set from a clock that
        // has since been set back. The reloaded page starts lower.
        let order = SaveOrder::default();
        let mut written = Vec::new();
        let mut set =
            |n, label| order.write_if_newer("desks.json", "saved", n, || written.push(label));
        assert_eq!(set(1_000.0, "old page"), 1_000.0);
        let held = set(400.0, "new page");
        assert_eq!(held, 1_000.0);
        // Numbered past what it heard, the set goes in.
        assert_eq!(set(held + 0.001, "again"), held + 0.001);
        assert_eq!(written, ["old page", "again"]);
        assert_eq!(order.held("desks.json", "saved"), held + 0.001);
        assert_eq!(order.held("desks.json", "other"), 0.0);
    }

    #[test]
    fn a_missing_or_valid_file_is_fine() {
        let dir = dir("valid");
        let file = dir.join("schedule.json");
        assert!(check_file(&file, 1).is_ok());
        std::fs::write(&file, br#"{"items":[]}"#).unwrap();
        assert!(check_file(&file, 1).is_ok());
        assert!(!dir.join("schedule.json.corrupt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_corrupt_file_is_refused_and_copied_without_replacing_an_older_copy() {
        let dir = dir("corrupt");
        let file = dir.join("schedule.json");
        std::fs::write(&file, br#"{"items":[{"id":"a"#).unwrap();

        let error = check_file(&file, 1).unwrap_err();
        assert!(error.contains("schedule.json.corrupt"), "{error}");
        assert_eq!(std::fs::read(dir.join("schedule.json.corrupt")).unwrap(), br#"{"items":[{"id":"a"#);
        // The original stays where it was, untouched.
        assert_eq!(std::fs::read(&file).unwrap(), br#"{"items":[{"id":"a"#);

        // The same bytes on the next launch reuse the copy.
        assert!(check_file(&file, 2).is_err());
        assert!(!dir.join("schedule.json.2.corrupt").exists());

        // Different bad bytes keep the older copy and get a timestamp.
        std::fs::write(&file, b"[1, 2").unwrap();
        let error = check_file(&file, 3).unwrap_err();
        assert!(error.contains("schedule.json.3.corrupt"), "{error}");
        assert_eq!(std::fs::read(dir.join("schedule.json.corrupt")).unwrap(), br#"{"items":[{"id":"a"#);
        assert_eq!(std::fs::read(dir.join("schedule.json.3.corrupt")).unwrap(), b"[1, 2");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_key_is_read_from_disk_and_a_corrupt_file_is_left_alone() {
        let dir = dir("read-key");
        let file = dir.join("settings.json");
        assert_eq!(read_key(&file, "aiAcceleration"), None);

        std::fs::write(&file, br#"{"aiAcceleration":"cpu","gain":1.5}"#).unwrap();
        assert_eq!(read_key(&file, "aiAcceleration"), Some(serde_json::json!("cpu")));
        assert_eq!(read_key(&file, "missing"), None);

        std::fs::write(&file, br#"{"aiAccel"#).unwrap();
        assert_eq!(read_key(&file, "aiAcceleration"), None);
        // Nothing was written over it, so check_saved_file can still keep a copy.
        assert_eq!(std::fs::read(&file).unwrap(), br#"{"aiAccel"#);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_empty_file_counts_as_missing() {
        let dir = dir("empty");
        let file = dir.join("desks.json");
        for bytes in [&b""[..], b" \n\t\r\n"] {
            std::fs::write(&file, bytes).unwrap();
            assert!(check_file(&file, 1).is_ok());
        }
        assert!(!dir.join("desks.json.corrupt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_parses_is_copied_before_it_is_written_over() {
        let dir = dir("keep-copy");
        let file = dir.join("desks.json");
        assert!(copy_file(&file, 1).is_ok());
        assert!(!dir.join("desks.json.corrupt").exists());

        std::fs::write(&file, br#"{"saved":{"desks":{}}}"#).unwrap();
        assert!(copy_file(&file, 1).is_ok());
        assert_eq!(std::fs::read(dir.join("desks.json.corrupt")).unwrap(), br#"{"saved":{"desks":{}}}"#);
        assert_eq!(std::fs::read(&file).unwrap(), br#"{"saved":{"desks":{}}}"#);
        // A different file later keeps the first copy.
        std::fs::write(&file, br#"{"saved":7}"#).unwrap();
        assert!(copy_file(&file, 2).is_ok());
        assert_eq!(std::fs::read(dir.join("desks.json.corrupt")).unwrap(), br#"{"saved":{"desks":{}}}"#);
        assert_eq!(std::fs::read(dir.join("desks.json.2.corrupt")).unwrap(), br#"{"saved":7}"#);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn valid_json_that_is_not_an_object_is_refused() {
        // The plugin would drop this too: a store is an object of keys.
        let dir = dir("array");
        let file = dir.join("output.json");
        std::fs::write(&file, b"[]").unwrap();
        assert!(check_file(&file, 1).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Open a store by name, as the page does. Answers the id the page asks for it by.
    fn open(hark: &Hark, name: &str) -> Value {
        hark.ask("plugin:store|load", json!({ "path": name, "options": { "autoSave": false } })).unwrap()
    }

    fn set(hark: &Hark, name: &str, value: &str, order: f64) -> Result<Value, Value> {
        hark.ask("set_saved_value", json!({ "name": name, "key": "saved", "value": value, "order": order }))
    }

    #[test]
    fn each_file_keeps_its_own_newest_value() {
        let hark = Hark::new();
        let files = ["desks.json", "themes.json"].map(|name| (name, open(&hark, name)));
        assert_eq!(set(&hark, "desks.json", "new", 20.0).unwrap(), 20.0);
        assert_eq!(set(&hark, "desks.json", "late", 10.0).unwrap(), 20.0);
        assert_eq!(set(&hark, "themes.json", "theirs", 5.0).unwrap(), 5.0);

        for ((name, id), (value, order)) in files.iter().zip([("new", 20.0), ("theirs", 5.0)]) {
            hark.ask("plugin:store|save", json!({ "rid": id })).unwrap();
            assert_eq!(read_key(&hark.folder.join(name), "saved"), Some(json!(value)), "{name}");
            let held = |key| hark.ask("saved_order", json!({ "name": name, "key": key })).unwrap();
            assert_eq!((held("saved"), held("other")), (json!(order), json!(0.0)), "{name}");
        }
    }

    #[test]
    fn a_value_for_a_closed_file_or_with_no_order_is_refused() {
        let hark = Hark::new();
        assert_eq!(set(&hark, "desks.json", "lost", 1.0).unwrap_err(), "desks.json is not open");
        open(&hark, "desks.json");
        // The page's NaN and Infinity reach Hark as null.
        let no_order = json!({ "name": "desks.json", "key": "saved", "value": 1, "order": null });
        assert!(hark.ask("set_saved_value", no_order).is_err());
        assert_eq!(hark.ask("saved_order", json!({ "name": "desks.json", "key": "saved" })).unwrap(), 0.0);
    }

    #[test]
    fn a_damaged_file_is_refused_with_a_copy_beside_it() {
        let hark = Hark::new();
        let check = |name| hark.ask("check_saved_file", json!({ "name": name }));
        std::fs::write(hark.folder.join("schedule.json"), b"{\"items\":[").unwrap();
        std::fs::write(hark.folder.join("themes.json"), b"{\"items\":[]}").unwrap();

        let why = check("schedule.json").unwrap_err().to_string();
        assert!(why.contains("schedule.json.corrupt"), "{why}");
        assert_eq!(std::fs::read(hark.folder.join("schedule.json.corrupt")).unwrap(), b"{\"items\":[");
        assert_eq!([check("themes.json"), check("new.json")], [Ok(Value::Null), Ok(Value::Null)]);
        assert!(!hark.folder.join("themes.json.corrupt").exists());

        hark.ask("keep_saved_copy", json!({ "name": "themes.json" })).unwrap();
        assert_eq!(std::fs::read(hark.folder.join("themes.json.corrupt")).unwrap(), b"{\"items\":[]}");
    }

    #[test]
    fn only_a_plain_name_reaches_a_file() {
        let hark = Hark::new();
        for name in ["", "../desks.json", "decks/index.json", "C:\\desks.json", ".hidden"] {
            let refused = format!("Not a saved data file name: {name}");
            for command in ["check_saved_file", "keep_saved_copy"] {
                assert_eq!(hark.ask(command, json!({ "name": name })).unwrap_err(), refused, "{command}");
            }
            assert_eq!(set(&hark, name, "x", 1.0).unwrap_err(), refused);
        }
    }
}
