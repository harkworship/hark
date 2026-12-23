//! Opening a `.harkpres` file: the container, or the older JSON file.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use zip::result::ZipError;
use zip::ZipArchive;

use crate::container::{
    fonts_dir, is_media_ext, read_fonts_index, stored_ext, write_fonts_index, FontEntry, FONTS_INDEX_LOCK,
    FONT_EXTS, MIMETYPE, READS_UP_TO,
};
use crate::error::{DeckError, Result};
use crate::fonts::is_sane_face;
use crate::media::{media_dir, put_stream, MEDIA_FOLDER};

const MAX_ENTRIES: usize = 10_000;
const MAX_DECK_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SMALL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// An older JSON file is read whole into memory, pictures and all.
const MAX_JSON_BYTES: u64 = 512 * 1024 * 1024;
/// The converter stops at these too, so no deck Hark makes goes over them.
const MAX_SLIDES: usize = 2_000;
const MAX_ELEMENTS: usize = 5_000;

/// What an import hands back.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    /// The deck's JSON. Pictures and videos are `deck-media/` refs. An older
    /// JSON file comes back as it was, with any pictures still embedded.
    pub deck: String,
    /// Families the file brought fonts for.
    pub fonts: Vec<String>,
    /// How many font faces were new to this computer's deck fonts.
    pub new_fonts: usize,
    /// How many pictures stayed out because they hold more pixels than Hark draws.
    pub left_out: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    min_reader: u32,
    #[serde(default)]
    fonts: Vec<ManifestFont>,
}

#[derive(Deserialize)]
struct ManifestFont {
    family: String,
    weight: u16,
    style: String,
    file: String,
}

enum Kind {
    Media,
    Font,
}

/// Which folder an entry name belongs to, if it is one Hark reads. Anything
/// else in the file is ignored, and no path is ever built from an entry name.
fn classify(name: &str) -> Option<(Kind, &str)> {
    let (folder, file) = name.split_once('/')?;
    let ext = stored_ext(file)?;
    match folder {
        "media" if is_media_ext(ext) => Some((Kind::Media, ext)),
        "fonts" if FONT_EXTS.contains(&ext) => Some((Kind::Font, ext)),
        _ => None,
    }
}

pub(crate) fn is_font_head(head: &[u8]) -> bool {
    matches!(head, [0, 1, 0, 0] | b"OTTO" | b"ttcf" | b"true")
}

fn damaged(e: impl std::fmt::Display) -> DeckError {
    DeckError::BadFile(e.to_string())
}

/// The file can't be what it should be, unless it was the drive that failed.
fn not_a_deck(e: ZipError) -> DeckError {
    match e {
        ZipError::Io(e) if e.raw_os_error().is_some() => DeckError::read(e),
        _ => DeckError::NotADeck,
    }
}

fn read_small<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str, max: u64) -> Result<Vec<u8>> {
    let entry = archive.by_name(name).map_err(not_a_deck)?;
    let declared = entry.size();
    if declared > max {
        return Err(damaged(format!("{name} is too large")));
    }
    // The header's size is a claim. Read one byte past it to catch a lie.
    let mut buf = Vec::new();
    entry.take(declared + 1).read_to_end(&mut buf).map_err(DeckError::read)?;
    if buf.len() as u64 > declared {
        return Err(damaged(format!("{name} is bigger than it says")));
    }
    Ok(buf)
}

