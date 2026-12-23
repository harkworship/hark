//! PowerPoint import through PowerPoint itself. On Windows this drives an
//! installed Microsoft PowerPoint over COM and exports each slide to a
//! high-resolution PNG. The frontend shows those images as the slides and
//! offers "Edit in PowerPoint", which opens the real app.
//!
//! This is separate from the OOXML parser in `presentations.rs` on purpose.
//! PowerPoint renders the images, so fonts, autofit, master graphics and
//! effects match the original. When PowerPoint isn't installed, or the build
//! isn't for Windows, an import returns the sentinel error
//! `POWERPOINT_UNAVAILABLE` and the frontend falls back to the parser import.
//!
//! Each imported deck has a folder `<app_local_data>/pptx/<id>/`. It holds the
//! original `source.pptx`, kept so the deck can be opened and rendered again.
//! Each render writes its `slideNNN.png` frames into a new `r<millis>/` folder
//! there. A new render deletes the older folders the deck no longer uses.
//!
//! The commands that run PowerPoint are async, so an export never holds the
//! main thread. A lock per deck keeps two renders of one deck, or a render
//! and its delete, from running at once.

mod powerpoint;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime};

use hark_decks::disk_reason;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use self::powerpoint::{export_slides, open_document};
use super::upload::{in_place, Upload};

/// Export width in px. The height follows the deck's aspect ratio.
const RENDER_WIDTH: u32 = 1920;

/// Sentinel returned when PowerPoint can't be used, so the frontend can fall back.
const UNAVAILABLE: &str = "POWERPOINT_UNAVAILABLE";

const NO_POWERPOINT: &str =
    "Hark couldn't reach PowerPoint. Check that PowerPoint is installed and opens this kind of file, then try again.";

const NO_SOURCE: &str = "The PowerPoint file Hark kept for this deck is gone. Import it again.";

/// A rendered deck with its folder id, the kept source and the slide frames.
/// The frontend sets the library title from the file name.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedDeck {
    id: String,
    source_path: String,
    slide_paths: Vec<String>,
    /// PowerPoint's own id for each slide, so a slide that moves can be followed.
    /// Empty when the file doesn't tell them all.
    slide_ids: Vec<u32>,
    width: u32,
    height: u32,
    slide_count: usize,
}

fn pptx_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("pptx");
    std::fs::create_dir_all(&dir).map_err(|e| unsaved(&e))?;
    Ok(dir)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Written into a render folder once every slide is in it. A folder without
/// it is a render that never finished, for example after a crash.
const DONE: &str = "done";

