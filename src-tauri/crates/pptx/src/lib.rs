#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::many_single_char_names,
    reason = "sizes and colours are worked out as floats and stored as whole numbers, and the maths uses the usual short names"
)]
//! Converts a PowerPoint deck into Hark's version 2 presentation JSON.
//!
//! Nothing here keeps the .pptx. Pictures and video go to the media folder under
//! their content hash, and the returned JSON only names those files. The fonts a
//! deck embeds are handed out whole by [`embedded_fonts`], for the app to install.

mod anim;
mod chart;
mod color;
mod ctx;
mod emf;
mod fill;
mod finish;
mod fonts;
mod geometry;
mod media;
mod pic;
mod pkg;
mod shape;
mod slide;
mod style;
mod svg_clean;
mod table;
mod text;
mod theme;
mod xform;
mod xml;

#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{Read, Seek};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub use crate::fonts::EmbeddedFace;
pub use crate::pkg::MAX_COMPRESSED;

use crate::ctx::{base36_id, DeckCx, IdGen};
use crate::finish::Finisher;
use crate::pkg::{Package, Rels, MAX_SLIDES};
use crate::slide::SlideOut;
use crate::table::TableStyles;
use crate::xml::{parse_xml, XmlNode};

const CONVERTER: &str = "hark-pptx 1.0";
/// Keep in step with `PRESENTATION_VERSION` in `src/types/presentation.ts`.
/// Hark won't open a deck with a newer version than it knows.
const PRESENTATION_VERSION: u32 = 2;

#[derive(Debug, thiserror::Error)]
pub enum ConvertError {
    #[error("This file isn't a PowerPoint deck.")]
    NotPowerPoint,
    #[error("This file has a password or is in PowerPoint's old format. In PowerPoint, save it as an ordinary .pptx without a password, then import that.")]
    LockedOrOld,
    #[error("This deck is too large to open.")]
    TooLarge,
    #[error("This deck has file names Hark won't open, so it was refused.")]
    UnsafeNames,
    #[error("This deck has no slides.")]
    NoSlides,
    #[error("Hark couldn't save this deck's pictures: {0}")]
    Storage(#[source] std::io::Error),
}

pub struct ConvertOptions<'a> {
    pub source_name: &'a str,
    pub media_dir: &'a Path,
    /// Folder name put in front of each media file in the deck, e.g. `deck-media`.
    pub media_prefix: &'a str,
}

/// Where PowerPoint keeps the part below.
const PRESENTATION: &str = "ppt/presentation.xml";

/// The part that lists the slides, the slide size and the embedded fonts.
struct MainPart {
    xml: XmlNode,
    rels: Rels,
}

impl MainPart {
    fn open(pkg: &Package) -> Option<MainPart> {
        let root = Rels::load(pkg, "");
        let path = root
            .first_of("/officeDocument")
            .map_or(PRESENTATION, |p| p);
        Some(MainPart {
            xml: pkg.read_xml(path)?,
            rels: Rels::load(pkg, path),
        })
    }
}

/// The whole faces a file embeds, for the app to install. Empty when there are none
/// or the file can't be read.
pub fn embedded_fonts(bytes: &[u8]) -> Vec<EmbeddedFace> {
    let Ok(pkg) = Package::open(bytes) else {
        return Vec::new();
    };
    MainPart::open(&pkg).map_or_else(Vec::new, |main| {
        fonts::embedded_faces(&pkg, &main.xml, &main.rels)
    })
}

/// PowerPoint's own id for each slide, in order. A slide keeps its id when it moves, so
/// two saves of a deck can be compared. Empty when the file doesn't tell them all. Only the
/// part that lists the slides is read, so a deck full of video costs no more than a small one.
pub fn slide_ids(deck: impl Read + Seek) -> Vec<u32> {
    let read = || -> Option<Vec<u32>> {
        let mut xml = Vec::new();
        let mut zip = zip::ZipArchive::new(deck).ok()?;
        let part = zip.by_name(PRESENTATION).ok()?;
        part.take(pkg::MAX_XML).read_to_end(&mut xml).ok()?;
        let list = parse_xml(&xml).ok()?;
        let slides = list.child("p:sldIdLst")?.children_named("p:sldId");
        slides.map(|s| s.attr("id")?.parse().ok()).collect()
    };
    read().unwrap_or_default()
}

