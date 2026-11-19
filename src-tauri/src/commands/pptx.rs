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
        let id = new_id();
        let deck_dir = root.join(&id);
        std::fs::create_dir_all(&deck_dir).map_err(|e| e.to_string())?;
        std::fs::copy(&path, deck_dir.join("source.pptx")).map_err(|e| format!("copy {path}: {e}"))?;
        with_deck_lock(&id, || render_dir(&id, &deck_dir, Some(&[]), export_slides))
    })
    .await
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
    blocking(move || {
        let mut out = Vec::with_capacity(files.len());
        for f in files {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(f.data.as_bytes())
                .map_err(|e| format!("decode {}: {e}", f.name))?;
            let id = new_id();
            let deck_dir = root.join(&id);
            std::fs::create_dir_all(&deck_dir).map_err(|e| e.to_string())?;
            std::fs::write(deck_dir.join("source.pptx"), &bytes)
                .map_err(|e| format!("write {}: {e}", f.name))?;
            out.push(with_deck_lock(&id, || render_dir(&id, &deck_dir, Some(&[]), export_slides))?);
        }
        Ok(out)
    })
    .await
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
/// cannot tell which folders are unused. Only the first call in this process
/// removes anything. Returns true for that first call: its window read the
/// saved files from disk, so it knows what they name.
#[tauri::command]
pub fn cleanup_pptx(app: AppHandle, keep_ids: Option<Vec<String>>) -> Result<bool, String> {
    cleanup_once(&BOOT_CLEANUP, keep_ids, || pptx_root(&app))
}

