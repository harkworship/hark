//! Writing a deck as a `.harkpres` container.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::container::{
    app_fonts, is_font_style, is_media_ext, AUDIO_EXTS, FONT_EXTS, FORMAT_VERSION, MIMETYPE, READS_UP_TO,
    VIDEO_EXTS,
};
use crate::error::{DeckError, Result};
use crate::fsx::{hex16, rename_over, sync_dir, sync_file, tmp_path};
use crate::media::{clean_ext, hash_bytes, parse_data_url, percent_decode, MEDIA_FOLDER};
use crate::refs::is_media_ref;

/// A family whose faces add up to more than this stays out of the file.
const MAX_FAMILY_BYTES: u64 = 30 * 1024 * 1024;
/// Past this a file needs the zip64 headers.
const ZIP64_AT: u64 = 3 * 1024 * 1024 * 1024;

/// Families Hark ships itself (see the `@import` and `@font-face` lines in
/// `src/index.css`), the four CSS stacks the font picker offers first, and
/// the generic CSS names. None of these travel in a file.
const SKIPPED_FAMILIES: [&str; 39] = [
    "inter",
    "source serif 4",
    "source serif 4 display",
    "abril fatface",
    "archivo black",
    "instrument serif",
    "cormorant garamond",
    "libre caslon text",
    "barlow condensed",
    "geist",
    "geist mono",
    "caveat",
    "carlito",
    "caladea",
    "arimo",
    "tinos",
    "georgia",
    "arial",
    "times new roman",
    "courier new",
    "serif",
    "sans-serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-serif",
    "ui-sans-serif",
    "ui-monospace",
    "ui-rounded",
    "emoji",
    "math",
    "fangsong",
    "-apple-system",
    "blinkmacsystemfont",
    "inherit",
    "initial",
    "unset",
    "default",
];

/// One face of a font on this computer, as the app found it.
#[derive(Debug, Clone)]
pub struct FaceFile {
    pub weight: u16,
    /// `normal`, `italic` or `oblique`.
    pub style: String,
    pub path: PathBuf,
    /// Which font inside the file, for a `.ttc` collection.
    pub index: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum LeftOutReason {
    #[serde(rename = "licence")]
    Licence,
    #[serde(rename = "too big")]
    TooBig,
    #[serde(rename = "not found")]
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LeftOut {
    pub family: String,
    pub reason: LeftOutReason,
}

/// What an export did, so the operator can be told in plain words.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub fonts_packed: Vec<String>,
    pub fonts_left_out: Vec<LeftOut>,
    /// Files the deck names that are gone or that Hark won't read, so they are not in the file.
    pub missing: usize,
}

enum Source {
    File(PathBuf),
    Data(Vec<u8>),
}

struct Packed {
    name: String,
    source: Source,
    kind: &'static str,
    bytes: u64,
}

struct FontPick {
    family: String,
    weight: u16,
    style: String,
    name: String,
    path: PathBuf,
}

struct Packer {
    root: PathBuf,
    /// The two folders a deck's files may come from, canonical.
    allowed: Vec<PathBuf>,
    by_path: HashMap<PathBuf, Option<String>>,
    names: HashSet<String>,
    entries: Vec<Packed>,
    missing: usize,
    families: BTreeSet<String>,
}

fn is_video(ext: &str) -> bool {
    VIDEO_EXTS.contains(&ext)
}

/// Hash a file without reading it all into memory.
fn hash_file(path: &Path) -> io::Result<(String, u64)> {
    let mut reader = BufReader::with_capacity(256 * 1024, File::open(path)?);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex16(&hasher.finalize()), total))
}

/// The local file a deck string names, if it names one.
fn candidate_path(root: &Path, s: &str, key: Option<&str>) -> Option<PathBuf> {
    if is_media_ref(s) {
        return Some(root.join(s));
    }
    for prefix in ["asset://localhost/", "http://asset.localhost/", "https://asset.localhost/"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            let rest = rest.split(['?', '#']).next().unwrap_or_default();
            let decoded = String::from_utf8_lossy(&percent_decode(rest)).into_owned();
            let path = PathBuf::from(decoded);
            return path.is_absolute().then_some(path);
        }
    }
    if key == Some("path") && Path::new(s).is_absolute() {
        return Some(PathBuf::from(s));
    }
    None
}

fn family_names(css: &str) -> impl Iterator<Item = String> + '_ {
    css.split(',')
        .map(|f| f.trim().trim_matches(['"', '\'']).trim().to_owned())
        .filter(|f| !f.is_empty() && !is_skipped_family(f))
}

