//! Embedded fonts: unwrap, check the licence flags, subset and store them.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use serde_json::{json, Value};
use ttf_parser::{Face, Permissions};

use crate::media::write_hashed;
use crate::pkg::{Package, Rels};
use crate::xml::XmlNode;

#[derive(Default)]
pub(crate) struct FontsOut {
    pub refs: Vec<Value>,
    pub report: Vec<Value>,
    /// Families the file doesn't carry. The app checks which of them the computer has.
    pub missing: Vec<String>,
}

/// Word's obfuscation: the first 32 bytes are XORed with the GUID, last byte first.
pub(crate) fn deobfuscate(data: &mut [u8], guid: &str) -> bool {
    let hex: String = guid.chars().filter(char::is_ascii_hexdigit).collect();
    if hex.len() != 32 {
        return false;
    }
    let mut key = [0u8; 16];
    for (i, slot) in key.iter_mut().enumerate() {
        let Ok(b) = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16) else {
            return false;
        };
        *slot = b;
    }
    key.reverse();
    for (i, b) in data.iter_mut().take(32).enumerate() {
        *b ^= key[i % 16];
    }
    true
}

enum Unwrapped {
    Font(Vec<u8>),
    Unsupported,
}

fn u32le(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn is_sfnt(b: &[u8]) -> bool {
    matches!(b.get(..4), Some([0, 1, 0, 0] | b"true" | b"OTTO" | b"ttcf"))
}

fn is_plain_sfnt(b: &[u8]) -> bool {
    matches!(b.get(..4), Some([0, 1, 0, 0] | b"true" | b"OTTO"))
}

/// The font inside a `.fntdata` part. PowerPoint stores Embedded OpenType: a
/// little-endian header, then the font as the last `FontDataSize` bytes,
/// sometimes XORed with 0x50 and usually packed with MicroType Express.
/// Faces flagged as subsets come through too: PowerPoint often keeps every
/// letter in them, and the deck fonts check the outlines before keeping one.
pub(crate) fn font_from_fntdata(raw: Vec<u8>) -> Option<Vec<u8>> {
    const COMPRESSED: usize = 0x4;
    const XOR_ENCRYPTED: usize = 0x1000_0000;
    if is_plain_sfnt(&raw) {
        return Some(raw);
    }
    let le32 = |i: usize| u32le(&raw, i).map(|v| v as usize);
    let (eot_size, data_size, flags) = (le32(0)?, le32(4)?, le32(12)?);
    let magic = raw.get(34..36).map(|b| u16::from_le_bytes([b[0], b[1]]))?;
    if magic != 0x504C || eot_size > raw.len() || data_size == 0 || data_size > eot_size {
        return None;
    }
    let mut font = raw[eot_size - data_size..eot_size].to_vec();
    if flags & XOR_ENCRYPTED != 0 {
        for b in &mut font {
            *b ^= 0x50;
        }
    }
    if flags & COMPRESSED != 0 {
        font = std::panic::catch_unwind(|| eotrs::mtx(&font)).ok()??;
    }
    is_plain_sfnt(&font).then_some(font)
}

fn unwrap_font(bytes: Vec<u8>, part: &str) -> Unwrapped {
    if is_sfnt(&bytes) {
        return Unwrapped::Font(bytes);
    }
    if bytes.get(34..36) == Some(&[0x4C, 0x50]) {
        return match font_from_fntdata(bytes) {
            Some(f) => Unwrapped::Font(f),
            None => Unwrapped::Unsupported,
        };
    }
    let stem = part.rsplit('/').next().unwrap_or(part);
    let stem = stem.split('.').next().unwrap_or(stem);
    let mut data = bytes;
    if deobfuscate(&mut data, stem) && is_sfnt(&data) {
        return Unwrapped::Font(data);
    }
    Unwrapped::Unsupported
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

struct Table {
    tag: [u8; 4],
    data: Vec<u8>,
}

fn checksum(d: &[u8]) -> u32 {
    let mut sum = 0u32;
    for ch in d.chunks(4) {
        let mut w = [0u8; 4];
        w[..ch.len()].copy_from_slice(ch);
        sum = sum.wrapping_add(u32::from_be_bytes(w));
    }
    sum
}

/// Keep the glyphs for `chars` (plus .notdef and composite parts) and empty the rest.
/// Glyph ids stay the same, so cmap, hmtx and OS/2 need no rewriting.
pub(crate) fn subset(font: &[u8], chars: &BTreeSet<char>) -> Option<Vec<u8>> {
    let face = Face::parse(font, 0).ok()?;
    let n_tables = usize::from(be16(font, 4)?);
    let mut tables: Vec<Table> = Vec::new();
    for i in 0..n_tables {
        let rec = 12 + i * 16;
        let tag: [u8; 4] = font.get(rec..rec + 4)?.try_into().ok()?;
        let off = be32(font, rec + 8)? as usize;
        let len = be32(font, rec + 12)? as usize;
        tables.push(Table {
            tag,
            data: font.get(off..off.checked_add(len)?)?.to_vec(),
        });
    }
    let find = |t: &[Table], tag: &[u8; 4]| t.iter().position(|x| &x.tag == tag);
    let (gi, li, hi, mi) = (
        find(&tables, b"glyf")?,
        find(&tables, b"loca")?,
        find(&tables, b"head")?,
        find(&tables, b"maxp")?,
    );
    let num_glyphs = usize::from(be16(&tables[mi].data, 4)?);
    let long = be16(&tables[hi].data, 50)? != 0;
    let offsets: Vec<usize> = (0..=num_glyphs)
        .map(|g| {
            let d = &tables[li].data;
            if long {
                be32(d, g * 4).map(|v| v as usize)
            } else {
                be16(d, g * 2).map(|v| usize::from(v) * 2)
            }
        })
        .collect::<Option<_>>()?;
    let glyf = &tables[gi].data;
    let glyph = |g: usize| -> &[u8] {
        let (a, b) = (offsets[g], offsets[g + 1]);
        glyf.get(a..b.min(glyf.len())).unwrap_or(&[])
    };

    let mut keep: BTreeSet<usize> = BTreeSet::new();
    keep.insert(0);
    let mut want: Vec<char> = chars.iter().copied().collect();
    want.extend((0x20u8..0x7F).map(char::from));
    let mut stack: Vec<usize> = want
        .iter()
        .filter_map(|c| face.glyph_index(*c))
        .map(|g| usize::from(g.0))
        .collect();
    while let Some(g) = stack.pop() {
        if g >= num_glyphs || !keep.insert(g) {
            continue;
        }
        let d = glyph(g);
        if d.len() >= 10 && be16(d, 0)? as i16 == -1 {
            let mut at = 10;
            loop {
                let flags = be16(d, at)?;
                stack.push(usize::from(be16(d, at + 2)?));
                at += 4;
                at += if flags & 1 != 0 { 4 } else { 2 };
                at += if flags & 0x8 != 0 {
                    2
                } else if flags & 0x40 != 0 {
                    4
                } else if flags & 0x80 != 0 {
                    8
                } else {
                    0
                };
                if flags & 0x20 == 0 {
                    break;
                }
            }
        }
    }

    let mut new_glyf: Vec<u8> = Vec::new();
    let mut new_loca: Vec<u8> = Vec::with_capacity((num_glyphs + 1) * 4);
    for g in 0..num_glyphs {
        new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        if keep.contains(&g) {
            new_glyf.extend_from_slice(glyph(g));
            while new_glyf.len() % 4 != 0 {
                new_glyf.push(0);
            }
        }
    }
    new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
    tables[gi].data = new_glyf;
    tables[li].data = new_loca;
    let head = &mut tables[hi].data;
    if head.len() < 54 {
        return None;
    }
    head[50] = 0;
    head[51] = 1;
    head[8..12].fill(0);
    tables.retain(|t| {
        !matches!(
            &t.tag,
            b"DSIG" | b"hdmx" | b"LTSH" | b"VDMX" | b"kern" | b"GPOS" | b"GSUB" | b"GDEF"
        )
    });
    tables.sort_by_key(|t| t.tag);

    let n = tables.len() as u16;
    let mut pow = 1u16;
    let mut log = 0u16;
    while pow * 2 <= n {
        pow *= 2;
        log += 1;
    }
    let mut out = Vec::new();
    out.extend_from_slice(&[0, 1, 0, 0]);
    out.extend_from_slice(&n.to_be_bytes());
    out.extend_from_slice(&(pow * 16).to_be_bytes());
    out.extend_from_slice(&log.to_be_bytes());
    out.extend_from_slice(&(n * 16 - pow * 16).to_be_bytes());
    let mut at = 12 + tables.len() * 16;
    let mut body: Vec<u8> = Vec::new();
    for t in &tables {
        out.extend_from_slice(&t.tag);
        out.extend_from_slice(&checksum(&t.data).to_be_bytes());
        out.extend_from_slice(&((at + body.len()) as u32).to_be_bytes());
        out.extend_from_slice(&(t.data.len() as u32).to_be_bytes());
        body.extend_from_slice(&t.data);
        while body.len() % 4 != 0 {
            body.push(0);
        }
    }
    out.extend_from_slice(&body);
    at = out.len();
    let _ = at;
    // The whole-file checksum goes into head.checkSumAdjustment.
    let adj = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
    let head_at = tables
        .iter()
        .scan(12 + tables.len() * 16, |off, t| {
            let here = *off;
            *off += (t.data.len() + 3) / 4 * 4;
            Some((t.tag, here))
        })
        .find(|(tag, _)| tag == b"head")?
        .1;
    out[head_at + 8..head_at + 12].copy_from_slice(&adj.to_be_bytes());
    Some(out)
}

/// A face the file embeds, whole and ready to install.
pub struct EmbeddedFace {
    pub family: String,
    pub weight: u16,
    pub style: &'static str,
    pub data: Vec<u8>,
}

const MAX_EMBEDDED_FACES: usize = 32;
const MAX_EMBEDDED_FACE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_EMBEDDED_FONT_BYTES: u64 = 48 * 1024 * 1024;

/// The faces in `p:embeddedFontLst`, whatever the slides use. Anything odd is
/// skipped. The count, one face and all faces together are capped.
pub(crate) fn embedded_faces(pkg: &Package, pres: &XmlNode, rels: &Rels) -> Vec<EmbeddedFace> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut budget = MAX_EMBEDDED_FONT_BYTES;
    let Some(list) = pres.descendant("p:embeddedFontLst") else {
        return out;
    };
    let slots = [
        ("p:regular", 400, "normal"),
        ("p:bold", 700, "normal"),
        ("p:italic", 400, "italic"),
        ("p:boldItalic", 700, "italic"),
    ];
    for font in list.children_named("p:embeddedFont") {
        let Some(family) = font.child("p:font").and_then(|f| f.attr("typeface")) else {
            continue;
        };
        for (slot, weight, style) in slots {
            if out.len() >= MAX_EMBEDDED_FACES || budget == 0 {
                return out;
            }
            let Some(path) = font
                .child(slot)
                .and_then(|s| s.attr("r:id"))
                .and_then(|id| rels.path(id))
            else {
                continue;
            };
            if !seen.insert(path.to_string()) {
                continue;
            }
            let max = MAX_EMBEDDED_FACE_BYTES.min(budget);
            let Some(raw) = pkg.read_capped(path, max, &mut budget) else {
                continue;
            };
            let Some(data) = font_from_fntdata(raw) else {
                continue;
            };
            out.push(EmbeddedFace {
                family: family.trim().to_string(),
                weight,
                style,
                data,
            });
        }
    }
    out
}

/// The generic family a font declares through its PANOSE digits or, failing
/// that, its pitch-and-family byte. PowerPoint falls back by these when it
/// can't use a font, which can differ from what the name suggests.
fn declared_generic(panose: Option<&str>, pitch: Option<&str>) -> Option<&'static str> {
    let digit = |i: usize| {
        panose
            .and_then(|p| p.get(i * 2..i * 2 + 2))
            .and_then(|h| u8::from_str_radix(h, 16).ok())
    };
    // Latin text faces only. Script, decorative and symbol faces have no good stand-in.
    if digit(0) == Some(2) {
        if digit(3) == Some(9) {
            return Some("monospace");
        }
        match digit(1) {
            Some(2..=10) => return Some("serif"),
            Some(11..=15) => return Some("sans-serif"),
            _ => {}
        }
    }
    match pitch.and_then(|p| p.parse::<u8>().ok()).map(|b| b >> 4) {
        Some(1) => Some("serif"),
        Some(2) => Some("sans-serif"),
        Some(3) => Some("monospace"),
        _ => None,
    }
}

