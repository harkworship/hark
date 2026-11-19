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
//! there. The two newest finished folders stay when the next render starts.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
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

/// Finished renders kept when a new render starts. The page shows the newest
/// until the new render's paths arrive. The one before it stays too, because
/// the library saves new paths after a short delay: if Hark closes inside it,
/// the saved deck still points at the older render.
const KEPT_RENDERS: usize = 2;

/// What to delete before a new render of `deck_dir`. Keep the newest
/// `KEPT_RENDERS` finished renders. Decks rendered before render folders
/// existed hold their frames at the top level. Those count as the oldest
/// render, so they stay while fewer finished folders exist. Unfinished folders
/// always go.
fn stale_renders(deck_dir: &Path) -> Vec<PathBuf> {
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
    finished.sort_by_key(|(stamp, _)| std::cmp::Reverse(*stamp));
    if finished.len() >= KEPT_RENDERS {
        stale.extend(legacy);
    }
    stale.extend(finished.into_iter().skip(KEPT_RENDERS).map(|(_, path)| path));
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
fn render_dir<E>(id: &str, deck_dir: &Path, export: E) -> Result<RenderedDeck, String>
where
    E: FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String>,
{
    let source = deck_dir.join("source.pptx");
    if !source.exists() {
        return Err(format!("source.pptx missing in {}", deck_dir.display()));
    }
    for path in stale_renders(deck_dir) {
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }

    let out_dir = new_render_folder(deck_dir)?;
    let (count, width, height) = export_into(&source, &out_dir, export).inspect_err(|_| {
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

/// Import and render a `.pptx` from a path. Copies it into a new deck folder,
/// then exports its slides.
#[tauri::command]
pub fn render_pptx(app: AppHandle, path: String) -> Result<RenderedDeck, String> {
    let id = new_id();
    let deck_dir = pptx_root(&app)?.join(&id);
    std::fs::create_dir_all(&deck_dir).map_err(|e| e.to_string())?;
    std::fs::copy(&path, deck_dir.join("source.pptx")).map_err(|e| format!("copy {path}: {e}"))?;
    render_dir(&id, &deck_dir, export_slides)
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
pub fn render_pptx_bytes(app: AppHandle, files: Vec<PptxUpload>) -> Result<Vec<RenderedDeck>, String> {
    let root = pptx_root(&app)?;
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
        out.push(render_dir(&id, &deck_dir, export_slides)?);
    }
    Ok(out)
}

/// Re-render an existing deck after it was edited in PowerPoint.
#[tauri::command]
pub fn rerender_pptx(app: AppHandle, id: String) -> Result<RenderedDeck, String> {
    let deck_dir = pptx_root(&app)?.join(&id);
    if !deck_dir.exists() {
        return Err(format!("deck {id} not found"));
    }
    render_dir(&id, &deck_dir, export_slides)
}

/// Open a deck's kept `source.pptx` in PowerPoint for editing, then watch the
/// file so the deck refreshes as soon as PowerPoint saves.
#[tauri::command]
pub fn open_in_powerpoint(app: AppHandle, id: String) -> Result<(), String> {
    let source = pptx_root(&app)?.join(&id).join("source.pptx");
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

/// Remove render folders for decks that are no longer in the library. Runs at
/// boot with the ids to keep.
#[tauri::command]
pub fn cleanup_pptx(app: AppHandle, keep_ids: Vec<String>) -> Result<(), String> {
    let root = pptx_root(&app)?;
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
    Ok(())
}

/// Delete a deck's folder, with its source and rendered frames.
#[tauri::command]
pub fn delete_pptx(app: AppHandle, id: String) -> Result<(), String> {
    let deck_dir = pptx_root(&app)?.join(&id);
    // Only remove folders inside our pptx root.
    if deck_dir.starts_with(pptx_root(&app)?) && deck_dir.exists() {
        std::fs::remove_dir_all(&deck_dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ── Windows: PowerPoint COM via PowerShell ───────────────────────────────────

/// PowerShell script that drives PowerPoint to export every slide to a PNG.
/// Paths go in through environment variables so quoting and escaping can't
/// break them.
#[cfg(target_os = "windows")]
const RENDER_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
try {
  $pp = New-Object -ComObject PowerPoint.Application
} catch {
  Write-Output 'POWERPOINT_UNAVAILABLE'
  exit 2
}
$pres = $null
try {
  try { $pp.DisplayAlerts = 1 } catch {}
  try { $pp.AutomationSecurity = 3 } catch {}
  $in = $env:HARK_PPTX_IN
  $out = $env:HARK_PPTX_OUT
  $w = [int]$env:HARK_PPTX_WIDTH
  # Open: ReadOnly, Untitled=false, WithWindow=false
  $pres = $pp.Presentations.Open($in, $true, $false, $false)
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
  try { $pp.Quit() } catch {}
}
"#;

#[cfg(target_os = "windows")]
fn export_slides(source: &Path, out_dir: &Path, width: u32) -> Result<(usize, u32, u32), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // -EncodedCommand takes the UTF-16LE script as base64, so quoting can't break it.
    let utf16: Vec<u8> = RENDER_SCRIPT.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);

    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
        .env("HARK_PPTX_IN", source)
        .env("HARK_PPTX_OUT", out_dir)
        .env("HARK_PPTX_WIDTH", width.to_string())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("launch powershell: {e}"))?;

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
        let r = render_dir("d", &dir, writes(2)).unwrap();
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
        let old = render_dir("d", &dir, writes(2)).unwrap();
        let before = names(&dir);

        let err = render_dir("d", &dir, |_, out: &Path, _| {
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
        let old = render_dir("d", &dir, writes(1)).unwrap();
        let before = names(&dir);

        let err = render_dir("d", &dir, |_, _: &Path, w| Ok((0, w, 1080)));

        assert_eq!(err.err().as_deref(), Some("PowerPoint exported no slides"));
        assert_eq!(names(&dir), before);
        assert!(Path::new(&old.slide_paths[0]).exists());
    }

    #[test]
    fn a_missing_frame_is_a_failure() {
        let dir = deck();
        let before = names(&dir);
        let err = render_dir("d", &dir, |_, out: &Path, w| {
            std::fs::write(out.join("slide001.png"), b"png").unwrap();
            Ok((2, w, 1080))
        });
        assert!(err.is_err());
        assert_eq!(names(&dir), before);
    }

    #[test]
    fn a_missing_source_touches_nothing() {
        let dir = deck();
        let old = render_dir("d", &dir, writes(1)).unwrap();
        std::fs::remove_file(dir.join("source.pptx")).unwrap();
        let before = names(&dir);

        assert!(render_dir("d", &dir, writes(1)).is_err());
        assert_eq!(names(&dir), before);
        assert!(Path::new(&old.slide_paths[0]).exists());
    }

    #[test]
    fn a_render_keeps_the_two_newest_previous_renders() {
        let dir = deck();
        let first = render_dir("d", &dir, writes(1)).unwrap();
        let second = render_dir("d", &dir, writes(1)).unwrap();
        let third = render_dir("d", &dir, writes(1)).unwrap();
        assert!(folder(&first).exists());

        let fourth = render_dir("d", &dir, writes(1)).unwrap();

        let mut want = vec!["source.pptx".to_string()];
        for r in [&second, &third, &fourth] {
            want.push(folder(r).file_name().unwrap().to_string_lossy().into_owned());
        }
        want.sort();
        assert_eq!(names(&dir), want);
        assert!(Path::new(&second.slide_paths[0]).exists());
    }

    #[test]
    fn a_render_the_library_never_saved_does_not_cost_the_shown_one() {
        // The library shows `shown`. Hark closed before it saved `unsaved`, so
        // after a restart the deck still points at `shown`.
        let dir = deck();
        let shown = render_dir("d", &dir, writes(1)).unwrap();
        let unsaved = render_dir("d", &dir, writes(1)).unwrap();

        let next = render_dir("d", &dir, writes(1)).unwrap();

        assert!(Path::new(&shown.slide_paths[0]).exists());
        assert!(folder(&unsaved).exists());
        assert!(folder(&next).exists());
    }

    #[test]
    fn top_level_frames_stay_for_two_renders_then_go() {
        let dir = deck();
        std::fs::write(dir.join("slide001.png"), b"png").unwrap();
        std::fs::write(dir.join("slide002.png"), b"png").unwrap();

        let next = render_dir("d", &dir, writes(1)).unwrap();
        let after = render_dir("d", &dir, writes(1)).unwrap();
        assert!(dir.join("slide001.png").exists());
        assert!(dir.join("slide002.png").exists());

        let last = render_dir("d", &dir, writes(1)).unwrap();
        assert!(!dir.join("slide001.png").exists());
        assert!(!dir.join("slide002.png").exists());
        for r in [&next, &after, &last] {
            assert!(folder(r).exists());
        }
    }

    #[test]
    fn an_unfinished_folder_is_not_kept_as_the_current_render() {
        let dir = deck();
        let good = render_dir("d", &dir, writes(1)).unwrap();
        // A render cut off by a crash: newer stamp, frames, no done marker.
        let cut = dir.join("r99999999999999");
        std::fs::create_dir(&cut).unwrap();
        std::fs::write(cut.join("slide001.png"), b"png").unwrap();

        render_dir("d", &dir, writes(1)).unwrap();

        assert!(!cut.exists());
        assert!(Path::new(&good.slide_paths[0]).exists());
    }
}