/// The time stamp in a render folder name `r<millis>`.
fn render_stamp(name: &str) -> Option<u64> {
    let digits = name.strip_prefix('r')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// What to delete before a new render of `deck_dir`. `keep` names the render
/// folders the deck still uses: the saved library, the schedule and the
/// screens point at them. An empty name stands for the deck folder itself,
/// where decks rendered before render folders existed hold their frames. The
/// newest finished render stays too, because the page shows it until the new
/// render's paths arrive. Every other finished render goes, and so does every
/// unfinished folder. With no `keep`, the frontend cannot tell which renders
/// the saved files name, so only the unfinished folders go.
fn stale_renders(deck_dir: &Path, keep: Option<&[String]>) -> Vec<PathBuf> {
    let mut finished: Vec<(u64, PathBuf)> = Vec::new();
    let mut legacy = Vec::new();
    let mut stale = Vec::new();
    for e in std::fs::read_dir(deck_dir).into_iter().flatten().flatten() {
        let path = e.path();
        if path.is_dir() {
            if let Some(stamp) = e.file_name().to_str().and_then(render_stamp) {
                if path.join(DONE).exists() {
                    finished.push((stamp, path));
                } else {
                    stale.push(path);
                }
            }
        } else if path.extension().and_then(|x| x.to_str()) == Some("png") {
            legacy.push(path);
        }
    }
    let Some(keep) = keep else {
        return stale;
    };
    let kept = |name: &str| keep.iter().any(|k| k == name);
    // With no finished render folder yet, the top-level frames are the newest render.
    let Some(newest) = finished.iter().map(|(stamp, _)| *stamp).max() else {
        return stale;
    };
    if !kept("") {
        stale.extend(legacy);
    }
    stale.extend(
        finished
            .into_iter()
            .filter(|(stamp, path)| {
                *stamp != newest && !path.file_name().and_then(|n| n.to_str()).is_some_and(kept)
            })
            .map(|(_, path)| path),
    );
    stale
}

/// What to say when a deck's rendered slides can't be stored.
fn unsaved(e: &std::io::Error) -> String {
    format!("Hark couldn't save this deck's slides: {}", disk_reason(e))
}

/// Create an empty render folder `r<millis>`, stamped later than any already there.
fn new_render_folder(deck_dir: &Path) -> Result<PathBuf, String> {
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let newest = std::fs::read_dir(deck_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().and_then(render_stamp))
        .max();
    let stamp = newest.map_or(now, |n| now.max(n.saturating_add(1)));
    let dir = deck_dir.join(format!("r{stamp}"));
    std::fs::create_dir(&dir).map_err(|e| unsaved(&e))?;
    Ok(dir)
}

/// Export into `out_dir`, check every reported slide is there, then mark the
/// folder done.
fn export_into<E>(source: &Path, out_dir: &Path, export: E) -> Result<(usize, u32, u32), String>
where
    E: FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    let (count, width, height) = export(source, out_dir, RENDER_WIDTH)?;
    if count == 0 {
        return Err("PowerPoint exported no slides".to_string());
    }
    if let Some(i) = (1..=count).find(|i| !out_dir.join(format!("slide{i:03}.png")).exists()) {
        return Err(format!("PowerPoint did not write slide {i}"));
    }
    std::fs::write(out_dir.join(DONE), b"").map_err(|e| unsaved(&e))?;
    Ok((count, width, height))
}

/// Render the `source.pptx` in `deck_dir` into a new folder of `slideNNN.png`
/// frames and return the finished `RenderedDeck`. A failed render removes its
/// own folder and leaves the previous render on disk, so the deck still shows.
/// `keep` names the older render folders that stay, as in `stale_renders`.
fn render_dir<E>(id: &str, deck_dir: &Path, keep: Option<&[String]>, export: E) -> Result<RenderedDeck, String>
where
    E: FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    let source = deck_dir.join("source.pptx");
    if !source.exists() {
        log::warn!("[PPTX] no source.pptx in {}", deck_dir.display());
        return Err(NO_SOURCE.to_string());
    }
    for path in stale_renders(deck_dir, keep) {
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }

    let out_dir = new_render_folder(deck_dir)?;
    let exported = {
        let _alone = EXPORTS.lock().unwrap_or_else(PoisonError::into_inner);
        export_into(&source, &out_dir, export)
    };
    let (count, width, height) = exported.inspect_err(|_| {
        let _ = std::fs::remove_dir_all(&out_dir);
    })?;
    let slide_paths: Vec<String> = (1..=count)
        .map(|i| out_dir.join(format!("slide{i:03}.png")).to_string_lossy().into_owned())
        .collect();

    let slide_ids = std::fs::File::open(&source).map_or_else(|_| Vec::new(), hark_pptx::slide_ids);

    Ok(RenderedDeck {
        id: id.to_string(),
        source_path: source.to_string_lossy().into_owned(),
        slide_paths,
        slide_ids: if slide_ids.len() == count { slide_ids } else { Vec::new() },
        width,
        height,
        slide_count: count,
    })
}

/// Run blocking export or file work off the main thread.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// PowerPoint runs as one instance that every export shares. An export quits
/// it only when no other presentation is open, so it can stay open for the
/// operator's own decks. Exports of different decks run one at a time, as they
/// did when these commands ran on the main thread.
static EXPORTS: Mutex<()> = Mutex::new(());

/// One lock per deck id. A render and a delete of the same deck hold it, so a
/// delete waits for a running render and two renders of one deck never overlap.
static DECK_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

fn deck_lock(id: &str) -> Arc<Mutex<()>> {
    let mut locks = DECK_LOCKS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    Arc::clone(locks.entry(id.to_string()).or_default())
}