fn replace_names(value: &mut Value, map: &HashMap<String, String>) {
    match value {
        Value::String(s) => {
            if let Some(r) = map.get(s.as_str()) {
                s.clone_from(r);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| replace_names(v, map)),
        Value::Object(o) => o.values_mut().for_each(|v| replace_names(v, map)),
        _ => {}
    }
}

/// Open the `.harkpres` file at `path` into the app's data folder `root`.
pub fn import_path(root: &Path, path: &Path) -> Result<Imported> {
    let file = File::open(path).map_err(|e| DeckError::io(format!("open {}", path.display()), e))?;
    import_reader(root, BufReader::new(file))
}

/// The same for a file that arrived as bytes, such as one dropped on the window.
pub fn import_bytes(root: &Path, bytes: &[u8]) -> Result<Imported> {
    import_reader(root, Cursor::new(bytes))
}

/// Add the faces the manifest lists to the app's fonts index, for the font
/// files that were copied. Returns the families and how many faces were new.
fn record_fonts(
    root: &Path,
    listed: &[ManifestFont],
    font_names: &HashMap<String, String>,
) -> Result<(Vec<String>, usize)> {
    let mut families = Vec::new();
    let mut new_fonts = 0;
    if listed.is_empty() {
        return Ok((families, new_fonts));
    }
    let _turn = FONTS_INDEX_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut index = read_fonts_index(root)?;
    for f in listed {
        let family = f.family.trim();
        let sane = is_sane_face(family, f.weight, &f.style);
        let Some(file) = font_names.get(&f.file).filter(|_| sane) else { continue };
        let entry = FontEntry {
            family: family.to_owned(),
            weight: f.weight,
            style: f.style.clone(),
            file: file.clone(),
        };
        if !index.contains(&entry) {
            index.push(entry);
            new_fonts += 1;
        }
        if !families.iter().any(|x| x == family) {
            families.push(family.to_owned());
        }
    }
    if new_fonts > 0 {
        write_fonts_index(root, &index)?;
    }
    Ok((families, new_fonts))
}

/// Refuse a deck with more in it than the app could draw.
fn check_size(deck: &Value) -> Result<()> {
    let count = |of: &Value, name: &str| of[name].as_array().map_or(0, Vec::len);
    if count(deck, "slides") > MAX_SLIDES {
        return Err(damaged("it has too many slides"));
    }
    let mut slides = deck["slides"].as_array().into_iter().flatten();
    if slides.any(|s| count(s, "elements") > MAX_ELEMENTS) {
        return Err(damaged("a slide has too much on it"));
    }
    Ok(())
}

fn looks_like_json(head: &[u8]) -> bool {
    let head = head.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(head);
    head.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{')
}

pub(crate) fn import_reader<R: Read + Seek>(root: &Path, mut reader: R) -> Result<Imported> {
    let mut head = Vec::with_capacity(64);
    reader.by_ref().take(64).read_to_end(&mut head).map_err(DeckError::read)?;
    reader.seek(SeekFrom::Start(0)).map_err(DeckError::read)?;
    if looks_like_json(&head) {
        let mut text = String::new();
        reader
            .take(MAX_JSON_BYTES + 1)
            .read_to_string(&mut text)
            .map_err(|e| not_a_deck(e.into()))?;
        if text.len() as u64 > MAX_JSON_BYTES {
            return Err(damaged("it is larger than Hark will open"));
        }
        let deck = text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned();
        return Ok(Imported {
            deck,
            fonts: Vec::new(),
            new_fonts: 0,
            left_out: 0,
        });
    }

    let mut archive = ZipArchive::new(reader).map_err(not_a_deck)?;
    if archive.len() > MAX_ENTRIES {
        return Err(damaged("it holds too many files"));
    }
    if read_small(&mut archive, "mimetype", 256)? != MIMETYPE.as_bytes() {
        return Err(DeckError::NotADeck);
    }
    let manifest: Manifest =
        serde_json::from_slice(&read_small(&mut archive, "manifest.json", MAX_SMALL_BYTES)?)
            .map_err(|_| DeckError::NotADeck)?;
    if manifest.format != "harkpres" {
        return Err(DeckError::NotADeck);
    }
    if manifest.min_reader > READS_UP_TO {
        return Err(DeckError::TooNew);
    }
    let deck_bytes = read_small(&mut archive, "deck.json", MAX_DECK_BYTES)?;
    let mut deck: Value = serde_json::from_slice(&deck_bytes).map_err(|_| DeckError::NotADeck)?;
    check_size(&deck)?;

    let mut total = deck_bytes.len() as u64;
    let mut media_names: HashMap<String, String> = HashMap::new();
    let mut font_names: HashMap<String, String> = HashMap::new();
    let mut left_out = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| match e {
            ZipError::Io(e) => DeckError::read(e),
            e => damaged(e),
        })?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(damaged)?.into_owned();
        let Some((kind, ext)) = classify(&name) else { continue };
        let ext = ext.to_owned();
        let declared = entry.size();
        if total.saturating_add(declared) > MAX_TOTAL_BYTES {
            return Err(damaged("it is larger than Hark will open"));
        }
        let dir = match kind {
            Kind::Media => media_dir(root),
            Kind::Font => fonts_dir(root),
        };
        let head_ok: fn(&[u8]) -> bool = match kind {
            Kind::Media => |_| true,
            Kind::Font => is_font_head,
        };
        // Skip a duplicate entry name: the first one counts.
        let known = match kind {
            Kind::Media => &media_names,
            Kind::Font => &font_names,
        };
        if known.contains_key(&name) {
            continue;
        }
        let stored = put_stream(&dir, &mut entry, &ext, declared, &head_ok)?;
        total += stored.bytes;
        left_out += usize::from(!stored.kept);
        match kind {
            // One that wasn't kept is named too, like any picture that has gone.
            Kind::Media => media_names.insert(name, format!("{MEDIA_FOLDER}/{}", stored.name)),
            Kind::Font => font_names.insert(name, stored.name),
        };
    }

    replace_names(&mut deck, &media_names);

    let (families, new_fonts) = record_fonts(root, &manifest.fonts, &font_names)?;

    Ok(Imported {
        deck: deck.to_string(),
        fonts: families,
        new_fonts,
        left_out,
    })
}