/// Remove the folders in `root` outside `keep_ids`, unless `done` says an
/// earlier boot already came here. The first call sets `done` even when it
/// removes nothing. Returns whether this was the first call.
fn cleanup_once(
    done: &AtomicBool,
    keep_ids: Option<Vec<String>>,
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
            if path.is_dir() && name.to_str().is_some_and(|n| !keep.contains(n)) {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
    Ok(true)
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

/// PowerShell script that drives PowerPoint to export every slide to a PNG.
/// Paths go in through environment variables so quoting and escaping can't
/// break them. Before it changes PowerPoint it writes what it found to
/// `export-state.txt`, so `CLEANUP_SCRIPT` can put PowerPoint back when Hark
/// stops this script part way.
#[cfg(any(target_os = "windows", test))]
const RENDER_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
# PowerPoint runs as one process. When none runs yet, the line below starts
# it, and only then may Hark quit it after.
$started = -not (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
try {
  $pp = New-Object -ComObject PowerPoint.Application
} catch {
  Write-Output 'POWERPOINT_UNAVAILABLE'
  exit 2
}
$out = $env:HARK_PPTX_OUT
$state = Join-Path $out 'export-state.txt'
$pres = $null
$copy = $null
$alerts = $null
$security = $null
try {
  # PowerPoint may stay open for the operator, so put these back after.
  try { $alerts = $pp.DisplayAlerts } catch {}
  try { $security = $pp.AutomationSecurity } catch {}
  $a = if ($null -ne $alerts) { [int]$alerts } else { '' }
  $s = if ($null -ne $security) { [int]$security } else { '' }
  Set-Content -LiteralPath $state -Value @("$a", "$s", "$started")
  try { $pp.DisplayAlerts = 1 } catch {}
  try { $pp.AutomationSecurity = 3 } catch {}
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
  # Quit only a PowerPoint this export started, and only while no deck is
  # open in it. The operator's own PowerPoint stays, even on its start screen.
  try { if ($started -and $pp.Presentations.Count -eq 0) { $pp.Quit() } } catch {}
  Remove-Item -LiteralPath $state -ErrorAction SilentlyContinue
}
"#;

/// PowerShell script that puts PowerPoint back after Hark stopped
/// `RENDER_SCRIPT` before its `finally` ran. It closes the export copy,
/// restores the two settings from `export-state.txt`, and quits PowerPoint
/// when the export started it and it has no decks open now. It prints
/// QUIT, RESTORED, GONE or UNCHANGED for `cleanup_note`.
#[cfg(any(target_os = "windows", test))]
const CLEANUP_SCRIPT: &str = r"
$ErrorActionPreference = 'Stop'
$out = $env:HARK_PPTX_OUT
$statePath = Join-Path $out 'export-state.txt'
# The export writes this file before it changes PowerPoint.
if (-not (Test-Path -LiteralPath $statePath)) { Write-Output 'UNCHANGED'; exit 0 }
$state = @(Get-Content -LiteralPath $statePath)
# Attach to the PowerPoint the export used. Start none when it has gone.
if (-not (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)) { Write-Output 'GONE'; exit 0 }
$pp = New-Object -ComObject PowerPoint.Application
$copy = Join-Path $out 'export.pptx'
foreach ($p in @($pp.Presentations)) {
  if ($p.FullName -eq $copy) { $p.Close() }
}
if ($state[0]) { $pp.DisplayAlerts = [int]$state[0] }
if ($state[1]) { $pp.AutomationSecurity = [int]$state[1] }
# The third line says whether the export started PowerPoint. Hark never
# quits a PowerPoint the operator started.
if ($state[2] -eq 'True' -and $pp.Presentations.Count -eq 0) {
  $pp.Quit()
  Write-Output 'QUIT'
} else {
  Write-Output 'RESTORED'
}
";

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
fn cleanup_note(stdout: &str) -> &'static str {
    let word = stdout.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    match word {
        "QUIT" => "Hark stopped the export and closed PowerPoint.",
        "RESTORED" => "Hark stopped the export and closed its copy of the deck. PowerPoint stays open.",
        "GONE" => "Hark stopped the export. PowerPoint is no longer running.",
        "UNCHANGED" => "Hark stopped the export. PowerPoint may be showing a dialog. Close it if it is open.",
        _ => {
            "Hark stopped the export but could not close PowerPoint. It may still run in the \
             background. Close it in Task Manager before you import again."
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

    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(RENDER_SCRIPT)])
        .env("HARK_PPTX_IN", source)
        .env("HARK_PPTX_OUT", out_dir)
        .env("HARK_PPTX_WIDTH", width.to_string())
        .creation_flags(CREATE_NO_WINDOW);
    let output = output_within(command, EXPORT_LIMIT, || restore_after_timeout(out_dir))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    if stdout.contains(UNAVAILABLE) {
        return Err(UNAVAILABLE.to_string());
    }
    let line = stdout
        .lines()
        .find(|l| l.trim_start().starts_with("OK "))
        .ok_or_else(|| {
            let err = String::from_utf8_lossy(&output.stderr);
            format!("PowerPoint export failed: {}", err.trim())
        })?;
    let mut parts = line.split_whitespace().skip(1);
    let count = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let w = parts.next().and_then(|s| s.parse().ok()).unwrap_or(width);
    let h = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    if count == 0 {
        return Err("PowerPoint exported no slides".to_string());
    }
    Ok((count, w, h))
}

/// A script for -EncodedCommand, which takes it as UTF-16LE in base64, so
/// quoting can't break it.
#[cfg(target_os = "windows")]
fn encode_script(script: &str) -> String {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// Put PowerPoint back after the export in `out_dir` was killed, and say
/// what the operator still has to do.
#[cfg(target_os = "windows")]
fn restore_after_timeout(out_dir: &Path) -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
    cleanup_note(&stdout).to_string()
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
            cleanup_note("QUIT").to_string()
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
    fn the_export_records_powerpoint_before_it_changes_it() {
        let s = RENDER_SCRIPT;
        let write = at(s, "Set-Content -LiteralPath $state");
        assert!(at(s, "$alerts = $pp.DisplayAlerts") < write);
        assert!(at(s, "$security = $pp.AutomationSecurity") < write);
        // The record says whether this export started PowerPoint, checked
        // before it attaches to or starts the one process.
        let started = at(s, "$started = -not (Get-Process -Name POWERPNT");
        assert!(started < at(s, "New-Object -ComObject PowerPoint.Application"));
        assert!(s.contains(r#"-Value @("$a", "$s", "$started")"#));
        // A finished export quits only the PowerPoint it started, if empty.
        assert!(s.contains("if ($started -and $pp.Presentations.Count -eq 0) { $pp.Quit() }"));
        assert_eq!(s.matches("$pp.Quit()").count(), 1);
        assert!(write < at(s, "$pp.DisplayAlerts = 1"));
        assert!(write < at(s, "$pp.AutomationSecurity = 3"));
        assert!(write < at(s, "Presentations.Open("));
        // A finished export removes the record in its finally.
        assert!(at(s, "} finally {") < at(s, "Remove-Item -LiteralPath $state"));
    }

    #[test]
    fn the_cleanup_restores_powerpoint_from_the_record() {
        let s = CLEANUP_SCRIPT;
        assert!(s.contains("Join-Path $out 'export-state.txt'"));
        // It closes only the export copy, never the operator's decks.
        assert!(s.contains("if ($p.FullName -eq $copy) { $p.Close() }"));
        assert!(s.contains("$pp.DisplayAlerts = [int]$state[0]"));
        assert!(s.contains("$pp.AutomationSecurity = [int]$state[1]"));
        // It quits only a PowerPoint the export started that has no decks now.
        assert!(s.contains("$state[2] -eq 'True' -and $pp.Presentations.Count -eq 0"));
        assert_eq!(s.matches("$pp.Quit()").count(), 1);
        // It never starts PowerPoint to clean up.
        assert!(at(s, "Get-Process -Name POWERPNT") < at(s, "New-Object -ComObject"));
        for word in ["QUIT", "RESTORED", "GONE", "UNCHANGED"] {
            assert!(s.contains(&format!("'{word}'")), "{word}");
        }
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

        assert!(cleanup_once(&done, Some(vec!["a".to_string()]), || Ok(root.clone())).unwrap());

        assert!(root.join("a").exists());
        assert!(!root.join("b").exists());
    }

    // A reloaded window reads the store the plugin holds in memory. After a
    // failed save it no longer names a deck the file still names.
    #[test]
    fn a_later_boot_in_the_same_process_removes_nothing() {
        let root = root_with_decks();
        let done = AtomicBool::new(false);
        cleanup_once(&done, Some(vec!["a".to_string(), "b".to_string()]), || Ok(root.clone())).unwrap();

        // It says so, and the frontend keeps every render it cannot place.
        assert!(!cleanup_once(&done, Some(vec!["a".to_string()]), || Ok(root.clone())).unwrap());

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
        assert!(cleanup_once(&done, None, || Ok(root.clone())).unwrap());

        assert!(!cleanup_once(&done, Some(Vec::new()), || Ok(root.clone())).unwrap());

        assert!(root.join("a").exists());
        assert!(root.join("b").exists());
    }
}
