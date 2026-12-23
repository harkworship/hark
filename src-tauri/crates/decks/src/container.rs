//! The `.harkpres` file: a zip that carries a deck with its pictures, videos
//! and fonts. This file holds what export and import share.
//!
//! ```text
//! mimetype         application/vnd.hark.presentation, stored first
//! manifest.json    format, version, minReader, fonts, media
//! deck.json        the deck, compact, naming files as media/<hash>.<ext>
//! media/<hash>.*   each picture and video once, stored
//! fonts/<hash>.*   font files
//! ```

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{DeckError, Result};
use crate::fsx::write_atomic;

pub const MIMETYPE: &str = "application/vnd.hark.presentation";
/// What this build writes.
pub const FORMAT_VERSION: u32 = 3;
/// The newest format this build can read.
pub const READS_UP_TO: u32 = 3;
/// The folder under the app's data folder that holds fonts that came with decks.
pub const FONTS_FOLDER: &str = "fonts";
const INDEX_FILE: &str = "index.json";

pub(crate) const IMAGE_EXTS: [&str; 10] =
    ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "tif", "avif", "svg"];
pub(crate) const VIDEO_EXTS: [&str; 6] = ["mp4", "webm", "mov", "m4v", "mkv", "ogv"];
/// Slide sounds from a converted `PowerPoint` file.
pub(crate) const AUDIO_EXTS: [&str; 9] = ["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "wma"];

/// True for the picture, video and sound types a deck may carry.
pub(crate) fn is_media_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext) || VIDEO_EXTS.contains(&ext) || AUDIO_EXTS.contains(&ext)
}
pub(crate) const FONT_EXTS: [&str; 3] = ["ttf", "otf", "ttc"];

/// A font face the app keeps for decks: one row of `fonts/index.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FontEntry {
    pub family: String,
    pub weight: u16,
    pub style: String,
    /// File name inside `fonts/`.
    pub file: String,
}

pub fn fonts_dir(root: &Path) -> PathBuf {
    root.join(FONTS_FOLDER)
}

/// The faces the app keeps for decks. No index means none. An index that
/// can't be read is an error, so import never writes over it.
pub fn read_fonts_index(root: &Path) -> Result<Vec<FontEntry>> {
    let path = fonts_dir(root).join(INDEX_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(DeckError::from),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(DeckError::io("read the list of deck fonts", e)),
    }
}

/// Changes to `fonts/index.json` take turns, so two imports at once can't each
/// read the old list and drop the other's face.
pub(crate) static FONTS_INDEX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn write_fonts_index(root: &Path, entries: &[FontEntry]) -> Result<()> {
    let text = serde_json::to_string_pretty(entries)?;
    write_atomic(&fonts_dir(root).join(INDEX_FILE), text.as_bytes())
}

/// The faces the app keeps for decks whose file is still there, with the file's full path.
pub fn app_fonts(root: &Path) -> Vec<(FontEntry, PathBuf)> {
    let dir = fonts_dir(root);
    read_fonts_index(root)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| {
            let p = dir.join(&e.file);
            p.is_file().then_some((e, p))
        })
        .collect()
}

pub(crate) fn is_hex16(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `<16 hex>.<ext>` with a lowercase extension of 1 to 5 letters or digits.
/// Returns the extension.
pub(crate) fn stored_ext(file: &str) -> Option<&str> {
    let (stem, ext) = file.split_once('.')?;
    let ok = is_hex16(stem)
        && !ext.is_empty()
        && ext.len() <= 5
        && ext.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    ok.then_some(ext)
}

pub(crate) fn is_font_style(s: &str) -> bool {
    matches!(s, "normal" | "italic" | "oblique")
}

#[cfg(test)]
#[allow(clippy::assert_is_empty, reason = "an empty list is the point of these checks")]
mod tests {
    use super::*;

    #[test]
    fn names_are_strict() {
        assert_eq!(stored_ext("0123456789abcdef.mp4"), Some("mp4"));
        assert_eq!(stored_ext("0123456789ABCDEF.mp4"), None);
        assert_eq!(stored_ext("0123456789abcdef.tar.gz"), None);
        assert_eq!(stored_ext("../0123456789abcdef.png"), None);
        assert_eq!(stored_ext("0123456789abcdef."), None);
        assert_eq!(stored_ext("0123456789abcdef.toolong"), None);
        assert_eq!(stored_ext("0123456789abcde.png"), None);
        assert!(["normal", "italic", "oblique"].into_iter().all(is_font_style));
        assert!(!is_font_style("slanted"));
    }

    #[test]
    fn a_missing_index_is_empty_and_a_broken_one_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_fonts_index(dir.path()).unwrap().is_empty());
        fs::create_dir_all(fonts_dir(dir.path())).unwrap();
        fs::write(fonts_dir(dir.path()).join("index.json"), "{nope").unwrap();
        assert!(read_fonts_index(dir.path()).is_err());
        assert!(app_fonts(dir.path()).is_empty());
    }

    #[test]
    fn a_font_is_offered_only_while_its_file_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let fonts = fonts_dir(dir.path());
        fs::create_dir_all(&fonts).unwrap();
        let face = |file: &str| FontEntry { family: "Sans".into(), weight: 400, style: "normal".into(), file: file.into() };
        write_fonts_index(dir.path(), &[face("gone.ttf"), face("here.ttf")]).unwrap();
        fs::write(fonts.join("here.ttf"), "font").unwrap();
        let offered: Vec<PathBuf> = app_fonts(dir.path()).into_iter().map(|(_, path)| path).collect();
        assert_eq!(offered, [fonts.join("here.ttf")]);
    }
}