/// The generic family of each font in the embedded font list, by name.
pub(crate) fn embedded_generics(pres: &XmlNode) -> HashMap<String, &'static str> {
    let Some(list) = pres.descendant("p:embeddedFontLst") else {
        return HashMap::new();
    };
    list.children_named("p:embeddedFont")
        .filter_map(|e| e.child("p:font"))
        .filter_map(|f| {
            let name = f.attr("typeface")?.trim();
            let g = declared_generic(f.attr("panose"), f.attr("pitchFamily"))?;
            (!name.is_empty()).then(|| (name.to_string(), g))
        })
        .collect()
}

/// Follow each font named in `v` with its declared generic family, so a font
/// Hark can't load falls back the way PowerPoint's does. Text and runs name a
/// font in `fontFamily`, bullets in `font`, and charts in `font.family`.
pub(crate) fn add_generics(v: &mut Value, generics: &HashMap<String, &'static str>) {
    if generics.is_empty() {
        return;
    }
    match v {
        Value::Array(a) => a.iter_mut().for_each(|c| add_generics(c, generics)),
        Value::Object(o) => {
            for (k, c) in o.iter_mut() {
                let font_key = matches!(k.as_str(), "fontFamily" | "font" | "family");
                match c {
                    Value::String(name) if font_key => {
                        if let Some(g) = generics.get(name.as_str()) {
                            *name = format!("\"{}\", {g}", name.replace(['"', '\\'], ""));
                        }
                    }
                    _ => add_generics(c, generics),
                }
            }
        }
        _ => {}
    }
}