/// Converts the bytes of a .pptx into a deck.
///
/// # Errors
/// Returns an error when the bytes aren't a PowerPoint deck, are too large, or the media folder can't be written.
pub fn convert(bytes: &[u8], opts: &ConvertOptions) -> Result<Value, ConvertError> {
    let started = Instant::now();
    let source_hash = media::hash16(bytes);
    let pkg = Package::open(bytes)?;
    let main = MainPart::open(&pkg)
        .filter(|m| m.xml.name == "p:presentation")
        .ok_or(ConvertError::NotPowerPoint)?;
    let list = slide_list(&main)?;
    let deck = deck_cx(&pkg, &main, &list, &source_hash);
    let results = read_slides(&deck, &list);
    let convert_ms = started.elapsed().as_millis() as u64;

    let media_started = Instant::now();
    let media = media::process(&pkg, deck.media.take(), opts.media_dir, opts.media_prefix)
        .map_err(ConvertError::Storage)?;
    let used: BTreeSet<_> = results
        .iter()
        .flatten()
        .flat_map(|s| s.fonts.iter().cloned())
        .collect();
    // A font that trips the parser costs the deck its font report, not the import.
    let fonts = catch_unwind(AssertUnwindSafe(|| {
        fonts::look_up(&pkg, &main.xml, &main.rels, &used)
    }))
    .unwrap_or_default();
    let media_ms = media_started.elapsed().as_millis() as u64;

    let mut finisher = Finisher {
        id_prefix: &deck.id_prefix,
        stored: &media.files,
        generics: fonts::embedded_generics(&main.xml),
        sections: sections(&main.xml),
        missing_fonts: fonts.missing,
        told: HashSet::new(),
    };
    let mut slides = Vec::new();
    let mut report_slides = Vec::new();
    for (i, (result, listed)) in results.into_iter().zip(&list).enumerate() {
        let (slide, issues) = finisher.slide(i, listed.id, result);
        slides.push(slide);
        report_slides.push(json!({"index": i, "status": "ok", "issues": issues}));
    }

    let now = now_ms();
    let mut out = json!({
        "id": IdGen::new(&deck.id_prefix, 0).next(),
        "title": deck_title(&pkg, opts.source_name),
        "size": {"w": deck.w as u32, "h": deck.h as u32},
        "master": {
            "background": {"type": "solid", "color": "#ffffff"},
            "elements": [],
            "textDefaults": {},
            "shapeDefaults": {},
        },
        "slides": slides,
        "createdAt": now,
        "updatedAt": now,
        "version": PRESENTATION_VERSION,
    });
    let deck_bytes = serde_json::to_vec(&out).map_or(0, |b| b.len());
    out["report"] = json!({
        "source": opts.source_name,
        "sourceHash": source_hash,
        "converter": CONVERTER,
        "ms": {"convert": convert_ms, "media": media_ms, "measure": 0, "readable": 0},
        "bytes": {"source": bytes.len(), "deck": deck_bytes as u64 + media.bytes},
        "slides": report_slides,
        "fonts": fonts.report,
    });
    finish::prune(&mut out);
    Ok(out)
}

/// A slide as the main part lists it.
struct Listed {
    /// Empty when the file doesn't say where the slide is. It still takes its place, as
    /// a blank slide the report names.
    path: String,
    id: u32,
}

