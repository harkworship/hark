#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Media library — import images/videos into a per-app folder so they can be
//! served to the webview via the asset protocol (`convertFileSrc`).
//!
//! Imported files are copied into `<app_local_data_dir>/media/`. The frontend
//! keeps the library metadata (in `media-library.json`) and derives display
//! URLs with `convertFileSrc(path)`; these commands only own the files on disk.

use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const VIDEO_EXTS: &[&str] = &["mp4", "webm", "mov", "mkv", "m4v", "avi"];

/// One imported file. The frontend assigns the library id and display URL.
#[derive(Serialize)]
pub struct ImportedMediaFile {
    kind: String,
    path: String,
    name: String,
}

fn media_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("media");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Detect kind/stem/extension from a file name or path.
fn classify(name: &str) -> (&'static str, String, String) {
    let p = Path::new(name);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let kind = if VIDEO_EXTS.contains(&ext.as_str()) {
        "video"
    } else {
        "image"
    };
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media")
        .to_string();
    (kind, stem, ext)
}

/// The un-suffixed destination for a file: `<dir>/<stem>.<ext>`.
fn base_dest(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    if ext.is_empty() {
        dir.join(stem.to_string())
    } else {
        dir.join(format!("{stem}.{ext}"))
    }
}

/// Pick a destination filename inside `dir` that doesn't collide, appending
/// " (n)" before the extension when needed.
fn unique_dest(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut dest = base_dest(dir, stem, ext);
    let mut n = 1;
    while dest.exists() {
        dest = if ext.is_empty() {
            dir.join(format!("{stem} ({n})"))
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        n += 1;
    }
    dest
}

/// True if both paths hold byte-identical content. Used so re-importing the
/// exact same file reuses the existing copy instead of duplicating it.
fn files_identical(a: &Path, b: &Path) -> std::io::Result<bool> {
    if std::fs::metadata(a)?.len() != std::fs::metadata(b)?.len() {
        return Ok(false);
    }
    Ok(std::fs::read(a)? == std::fs::read(b)?)
}

/// True if `path` already holds exactly `bytes` (length-gated to skip the read
/// when sizes differ).
fn bytes_match_file(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::metadata(path)?.len() != bytes.len() as u64 {
        return Ok(false);
    }
    Ok(std::fs::read(path)? == bytes)
}

/// Copy the given files into the app's media folder and return their stored
/// locations + detected kind.
#[tauri::command]
pub fn import_media(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<ImportedMediaFile>, String> {
    let dir = media_dir(&app)?;
    let mut out = Vec::with_capacity(paths.len());

    for p in paths {
        let (kind, stem, ext) = classify(&p);
        // Re-importing the same file is a no-op: if the un-suffixed slot already
        // holds an identical copy, reuse it instead of writing a duplicate.
        let base = base_dest(&dir, &stem, &ext);
        let dest = if base.exists() && files_identical(Path::new(&p), &base).unwrap_or(false) {
            base
        } else {
            let d = unique_dest(&dir, &stem, &ext);
            std::fs::copy(&p, &d).map_err(|e| format!("copy {p}: {e}"))?;
            d
        };

        out.push(ImportedMediaFile {
            kind: kind.to_string(),
            path: dest.to_string_lossy().into_owned(),
            name: stem,
        });
    }

    Ok(out)
}

/// One file uploaded by drag-and-drop from the OS (the webview can't expose the
/// real path when native drag-drop is disabled, so it sends the bytes instead).
#[derive(Deserialize)]
pub struct MediaUpload {
    name: String,
    /// Base64-encoded file contents.
    data: String,
}

/// Write dropped files (base64 bytes) into the app's media folder.
#[tauri::command]
pub fn import_media_bytes(
    app: AppHandle,
    files: Vec<MediaUpload>,
) -> Result<Vec<ImportedMediaFile>, String> {
    let dir = media_dir(&app)?;
    let mut out = Vec::with_capacity(files.len());

    for f in files {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(f.data.as_bytes())
            .map_err(|e| format!("decode {}: {e}", f.name))?;
        let (kind, stem, ext) = classify(&f.name);
        // Re-dropping the same file is a no-op (see `import_media`).
        let base = base_dest(&dir, &stem, &ext);
        let dest = if base.exists() && bytes_match_file(&base, &bytes).unwrap_or(false) {
            base
        } else {
            let d = unique_dest(&dir, &stem, &ext);
            std::fs::write(&d, &bytes).map_err(|e| format!("write {}: {e}", f.name))?;
            d
        };

        out.push(ImportedMediaFile {
            kind: kind.to_string(),
            path: dest.to_string_lossy().into_owned(),
            name: stem,
        });
    }

    Ok(out)
}

/// Delete a previously-imported media file. Only removes files inside the app's
/// media folder; paths elsewhere are ignored.
#[tauri::command]
pub fn delete_media(app: AppHandle, path: String) -> Result<(), String> {
    let dir = media_dir(&app)?;
    let target = PathBuf::from(&path);
    if target.starts_with(&dir) && target.exists() {
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_media_{}_{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unique_dest_suffixes_on_collision() {
        let dir = temp_dir();
        std::fs::write(base_dest(&dir, "clip", "mp4"), b"a").unwrap();
        assert_eq!(unique_dest(&dir, "clip", "mp4"), dir.join("clip (1).mp4"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn files_identical_compares_content() {
        let dir = temp_dir();
        let (a, b, c) = (dir.join("a"), dir.join("b"), dir.join("c"));
        std::fs::write(&a, b"hello world").unwrap();
        std::fs::write(&b, b"hello world").unwrap();
        std::fs::write(&c, b"hello").unwrap();
        assert!(files_identical(&a, &b).unwrap());
        assert!(!files_identical(&a, &c).unwrap()); // different length, short-circuits
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn bytes_match_file_detects_equal_and_changed() {
        let dir = temp_dir();
        let f = dir.join("f");
        std::fs::write(&f, b"abc").unwrap();
        assert!(bytes_match_file(&f, b"abc").unwrap());
        assert!(!bytes_match_file(&f, b"abcd").unwrap());
        assert!(!bytes_match_file(&f, b"xyz").unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }
}