/// Run `work` while holding the lock of deck `id`.
fn with_deck_lock<T>(id: &str, work: impl FnOnce() -> T) -> T {
    let lock = deck_lock(id);
    let _held = lock.lock().unwrap_or_else(PoisonError::into_inner);
    work()
}

/// Import and render a `.pptx` from a path. Copies it into a new deck folder,
/// then exports its slides.
#[tauri::command]
pub async fn render_pptx<R: Runtime>(app: AppHandle<R>, path: String) -> Result<RenderedDeck, String> {
    let root = pptx_root(&app)?;
    blocking(move || {
        import_into(
            &root,
            |source| {
                std::fs::copy(&path, source)
                    .map(drop)
                    .map_err(|e| format!("Hark couldn't copy this file: {}", disk_reason(&e)))
            },
            export_slides,
        )
    })
    .await
}

/// Make a new deck in `root`: `put` writes its `source.pptx`, then it renders.
/// A deck that fails is removed whole, since the page never learns its id and
/// it would sit on disk until a later boot.
fn import_into<P, E>(root: &Path, put: P, export: E) -> Result<RenderedDeck, String>
where
    P: FnOnce(&Path) -> Result<(), String>,
    E: FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    let id = new_id();
    let deck_dir = root.join(&id);
    with_deck_lock(&id, || {
        let rendered = std::fs::create_dir_all(&deck_dir)
            .map_err(|e| unsaved(&e))
            .and_then(|()| put(&deck_dir.join("source.pptx")))
            .and_then(|()| render_dir(&id, &deck_dir, Some(&[]), export));
        if rendered.is_err() {
            let _ = std::fs::remove_dir_all(&deck_dir);
        }
        rendered
    })
}

/// Import and render a `.pptx` dropped from the OS.
#[tauri::command(async)]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn render_pptx_bytes<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<RenderedDeck, String> {
    let file = Upload::of(&request)?;
    let root = pptx_root(&app)?;
    in_place("The import stopped unexpectedly. Try again.", || {
        import_into(
            &root,
            |source| {
                std::fs::write(source, file.bytes)
                    .map_err(|e| format!("Hark couldn't save this file: {}", disk_reason(&e)))
            },
            export_slides,
        )
    })
}

/// The folder of deck `id` in `root`. The id comes from the page, so it must
/// be one plain folder name. An empty id, `..` or a path would point at the
/// root or outside it.
fn deck_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    let mut parts = Path::new(id).components();
    match (parts.next(), parts.next()) {
        (Some(Component::Normal(name)), None) if name == id => Ok(root.join(id)),
        _ => Err(format!("invalid deck id {id:?}")),
    }
}

/// Re-render deck `id` in `root` under its lock. `keep` names the render
/// folders the deck still uses, or is None to keep them all.
fn rerender_in<E>(root: &Path, id: &str, keep: Option<&[String]>, export: E) -> Result<RenderedDeck, String>
where
    E: FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    let deck_dir = deck_dir(root, id)?;
    with_deck_lock(id, || {
        if !deck_dir.exists() {
            log::warn!("[PPTX] no folder for deck {id}");
            return Err(NO_SOURCE.to_string());
        }
        // Only an import has something to fall back to.
        render_dir(id, &deck_dir, keep, export)
            .map_err(|e| if e == UNAVAILABLE { NO_POWERPOINT.to_string() } else { e })
    })
}

/// Re-render an existing deck after it was edited in PowerPoint. `keep` names
/// the render folders the library, the schedule and the screens still show,
/// with an empty name for frames at the top of the deck folder. Those stay.
/// Null keeps every finished render, for when the frontend does not know what
/// the saved files name.
#[tauri::command]
pub async fn rerender_pptx<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    keep: Option<Vec<String>>,
) -> Result<RenderedDeck, String> {
    let root = pptx_root(&app)?;
    blocking(move || rerender_in(&root, &id, keep.as_deref(), export_slides)).await
}