fn slide_list(main: &MainPart) -> Result<Vec<Listed>, ConvertError> {
    let listed = |s: &XmlNode| Listed {
        path: s
            .attr("r:id")
            .and_then(|id| main.rels.path(id))
            .unwrap_or_default()
            .to_string(),
        id: s.attr_f("id").unwrap_or(0.0) as u32,
    };
    let list: Vec<Listed> = main
        .xml
        .child("p:sldIdLst")
        .into_iter()
        .flat_map(|l| l.children_named("p:sldId"))
        .map(listed)
        .collect();
    if list.iter().all(|s| s.path.is_empty()) {
        return Err(ConvertError::NoSlides);
    }
    if list.len() > MAX_SLIDES {
        return Err(ConvertError::TooLarge);
    }
    Ok(list)
}

/// What every slide shares.
fn deck_cx<'a>(
    pkg: &'a Package,
    main: &'a MainPart,
    list: &[Listed],
    source_hash: &str,
) -> DeckCx<'a> {
    let (cx, cy) = slide_size(&main.xml);
    // Keep the slide's own shape, fitted inside 1920 by 1080. A 4:3 deck is
    // 1440 by 1080, and screens add bars around it like PowerPoint does.
    let k = if cx / cy <= 16.0 / 9.0 {
        1080.0 / cy
    } else {
        1920.0 / cx
    };
    let table_part = main
        .rels
        .first_of("/tableStyles")
        .and_then(|p| pkg.read_xml(p));
    DeckCx {
        pkg,
        media: media::MediaTable::default(),
        k,
        w: (cx * k).round().max(1.0),
        h: (cy * k).round().max(1.0),
        default_text: main
            .xml
            .child("p:defaultTextStyle")
            .map(|n| (n, &main.rels)),
        tables: TableStyles::with_part(table_part.as_ref()),
        slide_paths: list.iter().map(|s| s.path.clone()).collect(),
        id_prefix: id_prefix(source_hash),
    }
}

/// The slide's width and height in EMU. PowerPoint's own 16:9 when the file doesn't say.
fn slide_size(pres: &XmlNode) -> (f64, f64) {
    let (w, h) = (12_192_000.0, 6_858_000.0);
    pres.child("p:sldSz")
        .map(|s| (s.attr_f("cx").unwrap_or(w), s.attr_f("cy").unwrap_or(h)))
        .filter(|(cx, cy)| *cx > 0.0 && *cy > 0.0)
        .unwrap_or((w, h))
}

/// Reads every slide, several at once. One that trips the reader fails alone.
fn read_slides(deck: &DeckCx, list: &[Listed]) -> Vec<Result<SlideOut, String>> {
    list.par_iter()
        .enumerate()
        .map(|(i, s)| {
            catch_unwind(AssertUnwindSafe(|| {
                slide::convert_slide(deck, i, &s.path, s.id)
            }))
            .unwrap_or_else(|_| Err("This slide couldn't be read.".to_string()))
        })
        .collect()
}

/// The name of the section each slide is in, by the slide's id.
fn sections(pres: &XmlNode) -> HashMap<u32, String> {
    let mut out = HashMap::new();
    let Some(list) = pres.descendant("p14:sectionLst") else {
        return out;
    };
    for s in list.children_named("p14:section") {
        let name = s.attr("name").unwrap_or("").to_string();
        let mut ids = Vec::new();
        s.find_all("p14:sldId", &mut ids);
        for i in ids {
            if let Some(id) = i.attr_f("id") {
                out.insert(id as u32, name.clone());
            }
        }
    }
    out
}

fn stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    base.rsplit_once('.').map_or(base, |(s, _)| s).to_string()
}

fn deck_title(pkg: &Package, source_name: &str) -> String {
    pkg.read_xml("docProps/core.xml")
        .and_then(|c| c.child("dc:title").map(|t| t.text.trim().to_string()))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| stem(source_name))
}

/// Eight base36 characters that differ on every conversion, even of the same
/// file, so ids from one import never repeat in another.
fn id_prefix(source_hash: &str) -> String {
    static CALLS: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let mut h = Sha256::new();
    h.update(source_hash.as_bytes());
    h.update(nanos.to_le_bytes());
    h.update(std::process::id().to_le_bytes());
    h.update(CALLS.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    let d = h.finalize();
    base36_id(u64::from_le_bytes([
        d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7],
    ]))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}
