//! The store plugin, with Hark writing the files.
//!
//! The plugin empties a file and then fills it again. A full disk, a crash or a pulled
//! plug in between leaves nothing of the schedule, the themes or the settings. Here the
//! plugin still holds the values and answers the windows, and Hark does the writing: to
//! a file beside the old one, which takes its place once it's whole.
//!
//! Open every store with `autoSave: false`. The plugin's own auto save would write the
//! old way. `save_soon` is what to use instead.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use hark_decks::{disk_reason, replace_file};
use tauri::ipc::{Invoke, InvokeBody};
use tauri::plugin::{Plugin, TauriPlugin};
use tauri::{AppHandle, Manager, ResourceId, RunEvent, Runtime};
use tauri_plugin_store::{Store, StoreExt};

/// How long `save_soon` waits for another change.
const SOON: Duration = Duration::from_millis(100);

pub struct SavedFiles<R: Runtime>(TauriPlugin<R>);

pub fn plugin<R: Runtime>() -> SavedFiles<R> {
    SavedFiles(tauri_plugin_store::Builder::new().build())
}

#[derive(Default)]
struct Files {
    /// The name of each file the windows have opened.
    names: Mutex<BTreeSet<String>>,
    /// Which of them a store the windows hold is. They ask for a save by its id.
    ids: Mutex<HashMap<ResourceId, String>>,
    /// How many times `save_soon` was asked for each, so only the last one writes.
    asked: Mutex<HashMap<String, u64>>,
    /// Held for a whole save, so an older one never lands on a newer one.
    writing: Mutex<()>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<R: Runtime> Plugin<R> for SavedFiles<R> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle<R>,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        app.manage(Files::default());
        self.0.initialize(app, config)
    }

    fn on_event(&mut self, app: &AppHandle<R>, event: &RunEvent) {
        // The plugin does nothing on any other event.
        if matches!(event, RunEvent::Exit) {
            save_all(app);
        }
    }

    fn extend_api(&mut self, invoke: Invoke<R>) -> bool {
        let app = invoke.message.webview_ref().app_handle().clone();
        let asked = |field| match invoke.message.payload() {
            InvokeBody::Json(body) => body.get(field).cloned(),
            InvokeBody::Raw(_) => None,
        };
        match invoke.message.command() {
            "load" => {
                if let Some(serde_json::Value::String(name)) = asked("path") {
                    lock(&app.state::<Files>().names).insert(name);
                }
                self.0.extend_api(invoke)
            }
            "save" => {
                let id = asked("rid").and_then(|id| serde_json::from_value(id).ok());
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn_blocking(move || {
                    let saved = id
                        .and_then(|id| name_of(&app, id))
                        .ok_or_else(|| "The file isn't open".to_owned())
                        .and_then(|name| save(&app, &name));
                    match saved {
                        Ok(()) => resolver.resolve(()),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }
            _ => self.0.extend_api(invoke),
        }
    }
}

/// The name of the open file a window knows by `id`.
fn name_of<R: Runtime>(app: &AppHandle<R>, id: ResourceId) -> Option<String> {
    let store = app.resources_table().get::<Store<R>>(id).ok()?;
    let files = app.state::<Files>();
    if let Some(name) = lock(&files.ids).get(&id) {
        return Some(name.clone());
    }
    let names = lock(&files.names).clone();
    let name = names
        .into_iter()
        .find(|name| app.get_store(name).is_some_and(|open| Arc::ptr_eq(&open, &store)))?;
    lock(&files.ids).insert(id, name.clone());
    Some(name)
}

/// Write an open store to its file, unless the file already holds the same. A closed one
/// has nothing to write.
fn save<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<(), String> {
    let files = app.state::<Files>();
    let _turn = lock(&files.writing);
    let Some(store) = app.get_store(name) else { return Ok(()) };
    let path = tauri_plugin_store::resolve_store_path(app, name).map_err(|e| e.to_string())?;
    // In order, so the same values are the same file.
    let values: BTreeMap<_, _> = store.entries().into_iter().collect();
    let bytes = serde_json::to_vec_pretty(&values).map_err(|e| e.to_string())?;
    if std::fs::read(&path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    path.parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| replace_file(&path, &bytes))
        .map_err(|e| format!("Hark couldn't save it: {}", disk_reason(&e)))
}

/// Write every open store. What a window changed just before Hark quit is kept.
fn save_all<R: Runtime>(app: &AppHandle<R>) {
    let names = lock(&app.state::<Files>().names).clone();
    for name in names {
        if let Err(e) = save(app, &name) {
            log::error!("[saved-data] {name}, at exit: {e}");
        }
    }
}

/// Write an open store once it's been left alone for a moment.
pub fn save_soon<R: Runtime>(app: &AppHandle<R>, name: &str) {
    tauri::async_runtime::spawn(save_when_quiet(app.clone(), name.to_owned()));
}

async fn save_when_quiet<R: Runtime>(app: AppHandle<R>, name: String) {
    let ask = |more| {
        let files = app.state::<Files>();
        let mut asked = lock(&files.asked);
        let count = asked.entry(name.clone()).or_default();
        *count += more;
        *count
    };
    let mine = ask(1);
    tokio::time::sleep(SOON).await;
    if ask(0) != mine {
        return;
    }
    let result = tauri::async_runtime::spawn_blocking({
        let (app, name) = (app.clone(), name.clone());
        move || save(&app, &name)
    });
    // The page saves too, a moment later, and tells the operator when that fails.
    if let Ok(Err(e)) = result.await {
        log::warn!("[saved-data] {name}: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use tauri::test::MockRuntime;
    use tauri::{App, WebviewWindow};

    use crate::test_app;

    fn hark() -> (App<MockRuntime>, WebviewWindow<MockRuntime>) {
        let app = test_app::hark();
        let main = test_app::window(&app, "main");
        (app, main)
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hark-saved-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ask(main: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> Result<Value, Value> {
        test_app::ask(main, &format!("plugin:store|{command}"), body)
    }

    fn open(main: &WebviewWindow<MockRuntime>, file: &Path) -> Value {
        ask(main, "load", json!({ "path": file, "options": { "autoSave": false } })).unwrap()
    }

    fn set(main: &WebviewWindow<MockRuntime>, id: &Value, value: &Value) {
        ask(main, "set", json!({ "rid": id, "key": "items", "value": value })).unwrap();
    }

    fn items(file: &Path) -> Value {
        serde_json::from_slice::<Value>(&std::fs::read(file).unwrap()).unwrap()["items"].clone()
    }

    #[test]
    fn a_save_leaves_the_last_good_file_whole_until_the_new_one_is() {
        let dir = folder("whole");
        let file = dir.join("schedule.json");
        let (_app, main) = hark();
        let id = open(&main, &file);
        set(&main, &id, &json!(["Psalm 23"]));
        ask(&main, "save", json!({ "rid": id })).unwrap();
        // A second name for the file on the disk. A save that wrote into that file would
        // change what this reads too.
        let last_good = dir.join("last-good.json");
        std::fs::hard_link(&file, &last_good).unwrap();

        set(&main, &id, &json!(["Psalm 23", "John 3:16"]));
        ask(&main, "save", json!({ "rid": id })).unwrap();

        assert_eq!(items(&file), json!(["Psalm 23", "John 3:16"]));
        assert_eq!(items(&last_good), json!(["Psalm 23"]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_change_that_leaves_the_file_as_long_is_still_saved() {
        let dir = folder("as-long");
        let file = dir.join("schedule.json");
        let (_app, main) = hark();
        let id = open(&main, &file);
        for item in ["Psalm 23", "Psalm 24"] {
            set(&main, &id, &json!([item]));
            ask(&main, "save", json!({ "rid": id })).unwrap();
            assert_eq!(items(&file), json!([item]));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_save_that_waited_its_turn_writes_the_newest_values() {
        let dir = folder("turn");
        let file = dir.join("schedule.json");
        let (app, main) = hark();
        let id = open(&main, &file);
        set(&main, &id, &json!(["old"]));
        let files = app.state::<Files>();
        let turn = lock(&files.writing);
        let late = std::thread::spawn({
            let (app, name) = (app.handle().clone(), file.to_str().unwrap().to_owned());
            move || save(&app, &name)
        });
        // Only gives the late save time to reach the lock. Too short can hide a fault, never
        // fail good code.
        std::thread::sleep(Duration::from_millis(100));
        set(&main, &id, &json!(["new"]));
        drop(turn);
        late.join().unwrap().unwrap();
        assert_eq!(items(&file), json!(["new"]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn every_open_file_is_written_as_hark_ends() {
        let dir = folder("exit");
        let (schedule, themes) = (dir.join("schedule.json"), dir.join("themes.json"));
        let (app, main) = hark();
        for file in [&schedule, &themes] {
            let id = open(&main, file);
            set(&main, &id, &json!(["just changed"]));
        }
        assert!(!schedule.exists() && !themes.exists());

        // The last window closing ends Hark, with no word from the page.
        app.run(move |_, event| {
            if matches!(event, RunEvent::Ready) {
                main.close().unwrap();
            }
        });

        assert_eq!(items(&schedule), json!(["just changed"]));
        assert_eq!(items(&themes), json!(["just changed"]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_save_that_fails_says_why_and_keeps_the_last_good_file() {
        let dir = folder("fails");
        let file = dir.join("folder").join("schedule.json");
        let (_app, main) = hark();
        let id = open(&main, &file);
        set(&main, &id, &json!(["Psalm 23"]));
        ask(&main, "save", json!({ "rid": id })).unwrap();

        // The folder goes, and a file sits where it was.
        let moved = dir.join("moved");
        std::fs::rename(dir.join("folder"), &moved).unwrap();
        std::fs::write(dir.join("folder"), b"").unwrap();
        set(&main, &id, &json!([]));
        let refused = ask(&main, "save", json!({ "rid": id })).unwrap_err();

        assert!(refused.as_str().unwrap().starts_with("Hark couldn't save it: "), "{refused}");
        assert_eq!(items(&moved.join("schedule.json")), json!(["Psalm 23"]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_would_not_change_is_not_written_again() {
        let dir = folder("same");
        let file = dir.join("settings.json");
        let (app, main) = hark();
        let id = open(&main, &file);
        for key in ["theme", "gain", "language", "deviceId", "items"] {
            ask(&main, "set", json!({ "rid": id, "key": key, "value": key })).unwrap();
        }
        ask(&main, "save", json!({ "rid": id })).unwrap();

        // Written again, the file would lose this name for it.
        let same = dir.join("same.json");
        std::fs::hard_link(&file, &same).unwrap();
        ask(&main, "save", json!({ "rid": id })).unwrap();
        save_all(app.handle());
        std::fs::OpenOptions::new().append(true).open(&same).unwrap().write_all(b" ").unwrap();

        assert_eq!(std::fs::read(&file).unwrap(), std::fs::read(&same).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_can_not_be_saved_at_exit_costs_no_other_file() {
        let dir = folder("exit-stuck");
        // They are written in the order of their names, so one comes on each side of it.
        let [first, stuck, last] = ["a.json", "b/schedule.json", "c.json"].map(|name| dir.join(name));
        let (app, main) = hark();
        for file in [&first, &stuck, &last] {
            let id = open(&main, file);
            set(&main, &id, &json!(["Psalm 23"]));
        }
        // A file sits where its folder should be.
        std::fs::write(dir.join("b"), b"").unwrap();

        save_all(app.handle());

        assert!(!stuck.exists());
        assert_eq!([items(&first), items(&last)], [json!(["Psalm 23"]), json!(["Psalm 23"])]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_was_closed_can_not_be_saved() {
        let dir = folder("closed");
        let file = dir.join("schedule.json");
        let (app, main) = hark();
        let id = open(&main, &file);
        app.get_store(&file).unwrap().close_resource();

        assert_eq!(ask(&main, "save", json!({ "rid": id })), Err(json!("The file isn't open")));
        save_all(app.handle());
        assert!(!file.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn quick_changes_are_written_once_after_the_last() {
        let dir = folder("quiet");
        let file = dir.join("desks.json");
        let (app, main) = hark();
        let id = open(&main, &file);
        let save = || save_when_quiet(app.handle().clone(), file.to_str().unwrap().to_owned());
        set(&main, &id, &json!(["Main"]));
        tokio::join!(
            save(),
            async {
                tokio::time::sleep(SOON / 2).await;
                set(&main, &id, &json!(["Main", "Worship"]));
                save().await;
            },
            async {
                tokio::time::sleep(SOON * 5 / 4).await;
                assert!(!file.exists(), "the first one wrote");
            },
        );
        assert_eq!(items(&file), json!(["Main", "Worship"]));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
