#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

//! Booth rooms open on the dark canvas. The page keeps Light or Booth in its
//! own storage, which Rust can't read before the main window first paints, so
//! the page leaves a copy here and startup colours the window from it. The page
//! asks for the copy when its own is gone.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

/// The Booth canvas, `--mono-canvas` under `[data-mode="booth"]` in index.css.
const BOOTH_CANVAS: tauri::window::Color = tauri::window::Color(0x2a, 0x2a, 0x2a, 0xff);

fn mode_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|dir| dir.join("window-mode"))
}

/// Keep the page's mode for the next start. Writes only when it changed.
#[tauri::command]
pub fn remember_window_mode<R: Runtime>(app: AppHandle<R>, booth: bool) -> Result<(), String> {
    let path = mode_file(&app).ok_or("No data folder for the window mode")?;
    write_mode(&path, booth).map_err(|e| format!("Could not save the window mode: {e}"))
}

/// Whether Hark was left in Booth, for a page that lost its own copy.
#[tauri::command]
pub fn was_booth<R: Runtime>(app: AppHandle<R>) -> bool {
    mode_file(&app).is_some_and(|path| is_booth(&path))
}

fn write_mode(path: &Path, booth: bool) -> std::io::Result<()> {
    let want = if booth { "booth" } else { "light" };
    if std::fs::read_to_string(path).is_ok_and(|had| had == want) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, want)
}

fn is_booth(path: &Path) -> bool {
    std::fs::read_to_string(path).is_ok_and(|had| had == "booth")
}

/// Run from setup, before the event loop paints the main window for the first time.
pub fn paint_main_window<R: Runtime>(app: &AppHandle<R>) {
    if !was_booth(app.clone()) {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        if let Err(e) = main.set_background_color(Some(BOOTH_CANVAS)) {
            log::warn!("Could not colour the main window for Booth: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn booth_is_kept_and_read_back_and_anything_else_is_light() {
        let dir = std::env::temp_dir().join(format!("hark-window-mode-{}", std::process::id()));
        let path = dir.join("window-mode");
        assert!(!is_booth(&path));
        write_mode(&path, true).unwrap();
        assert!(is_booth(&path));
        write_mode(&path, false).unwrap();
        assert!(!is_booth(&path));
        std::fs::write(&path, "garbage").unwrap();
        assert!(!is_booth(&path));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_next_start_finds_the_mode_the_page_left() {
        let hark = crate::test_app::Hark::new();
        let file = mode_file(hark.app.handle()).unwrap();
        for booth in [true, false] {
            hark.ask("remember_window_mode", serde_json::json!({ "booth": booth })).unwrap();
            assert_eq!(is_booth(&file), booth);
            assert_eq!(hark.ask("was_booth", serde_json::json!({})).unwrap(), booth);
        }
    }
}
