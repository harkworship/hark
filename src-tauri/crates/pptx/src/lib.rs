#![allow(
    clippy::unreadable_literal,
    clippy::doc_markdown,
    clippy::manual_midpoint,
    clippy::map_unwrap_or,
    clippy::redundant_closure_for_method_calls,
    clippy::needless_raw_string_hashes,
    clippy::format_collect,
    clippy::format_push_string,
    clippy::match_same_arms,
    clippy::if_same_then_else,
    clippy::manual_is_multiple_of,
    clippy::manual_div_ceil,
    clippy::needless_lifetimes,
    clippy::explicit_iter_loop,
    clippy::needless_pass_by_value,
    clippy::cast_possible_wrap,
    clippy::field_reassign_with_default,
    clippy::redundant_closure,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::cast_lossless,
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::type_complexity,
    reason = "EMU to px math and the OOXML walk use lossy casts, short names and long matches by nature"
)]

//! Converts a PowerPoint deck into Hark's version 3 presentation JSON.
//!
//! Nothing here keeps the .pptx. Pictures and video go to the media folder under
//! their content hash, embedded fonts are subset into the fonts folder, and the
//! returned JSON only names those files.

mod anim;
mod color;
mod ctx;
mod fill;
mod fonts;
pub use fonts::EmbeddedFace;
mod geom_glue;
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
pub mod chart;
pub mod emf;
pub mod geometry;

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::ctx::{base36_id, DeckCx, IdGen, Issue, Obj};
use crate::pkg::{Package, Rels, MAX_SLIDES};
use crate::table::TableStyles;
use crate::xml::XmlNode;

const CONVERTER: &str = "hark-pptx 1.0";
/// Keep in step with `PRESENTATION_VERSION` in `src/types/presentation.ts`.
/// Hark won't open a deck with a newer version than it knows.
const PRESENTATION_VERSION: u32 = 2;

#[derive(Debug, thiserror::Error)]
pub enum ConvertError {
    #[error("This file isn't a PowerPoint deck.")]
    NotPowerPoint,
    #[error("This deck is too large to open.")]
    TooLarge,
    #[error("This deck has file names Hark won't open, so it was refused.")]
    UnsafeNames,
    #[error("This deck has no slides.")]
    NoSlides,
    #[error("Hark couldn't save this deck's pictures: {0}")]
    Storage(String),
}

pub struct ConvertOptions<'a> {
    pub source_name: &'a str,
    pub media_dir: &'a Path,
    /// Where per-deck font subsets go. `None` writes none: the app installs the
    /// embedded faces itself, shared between decks.
    pub fonts_dir: Option<&'a Path>,
    /// Folder name put in front of each media file in the deck, e.g. `deck-media`.
    pub media_prefix: &'a str,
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
    base36_id(u64::from_le_bytes([d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]]))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn slide_list(pres: &XmlNode, rels: &Rels) -> Vec<(String, u32)> {
    let Some(list) = pres.child("p:sldIdLst") else {
        return Vec::new();
    };
    list.children_named("p:sldId")
        .filter_map(|s| {
            let path = rels.path(s.attr("r:id")?)?.to_string();
            Some((path, s.attr_f("id").unwrap_or(0.0) as u32))
        })
        .collect()
}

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

fn blank_slide(index: usize, id_prefix: &str) -> Obj {
    let mut s = Obj::new();
    s.insert(
        "id".into(),
        Value::from(IdGen::new(id_prefix, index as u64 + 1).next()),
    );
    s.insert(
        "background".into(),
        json!({"type": "solid", "color": "#ffffff"}),
    );
    s.insert("elements".into(), json!([]));
    s
}

fn resolve(
    v: &mut Value,
    map: &HashMap<String, Result<media::Resolved, String>>,
    lost: &mut Vec<String>,
) {
    match v {
        Value::Array(a) => {
            a.retain_mut(|e| {
                if let Value::Object(o) = e {
                    if let Some(Value::String(s)) = o.get("src").or_else(|| o.get("path")) {
                        if s.starts_with(media::PLACEHOLDER) {
                            if let Some(Err(_)) = map.get(s) {
                                if let Some(id) = o.get("id").and_then(Value::as_str) {
                                    lost.push(id.to_string());
                                }
                                return false;
                            }
                        }
                    }
                }
                true
            });
            for e in a {
                resolve(e, map, lost);
            }
        }
        Value::Object(o) => {
            let natural = match o.get("src") {
                Some(Value::String(s)) if s.starts_with(media::PLACEHOLDER) => map
                    .get(s)
                    .and_then(|r| r.as_ref().ok())
                    .and_then(|r| r.natural),
                _ => None,
            };
            if let Some((w, h)) = natural {
                if o.get("type").and_then(Value::as_str) == Some("image") {
                    o.insert("natural".into(), json!({"w": w, "h": h}));
                }
            }
            for (_, c) in o.iter_mut() {
                match c {
                    Value::String(s) if s.starts_with(media::PLACEHOLDER) => {
                        *c = match map.get(s.as_str()) {
                            Some(Ok(r)) => Value::from(r.rel.clone()),
                            _ => Value::Null,
                        };
                    }
                    _ => resolve(c, map, lost),
                }
            }
            if o.get("imageFill")
                .is_some_and(|v| v.get("src").is_some_and(Value::is_null))
            {
                o.remove("imageFill");
            }
            if o.get("type").and_then(Value::as_str) == Some("image")
                && o.get("image")
                    .is_some_and(|v| v.get("src").is_some_and(Value::is_null))
            {
                o.insert("type".into(), Value::from("none"));
                o.remove("image");
            }
        }
        _ => {}
    }
}