/// Open a deck's kept `source.pptx` in PowerPoint for editing, then watch the
/// file so the deck refreshes as soon as PowerPoint saves.
#[tauri::command]
pub async fn open_in_powerpoint<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    let source = deck_dir(&pptx_root(&app)?, &id)?.join("source.pptx");
    blocking(move || {
        if !source.exists() {
            log::warn!("[PPTX] no source.pptx for deck {id}");
            return Err(NO_SOURCE.to_string());
        }
        open_document(&source)?;
        spawn_watcher(app, id, source);
        Ok(())
    })
    .await
}

/// Ids being watched, so one deck never gets two watcher threads.
static WATCHING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Poll the modified time of a deck's `source.pptx`. When it changes and then
/// stops changing, PowerPoint has finished saving, so emit `pptx-changed` and
/// the frontend re-renders. The thread exits once the file is gone, which
/// means the deck was deleted.
fn spawn_watcher<R: Runtime>(app: AppHandle<R>, id: String, source: PathBuf) {
    let watching = WATCHING.get_or_init(|| Mutex::new(HashSet::new()));
    if !watching.lock().unwrap().insert(id.clone()) {
        return; // already watching this deck
    }

    std::thread::spawn(move || {
        let mut last = modified(&source);
        let mut dirty = false;
        let mut missing = 0u32;
        loop {
            std::thread::sleep(Duration::from_millis(1200));
            match modified(&source) {
                None => {
                    missing += 1;
                    if missing > 25 {
                        break; // ~30s gone → deck removed; stop watching
                    }
                }
                Some(cur) => {
                    missing = 0;
                    if last.is_none_or(|l| cur > l) {
                        last = Some(cur); // still being written
                        dirty = true;
                    } else if dirty {
                        // The modified time stopped changing, so the save is done.
                        dirty = false;
                        let _ = app.emit("pptx-changed", &id);
                    }
                }
            }
        }
        if let Some(set) = WATCHING.get() {
            set.lock().unwrap().remove(&id);
        }
    });
}

/// Set by the first boot cleanup of this process. The store plugin keeps each
/// file in memory, and a reloaded window reads that copy, not the file. When a
/// save failed the two differ, so only the first boot, which read the files,
/// may remove folders.
static BOOT_CLEANUP: AtomicBool = AtomicBool::new(false);

/// Remove render folders for decks that are no longer in the library. Every
/// boot calls this. `keep_ids` is the decks to keep, or null when the boot
/// cannot tell which folders are unused. `keep_renders` names, for each kept
/// deck, the render folders the saved files and the outputs show, as in
/// `stale_renders`. That deck's other renders go too. Only the first call in
/// this process removes anything. Returns true for that first call: its
/// window read the saved files from disk, so it knows what they name.
///
/// It removes folders, so it runs off the main thread like the other
/// commands that delete.
#[tauri::command]
pub async fn cleanup_pptx<R: Runtime>(
    app: AppHandle<R>,
    keep_ids: Option<Vec<String>>,
    keep_renders: Option<HashMap<String, Vec<String>>>,
) -> Result<bool, String> {
    cleanup_in_background(&BOOT_CLEANUP, keep_ids, keep_renders, move || pptx_root(&app)).await
}

/// Run `cleanup_once` on a blocking thread, as of now. It takes deck locks and
/// removes folders, which must not hold the main thread during first paint.
async fn cleanup_in_background(
    done: &'static AtomicBool,
    keep_ids: Option<Vec<String>>,
    keep_renders: Option<HashMap<String, Vec<String>>>,
    root: impl FnOnce() -> Result<PathBuf, String> + Send + 'static,
) -> Result<bool, String> {
    blocking(move || cleanup_once(done, keep_ids, keep_renders, SystemTime::now(), root)).await
}

/// How long after it starts a deck folder or a render folder may still be in
/// use by another Hark. The deck locks and `BOOT_CLEANUP` hold only inside one
/// process, so a second Hark can boot while the first imports or refreshes a
/// deck. Its saved files do not name that work yet. An export runs up to five
/// minutes and can wait behind others, and the library saves after it. Keeping
/// an unused folder a little longer costs only disk until a later boot.
const IN_USE: Duration = Duration::from_secs(60 * 60);