pub(crate) fn is_skipped_family(name: &str) -> bool {
    let lower = name.to_lowercase();
    let base = lower.strip_suffix(" variable").unwrap_or(&lower);
    SKIPPED_FAMILIES.contains(&base)
}

impl Packer {
    fn new(root: &Path) -> Self {
        let allowed = ["media", MEDIA_FOLDER]
            .iter()
            .filter_map(|d| fs::canonicalize(root.join(d)).ok())
            .collect();
        Self {
            root: root.to_owned(),
            allowed,
            by_path: HashMap::new(),
            names: HashSet::new(),
            entries: Vec::new(),
            missing: 0,
            families: BTreeSet::new(),
        }
    }

    fn walk(&mut self, value: &mut Value, key: Option<&str>) {
        match value {
            Value::String(s) => {
                // Text and runs name a font in `fontFamily`, bullets in
                // `font`, and charts in `font.family`.
                if matches!(key, Some("fontFamily" | "font")) {
                    self.families.extend(family_names(s));
                }
                if let Some(name) = self.pack(s, key) {
                    *s = name;
                }
            }
            Value::Array(items) => {
                for item in items {
                    self.walk(item, None);
                }
            }
            Value::Object(map) => {
                if key == Some("font") {
                    if let Some(Value::String(f)) = map.get("family") {
                        self.families.extend(family_names(f));
                    }
                }
                for (k, v) in map.iter_mut() {
                    self.walk(v, Some(k));
                }
            }
            _ => {}
        }
    }

    fn pack(&mut self, s: &str, key: Option<&str>) -> Option<String> {
        if s.starts_with("data:") {
            return self.pack_data(s);
        }
        let candidate = candidate_path(&self.root, s, key)?;
        // Key by the real path, so a video named by both its `path` and its
        // asset URL `src` is read and hashed once.
        if let Some(done) = self.by_path.get(&candidate) {
            return done.clone();
        }
        let Ok(real) = fs::canonicalize(&candidate) else {
            self.missing += 1;
            self.by_path.insert(candidate, None);
            return None;
        };
        let packed = match self.by_path.get(&real) {
            Some(done) => done.clone(),
            None => self.pack_file(&real),
        };
        self.by_path.insert(real, packed.clone());
        self.by_path.insert(candidate, packed.clone());
        packed
    }

    fn pack_data(&mut self, url: &str) -> Option<String> {
        let (ext, bytes) = parse_data_url(url).ok()?;
        let name = format!("{MEDIA_FOLDER_IN_FILE}/{}.{ext}", hash_bytes(&bytes));
        if self.names.insert(name.clone()) {
            self.entries.push(Packed {
                name: name.clone(),
                bytes: bytes.len() as u64,
                source: Source::Data(bytes),
                kind: "image",
            });
        }
        Some(name)
    }

    /// `real` is canonical, so links are already followed before the check.
    fn pack_file(&mut self, real: &Path) -> Option<String> {
        // Only files in the media library and the deck picture folder are read,
        // whatever path the deck names.
        if !real.is_file() || !self.allowed.iter().any(|d| real.starts_with(d)) {
            self.missing += 1;
            return None;
        }
        let ext = real
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .and_then(|e| clean_ext(&e).ok())
            .filter(|e| is_media_ext(e));
        let Some(ext) = ext else {
            self.missing += 1;
            return None;
        };
        let Ok((hash, bytes)) = hash_file(real) else {
            self.missing += 1;
            return None;
        };
        let name = format!("{MEDIA_FOLDER_IN_FILE}/{hash}.{ext}");
        if self.names.insert(name.clone()) {
            self.entries.push(Packed {
                name: name.clone(),
                kind: if is_video(&ext) {
                    "video"
                } else if AUDIO_EXTS.contains(&ext.as_str()) {
                    "audio"
                } else {
                    "image"
                },
                bytes,
                source: Source::File(real.to_owned()),
            });
        }
        Some(name)
    }
}

const MEDIA_FOLDER_IN_FILE: &str = "media";

/// True when the font's OS/2 `fsType` allows putting it in a file: no
/// restricted-licence bit (0x0002) and no preview-and-print bit (0x0004).
/// A font with no OS/2 table says nothing about it.
fn may_embed(data: &[u8], index: u32) -> bool {
    let Ok(raw) = ttf_parser::RawFace::parse(data, index) else {
        return false;
    };
    match raw.table(ttf_parser::Tag::from_bytes(b"OS/2")) {
        Some(t) if t.len() >= 10 => u16::from_be_bytes([t[8], t[9]]) & 0x0006 == 0,
        _ => true,
    }
}

