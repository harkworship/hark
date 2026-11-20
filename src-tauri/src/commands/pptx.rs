#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! PowerPoint import through PowerPoint itself. On Windows this drives an
//! installed Microsoft PowerPoint over COM and exports each slide to a
//! high-resolution PNG. The frontend shows those images as the slides and
//! offers "Edit in PowerPoint", which opens the real app.
//!
//! This is separate from the OOXML parser in `presentations.rs` on purpose.
//! PowerPoint renders the images, so fonts, autofit, master graphics and
//! effects match the original. When PowerPoint isn't installed, or the build
//! isn't for Windows, every command returns the sentinel error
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

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// Export width in px. The height follows the deck's aspect ratio.
const RENDER_WIDTH: u32 = 1920;

/// Sentinel returned when PowerPoint can't be used, so the frontend can fall back.
const UNAVAILABLE: &str = "POWERPOINT_UNAVAILABLE";

/// A rendered deck with its folder id, the kept source and the slide frames.
/// The frontend sets the library title from the file name.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedDeck {
    id: String,
    source_path: String,
    slide_paths: Vec<String>,
    width: u32,
    height: u32,
    slide_count: usize,
}

fn pptx_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("pptx");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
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
    std::fs::create_dir(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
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
    std::fs::write(out_dir.join(DONE), b"").map_err(|e| e.to_string())?;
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
        return Err(format!("source.pptx missing in {}", deck_dir.display()));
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

    Ok(RenderedDeck {
        id: id.to_string(),
        source_path: source.to_string_lossy().into_owned(),
        slide_paths,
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
pub async fn render_pptx(app: AppHandle, path: String) -> Result<RenderedDeck, String> {
    let root = pptx_root(&app)?;
    blocking(move || {
        import_into(
            &root,
            |source| {
                std::fs::copy(&path, source)
                    .map(drop)
                    .map_err(|e| format!("copy {path}: {e}"))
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
            .map_err(|e| e.to_string())
            .and_then(|()| put(&deck_dir.join("source.pptx")))
            .and_then(|()| render_dir(&id, &deck_dir, Some(&[]), export));
        if rendered.is_err() {
            let _ = std::fs::remove_dir_all(&deck_dir);
        }
        rendered
    })
}

/// Import every item with `import`, in order. The page gets no decks from a
/// batch that fails, so the decks made before the failure are removed.
fn import_all<T>(
    root: &Path,
    items: Vec<T>,
    mut import: impl FnMut(T) -> Result<RenderedDeck, String>,
) -> Result<Vec<RenderedDeck>, String> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        match import(item) {
            Ok(deck) => out.push(deck),
            Err(e) => {
                for deck in &out {
                    let _ = delete_in(root, &deck.id);
                }
                return Err(e);
            }
        }
    }
    Ok(out)
}

/// One `.pptx` dragged in from the OS. There is no real path, so the bytes
/// come as base64.
#[derive(Deserialize)]
pub struct PptxUpload {
    pub name: String,
    /// Base64-encoded file contents.
    pub data: String,
}

/// Import and render `.pptx` files dropped from the OS.
#[tauri::command]
pub async fn render_pptx_bytes(app: AppHandle, files: Vec<PptxUpload>) -> Result<Vec<RenderedDeck>, String> {
    let root = pptx_root(&app)?;
    blocking(move || import_uploads(&root, files, export_slides)).await
}

/// Import dropped `files` into `root`, rendering each with `export`.
fn import_uploads<E>(root: &Path, files: Vec<PptxUpload>, export: E) -> Result<Vec<RenderedDeck>, String>
where
    E: Fn(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    import_all(root, files, |f| {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(f.data.as_bytes())
            .map_err(|e| format!("decode {}: {e}", f.name))?;
        import_into(
            root,
            |source| std::fs::write(source, &bytes).map_err(|e| format!("write {}: {e}", f.name)),
            &export,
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
            return Err(format!("deck {id} not found"));
        }
        render_dir(id, &deck_dir, keep, export)
    })
}

/// Re-render an existing deck after it was edited in PowerPoint. `keep` names
/// the render folders the library, the schedule and the screens still show,
/// with an empty name for frames at the top of the deck folder. Those stay.
/// Null keeps every finished render, for when the frontend does not know what
/// the saved files name.
#[tauri::command]
pub async fn rerender_pptx(
    app: AppHandle,
    id: String,
    keep: Option<Vec<String>>,
) -> Result<RenderedDeck, String> {
    let root = pptx_root(&app)?;
    blocking(move || rerender_in(&root, &id, keep.as_deref(), export_slides)).await
}

/// Open a deck's kept `source.pptx` in PowerPoint for editing, then watch the
/// file so the deck refreshes as soon as PowerPoint saves.
#[tauri::command]
pub fn open_in_powerpoint(app: AppHandle, id: String) -> Result<(), String> {
    let source = deck_dir(&pptx_root(&app)?, &id)?.join("source.pptx");
    if !source.exists() {
        return Err(format!("deck {id} source not found"));
    }
    open_document(&source)?;
    spawn_watcher(app, id, source);
    Ok(())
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
fn spawn_watcher(app: AppHandle, id: String, source: PathBuf) {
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
                    if last.map_or(true, |l| cur > l) {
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
pub async fn cleanup_pptx(
    app: AppHandle,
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
            std::fs::remove_dir_all(&deck_dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

/// Delete a deck's folder, with its source and rendered frames.
#[tauri::command]
pub async fn delete_pptx(app: AppHandle, id: String) -> Result<(), String> {
    let root = pptx_root(&app)?;
    blocking(move || delete_in(&root, &id)).await
}

// ── Windows: PowerPoint COM via PowerShell ───────────────────────────────────

/// PowerShell functions both scripts use. `Get-PowerPoint` lists each
/// running PowerPoint as `<id> <start ticks>`, so a reused process id is told
/// apart. `Get-ComTarget` names the PowerPoint a COM object talks to, from
/// its window, or '' when that cannot be told. `Test-ComLaunched` says
/// whether COM started a PowerPoint for an automation client: COM adds
/// `-Embedding` to its command line, and a PowerPoint the operator opened has
/// none. `Get-Launched` names the one PowerPoint COM started since `$before`,
/// or ''. None of this ran on Windows in Hark's tests.
#[cfg(any(target_os = "windows", test))]
macro_rules! powerpoint_processes {
    () => {
        r#"
function Get-PowerPoint {
  foreach ($p in @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)) {
    try { '{0} {1}' -f $p.Id, $p.StartTime.Ticks } catch {}
  }
}
function Get-ComTarget($app) {
  try {
    if (-not ('Hark.Win' -as [type])) {
      Add-Type -Namespace Hark -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);'
    }
    $procId = [uint32]0
    [void][Hark.Win]::GetWindowThreadProcessId([System.IntPtr][long]$app.HWND, [ref]$procId)
    $p = Get-Process -Id $procId -ErrorAction Stop
    if ($p.ProcessName -ne 'POWERPNT') { return '' }
    '{0} {1}' -f $p.Id, $p.StartTime.Ticks
  } catch { '' }
}
function Test-ComLaunched($proc) {
  try {
    $id = [int](([string]$proc -split ' ')[0])
    $line = (Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction Stop).CommandLine
    [bool]($line -match '(?i)[-/]embedding\b')
  } catch { $false }
}
function Get-Launched($before) {
  $new = @(Get-PowerPoint | Where-Object { $before -notcontains $_ })
  if ($new.Count -eq 1 -and (Test-ComLaunched $new[0])) { $new[0] } else { '' }
}
"#
    };
}

/// PowerShell script that drives PowerPoint to export every slide to a PNG.
/// Paths go in through environment variables so quoting and escaping can't
/// break them. It writes what it found to `export-state.txt` before it
/// attaches and again before it changes PowerPoint, so `CLEANUP_SCRIPT` can
/// put PowerPoint back when Hark stops this script part way. The lines are
/// the alert and macro settings, whether Hark owns the PowerPoint, that
/// process, and the processes running before the attach.
/// `HARK_PPTX_OWNED` names the PowerPoint an earlier export started and did
/// not quit. The script prints `OWNER <id> <ticks>` when Hark still owns a
/// PowerPoint after it, also when the attach failed.
#[cfg(any(target_os = "windows", test))]
const RENDER_SCRIPT: &str = concat!(
    powerpoint_processes!(),
    r#"
$ErrorActionPreference = 'Stop'
$out = $env:HARK_PPTX_OUT
$state = Join-Path $out 'export-state.txt'
$before = @(Get-PowerPoint)
$listed = $before -join ','
# On record before the attach, so a stop while it hangs can still find a
# PowerPoint it started.
Set-Content -LiteralPath $state -Value @('', '', '', '', $listed)
try {
  $pp = New-Object -ComObject PowerPoint.Application
} catch {
  # The attach may have started PowerPoint and then failed. Hark owns that
  # one, or the earlier one while it still runs.
  $owner = Get-Launched $before
  if (-not $owner -and @(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) { $owner = $env:HARK_PPTX_OWNED }
  if ($owner) { Write-Output "OWNER $owner" }
  Remove-Item -LiteralPath $state -ErrorAction SilentlyContinue
  Write-Output 'POWERPOINT_UNAVAILABLE'
  exit 2
}
# PowerPoint runs as one process. The one this export got is the process
# behind its COM object. When that cannot be told, it is the process that is
# new since the attach, or else the only one running. Hark owns it when COM
# started it for this attach, or when an earlier export started it and it
# still runs. When neither is clear, Hark owns nothing.
$now = @(Get-PowerPoint)
$new = @($now | Where-Object { $before -notcontains $_ })
$used = Get-ComTarget $pp
if (-not $used) { if ($new.Count -eq 1) { $used = $new[0] } elseif ($new.Count -eq 0 -and $now.Count -eq 1) { $used = $now[0] } }
$launched = $new.Count -eq 1 -and $new[0] -eq $used -and (Test-ComLaunched $used)
$started = $used -ne '' -and ($launched -or $used -eq $env:HARK_PPTX_OWNED)
$pres = $null
$copy = $null
$alerts = $null
$security = $null
$quit = $false
try {
  # Record it before anything that can hang, so a stop still knows.
  Set-Content -LiteralPath $state -Value @('', '', "$started", $used, $listed)
  # PowerPoint may stay open for the operator, so put these back after. A
  # setting changes only once its value is on record. Without them a dialog
  # can stop the export or the deck's macros can run, so a read or a change
  # that fails ends the export.
  $alerts = $pp.DisplayAlerts
  $security = $pp.AutomationSecurity
  Set-Content -LiteralPath $state -Value @("$([int]$alerts)", "$([int]$security)", "$started", $used, $listed)
  $pp.DisplayAlerts = 1
  $pp.AutomationSecurity = 3
  $in = $env:HARK_PPTX_IN
  $w = [int]$env:HARK_PPTX_WIDTH
  # The operator may have source.pptx open from Edit in PowerPoint. Export
  # from a private copy, so closing it below can never close their window.
  $copy = Join-Path $out 'export.pptx'
  Copy-Item -LiteralPath $in -Destination $copy
  # Open: ReadOnly, Untitled=false, WithWindow=false
  $pres = $pp.Presentations.Open($copy, $true, $false, $false)
  $sw = [double]$pres.PageSetup.SlideWidth
  $sh = [double]$pres.PageSetup.SlideHeight
  $h = [int][math]::Round($w * $sh / $sw)
  $i = 0
  foreach ($slide in $pres.Slides) {
    $i++
    $name = 'slide{0:D3}.png' -f $i
    $slide.Export((Join-Path $out $name), 'PNG', $w, $h)
  }
  Write-Output ("OK {0} {1} {2}" -f $i, $w, $h)
} finally {
  if ($pres) { try { $pres.Close() } catch {} }
  if ($copy) { Remove-Item -LiteralPath $copy -ErrorAction SilentlyContinue }
  if ($null -ne $alerts) { try { $pp.DisplayAlerts = $alerts } catch {} }
  if ($null -ne $security) { try { $pp.AutomationSecurity = $security } catch {} }
  # Quit only a PowerPoint Hark owns, while no deck is open in it and it has
  # no window. The operator's own PowerPoint stays, even on its start screen.
  try { if ($started -and $pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {}
  # Tell Hark which PowerPoint it owns now: this one if it did not quit it,
  # or the earlier one while it still runs.
  $owner = ''
  if ($started) {
    if (-not $quit) { $owner = $used }
  } elseif (@(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) {
    $owner = $env:HARK_PPTX_OWNED
  }
  if ($owner) { Write-Output "OWNER $owner" }
  Remove-Item -LiteralPath $state -ErrorAction SilentlyContinue
}
"#
);

/// PowerShell script that puts PowerPoint back after Hark stopped
/// `RENDER_SCRIPT` before its `finally` ran. It acts only on the PowerPoint
/// process the export recorded, while that process still runs with the same
/// start time and no other PowerPoint does, and only when its COM object
/// reaches that process. It closes the export copy, restores the two settings
/// from `export-state.txt`, and quits PowerPoint when Hark owns it and it has
/// no decks open and no window now. Each step runs on its own, so one that
/// fails does not skip the others. It prints QUIT, RESTORED, `PARTIAL
/// <steps>`, GONE, STUCK, UNKNOWN or UNCHANGED for `cleanup_note`, and after
/// that `OWNER <id> <ticks>` when it learnt which PowerPoint Hark owns.
#[cfg(any(target_os = "windows", test))]
const CLEANUP_SCRIPT: &str = concat!(
    powerpoint_processes!(),
    r#"
$ErrorActionPreference = 'Stop'
$out = $env:HARK_PPTX_OUT
$statePath = Join-Path $out 'export-state.txt'
# The export writes this file before it attaches.
if (-not (Test-Path -LiteralPath $statePath)) { Write-Output 'UNCHANGED'; exit 0 }
$state = @(Get-Content -LiteralPath $statePath)
$used = [string]$state[3]
if (-not $used) {
  # The export stopped inside its attach. If that attach started PowerPoint,
  # Hark owns it. It does not answer, so leave it as it is.
  $launched = ''
  if (-not $state[2]) { $launched = Get-Launched @(([string]$state[4]) -split ',' | Where-Object { $_ }) }
  if ($launched) { Write-Output 'STUCK'; Write-Output "OWNER $launched"; exit 0 }
  Write-Output 'UNKNOWN'
  exit 0
}
# Attach only while the PowerPoint the export used runs and is the only one,
# so the attach reaches it. Start none when it has gone.
$before = @(Get-PowerPoint)
if ($before -notcontains $used) { Write-Output 'GONE'; exit 0 }
if ($before.Count -ne 1) { Write-Output 'UNKNOWN'; exit 0 }
$pp = New-Object -ComObject PowerPoint.Application
$target = Get-ComTarget $pp
$fresh = @(Get-PowerPoint | Where-Object { $before -notcontains $_ })
if ($target -ne $used -and ($target -or $fresh.Count -gt 0)) {
  # The attach reached another PowerPoint, or may have. Quit it only when
  # this attach started it: its COM object reaches a new process that COM
  # started. Leave every other PowerPoint as it is.
  $mine = $target -and $fresh -contains $target -and (Test-ComLaunched $target)
  $quit = $false
  if ($mine) { try { if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {} }
  if (@(Get-PowerPoint) -contains $used) { Write-Output 'UNKNOWN' } else { Write-Output 'GONE' }
  if ($mine -and -not $quit) { Write-Output "OWNER $target" }
  exit 0
}
$failed = @()
$copy = Join-Path $out 'export.pptx'
try {
  foreach ($p in @($pp.Presentations)) {
    if ($p.FullName -eq $copy) { $p.Close() }
  }
} catch { $failed += 'close' }
if ($state[0]) { try { $pp.DisplayAlerts = [int]$state[0] } catch { $failed += 'alerts' } }
if ($state[1]) { try { $pp.AutomationSecurity = [int]$state[1] } catch { $failed += 'security' } }
# The third line says whether Hark owns this PowerPoint. Hark never quits
# a PowerPoint the operator started, or one with a window.
if ($state[2] -eq 'True') {
  try {
    if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); Write-Output 'QUIT'; exit 0 }
  } catch { $failed += 'quit' }
}
if ($failed.Count -gt 0) { Write-Output ('PARTIAL ' + ($failed -join ' ')) } else { Write-Output 'RESTORED' }
"#
);

/// A PowerPoint process as the scripts name it, `<id> <start ticks>`.
#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PowerPointProcess {
    id: u32,
    ticks: u64,
}

#[cfg(any(target_os = "windows", test))]
impl PowerPointProcess {
    fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split_whitespace();
        let id = parts.next()?.parse().ok()?;
        let ticks = parts.next()?.parse().ok()?;
        parts.next().is_none().then_some(Self { id, ticks })
    }
}

#[cfg(any(target_os = "windows", test))]
impl std::fmt::Display for PowerPointProcess {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.id, self.ticks)
    }
}

/// The PowerPoint Hark started and has not quit yet, kept across exports so a
/// later export or a recovery can quit it. Only `EXPORTS` holders touch it.
#[cfg(target_os = "windows")]
static OWNED: Mutex<Option<PowerPointProcess>> = Mutex::new(None);

/// The PowerPoint a script says Hark owns, from the `OWNER` line it printed.
#[cfg(any(target_os = "windows", test))]
fn owner_line(stdout: &str) -> Option<PowerPointProcess> {
    stdout
        .lines()
        .find_map(|l| l.trim().strip_prefix("OWNER ").and_then(PowerPointProcess::parse))
}

/// The slide count, width and height of a finished export.
#[cfg(any(target_os = "windows", test))]
type Exported = (usize, u32, u32);

/// What `RENDER_SCRIPT` printed when it ended by itself: the PowerPoint Hark
/// owns after it, and the slide count and size or why the export failed. The
/// owner counts also when PowerPoint was unavailable, since the attach may
/// have started PowerPoint before it failed.
#[cfg(any(target_os = "windows", test))]
fn read_export(
    stdout: &str,
    stderr: &str,
    width: u32,
) -> (Option<PowerPointProcess>, Result<Exported, String>) {
    let owner = owner_line(stdout);
    if stdout.contains(UNAVAILABLE) {
        return (owner, Err(UNAVAILABLE.to_string()));
    }
    let Some(line) = stdout.lines().find(|l| l.trim_start().starts_with("OK ")) else {
        return (owner, Err(format!("PowerPoint export failed: {}", stderr.trim())));
    };
    let mut parts = line.split_whitespace().skip(1);
    let count = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let w = parts.next().and_then(|s| s.parse().ok()).unwrap_or(width);
    let h = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    if count == 0 {
        return (owner, Err("PowerPoint exported no slides".to_string()));
    }
    (owner, Ok((count, w, h)))
}

/// The PowerPoint Hark owns after it stopped an export. `owned` is the one it
/// owned before, `record` the export's `export-state.txt` if it wrote one, and
/// `cleanup` what `CLEANUP_SCRIPT` printed. An `OWNER` line from the cleanup
/// names a PowerPoint the attach started. Otherwise a PowerPoint the export
/// owned stays owned unless the cleanup quit it or found it gone, so a later
/// export can quit it.
#[cfg(any(target_os = "windows", test))]
fn owner_after_stop(
    owned: Option<PowerPointProcess>,
    record: Option<&str>,
    cleanup: &str,
) -> Option<PowerPointProcess> {
    if let Some(owner) = owner_line(cleanup) {
        return Some(owner);
    }
    let lines: Vec<&str> = record.map(|r| r.lines().map(str::trim).collect()).unwrap_or_default();
    let used = lines.get(3).and_then(|l| PowerPointProcess::parse(l));
    let (Some(used), Some(&"True")) = (used, lines.get(2)) else {
        return owned;
    };
    match first_word(cleanup) {
        "QUIT" | "GONE" => None,
        _ => Some(used),
    }
}

/// The first word a script printed.
#[cfg(any(target_os = "windows", test))]
fn first_word(stdout: &str) -> &str {
    stdout.split_whitespace().next().unwrap_or("")
}

/// How long one export may run. PowerPoint stuck on a dialog would otherwise
/// hold `EXPORTS`, and with it every later import and refresh.
#[cfg(target_os = "windows")]
const EXPORT_LIMIT: Duration = Duration::from_secs(5 * 60);

/// How long putting PowerPoint back after a stopped export may run. A
/// PowerPoint still stuck on a dialog does not answer it either.
#[cfg(target_os = "windows")]
const CLEANUP_LIMIT: Duration = Duration::from_secs(30);

/// What to tell the operator after a stopped export, from what
/// `CLEANUP_SCRIPT` printed. Empty output means it failed or ran too long.
#[cfg(any(target_os = "windows", test))]
fn cleanup_note(stdout: &str) -> String {
    const CLOSE_IT: &str = "Close PowerPoint before you import again. If it has no window, end it in Task Manager.";
    let line = stdout.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let mut words = line.split_whitespace();
    match words.next().unwrap_or("") {
        "QUIT" => "Hark stopped the export and closed PowerPoint.".to_string(),
        "RESTORED" => "Hark stopped the export and closed its copy of the deck. PowerPoint stays open.".to_string(),
        "PARTIAL" => {
            let steps: Vec<&str> = words
                .filter_map(|w| match w {
                    "close" => Some("close its copy of the deck"),
                    "alerts" => Some("restore PowerPoint's alert setting"),
                    "security" => Some("restore PowerPoint's macro setting"),
                    "quit" => Some("close PowerPoint"),
                    _ => None,
                })
                .collect();
            let steps = if steps.is_empty() { "put PowerPoint back".to_string() } else { steps.join(" or ") };
            format!("Hark stopped the export but could not {steps}. {CLOSE_IT}")
        }
        "GONE" => "Hark stopped the export. PowerPoint is no longer running.".to_string(),
        "STUCK" => format!("Hark stopped the export. PowerPoint started but did not answer, so Hark left it as it is. {CLOSE_IT}"),
        "UNKNOWN" => {
            format!("Hark stopped the export but could not tell which PowerPoint it used, so it left PowerPoint as it is. {CLOSE_IT}")
        }
        "UNCHANGED" => "Hark stopped the export. PowerPoint may be showing a dialog. Close it if it is open.".to_string(),
        _ => {
            "Hark stopped the export but could not close PowerPoint. It may still run in the \
             background. Close it in Task Manager before you import again."
                .to_string()
        }
    }
}

/// Read a child's pipe to the end on its own thread, so a full pipe never
/// blocks the child.
#[cfg(any(target_os = "windows", test))]
fn read_all(pipe: Option<impl std::io::Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    })
}

/// Run `command` and collect its output. When it runs longer than `limit`,
/// kill it, call `on_timeout` and return an error that ends with its note.
#[cfg(any(target_os = "windows", test))]
fn output_within(
    mut command: std::process::Command,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<std::process::Output, String> {
    use std::process::Stdio;
    use std::time::Instant;

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("launch powershell: {e}"))?;
    let stdout = read_all(child.stdout.take());
    let stderr = read_all(child.stderr.take());
    let deadline = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "PowerPoint did not finish within {} seconds. {}",
                limit.as_secs(),
                on_timeout()
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    Ok(std::process::Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

#[cfg(target_os = "windows")]
fn export_slides(source: &Path, out_dir: &Path, width: u32) -> Result<(usize, u32, u32), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let owned = *OWNED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(RENDER_SCRIPT)])
        .env("HARK_PPTX_IN", source)
        .env("HARK_PPTX_OUT", out_dir)
        .env("HARK_PPTX_WIDTH", width.to_string())
        .env("HARK_PPTX_OWNED", owned.map(|p| p.to_string()).unwrap_or_default())
        .creation_flags(CREATE_NO_WINDOW);
    let output = output_within(command, EXPORT_LIMIT, || restore_after_timeout(out_dir, owned))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let (owner, exported) = read_export(&stdout, &stderr, width);
    *OWNED.lock().unwrap_or_else(PoisonError::into_inner) = owner;
    exported
}

/// A script for -EncodedCommand, which takes it as UTF-16LE in base64, so
/// quoting can't break it.
#[cfg(target_os = "windows")]
fn encode_script(script: &str) -> String {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// Put PowerPoint back after the export in `out_dir` was killed, note which
/// PowerPoint Hark still owns, and say what the operator still has to do.
/// `owned` is the PowerPoint Hark owned when the export began.
#[cfg(target_os = "windows")]
fn restore_after_timeout(out_dir: &Path, owned: Option<PowerPointProcess>) -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let record = std::fs::read_to_string(out_dir.join("export-state.txt")).ok();
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(CLEANUP_SCRIPT)])
        .env("HARK_PPTX_OUT", out_dir)
        .creation_flags(CREATE_NO_WINDOW);
    let stdout = output_within(command, CLEANUP_LIMIT, String::new)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    *OWNED.lock().unwrap_or_else(PoisonError::into_inner) = owner_after_stop(owned, record.as_deref(), &stdout);
    cleanup_note(&stdout)
}