fn substitute(family: &str) -> Option<&'static str> {
    Some(match family {
        "Calibri" => "Carlito",
        "Cambria" => "Caladea",
        "Arial" => "Liberation Sans",
        "Times New Roman" => "Liberation Serif",
        "Courier New" => "Liberation Mono",
        _ => return None,
    })
}

pub(crate) fn process(
    pkg: &Package,
    pres: &XmlNode,
    rels: &Rels,
    used: &HashMap<String, BTreeSet<char>>,
    fonts_dir: Option<&Path>,
) -> FontsOut {
    let mut out = FontsOut {
        refs: Vec::new(),
        report: Vec::new(),
        missing: Vec::new(),
    };
    let mut embedded: HashMap<String, bool> = HashMap::new();

    if let Some(list) = pres.child("p:embeddedFontLst") {
        for ef in list.children_named("p:embeddedFont") {
            let Some(family) = ef.child("p:font").and_then(|f| f.attr("typeface")) else {
                continue;
            };
            for (tag, weight, italic) in [
                ("p:regular", 400, false),
                ("p:bold", 700, false),
                ("p:italic", 400, true),
                ("p:boldItalic", 700, true),
            ] {
                let Some(part) = ef
                    .child(tag)
                    .and_then(|n| n.attr("r:id"))
                    .and_then(|id| rels.path(id))
                else {
                    continue;
                };
                let key = format!(
                    "{family}|{}|{}",
                    if weight == 700 { "b" } else { "r" },
                    if italic { "i" } else { "n" }
                );
                let Some(chars) = used.get(&key) else {
                    continue;
                };
                let Some(bytes) = pkg.read(part) else {
                    continue;
                };
                let Unwrapped::Font(data) = unwrap_font(bytes, part) else {
                    continue;
                };
                let Ok(face) = Face::parse(&data, 0) else {
                    continue;
                };
                let perm = face.permissions();
                if perm == Some(Permissions::Restricted) {
                    continue;
                }
                let editable = !matches!(perm, Some(Permissions::PreviewAndPrint));
                let Some(dir) = fonts_dir else {
                    embedded.insert(family.to_string(), true);
                    continue;
                };
                let Some(sub) = subset(&data, chars) else {
                    continue;
                };
                let Ok(name) = write_hashed(dir, &sub, "ttf") else {
                    continue;
                };
                let mut r = json!({
                    "family": family,
                    "weight": weight,
                    "style": if italic { "italic" } else { "normal" },
                    "file": format!("fonts/{name}"),
                });
                if !editable {
                    r["editable"] = json!(false);
                }
                out.refs.push(r);
                embedded.insert(family.to_string(), true);
            }
        }
    }

    let mut families: BTreeSet<&str> = BTreeSet::new();
    for k in used.keys() {
        if let Some((f, _)) = k.split_once('|') {
            families.insert(f);
        }
    }
    for f in families {
        if embedded.contains_key(f) {
            out.report.push(json!({"family": f, "result": "embedded"}));
        } else {
            // A guess: Hark bundles the substitutes, and the app checks the rest.
            match substitute(f) {
                Some(s) => out
                    .report
                    .push(json!({"family": f, "result": "substituted", "as": s})),
                None => out.report.push(json!({"family": f, "result": "installed"})),
            }
            out.missing.push(f.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declared_generic_follows_panose_then_pitch() {
        // Perpetua, Arial and Courier New as PowerPoint writes them.
        assert_eq!(declared_generic(Some("02020502060401020303"), Some("18")), Some("serif"));
        assert_eq!(declared_generic(Some("020B0604020202020204"), None), Some("sans-serif"));
        assert_eq!(declared_generic(Some("02070309020205020404"), Some("49")), Some("monospace"));
        // No usable PANOSE: the pitch-and-family byte decides.
        assert_eq!(declared_generic(Some("00000000000000000000"), Some("18")), Some("serif"));
        assert_eq!(declared_generic(None, Some("34")), Some("sans-serif"));
        // A script face, and nothing at all.
        assert_eq!(declared_generic(Some("03000000000000000000"), None), None);
        assert_eq!(declared_generic(None, None), None);
    }

    #[test]
    fn embedded_fonts_carry_their_generic_into_the_slides() {
        let pres = crate::xml::parse_xml(
            br#"<p:presentation><p:embeddedFontLst>
            <p:embeddedFont><p:font typeface="Playfair Display Bold" panose="020B0604020202020204"/><p:bold r:id="r1"/></p:embeddedFont>
            <p:embeddedFont><p:font typeface="Perpetua" panose="02020502060401020303" pitchFamily="18"/><p:regular r:id="r2"/></p:embeddedFont>
            <p:embeddedFont><p:font typeface="Odd"/><p:regular r:id="r3"/></p:embeddedFont>
            </p:embeddedFontLst></p:presentation>"#,
        )
        .unwrap();
        let g = embedded_generics(&pres);
        assert_eq!(g.len(), 2);
        let mut v = json!({"elements": [
            {"fontFamily": "Playfair Display Bold", "runs": [[{"fontFamily": "Perpetua"}, {"fontFamily": "Odd"}]],
             "paragraphs": [{"bullet": {"font": "Perpetua"}}], "name": "Perpetua"},
            {"font": {"family": "Perpetua", "size": 12}}
        ]});
        add_generics(&mut v, &g);
        let e = &v["elements"];
        assert_eq!(e[0]["fontFamily"], r#""Playfair Display Bold", sans-serif"#);
        assert_eq!(e[0]["runs"][0][0]["fontFamily"], r#""Perpetua", serif"#);
        assert_eq!(e[0]["runs"][0][1]["fontFamily"], "Odd");
        assert_eq!(e[0]["paragraphs"][0]["bullet"]["font"], r#""Perpetua", serif"#);
        assert_eq!(e[0]["name"], "Perpetua", "only font fields change");
        assert_eq!(e[1]["font"]["family"], r#""Perpetua", serif"#);
    }

    #[test]
    fn obfuscation_uses_the_guid_backwards() {
        let mut d = vec![0u8; 40];
        assert!(deobfuscate(
            &mut d,
            "{00112233-4455-6677-8899-AABBCCDDEEFF}"
        ));
        assert_eq!(&d[..4], &[0xFF, 0xEE, 0xDD, 0xCC]);
        assert_eq!(&d[16..20], &[0xFF, 0xEE, 0xDD, 0xCC]);
        assert_eq!(&d[32..], &[0u8; 8]);
        assert!(deobfuscate(
            &mut d,
            "{00112233-4455-6677-8899-AABBCCDDEEFF}"
        ));
        assert_eq!(d, vec![0u8; 40]);
        assert!(!deobfuscate(&mut d, "not-a-guid"));
    }

    #[test]
    fn eot_wrappers_are_unwrapped_and_xor_undone() {
        let font = [0u8, 1, 0, 0, 9, 9, 9, 9];
        let mut eot = vec![0u8; 36 + 8];
        eot[0..4].copy_from_slice(&44u32.to_le_bytes());
        eot[4..8].copy_from_slice(&8u32.to_le_bytes());
        eot[12..16].copy_from_slice(&0x1000_0000u32.to_le_bytes());
        eot[34] = 0x4C;
        eot[35] = 0x50;
        for (i, b) in font.iter().enumerate() {
            eot[36 + i] = b ^ 0x50;
        }
        match unwrap_font(eot.clone(), "ppt/fonts/font1.fntdata") {
            Unwrapped::Font(f) => assert_eq!(f, font),
            Unwrapped::Unsupported => panic!("unsupported"),
        }
        eot[12..16].copy_from_slice(&0x4u32.to_le_bytes());
        assert!(matches!(unwrap_font(eot, "x"), Unwrapped::Unsupported));
    }
}