fn faces_of(root: &Path, family: &str, system: &dyn Fn(&str) -> Vec<FaceFile>) -> Vec<FaceFile> {
    let own: Vec<FaceFile> = app_fonts(root)
        .into_iter()
        .filter(|(e, _)| e.family.eq_ignore_ascii_case(family))
        .map(|(e, path)| FaceFile {
            weight: e.weight,
            style: e.style,
            path,
            index: 0,
        })
        .collect();
    if own.is_empty() {
        system(family)
    } else {
        own
    }
}

fn pick_fonts(
    root: &Path,
    families: &BTreeSet<String>,
    system: &dyn Fn(&str) -> Vec<FaceFile>,
    report: &mut ExportReport,
) -> Vec<FontPick> {
    let mut picks = Vec::new();
    for family in families {
        let faces = faces_of(root, family, system);
        let mut left_out = |reason| {
            report.fonts_left_out.push(LeftOut {
                family: family.clone(),
                reason,
            });
        };
        if faces.is_empty() {
            left_out(LeftOutReason::NotFound);
            continue;
        }
        let files: HashSet<&PathBuf> = faces.iter().map(|f| &f.path).collect();
        let total: u64 = files
            .iter()
            .map(|p| fs::metadata(p).map_or(0, |m| m.len()))
            .sum();
        if total > MAX_FAMILY_BYTES {
            left_out(LeftOutReason::TooBig);
            continue;
        }
        let mut data: HashMap<&PathBuf, Option<Vec<u8>>> = HashMap::new();
        let mut kept = Vec::new();
        let mut unreadable = 0;
        for face in &faces {
            let bytes = data.entry(&face.path).or_insert_with(|| fs::read(&face.path).ok());
            let Some(bytes) = bytes else {
                unreadable += 1;
                continue;
            };
            let ext = face
                .path
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .map(|e| if e == "otc" { "ttc".to_owned() } else { e });
            let Some(ext) = ext.filter(|e| FONT_EXTS.contains(&e.as_str())) else {
                continue;
            };
            if !may_embed(bytes, face.index) {
                continue;
            }
            let style = if is_font_style(&face.style) { face.style.clone() } else { "normal".into() };
            kept.push(FontPick {
                family: family.clone(),
                weight: face.weight,
                style,
                name: format!("fonts/{}.{ext}", hash_bytes(bytes)),
                path: face.path.clone(),
            });
        }
        if kept.is_empty() {
            left_out(if unreadable == faces.len() { LeftOutReason::NotFound } else { LeftOutReason::Licence });
            continue;
        }
        report.fonts_packed.push(family.clone());
        picks.extend(kept);
    }
    picks
}

fn stored() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Stored)
}

fn deflated() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)
}

fn write_zip<W: Write + Seek>(
    out: W,
    deck: &Value,
    entries: &[Packed],
    picks: &[FontPick],
    app_version: &str,
) -> Result<W> {
    let mut zip = ZipWriter::new(out);
    zip.start_file("mimetype", stored())?;
    zip.write_all(MIMETYPE.as_bytes()).map_err(write_error)?;

    let manifest = json!({
        "format": "harkpres",
        "version": FORMAT_VERSION,
        "minReader": READS_UP_TO,
        "app": app_version,
        "fonts": picks.iter().map(|p| json!({
            "family": p.family, "weight": p.weight, "style": p.style, "file": p.name,
        })).collect::<Vec<_>>(),
        "media": entries.iter().map(|e| json!({
            "file": e.name, "kind": e.kind, "bytes": e.bytes,
        })).collect::<Vec<_>>(),
    });
    zip.start_file("manifest.json", deflated())?;
    zip.write_all(manifest.to_string().as_bytes()).map_err(write_error)?;

    zip.start_file("deck.json", deflated())?;
    zip.write_all(deck.to_string().as_bytes()).map_err(write_error)?;

    for e in entries {
        zip.start_file(&e.name, stored().large_file(e.bytes >= ZIP64_AT))?;
        match &e.source {
            Source::Data(bytes) => zip.write_all(bytes).map_err(write_error)?,
            Source::File(path) => {
                let mut f = File::open(path).map_err(|err| DeckError::io(format!("read {}", path.display()), err))?;
                io::copy(&mut f, &mut zip).map_err(write_error)?;
            }
        }
    }
    let mut written = HashSet::new();
    for p in picks {
        if !written.insert(&p.name) {
            continue;
        }
        let len = fs::metadata(&p.path).map_or(0, |m| m.len());
        zip.start_file(&p.name, deflated().large_file(len >= ZIP64_AT))?;
        let mut f = File::open(&p.path).map_err(|err| DeckError::io(format!("read {}", p.path.display()), err))?;
        io::copy(&mut f, &mut zip).map_err(write_error)?;
    }
    Ok(zip.finish()?)
}

