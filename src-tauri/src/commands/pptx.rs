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

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime};

use hark_decks::disk_reason;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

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

fn pptx_root(app: &AppHandle) -> Result<PathBuf, String> {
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
pub async fn render_pptx(app: AppHandle, path: String) -> Result<RenderedDeck, String> {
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
pub fn render_pptx_bytes(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<RenderedDeck, String> {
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
pub async fn open_in_powerpoint(app: AppHandle, id: String) -> Result<(), String> {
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
            std::fs::remove_dir_all(&deck_dir).map_err(|e| disk_reason(&e))?;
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
        log::error!("[PPTX] PowerPoint export failed: {}", stderr.trim());
        let why = "PowerPoint couldn't export this deck. Check that it opens in PowerPoint, close it there, then try again.";
        return (owner, Err(why.to_string()));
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
/// kill it, call `on_timeout` and return an error that ends with its note. A
/// computer that doesn't allow PowerShell can't use PowerPoint, so an import
/// falls back.
#[cfg(any(target_os = "windows", test))]
fn output_within(
    mut command: std::process::Command,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<std::process::Output, String> {
    use std::process::Stdio;

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            log::warn!("[PPTX] PowerShell didn't run: {e}");
            UNAVAILABLE.to_string()
        })?;
    let stdout = read_all(child.stdout.take());
    let stderr = read_all(child.stderr.take());
    let status = wait_within(child, limit, on_timeout)?;
    Ok(std::process::Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

/// Run `command` like `output_within`, but read nothing it writes. A program it
/// starts could hold its pipes open until that program closes.
#[cfg(any(target_os = "windows", test))]
fn run_quietly(
    mut command: std::process::Command,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<(), String> {
    use std::process::Stdio;

    let child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| not_run(&e))?;
    let status = wait_within(child, limit, on_timeout)?;
    if status.success() {
        return Ok(());
    }
    log::error!("[PPTX] the deck didn't open: {status}");
    Err(NO_POWERPOINT.to_string())
}

#[cfg(any(target_os = "windows", test))]
fn not_run(e: &std::io::Error) -> String {
    log::error!("[PPTX] PowerShell didn't run: {e}");
    NO_POWERPOINT.to_string()
}

#[cfg(any(target_os = "windows", test))]
fn wait_within(
    mut child: std::process::Child,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<std::process::ExitStatus, String> {
    use std::time::Instant;

    let deadline = Instant::now() + limit;
    loop {
        if let Some(status) = child.try_wait().map_err(|e| not_run(&e))? {
            return Ok(status);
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
    }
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
    let (powerpoint, exported) = read_export(&stdout, &stderr, width);
    *OWNED.lock().unwrap_or_else(PoisonError::into_inner) = powerpoint;
    exported
}

/// A script for `-EncodedCommand`, which takes it as `UTF-16LE` in base64, so
/// quoting can't break it.
#[cfg(target_os = "windows")]
fn encode_script(script: &str) -> String {
    use base64::Engine;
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
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:HARK_F"])
        .env("HARK_F", path)
        .creation_flags(CREATE_NO_WINDOW);
    run_quietly(command, OPEN_LIMIT, || {
        "Look for a message from PowerPoint or Windows and answer it, then try again.".to_string()
    })
}

/// How long Windows may take to hand a deck to PowerPoint. The script ends as
/// soon as it did, and doesn't wait for PowerPoint to show it.
#[cfg(target_os = "windows")]
const OPEN_LIMIT: Duration = Duration::from_secs(30);

// ── Non-Windows stubs. COM only exists on Windows. ──────────────────────────

#[cfg(not(target_os = "windows"))]
fn export_slides(_source: &Path, _out_dir: &Path, _width: u32) -> Result<(usize, u32, u32), String> {
    Err(UNAVAILABLE.to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_document(_path: &Path) -> Result<(), String> {
    Err(NO_POWERPOINT.to_string())
}

#[cfg(test)]
mod tests;