/// Whether a folder dated `at` may still be in use at `now`. A date up to
/// `IN_USE` ahead counts too, in case the clock went back. A date further
/// ahead is a wrong stamp, and the folder would otherwise never go.
fn recent(at: SystemTime, now: SystemTime) -> bool {
    match now.duration_since(at) {
        Ok(age) => age < IN_USE,
        Err(ahead) => ahead.duration() < IN_USE,
    }
}

/// The time a render folder name `r<millis>` stands for, or None when the
/// clock cannot hold it. Windows holds less than a u64 of milliseconds.
fn stamp_time(name: &str) -> Option<SystemTime> {
    render_stamp(name).and_then(|ms| SystemTime::UNIX_EPOCH.checked_add(Duration::from_millis(ms)))
}

/// Remove the folders in `root` outside `keep_ids`, unless `done` says an
/// earlier boot already came here. In each kept deck that `keep_renders`
/// names, remove the renders it does not name. A deck folder changed, or a
/// render folder started, within `IN_USE` of `now` stays, because another
/// Hark may be writing it. The first call sets `done` even when it removes
/// nothing. Returns whether this was the first call.
fn cleanup_once(
    done: &AtomicBool,
    keep_ids: Option<Vec<String>>,
    keep_renders: Option<HashMap<String, Vec<String>>>,
    now: SystemTime,
    root: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<bool, String> {
    if done.swap(true, Ordering::SeqCst) {
        return Ok(false);
    }
    let Some(keep_ids) = keep_ids else {
        return Ok(true);
    };
    let root = root()?;
    let keep: HashSet<String> = keep_ids.into_iter().collect();
    if let Ok(entries) = std::fs::read_dir(&root) {
        for e in entries.flatten() {
            let path = e.path();
            let name = e.file_name();
            if path.is_dir()
                && name.to_str().is_some_and(|n| !keep.contains(n))
                && !modified(&path).is_some_and(|at| recent(at, now))
            {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
    for (id, folders) in keep_renders.unwrap_or_default() {
        let Ok(dir) = deck_dir(&root, &id) else { continue };
        if !keep.contains(&id) {
            continue;
        }
        with_deck_lock(&id, || {
            for path in unused_renders(&dir, &folders, now) {
                let _ = if path.is_dir() {
                    std::fs::remove_dir_all(&path)
                } else {
                    std::fs::remove_file(&path)
                };
            }
        });
    }
    Ok(true)
}

/// The renders in `deck_dir` that `keep` does not name: render folders,
/// finished or not, and the frames at the top of the folder unless `keep`
/// holds "". When no render `keep` names is on disk, the names do not match
/// this deck, so nothing goes. A render folder started within `IN_USE` of
/// `now` stays, because another Hark may be writing it or about to save it.
fn unused_renders(deck_dir: &Path, keep: &[String], now: SystemTime) -> Vec<PathBuf> {
    let kept = |name: &str| keep.iter().any(|k| k == name);
    let mut named = false;
    let mut unused = Vec::new();
    for e in std::fs::read_dir(deck_dir).into_iter().flatten().flatten() {
        let path = e.path();
        let Some(name) = e.file_name().to_str().map(str::to_string) else { continue };
        if path.is_dir() && render_stamp(&name).is_some() {
            if kept(&name) {
                named |= path.join(DONE).exists();
            } else if !stamp_time(&name).is_some_and(|at| recent(at, now)) {
                unused.push(path);
            }
        } else if path.is_file() && path.extension().and_then(|x| x.to_str()) == Some("png") {
            if kept("") {
                named = true;
            } else {
                unused.push(path);
            }
        }
    }
    if named { unused } else { Vec::new() }
}

/// Delete deck `id` in `root` under its lock, so a running render finishes first.
fn delete_in(root: &Path, id: &str) -> Result<(), String> {
    let deck_dir = deck_dir(root, id)?;
    with_deck_lock(id, || {
        if deck_dir.exists() {
            std::fs::remove_dir_all(&deck_dir).map_err(|e| disk_reason(&e))?;
        }
        Ok(())
    })
}

/// Delete a deck's folder, with its source and rendered frames.
#[tauri::command]
pub async fn delete_pptx<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    let root = pptx_root(&app)?;
    blocking(move || delete_in(&root, &id)).await
}

#[cfg(test)]
mod tests;