fn write_error(e: io::Error) -> DeckError {
    DeckError::io("write the deck file", e)
}

/// Write `deck_json` to `dest` as a `.harkpres` container. Every picture and
/// video the deck names in the media library or the deck picture folder goes
/// in once, and so do the fonts the deck uses that Hark doesn't ship, when
/// their licence allows it. Files outside those two folders are never read.
/// `system_fonts` finds the faces of a family on this computer.
///
/// The file is written beside `dest` and renamed, so a failed export leaves
/// nothing under the operator's name.
pub fn export_deck(
    root: &Path,
    deck_json: &str,
    dest: &Path,
    app_version: &str,
    system_fonts: &dyn Fn(&str) -> Vec<FaceFile>,
) -> Result<ExportReport> {
    let mut deck: Value = serde_json::from_str(deck_json)?;
    if let Value::Object(map) = &mut deck {
        // The PowerPoint source is a path on this computer. It doesn't travel.
        map.remove("source");
    }
    let mut packer = Packer::new(root);
    packer.walk(&mut deck, None);
    let mut report = ExportReport::default();
    let picks = pick_fonts(root, &packer.families.clone(), system_fonts, &mut report);
    report.missing = packer.missing;

    let tmp = tmp_path(dest);
    let result = (|| -> Result<()> {
        let file = File::create(&tmp).map_err(|e| DeckError::io(format!("create {}", dest.display()), e))?;
        let out = BufWriter::with_capacity(256 * 1024, file);
        let out = write_zip(out, &deck, &packer.entries, &picks, app_version)?;
        let file = out.into_inner().map_err(|e| write_error(e.into_error()))?;
        sync_file(&file).map_err(write_error)?;
        drop(file);
        rename_over(&tmp, dest).map_err(|e| DeckError::io(format!("save {}", dest.display()), e))?;
        sync_dir(dest.parent());
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::{candidate_path, is_skipped_family, Packer};
    use std::path::Path;

    #[test]
    fn a_file_named_in_a_slides_words_is_not_taken_for_one_of_its_pictures() {
        let named = std::env::temp_dir().join("accounts.txt");
        let named = named.to_str().unwrap();
        let root = Path::new("deck");
        assert_eq!(candidate_path(root, named, Some("text")), None);
        assert_eq!(candidate_path(root, named, None), None);
        assert_eq!(candidate_path(root, named, Some("path")).as_deref(), Some(Path::new(named)));
        assert_eq!(candidate_path(root, "clip.mp4", Some("path")), None);
    }

    #[test]
    fn every_font_a_deck_uses_is_collected() {
        let mut deck = serde_json::json!({
            "slides": [{"elements": [
                {"type": "text", "fontFamily": "Body Face", "runs": [[{"text": "a", "fontFamily": "Run Face"}]],
                 "paragraphs": [{"bullet": {"char": "x", "font": "Wingdings"}}]},
                {"type": "shape", "text": {"fontFamily": "Shape Face"}},
                {"type": "chart", "font": {"family": "Chart Face", "size": 18, "color": "#000"}},
                {"type": "text", "fontFamily": "Inter"}
            ]}],
            "report": {"fonts": [{"family": "Only Reported"}]}
        });
        let mut p = Packer::new(&std::env::temp_dir());
        p.walk(&mut deck, None);
        let got: Vec<&str> = p.families.iter().map(String::as_str).collect();
        assert_eq!(
            got,
            ["Body Face", "Chart Face", "Run Face", "Shape Face", "Wingdings"]
                .iter()
                .filter(|f| !is_skipped_family(f))
                .copied()
                .collect::<Vec<_>>()
        );
    }

    /// A font Hark bundles is in every copy of Hark, so it never travels in a file
    /// or gets flagged as missing from this computer.
    #[test]
    fn every_bundled_family_is_skipped() {
        let css = include_str!("../../../../src/index.css");
        let families: Vec<&str> = css
            .split("@font-face")
            .skip(1)
            .filter_map(|block| block.split("font-family:").nth(1))
            .filter_map(|rest| rest.split(';').next())
            .map(|f| f.trim().trim_matches(['"', '\'']))
            .collect();
        assert!(families.len() >= 6, "found {families:?}");
        for f in families {
            assert!(is_skipped_family(f), "{f} is bundled but not skipped");
        }
    }
}