/// Keeps deck.json sparse: drops null object values (nulls inside arrays mark
/// covered table cells and stay), and defaults the readers assume. Run-level
/// `false` stays, since a run's `underline: false` overrides its box. A box's
/// `letterSpacing: 0` stays too: the frontend scales it as a number.
fn prune(v: &mut Value) {
    match v {
        Value::Object(o) => {
            let body = o.contains_key("paragraphs");
            o.retain(|k, v| match v {
                Value::Null => false,
                Value::Bool(false) => !(matches!(k.as_str(), "flipX" | "flipY" | "locked" | "hidden")
                    || (body && matches!(k.as_str(), "italic" | "underline" | "strike"))),
                _ => true,
            });
            o.values_mut().for_each(prune);
        }
        Value::Array(a) => a.iter_mut().for_each(prune),
        _ => {}
    }
}

fn issue_json(i: &Issue) -> Value {
    let mut v = json!({"code": i.code, "detail": i.detail});
    if let Some(e) = &i.element {
        v["elementId"] = Value::from(e.clone());
    }
    v
}

/// The whole faces a file embeds, for the app to install. Empty when there are none
/// or the file can't be read.
pub fn embedded_fonts(bytes: &[u8]) -> Vec<fonts::EmbeddedFace> {
    let Ok(pkg) = Package::open(bytes) else {
        return Vec::new();
    };
    let root_rels = Rels::load(&pkg, "");
    let pres_path = root_rels
        .first_of("/officeDocument")
        .map_or("ppt/presentation.xml", |p| p)
        .to_string();
    let Some(pres) = pkg.read_xml(&pres_path) else {
        return Vec::new();
    };
    let rels = Rels::load(&pkg, &pres_path);
    fonts::embedded_faces(&pkg, &pres, &rels)
}