#[cfg(target_os = "windows")]
fn open_document(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // ShellExecute opens it with the registered handler, which is PowerPoint.
    Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:HARK_F"])
        .env("HARK_F", path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("open in PowerPoint: {e}"))
}

// ── Non-Windows stubs. COM only exists on Windows. ──────────────────────────

#[cfg(not(target_os = "windows"))]
fn export_slides(_source: &Path, _out_dir: &Path, _width: u32) -> Result<(usize, u32, u32), String> {
    Err(UNAVAILABLE.to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_document(_path: &Path) -> Result<(), String> {
    Err(UNAVAILABLE.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    /// A deck folder holding only `source.pptx`.
    fn deck() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_pptx_{}_{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
        dir
    }

    /// A stand-in exporter that writes `count` frames.
    fn writes(count: usize) -> impl FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String> {
        move |_, out, w| {
            for i in 1..=count {
                std::fs::write(out.join(format!("slide{i:03}.png")), b"png").unwrap();
            }
            Ok((count, w, 1080))
        }
    }

    /// The entries of `dir`, sorted, as names.
    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    /// The render folder a deck's slide paths point into.
    fn folder(r: &RenderedDeck) -> PathBuf {
        Path::new(&r.slide_paths[0]).parent().unwrap().to_path_buf()
    }

    /// An empty folder to import decks into.
    fn root() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_pptx_root_{}_{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn upload(data: &str) -> PptxUpload {
        PptxUpload { name: "a.pptx".into(), data: data.into() }
    }

    /// An exporter that writes one frame, or fails on the calls `fails` names.
    fn nth_fails(
        calls: &AtomicU32,
        fails: u32,
    ) -> impl Fn(&Path, &Path, u32) -> Result<(usize, u32, u32), String> + '_ {
        move |_, out, w| {
            if calls.fetch_add(1, Ordering::Relaxed) == fails {
                return Err(UNAVAILABLE.to_string());
            }
            std::fs::write(out.join("slide001.png"), b"png").unwrap();
            Ok((1, w, 1080))
        }
    }

    #[test]
    fn an_import_that_fails_to_render_leaves_no_deck_behind() {
        let root = root();
        let put = |p: &Path| std::fs::write(p, b"pptx").map_err(|e| e.to_string());
        let err = import_into(&root, put, |_, _, _| Err(UNAVAILABLE.to_string())).err();
        assert_eq!(err.as_deref(), Some(UNAVAILABLE));
        assert!(names(&root).is_empty(), "{:?}", names(&root));
    }

    #[test]
    fn an_import_whose_copy_fails_leaves_no_deck_behind() {
        let root = root();
        let r = import_into(&root, |_| Err("copy failed".to_string()), writes(1));
        assert!(r.is_err());
        assert!(names(&root).is_empty(), "{:?}", names(&root));
    }

    #[test]
    fn an_import_that_renders_keeps_its_deck() {
        let root = root();
        let put = |p: &Path| std::fs::write(p, b"pptx").map_err(|e| e.to_string());
        let r = import_into(&root, put, writes(1)).unwrap();
        assert_eq!(names(&root), vec![r.id.clone()]);
        assert!(root.join(&r.id).join("source.pptx").exists());
    }

    #[test]
    fn a_dropped_batch_that_fails_removes_the_decks_it_made() {
        let root = root();
        let calls = AtomicU32::new(0);
        let files = (0..4).map(|_| upload("cHB0eA==")).collect();
        assert!(import_uploads(&root, files, nth_fails(&calls, 2)).is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 3, "stops at the failure");
        assert!(names(&root).is_empty(), "{:?}", names(&root));
    }

    #[test]
    fn a_dropped_batch_with_bad_bytes_removes_the_decks_it_made() {
        let root = root();
        let calls = AtomicU32::new(0);
        let files = vec![upload("cHB0eA=="), upload("not base64!")];
        assert!(import_uploads(&root, files, nth_fails(&calls, u32::MAX)).is_err());
        assert!(names(&root).is_empty(), "{:?}", names(&root));
    }

    #[test]
    fn a_dropped_batch_that_renders_keeps_every_deck() {
        let root = root();
        let calls = AtomicU32::new(0);
        let files = vec![upload("cHB0eA=="), upload("cHB0eA==")];
        let decks = import_uploads(&root, files, nth_fails(&calls, u32::MAX)).unwrap();
        let mut ids: Vec<String> = decks.iter().map(|d| d.id.clone()).collect();
        ids.sort();
        assert_eq!(names(&root), ids);
        for d in &decks {
            assert_eq!(std::fs::read(&d.source_path).unwrap(), b"pptx");
        }
    }

    #[test]
    fn renders_into_a_new_folder_and_returns_its_paths() {
        let dir = deck();
        let r = render_dir("d", &dir, Some(&[]), writes(2)).unwrap();
        let out = folder(&r);
        assert_eq!(out.parent(), Some(dir.as_path()));
        assert!(render_stamp(out.file_name().unwrap().to_str().unwrap()).is_some());
        assert_eq!(r.slide_paths.len(), 2);
        assert!(r.slide_paths.iter().all(|p| Path::new(p).exists()));
        assert_eq!(r.slide_count, 2);
    }

    #[test]
    fn a_failed_render_keeps_the_old_one_and_removes_its_folder() {
        let dir = deck();
        let old = render_dir("d", &dir, Some(&[]), writes(2)).unwrap();
        let before = names(&dir);

        let err = render_dir("d", &dir, Some(&[]), |_, out: &Path, _| {
            std::fs::write(out.join("slide001.png"), b"png").unwrap();
            Err("PowerPoint export failed".to_string())
        });

        assert!(err.is_err());
        assert_eq!(names(&dir), before);
        assert!(old.slide_paths.iter().all(|p| Path::new(p).exists()));
    }

    #[test]
    fn zero_slides_is_a_failure() {
        let dir = deck();
        let old = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        let before = names(&dir);

        let err = render_dir("d", &dir, Some(&[]), |_, _: &Path, w| Ok((0, w, 1080)));

        assert_eq!(err.err().as_deref(), Some("PowerPoint exported no slides"));
        assert_eq!(names(&dir), before);
        assert!(Path::new(&old.slide_paths[0]).exists());
    }

    #[test]
    fn a_missing_frame_is_a_failure() {
        let dir = deck();
        let before = names(&dir);
        let err = render_dir("d", &dir, Some(&[]), |_, out: &Path, w| {
            std::fs::write(out.join("slide001.png"), b"png").unwrap();
            Ok((2, w, 1080))
        });
        assert!(err.is_err());
        assert_eq!(names(&dir), before);
    }

    #[test]
    fn a_missing_source_touches_nothing() {
        let dir = deck();
        let old = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        std::fs::remove_file(dir.join("source.pptx")).unwrap();
        let before = names(&dir);

        assert!(render_dir("d", &dir, Some(&[]), writes(1)).is_err());
        assert_eq!(names(&dir), before);
        assert!(Path::new(&old.slide_paths[0]).exists());
    }

    /// The folder name of a render, as the frontend names it in `keep`.
    fn name(r: &RenderedDeck) -> String {
        folder(r).file_name().unwrap().to_string_lossy().into_owned()
    }

    #[test]
    fn a_folder_the_deck_still_uses_survives_any_number_of_renders() {
        // The saved library names `saved`. Two later renders never reached
        // it, for example because Hark closed inside the save delay twice.
        let dir = deck();
        let saved = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        let keep = vec![name(&saved)];
        render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
        render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

        // The next render fails, so the saved deck is all there is to show.
        let err = render_dir("d", &dir, Some(&keep), |_, _: &Path, _| Err("PowerPoint export failed".to_string()));

        assert!(err.is_err());
        assert!(Path::new(&saved.slide_paths[0]).exists());
    }

    #[test]
    fn with_no_keep_list_a_failed_render_removes_no_finished_render() {
        // The window reloaded after a save failed. The file names `saved`,
        // the store plugin's copy names `newer`, and the frontend cannot
        // tell which, so it sends no keep list.
        let dir = deck();
        let saved = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        let newer = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        let cut = dir.join("r99999999999999");
        std::fs::create_dir(&cut).unwrap();

        let err = render_dir("d", &dir, None, |_, _: &Path, _| Err("PowerPoint export failed".to_string()));

        assert!(err.is_err());
        assert!(Path::new(&saved.slide_paths[0]).exists());
        assert!(Path::new(&newer.slide_paths[0]).exists());
        // An unfinished folder is never a render a file names.
        assert!(!cut.exists());
    }

    #[test]
    fn an_older_folder_nothing_uses_goes_and_the_newest_stays() {
        let dir = deck();
        let used = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        let keep = vec![name(&used)];
        let unused = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
        let newest = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

        let next = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

        let mut want = vec!["source.pptx".to_string(), name(&used), name(&newest), name(&next)];
        want.sort();
        assert_eq!(names(&dir), want);
        assert!(!folder(&unused).exists());
    }

    #[test]
    fn top_level_frames_the_deck_still_uses_survive() {
        let dir = deck();
        std::fs::write(dir.join("slide001.png"), b"png").unwrap();
        std::fs::write(dir.join("slide002.png"), b"png").unwrap();
        let keep = vec![String::new()];

        render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
        render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
        render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

        assert!(dir.join("slide001.png").exists());
        assert!(dir.join("slide002.png").exists());
    }

    #[test]
    fn top_level_frames_stay_as_the_newest_render_then_go_once_unused() {
        let dir = deck();
        std::fs::write(dir.join("slide001.png"), b"png").unwrap();

        // No render folder yet, so the top-level frames are the newest render.
        render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        assert!(dir.join("slide001.png").exists());

        render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        assert!(!dir.join("slide001.png").exists());
    }

    #[test]
    fn a_delete_waits_for_a_running_render_of_the_same_deck() {
        use std::sync::mpsc;
        let dir = deck();
        let root = dir.parent().unwrap().to_path_buf();
        let id = dir.file_name().unwrap().to_string_lossy().into_owned();
        let (started_tx, started) = mpsc::channel();
        let (release, release_rx) = mpsc::channel::<()>();

        let render = {
            let (root, id) = (root.clone(), id.clone());
            std::thread::spawn(move || {
                rerender_in(&root, &id, Some(&[]), move |_, out: &Path, w| {
                    started_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    std::fs::write(out.join("slide001.png"), b"png").unwrap();
                    Ok((1, w, 1080))
                })
            })
        };
        started.recv().unwrap();
        let (deleted_tx, deleted) = mpsc::channel();
        let delete = {
            let (root, id) = (root.clone(), id.clone());
            std::thread::spawn(move || {
                delete_in(&root, &id).unwrap();
                deleted_tx.send(()).unwrap();
            })
        };

        // The delete blocks while the render holds the deck.
        assert!(deleted.recv_timeout(Duration::from_millis(300)).is_err());
        assert!(dir.join("source.pptx").exists());

        release.send(()).unwrap();
        assert!(render.join().unwrap().is_ok());
        deleted.recv_timeout(Duration::from_secs(5)).unwrap();
        delete.join().unwrap();
        assert!(!dir.exists());
    }

    #[test]
    fn two_renders_of_one_deck_never_overlap() {
        use std::sync::atomic::AtomicBool;
        let dir = deck();
        let root = dir.parent().unwrap().to_path_buf();
        let id = dir.file_name().unwrap().to_string_lossy().into_owned();
        let busy = Arc::new(AtomicBool::new(false));
        let overlapped = Arc::new(AtomicBool::new(false));

        let threads: Vec<_> = (0..4)
            .map(|_| {
                let (root, id) = (root.clone(), id.clone());
                let (busy, overlapped) = (Arc::clone(&busy), Arc::clone(&overlapped));
                std::thread::spawn(move || {
                    rerender_in(&root, &id, Some(&[]), move |_, out: &Path, w| {
                        if busy.swap(true, Ordering::SeqCst) {
                            overlapped.store(true, Ordering::SeqCst);
                        }
                        std::thread::sleep(Duration::from_millis(50));
                        std::fs::write(out.join("slide001.png"), b"png").unwrap();
                        busy.store(false, Ordering::SeqCst);
                        Ok((1, w, 1080))
                    })
                })
            })
            .collect();
        for t in threads {
            assert!(t.join().unwrap().is_ok());
        }
        assert!(!overlapped.load(Ordering::SeqCst));
    }

    #[test]
    fn exports_of_different_decks_never_overlap() {
        use std::sync::atomic::AtomicBool;
        let busy = Arc::new(AtomicBool::new(false));
        let overlapped = Arc::new(AtomicBool::new(false));

        let threads: Vec<_> = (0..4)
            .map(|_| {
                let dir = deck();
                let (busy, overlapped) = (Arc::clone(&busy), Arc::clone(&overlapped));
                std::thread::spawn(move || {
                    render_dir("d", &dir, Some(&[]), move |_, out: &Path, w| {
                        if busy.swap(true, Ordering::SeqCst) {
                            overlapped.store(true, Ordering::SeqCst);
                        }
                        std::thread::sleep(Duration::from_millis(50));
                        std::fs::write(out.join("slide001.png"), b"png").unwrap();
                        busy.store(false, Ordering::SeqCst);
                        Ok((1, w, 1080))
                    })
                })
            })
            .collect();
        for t in threads {
            assert!(t.join().unwrap().is_ok());
        }
        assert!(!overlapped.load(Ordering::SeqCst));
    }

    #[test]
    fn a_deck_id_that_is_not_one_folder_name_touches_nothing() {
        // `outer` holds a source of its own, and `root` holds deck `d`.
        let outer = deck();
        let root = outer.join("root");
        std::fs::create_dir_all(root.join("d")).unwrap();
        std::fs::write(root.join("d").join("source.pptx"), b"pptx").unwrap();
        let absolute = outer.to_string_lossy().into_owned();

        for id in ["", ".", "..", "../root", "d/..", "d/", "./d", "a/b", absolute.as_str()] {
            assert!(delete_in(&root, id).is_err(), "delete {id:?}");
            assert!(rerender_in(&root, id, Some(&[]), writes(1)).is_err(), "render {id:?}");
        }

        assert_eq!(names(&outer), vec!["root".to_string(), "source.pptx".to_string()]);
        assert_eq!(names(&root), vec!["d".to_string()]);
        assert_eq!(names(&root.join("d")), vec!["source.pptx".to_string()]);
        delete_in(&root, "d").unwrap();
        assert!(!root.join("d").exists());
    }

    /// A command that waits about 30 seconds.
    fn slow_command() -> std::process::Command {
        if cfg!(windows) {
            let mut c = std::process::Command::new("powershell");
            c.args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 30"]);
            c
        } else {
            let mut c = std::process::Command::new("sleep");
            c.arg("30");
            c
        }
    }

    /// A command that prints `OK 2 1920 1080` and writes `warn` to stderr.
    fn quick_command() -> std::process::Command {
        if cfg!(windows) {
            let mut c = std::process::Command::new("cmd");
            c.args(["/C", "echo OK 2 1920 1080& echo warn 1>&2"]);
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.args(["-c", "echo OK 2 1920 1080; echo warn >&2"]);
            c
        }
    }

    #[test]
    fn an_export_that_runs_too_long_is_killed_cleaned_up_and_fails() {
        use std::time::Instant;
        let started = Instant::now();
        let mut cleanups = 0;

        let err = output_within(slow_command(), Duration::from_millis(300), || {
            cleanups += 1;
            cleanup_note("QUIT")
        })
        .unwrap_err();

        assert_eq!(cleanups, 1);
        assert!(err.starts_with("PowerPoint did not finish"), "{err}");
        assert!(err.ends_with("closed PowerPoint."), "{err}");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn an_export_that_finishes_returns_its_output_without_cleanup() {
        let mut cleanups = 0;

        let out = output_within(quick_command(), Duration::from_secs(30), || {
            cleanups += 1;
            String::new()
        })
        .unwrap();

        assert_eq!(cleanups, 0);
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "OK 2 1920 1080");
        assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "warn");
    }

    #[test]
    fn a_stopped_export_says_whether_powerpoint_was_closed() {
        assert!(cleanup_note("QUIT\r\n").contains("closed PowerPoint"));
        assert!(cleanup_note("RESTORED").contains("PowerPoint stays open"));
        assert!(cleanup_note("GONE").contains("no longer running"));
        assert!(cleanup_note("UNCHANGED").contains("Close it if it is open"));
        // The cleanup failed, ran too long or printed nothing.
        assert!(cleanup_note("").contains("Close it in Task Manager"));
        assert!(cleanup_note("noise").contains("Close it in Task Manager"));
    }

    /// Where `needle` sits in `script`. Panics when it is missing.
    fn at(script: &str, needle: &str) -> usize {
        script.find(needle).unwrap_or_else(|| panic!("missing: {needle}"))
    }

    #[test]
    fn a_stopped_export_names_each_step_that_failed() {
        let note = cleanup_note("PARTIAL close alerts\r\n");
        assert!(note.contains("could not close its copy of the deck or restore PowerPoint's alert setting"), "{note}");
        assert!(note.contains("Task Manager"), "{note}");
        assert!(cleanup_note("PARTIAL security").contains("macro setting"));
        assert!(cleanup_note("PARTIAL quit").contains("could not close PowerPoint"));
        assert!(cleanup_note("UNKNOWN").contains("could not tell which PowerPoint"));
    }

    #[test]
    fn the_export_records_powerpoint_before_it_changes_it() {
        let s = RENDER_SCRIPT;
        // The PowerPoint this export got is told by the processes before and
        // after it attaches, by id and start time.
        assert!(s.contains("'{0} {1}' -f $p.Id, $p.StartTime.Ticks"));
        let before = at(s, "$before = @(Get-PowerPoint)");
        let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
        let after = at(s, "$now = @(Get-PowerPoint)");
        assert!(before < attach && attach < after);
        assert!(s.contains("$new = @($now | Where-Object { $before -notcontains $_ })"));
        // Hark owns it when it is new and COM started it, or an earlier export did.
        assert!(s.contains(
            "$started = $used -ne '' -and ($launched -or $used -eq $env:HARK_PPTX_OWNED)"
        ));
        // A process seen before the attach no longer counts as the operator's.
        assert!(!s.contains("-not (Get-Process"));
        // The owner is on record before the first call that can hang.
        let first = at(s, r#"Set-Content -LiteralPath $state -Value @('', '', "$started", $used, $listed)"#);
        assert!(after < first && first < at(s, "$alerts = $pp.DisplayAlerts"));
        // It runs inside the try, so a failed write still quits what Hark started.
        assert!(at(s, "try {\n  # Record it") < first);
        let write = at(
            s,
            r#"Set-Content -LiteralPath $state -Value @("$([int]$alerts)", "$([int]$security)", "$started", $used, $listed)"#,
        );
        assert!(at(s, "$alerts = $pp.DisplayAlerts") < write);
        assert!(at(s, "$security = $pp.AutomationSecurity") < write);
        assert!(write < at(s, "$pp.DisplayAlerts = 1"));
        assert!(write < at(s, "$pp.AutomationSecurity = 3"));
        assert!(write < at(s, "Presentations.Open("));
        // A finished export quits only a PowerPoint Hark owns, if empty.
        assert!(s.contains("if ($started -and $pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true }"));
        assert_eq!(s.matches("$pp.Quit()").count(), 1);
        // It tells Rust what Hark owns after it.
        assert!(s.contains("if (-not $quit) { $owner = $used }"));
        assert!(s.contains("} elseif (@(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) {"));
        assert!(s.contains(r#"if ($owner) { Write-Output "OWNER $owner" }"#));
        // A finished export removes the record in its finally.
        assert!(at(s, "} finally {") < s.rfind("Remove-Item -LiteralPath $state").unwrap());
    }

    // Fable 1, Sol 3: New-Object starts PowerPoint, then throws or hangs.
    #[test]
    fn the_export_records_the_processes_before_its_attach() {
        let s = RENDER_SCRIPT;
        let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
        // On record before the attach, outside the try a stop never reaches.
        let early = at(s, "Set-Content -LiteralPath $state -Value @('', '', '', '', $listed)");
        assert!(at(s, "$listed = $before -join ','") < early && early < attach);
        // A failed attach names a PowerPoint it started, so Hark owns it.
        let caught = at(s, "} catch {\n  # The attach may have started PowerPoint");
        let unavailable = at(s, "Write-Output 'POWERPOINT_UNAVAILABLE'");
        assert!(attach < caught && caught < unavailable);
        let launched = at(s, "$owner = Get-Launched $before");
        let owner = at(s, r#"if ($owner) { Write-Output "OWNER $owner" }"#);
        assert!(caught < launched && launched < owner && owner < unavailable);
        // Or the earlier one, which Hark still owns while it runs.
        let earlier = "if (-not $owner -and @(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) { $owner = $env:HARK_PPTX_OWNED }";
        assert!(launched < at(s, earlier) && at(s, earlier) < owner);
        // Only one new process that COM started counts.
        assert!(s.contains("if ($new.Count -eq 1 -and (Test-ComLaunched $new[0])) { $new[0] } else { '' }"));
    }

    #[test]
    fn a_stop_inside_the_attach_owns_the_powerpoint_it_started() {
        let s = CLEANUP_SCRIPT;
        let none = at(s, "if (-not $used) {");
        // Only a record from before the attach returned, and only the one
        // new process COM started since the processes it lists.
        let launched = at(
            s,
            "if (-not $state[2]) { $launched = Get-Launched @(([string]$state[4]) -split ',' | Where-Object { $_ }) }",
        );
        let stuck = at(s, r#"if ($launched) { Write-Output 'STUCK'; Write-Output "OWNER $launched"; exit 0 }"#);
        assert!(none < launched && launched < stuck && stuck < at(s, "New-Object -ComObject"));

        // Rust then owns it, so a later export that reaches it quits it.
        let record = format!("\r\n\r\n\r\n\r\n{OLD}\r\n");
        let out = format!("STUCK\r\nOWNER {NEW}\r\n");
        assert_eq!(owner_after_stop(None, Some(&record), &out), Some(NEW));
        assert!(cleanup_note(&out).contains("did not answer"));
        assert!(cleanup_note(&out).contains("Task Manager"));
        // Nothing new is known without an OWNER line.
        assert_eq!(owner_after_stop(Some(OLD), Some(&record), "UNKNOWN"), Some(OLD));
    }

    #[test]
    fn a_failed_attach_still_says_which_powerpoint_hark_owns() {
        let out = format!("OWNER {NEW}\r\nPOWERPOINT_UNAVAILABLE\r\n");
        let (owner, exported) = read_export(&out, "", 1920);
        assert_eq!(owner, Some(NEW));
        assert_eq!(exported.err().as_deref(), Some(UNAVAILABLE));
        // A finished export reads as before.
        let (owner, exported) = read_export(&format!("OK 3 1920 1080\r\nOWNER {OLD}\r\n"), "", 1920);
        assert_eq!(owner, Some(OLD));
        assert_eq!(exported, Ok((3, 1920, 1080)));
        let (owner, exported) = read_export("", "boom", 1920);
        assert_eq!(owner, None);
        assert_eq!(exported.err().as_deref(), Some("PowerPoint export failed: boom"));
    }

    // Fable 2, Sol 1: a PowerPoint that appears at the same time is not proof.
    #[test]
    fn hark_owns_only_the_powerpoint_its_com_object_reaches_and_com_started() {
        let s = RENDER_SCRIPT;
        // The process behind the COM object comes from its window.
        assert!(s.contains("[Hark.Win]::GetWindowThreadProcessId([System.IntPtr][long]$app.HWND, [ref]$procId)"));
        assert!(s.contains("if ($p.ProcessName -ne 'POWERPNT') { return '' }"));
        // COM adds -Embedding when it starts PowerPoint. The operator's has none.
        assert!(s.contains("[bool]($line -match '(?i)[-/]embedding\\b')"));
        let target = at(s, "$used = Get-ComTarget $pp");
        let fallback = at(
            s,
            "if (-not $used) { if ($new.Count -eq 1) { $used = $new[0] } elseif ($new.Count -eq 0 -and $now.Count -eq 1) { $used = $now[0] } }",
        );
        let launched = at(s, "$launched = $new.Count -eq 1 -and $new[0] -eq $used -and (Test-ComLaunched $used)");
        assert!(target < fallback && fallback < launched && launched < at(s, "$started = "));
        // A PowerPoint with a window is the operator's, so it never quits.
        assert_eq!(s.matches("$pp.Quit()").count(), s.matches("$pp.Visible -eq 0) { $pp.Quit()").count());
    }

    #[test]
    fn the_cleanup_quits_only_a_powerpoint_its_own_attach_started() {
        let s = CLEANUP_SCRIPT;
        let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
        let target = at(s, "$target = Get-ComTarget $pp");
        let other = at(s, "if ($target -ne $used -and ($target -or $fresh.Count -gt 0)) {");
        assert!(attach < target && target < other && other < at(s, "$failed = @()"));
        // It quits that PowerPoint only when COM started it as a new process.
        let mine = at(s, "$mine = $target -and $fresh -contains $target -and (Test-ComLaunched $target)");
        let quit = at(
            s,
            "if ($mine) { try { if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {} }",
        );
        assert!(other < mine && mine < quit);
        // The operator's PowerPoint still runs, so it says it left it.
        assert!(s.contains("if (@(Get-PowerPoint) -contains $used) { Write-Output 'UNKNOWN' } else { Write-Output 'GONE' }"));
        assert!(s.contains(r#"if ($mine -and -not $quit) { Write-Output "OWNER $target" }"#));
        // Every quit needs no deck and no window.
        assert_eq!(s.matches("$pp.Quit()").count(), s.matches("$pp.Visible -eq 0) { $pp.Quit()").count());
        assert_eq!(s.matches("$pp.Quit()").count(), 2);

        // The export used the operator's PowerPoint, which still runs.
        let theirs = format!("1\r\n1\r\nFalse\r\n{OLD}\r\n\r\n");
        assert_eq!(owner_after_stop(None, Some(&theirs), "UNKNOWN"), None);
        assert!(cleanup_note("UNKNOWN").contains("left PowerPoint as it is"));
    }

    // Sol 2: a setting that could not be read is never changed.
    #[test]
    fn the_export_changes_no_setting_it_could_not_record() {
        let s = RENDER_SCRIPT;
        // A failed read or change ends the export inside the try.
        for line in [
            "  $alerts = $pp.DisplayAlerts\n",
            "  $security = $pp.AutomationSecurity\n",
            "  $pp.DisplayAlerts = 1\n",
            "  $pp.AutomationSecurity = 3\n",
        ] {
            assert!(s.contains(line), "{line}");
        }
        for swallowed in [
            "try { $alerts = $pp.DisplayAlerts } catch {}",
            "try { $security = $pp.AutomationSecurity } catch {}",
            "try { $pp.DisplayAlerts = 1 } catch {}",
            "try { $pp.AutomationSecurity = 3 } catch {}",
        ] {
            assert!(!s.contains(swallowed), "{swallowed}");
        }
        assert!(at(s, "$security = $pp.AutomationSecurity") < at(s, "$pp.DisplayAlerts = 1"));
        // The finally puts back only what was read.
        assert!(s.contains("if ($null -ne $alerts) { try { $pp.DisplayAlerts = $alerts } catch {} }"));
        assert!(s.contains("if ($null -ne $security) { try { $pp.AutomationSecurity = $security } catch {} }"));
    }

    #[test]
    fn the_cleanup_touches_only_the_powerpoint_the_export_used() {
        let s = CLEANUP_SCRIPT;
        assert!(s.contains("Join-Path $out 'export-state.txt'"));
        assert!(s.contains("$used = [string]$state[3]"));
        // It attaches only while that process, with its start time, is the
        // only PowerPoint running. It never starts one to clean up.
        let attach = at(s, "New-Object -ComObject");
        assert!(at(s, "if (-not $used) {\n") < attach);
        assert!(at(s, "if ($before -notcontains $used) { Write-Output 'GONE'; exit 0 }") < attach);
        assert!(at(s, "if ($before.Count -ne 1) { Write-Output 'UNKNOWN'; exit 0 }") < attach);
        for word in ["QUIT", "RESTORED", "GONE", "STUCK", "UNKNOWN", "UNCHANGED"] {
            assert!(s.contains(&format!("'{word}'")), "{word}");
        }
    }

    #[test]
    fn the_cleanup_tries_each_step_on_its_own() {
        let s = CLEANUP_SCRIPT;
        // It closes only the export copy, never the operator's decks.
        assert!(s.contains("if ($p.FullName -eq $copy) { $p.Close() }"));
        assert!(s.contains("} catch { $failed += 'close' }"));
        assert!(s.contains("try { $pp.DisplayAlerts = [int]$state[0] } catch { $failed += 'alerts' }"));
        assert!(s.contains("try { $pp.AutomationSecurity = [int]$state[1] } catch { $failed += 'security' }"));
        assert!(at(s, "$failed += 'close'") < at(s, "$pp.DisplayAlerts = [int]"));
        // It quits only a PowerPoint Hark owns that has no decks now.
        assert!(s.contains("if ($state[2] -eq 'True') {"));
        assert!(s.contains("if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); Write-Output 'QUIT'; exit 0 }"));
        assert!(s.contains("} catch { $failed += 'quit' }"));
        assert!(s.contains("Write-Output ('PARTIAL ' + ($failed -join ' '))"));
    }

    const OLD: PowerPointProcess = PowerPointProcess { id: 4242, ticks: 638_000_000_000_000_000 };
    const NEW: PowerPointProcess = PowerPointProcess { id: 5151, ticks: 638_000_000_100_000_000 };

    #[test]
    fn a_process_reads_back_as_the_scripts_write_it() {
        assert_eq!(PowerPointProcess::parse(&OLD.to_string()), Some(OLD));
        assert_eq!(PowerPointProcess::parse("4242"), None);
        assert_eq!(PowerPointProcess::parse("4242 x"), None);
        assert_eq!(PowerPointProcess::parse("4242 1 2"), None);
        assert_eq!(PowerPointProcess::parse(""), None);
    }

    #[test]
    fn a_finished_export_says_which_powerpoint_hark_still_owns() {
        let out = format!("OK 3 1920 1080\r\nOWNER {NEW}\r\n");
        assert_eq!(owner_line(&out), Some(NEW));
        // No OWNER line: the export quit its PowerPoint, or owned none.
        assert_eq!(owner_line("OK 3 1920 1080\r\n"), None);
        assert_eq!(owner_line("POWERPOINT_UNAVAILABLE"), None);
    }

    #[test]
    fn a_stopped_export_keeps_the_powerpoint_it_could_not_quit() {
        let started = format!("1\r\n1\r\nTrue\r\n{NEW}\r\n");
        // The cleanup could not reach it, so a later export may quit it.
        assert_eq!(owner_after_stop(None, Some(&started), ""), Some(NEW));
        assert_eq!(owner_after_stop(None, Some(&started), "RESTORED"), Some(NEW));
        assert_eq!(owner_after_stop(None, Some(&started), "PARTIAL close"), Some(NEW));
        // The owner is on record even when the stop came before the settings.
        let early = format!("\r\n\r\nTrue\r\n{NEW}\r\n");
        assert_eq!(owner_after_stop(Some(OLD), Some(&early), "UNKNOWN"), Some(NEW));
        // Quit or gone, so Hark owns nothing.
        assert_eq!(owner_after_stop(None, Some(&started), "QUIT"), None);
        assert_eq!(owner_after_stop(Some(OLD), Some(&started), "GONE"), None);
    }

    #[test]
    fn a_stopped_export_of_the_operators_powerpoint_keeps_the_earlier_owner() {
        let theirs = format!("1\r\n1\r\nFalse\r\n{NEW}\r\n");
        assert_eq!(owner_after_stop(Some(OLD), Some(&theirs), "RESTORED"), Some(OLD));
        assert_eq!(owner_after_stop(None, Some(&theirs), "RESTORED"), None);
        // No record, or no process on it: nothing new is known.
        assert_eq!(owner_after_stop(Some(OLD), None, "UNCHANGED"), Some(OLD));
        assert_eq!(owner_after_stop(Some(OLD), Some("\r\n\r\nFalse\r\n\r\n"), "UNKNOWN"), Some(OLD));
    }

    #[test]
    fn an_unfinished_folder_is_not_kept_as_the_current_render() {
        let dir = deck();
        let good = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
        // A render cut off by a crash: newer stamp, frames, no done marker.
        let cut = dir.join("r99999999999999");
        std::fs::create_dir(&cut).unwrap();
        std::fs::write(cut.join("slide001.png"), b"png").unwrap();

        render_dir("d", &dir, Some(&[]), writes(1)).unwrap();

        assert!(!cut.exists());
        assert!(Path::new(&good.slide_paths[0]).exists());
    }

    /// A time when every folder the test made counts as old.
    fn later() -> SystemTime {
        SystemTime::now() + IN_USE + Duration::from_secs(60)
    }

    /// A finished render folder in `dir` started `ago` before now.
    fn old_render(dir: &Path, ago: Duration) -> PathBuf {
        let at = (SystemTime::now() - ago).duration_since(SystemTime::UNIX_EPOCH).unwrap();
        let out = dir.join(format!("r{}", at.as_millis()));
        std::fs::create_dir(&out).unwrap();
        std::fs::write(out.join("slide001.png"), b"png").unwrap();
        std::fs::write(out.join(DONE), b"").unwrap();
        out
    }

    /// A pptx root holding deck folders `a` and `b`.
    fn root_with_decks() -> PathBuf {
        let root = deck();
        for id in ["a", "b"] {
            std::fs::create_dir(root.join(id)).unwrap();
        }
        root
    }

    #[test]
    fn the_first_boot_cleanup_removes_unused_folders() {
        let root = root_with_decks();
        let done = AtomicBool::new(false);

        assert!(cleanup_once(&done, Some(vec!["a".to_string()]), None, later(), || Ok(root.clone())).unwrap());

        assert!(root.join("a").exists());
        assert!(!root.join("b").exists());
    }

    // A reloaded window reads the store the plugin holds in memory. After a
    // failed save it no longer names a deck the file still names.
    #[test]
    fn a_later_boot_in_the_same_process_removes_nothing() {
        let root = root_with_decks();
        let done = AtomicBool::new(false);
        cleanup_once(&done, Some(vec!["a".to_string(), "b".to_string()]), None, later(), || Ok(root.clone())).unwrap();

        // It says so, and the frontend keeps every render it cannot place.
        assert!(!cleanup_once(&done, Some(vec!["a".to_string()]), None, later(), || Ok(root.clone())).unwrap());

        assert!(root.join("a").exists());
        assert!(root.join("b").exists());
    }

    // The first boot could not tell which folders are unused, so a reload
    // after it may not decide either.
    #[test]
    fn a_first_boot_that_keeps_everything_stops_later_boots_too() {
        let root = root_with_decks();
        let done = AtomicBool::new(false);
        // It still read the files that loaded, so it says it was first.
        assert!(cleanup_once(&done, None, None, later(), || Ok(root.clone())).unwrap());

        assert!(!cleanup_once(&done, Some(Vec::new()), None, later(), || Ok(root.clone())).unwrap());

        assert!(root.join("a").exists());
        assert!(root.join("b").exists());
    }

    /// Deck folder `id` in a pptx root, with `count` finished renders.
    fn deck_in(root: &Path, id: &str, count: usize) -> Vec<RenderedDeck> {
        let dir = root.join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
        (0..count).map(|_| render_dir(id, &dir, None, writes(1)).unwrap()).collect()
    }

    // The deck was refreshed after its last save landed, so the saved files
    // name `saved`, and `unused` is a render nothing shows.
    #[test]
    fn the_first_boot_removes_renders_no_saved_file_names() {
        let root = deck();
        let a = deck_in(&root, "a", 2);
        let (saved, unused) = (&a[0], &a[1]);
        let cut = root.join("a").join("r99999999999999");
        std::fs::create_dir(&cut).unwrap();
        let b = deck_in(&root, "b", 2);
        let done = AtomicBool::new(false);
        let renders = HashMap::from([("a".to_string(), vec![name(saved)])]);

        let ids = vec!["a".to_string(), "b".to_string()];
        assert!(cleanup_once(&done, Some(ids), Some(renders), later(), || Ok(root.clone())).unwrap());

        assert!(Path::new(&saved.slide_paths[0]).exists());
        assert!(!folder(unused).exists());
        assert!(!cut.exists());
        assert!(root.join("a").join("source.pptx").exists());
        // A deck the list names no render of keeps every render.
        assert!(b.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
    }

    #[test]
    fn the_first_boot_keeps_top_level_frames_the_files_name() {
        let root = deck();
        let a = deck_in(&root, "a", 1);
        std::fs::write(root.join("a").join("slide001.png"), b"png").unwrap();
        let done = AtomicBool::new(false);
        let renders = HashMap::from([("a".to_string(), vec![String::new()])]);

        cleanup_once(&done, Some(vec!["a".to_string()]), Some(renders), later(), || Ok(root.clone())).unwrap();

        assert!(root.join("a").join("slide001.png").exists());
        assert!(!folder(&a[0]).exists());
    }

    // A name that is not on disk means the list does not match this deck.
    // The renders stay, and so does a deck the list does not keep.
    #[test]
    fn the_first_boot_keeps_every_render_when_no_named_one_is_there() {
        let root = deck();
        let a = deck_in(&root, "a", 2);
        let done = AtomicBool::new(false);
        let renders = HashMap::from([("a".to_string(), vec!["r1".to_string()])]);

        cleanup_once(&done, Some(vec!["a".to_string()]), Some(renders), later(), || Ok(root.clone())).unwrap();

        assert!(a.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
    }

    // A named render that never finished does not show the names match
    // this deck, so the deck keeps every render.
    #[test]
    fn the_first_boot_counts_only_a_finished_named_render() {
        let root = deck();
        let a = deck_in(&root, "a", 1);
        let cut = root.join("a").join("r5");
        std::fs::create_dir(&cut).unwrap();
        let done = AtomicBool::new(false);
        let renders = HashMap::from([("a".to_string(), vec!["r5".to_string()])]);

        cleanup_once(&done, Some(vec!["a".to_string()]), Some(renders), later(), || Ok(root.clone())).unwrap();

        assert!(folder(&a[0]).exists());
        assert!(cut.exists());
    }

    // Only render folders and frames go. Any other folder stays.
    #[test]
    fn the_first_boot_keeps_folders_that_are_not_renders() {
        let root = deck();
        let a = deck_in(&root, "a", 2);
        let other = root.join("a").join("notes");
        std::fs::create_dir(&other).unwrap();
        let done = AtomicBool::new(false);
        let renders = HashMap::from([("a".to_string(), vec![name(&a[0])])]);

        cleanup_once(&done, Some(vec!["a".to_string()]), Some(renders), later(), || Ok(root.clone())).unwrap();

        assert!(folder(&a[0]).exists());
        assert!(!folder(&a[1]).exists());
        assert!(other.exists());
    }

    #[test]
    fn a_later_boot_removes_no_render() {
        let root = deck();
        let a = deck_in(&root, "a", 2);
        let done = AtomicBool::new(true);
        let renders = HashMap::from([("a".to_string(), vec![name(&a[0])])]);

        assert!(!cleanup_once(&done, Some(vec!["a".to_string()]), Some(renders), later(), || Ok(root.clone())).unwrap());

        assert!(a.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
    }

    // Deck locks and BOOT_CLEANUP hold only in one process. A second Hark that
    // boots while the first refreshes deck `a` must not take that render away,
    // running or just finished, before the first saves its paths.
    #[test]
    fn a_boot_keeps_renders_another_hark_just_started() {
        let root = deck();
        let dir = root.join("a");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
        let hour = Duration::from_secs(60 * 60);
        let saved = old_render(&dir, 3 * hour);
        let unused = old_render(&dir, 2 * hour);
        let finished = render_dir("a", &dir, None, writes(1)).unwrap();
        let running = new_render_folder(&dir).unwrap();
        let done = AtomicBool::new(false);
        let name = saved.file_name().unwrap().to_string_lossy().into_owned();
        let renders = HashMap::from([("a".to_string(), vec![name])]);

        let keep = Some(vec!["a".to_string()]);
        cleanup_once(&done, keep, Some(renders), SystemTime::now(), || Ok(root.clone())).unwrap();

        assert!(saved.exists());
        assert!(!unused.exists());
        assert!(Path::new(&finished.slide_paths[0]).exists());
        assert!(running.exists());
    }

    // The first Hark imports deck `new`. Its library has not saved it yet, so
    // the second Hark's saved files do not name it.
    #[test]
    fn a_boot_keeps_a_deck_folder_another_hark_just_made() {
        let root = root_with_decks();
        std::fs::create_dir(root.join("new")).unwrap();
        let keep = || Some(vec!["a".to_string()]);

        let done = AtomicBool::new(false);
        cleanup_once(&done, keep(), None, SystemTime::now(), || Ok(root.clone())).unwrap();
        assert!(root.join("new").exists());

        // A later boot, once nothing can still be writing it, removes it.
        let done = AtomicBool::new(false);
        cleanup_once(&done, keep(), None, later(), || Ok(root.clone())).unwrap();
        assert!(!root.join("new").exists());
        assert!(!root.join("b").exists());
    }

    // The boot cleanup takes deck locks and removes folders. Every other
    // command that deletes runs on a blocking thread, so this one does too.
    #[test]
    fn the_boot_cleanup_runs_off_the_calling_thread() {
        static DONE: AtomicBool = AtomicBool::new(false);
        let root = root_with_decks();
        let caller = std::thread::current().id();
        let (tx, rx) = std::sync::mpsc::channel();
        let root_at = root.clone();

        let first = tauri::async_runtime::block_on(cleanup_in_background(
            &DONE,
            Some(vec!["a".to_string()]),
            None,
            move || {
                tx.send(std::thread::current().id()).unwrap();
                Ok(root_at)
            },
        ))
        .unwrap();

        assert!(first);
        assert_ne!(rx.recv().unwrap(), caller);
        // Folders made just now may belong to another Hark, so both stay.
        assert!(root.join("b").exists());
    }

    // A clock set back keeps a render it just started. A stamp far ahead is
    // wrong, and a folder with it would otherwise never go.
    #[test]
    fn a_stamp_counts_as_recent_only_within_the_window() {
        let now = SystemTime::now();
        let minute = Duration::from_secs(60);
        assert!(recent(now - minute, now));
        // An export that waited behind others for half an hour.
        assert!(recent(now - 30 * minute, now));
        assert!(recent(now + minute, now));
        assert!(!recent(now - IN_USE - minute, now));
        assert!(!recent(now + IN_USE + minute, now));
    }

    // A folder name the clock cannot hold is a wrong stamp: it goes, and the
    // cleanup does not panic on it, as adding to the epoch would on Windows.
    #[test]
    fn a_boot_removes_a_render_stamped_past_any_clock() {
        let root = deck();
        let dir = root.join("a");
        std::fs::create_dir(&dir).unwrap();
        let saved = old_render(&dir, Duration::from_secs(3 * 60 * 60));
        let wrong = dir.join(format!("r{}", u64::MAX));
        std::fs::create_dir(&wrong).unwrap();
        let keep = [saved.file_name().unwrap().to_string_lossy().into_owned()];

        assert_eq!(unused_renders(&dir, &keep, SystemTime::now()), vec![wrong]);
    }
}
