#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! PowerPoint import via native rendering — drives an installed Microsoft
//! PowerPoint through COM (on Windows) to export each slide to a high-resolution
//! PNG. The frontend then shows those images as faithful, projector-ready slides
//! and offers "Edit in PowerPoint" (which opens the real app).
//!
//! This is intentionally NOT our approximate OOXML parser (`presentations.rs`):
//! the images are PowerPoint's own renderer output, so fonts, autofit, master
//! graphics, and effects are exactly as authored. When PowerPoint isn't present
//! (no install, or a non-Windows build) every command returns the sentinel error
//! `POWERPOINT_UNAVAILABLE` and the frontend falls back to the parser import.
//!
//! Each imported deck owns a folder `<app_local_data>/pptx/<id>/` containing the
//! original `source.pptx` (kept so it can be re-opened/re-rendered) and the
//! exported `slideNNN.png` frames.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// Export resolution (width in px); height is derived from the deck's aspect.
const RENDER_WIDTH: u32 = 1920;

/// Sentinel returned when PowerPoint can't be used, so the frontend can fall back.
const UNAVAILABLE: &str = "POWERPOINT_UNAVAILABLE";

/// A rendered deck: its owning folder id, the kept source, and the slide frames.
/// The frontend assigns the library title (file name).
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

/// Render the `source.pptx` already sitting in `deck_dir` into `slideNNN.png`
/// frames, returning the finished `RenderedDeck`.
fn render_dir(id: &str, deck_dir: &Path) -> Result<RenderedDeck, String> {
    let source = deck_dir.join("source.pptx");
    if !source.exists() {
        return Err(format!("source.pptx missing in {}", deck_dir.display()));
    }
    // Clear any previous frames (re-render reuses the folder).
    if let Ok(entries) = std::fs::read_dir(deck_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("png") {
                let _ = std::fs::remove_file(p);
            }
        }
    }

    let (count, width, height) = export_slides(&source, deck_dir, RENDER_WIDTH)?;
    let slide_paths: Vec<String> = (1..=count)
        .map(|i| deck_dir.join(format!("slide{i:03}.png")).to_string_lossy().into_owned())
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

/// Import + render a `.pptx` from a path: copy it into a new deck folder, then
/// export its slides.
#[tauri::command]
pub fn render_pptx(app: AppHandle, path: String) -> Result<RenderedDeck, String> {
    let id = new_id();
    let deck_dir = pptx_root(&app)?.join(&id);
    std::fs::create_dir_all(&deck_dir).map_err(|e| e.to_string())?;
    std::fs::copy(&path, deck_dir.join("source.pptx")).map_err(|e| format!("copy {path}: {e}"))?;
    render_dir(&id, &deck_dir)
}

/// One `.pptx` uploaded by drag-and-drop (no real path → base64 bytes).
#[derive(Deserialize)]
pub struct PptxUpload {
    pub name: String,
    /// Base64-encoded file contents.
    pub data: String,
}

/// Import + render `.pptx` files dropped from the OS.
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
        out.push(render_dir(&id, &deck_dir)?);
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
    render_dir(&id, &deck_dir)
}

/// Open a deck's kept `source.pptx` in the real PowerPoint for editing, then
/// watch the file so the deck auto-refreshes the moment PowerPoint saves.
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

/// Ids currently being watched, so we never start two threads for one deck.
static WATCHING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Poll a deck's `source.pptx` modified-time; when it changes and then settles
/// (PowerPoint finished saving), emit `pptx-changed` so the frontend re-renders.
/// Self-terminates once the file is gone (deck deleted).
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
                        // Modified-time settled after a change → save complete.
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

/// Remove render folders for decks no longer in the library (called on boot
/// with the ids that should be kept).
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

/// Delete a deck's folder (source + rendered frames).
#[tauri::command]
pub fn delete_pptx(app: AppHandle, id: String) -> Result<(), String> {
    let deck_dir = pptx_root(&app)?.join(&id);
    // Guard: only remove inside our pptx root.
    if deck_dir.starts_with(pptx_root(&app)?) && deck_dir.exists() {
        std::fs::remove_dir_all(&deck_dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ── Windows: PowerPoint COM via PowerShell ───────────────────────────────────

/// PowerShell that drives PowerPoint to export every slide to a PNG. Paths are
/// passed via environment variables to avoid any quoting/escaping pitfalls.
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

    // -EncodedCommand takes base64 of the UTF-16LE script — immune to quoting.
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
    // Open with the registered handler (PowerPoint) via ShellExecute.
    Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:HARK_F"])
        .env("HARK_F", path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("open in PowerPoint: {e}"))
}

// ── Non-Windows stubs (COM is Windows-only) ──────────────────────────────────

#[cfg(not(target_os = "windows"))]
fn export_slides(_source: &Path, _out_dir: &Path, _width: u32) -> Result<(usize, u32, u32), String> {
    Err(UNAVAILABLE.to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_document(_path: &Path) -> Result<(), String> {
    Err(UNAVAILABLE.to_string())
}