/// Converts the bytes of a .pptx into a deck.
///
/// # Errors
/// Returns an error when the bytes aren't a PowerPoint deck, are too large, or the media folder can't be written.
pub fn convert(bytes: &[u8], opts: &ConvertOptions) -> Result<Value, ConvertError> {
    let started = Instant::now();
    let source_hash = {
        let d = Sha256::digest(bytes);
        d.iter().take(8).fold(String::new(), |mut s, b| {
            s.push_str(&format!("{b:02x}"));
            s
        })
    };
    let pkg = Package::open(bytes)?;
    let root_rels = Rels::load(&pkg, "");
    let pres_path = root_rels
        .first_of("/officeDocument")
        .map_or("ppt/presentation.xml", |p| p)
        .to_string();
    let pres = pkg
        .read_xml(&pres_path)
        .ok_or(ConvertError::NotPowerPoint)?;
    if pres.name != "p:presentation" {
        return Err(ConvertError::NotPowerPoint);
    }
    let pres_rels = Rels::load(&pkg, &pres_path);
    let list = slide_list(&pres, &pres_rels);
    if list.is_empty() {
        return Err(ConvertError::NoSlides);
    }
    if list.len() > MAX_SLIDES {
        return Err(ConvertError::TooLarge);
    }

    let (cx, cy) = pres
        .child("p:sldSz")
        .map(|s| {
            (
                s.attr_f("cx").unwrap_or(12_192_000.0),
                s.attr_f("cy").unwrap_or(6_858_000.0),
            )
        })
        .filter(|(a, b)| *a > 0.0 && *b > 0.0)
        .unwrap_or((12_192_000.0, 6_858_000.0));
    // Keep the slide's own shape, fitted inside 1920 by 1080. A 4:3 deck is
    // 1440 by 1080, and screens add bars around it like PowerPoint does.
    let k = if cx / cy <= 16.0 / 9.0 {
        1080.0 / cy
    } else {
        1920.0 / cx
    };
    let (w, h) = ((cx * k).round().max(1.0), (cy * k).round().max(1.0));

    let table_part = pres_rels
        .first_of("/tableStyles")
        .and_then(|p| pkg.read_xml(p));
    let deck = DeckCx {
        pkg: &pkg,
        media: media::MediaTable::default(),
        k,
        w,
        h,
        default_text: pres.child("p:defaultTextStyle").cloned(),
        tables: TableStyles::with_part(table_part.as_ref()),
        slide_paths: list.iter().map(|(p, _)| p.clone()).collect(),
        id_prefix: id_prefix(&source_hash),
    };

    let results: Vec<Result<slide::SlideOut, String>> = list
        .par_iter()
        .enumerate()
        .map(|(i, (path, id))| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                slide::convert_slide(&deck, i, path, *id)
            }))
            .unwrap_or_else(|_| Err("This slide couldn't be read.".to_string()))
        })
        .collect();
    let convert_ms = started.elapsed().as_millis() as u64;

    let media_started = Instant::now();
    std::fs::create_dir_all(opts.media_dir).map_err(|e| ConvertError::Storage(e.to_string()))?;
    if let Some(dir) = opts.fonts_dir {
        std::fs::create_dir_all(dir).map_err(|e| ConvertError::Storage(e.to_string()))?;
    }
    let reqs = deck.media.take();
    let (resolved, stats) = media::process(&pkg, reqs, opts.media_dir, opts.media_prefix);
    if let Some(e) = stats.storage.clone() {
        return Err(ConvertError::Storage(e));
    }

    let mut used: HashMap<String, BTreeSet<char>> = HashMap::new();
    let mut per_slide_fonts: Vec<BTreeSet<String>> = Vec::new();
    // One entry per slide, failed ones too, so it lines up with the slide index.
    for r in &results {
        let mut fams = BTreeSet::new();
        let fonts = r.as_ref().map(|r| &r.fonts);
        for (k2, chars) in fonts.into_iter().flatten() {
            used.entry(k2.clone())
                .or_default()
                .extend(chars.iter().copied());
            if let Some((f, _)) = k2.split_once('|') {
                fams.insert(f.to_string());
            }
        }
        per_slide_fonts.push(fams);
    }
    // A font that trips the parser costs the deck its embedded fonts, not the import.
    let font_out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        fonts::process(&pkg, &pres, &pres_rels, &used, opts.fonts_dir)
    }))
    .unwrap_or_default();
    let generics = fonts::embedded_generics(&pres);
    let media_ms = media_started.elapsed().as_millis() as u64;

    let sect = sections(&pres);
    let mut slides = Vec::new();
    let mut report_slides = Vec::new();
    let mut missing_done: BTreeSet<&str> = BTreeSet::new();
    for (i, r) in results.into_iter().enumerate() {
        let sld = list[i].1;
        let (mut s, mut issues) = match r {
            Ok(o) => (o.slide, o.issues),
            Err(e) => (
                blank_slide(i, &deck.id_prefix),
                vec![Issue {
                    code: "slide-failed".into(),
                    element: None,
                    detail: format!("{e} It was kept as a blank slide."),
                }],
            ),
        };
        if let Some(fams) = per_slide_fonts.get(i) {
            for m in &font_out.missing {
                if fams.contains(m) && missing_done.insert(m.as_str()) {
                    issues.push(Issue {
                        code: "font-missing".into(),
                        element: None,
                        detail: format!("{m} isn't embedded in the file."),
                    });
                }
            }
        }
        if let Some(name) = sect.get(&sld) {
            s.insert("section".into(), Value::from(name.clone()));
        }
        let mut v = Value::Object(s);
        let mut lost = Vec::new();
        resolve(&mut v, &resolved, &mut lost);
        fonts::add_generics(&mut v, &generics);
        for id in lost {
            issues.push(Issue {
                code: "image-missing".into(),
                element: Some(id),
                detail: "A picture couldn't be read from the deck, so it was left out.".into(),
            });
        }
        slides.push(v);
        report_slides.push(json!({
            "index": i,
            "status": "ok",
            "issues": issues.iter().map(issue_json).collect::<Vec<_>>(),
        }));
    }

    let now = now_ms();
    let id = IdGen::new(&deck.id_prefix, 0).next();
    let mut out = json!({
        "id": id,
        "title": deck_title(&pkg, opts.source_name),
        "size": {"w": w as u32, "h": h as u32},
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
    if opts.fonts_dir.is_some() {
        out["fonts"] = Value::from(font_out.refs);
    }
    let deck_bytes = serde_json::to_vec(&out).map_or(0, |b| b.len());
    out["report"] = json!({
        "source": opts.source_name,
        "sourceHash": source_hash,
        "converter": CONVERTER,
        "ms": {"convert": convert_ms, "media": media_ms, "measure": 0, "readable": 0},
        "bytes": {"source": bytes.len(), "deck": deck_bytes as u64 + stats.output_bytes},
        "slides": report_slides,
        "fonts": font_out.report,
    });
    prune(&mut out);
    Ok(out)
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod parity;
