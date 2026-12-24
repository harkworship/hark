//! Fonts: the ones a file embeds, and what stands in for the ones it doesn't.

use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{json, Value};
use ttf_parser::{Face, Permissions};

use crate::ctx::UsedFont;
use crate::pkg::{Package, Rels};
use crate::xml::XmlNode;

fn u32le(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn is_sfnt(b: &[u8]) -> bool {
    matches!(b.get(..4), Some([0, 1, 0, 0] | b"true" | b"OTTO"))
}

/// The font inside a `.fntdata` part. PowerPoint stores Embedded OpenType: a
/// little-endian header, then the font as the last `FontDataSize` bytes,
/// sometimes scrambled with 0x50 and usually packed with `MicroType` Express.
/// Faces flagged as subsets come through too: PowerPoint often keeps every
/// letter in them, and the deck fonts check the outlines before keeping one.
pub(crate) fn font_from_fntdata(raw: Vec<u8>) -> Option<Vec<u8>> {
    const COMPRESSED: usize = 0x4;
    const XOR_ENCRYPTED: usize = 0x1000_0000;
    if is_sfnt(&raw) {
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
    is_sfnt(&font).then_some(font)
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

/// One entry of the embedded font list, and the part that holds it.
struct ListedFace<'a> {
    family: &'a str,
    weight: u16,
    style: &'static str,
    path: &'a str,
}

fn listed_faces<'a>(pres: &'a XmlNode, rels: &'a Rels) -> impl Iterator<Item = ListedFace<'a>> {
    const SLOTS: [(&str, u16, &str); 4] = [
        ("p:regular", 400, "normal"),
        ("p:bold", 700, "normal"),
        ("p:italic", 400, "italic"),
        ("p:boldItalic", 700, "italic"),
    ];
    let face = |font: &'a XmlNode, (slot, weight, style): (&str, u16, &'static str)| {
        Some(ListedFace {
            family: font.child("p:font")?.attr("typeface")?,
            weight,
            style,
            path: rels.path(font.child(slot)?.attr("r:id")?)?,
        })
    };
    pres.descendant("p:embeddedFontLst")
        .into_iter()
        .flat_map(|list| list.children_named("p:embeddedFont"))
        .flat_map(move |font| SLOTS.into_iter().filter_map(move |slot| face(font, slot)))
}

/// The faces in `p:embeddedFontLst`, whatever the slides use. Anything odd is
/// skipped. The count, one face and all faces together are capped.
pub(crate) fn embedded_faces(pkg: &Package, pres: &XmlNode, rels: &Rels) -> Vec<EmbeddedFace> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut budget = MAX_EMBEDDED_FONT_BYTES;
    for face in listed_faces(pres, rels) {
        if out.len() >= MAX_EMBEDDED_FACES || budget == 0 {
            break;
        }
        if !seen.insert(face.path) {
            continue;
        }
        let max = MAX_EMBEDDED_FACE_BYTES.min(budget);
        let raw = pkg.read_capped(face.path, max, &mut budget);
        if let Some(data) = raw.and_then(font_from_fntdata) {
            out.push(EmbeddedFace {
                family: face.family.trim().to_string(),
                weight: face.weight,
                style: face.style,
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

/// What the report says about the fonts the slides use.
#[derive(Default)]
pub(crate) struct FontsOut {
    pub report: Vec<Value>,
    /// Families the file doesn't carry. The app checks which of them the computer has.
    pub missing: Vec<String>,
}

/// Looks for each font the slides use in the embedded font list.
pub(crate) fn look_up(
    pkg: &Package,
    pres: &XmlNode,
    rels: &Rels,
    used: &BTreeSet<UsedFont>,
) -> FontsOut {
    let wanted = |face: &ListedFace| {
        used.contains(&UsedFont {
            family: face.family.to_string(),
            bold: face.weight == 700,
            italic: face.style == "italic",
        })
    };
    let embedded: HashSet<&str> = listed_faces(pres, rels)
        .filter(|face| wanted(face) && may_install(pkg, face.path))
        .map(|face| face.family)
        .collect();

    let mut out = FontsOut::default();
    let families: BTreeSet<&str> = used.iter().map(|f| f.family.as_str()).collect();
    for f in families {
        if embedded.contains(f) {
            out.report.push(json!({"family": f, "result": "embedded"}));
            continue;
        }
        // A guess: Hark bundles the substitutes, and the app checks the rest.
        out.report.push(match substitute(f) {
            Some(s) => json!({"family": f, "result": "substituted", "as": s}),
            None => json!({"family": f, "result": "installed"}),
        });
        out.missing.push(f.to_string());
    }
    out
}

/// Whether a font part holds a font its maker lets other files carry.
fn may_install(pkg: &Package, path: &str) -> bool {
    let Some(data) = pkg.read(path).and_then(font_from_fntdata) else {
        return false;
    };
    Face::parse(&data, 0).is_ok_and(|f| f.permissions() != Some(Permissions::Restricted))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declared_generic_follows_panose_then_pitch() {
        // Perpetua, Arial and Courier New as PowerPoint writes them.
        assert_eq!(
            declared_generic(Some("02020502060401020303"), Some("18")),
            Some("serif")
        );
        assert_eq!(
            declared_generic(Some("020B0604020202020204"), None),
            Some("sans-serif")
        );
        assert_eq!(
            declared_generic(Some("02070309020205020404"), Some("49")),
            Some("monospace")
        );
        // No usable PANOSE: the pitch-and-family byte decides.
        assert_eq!(
            declared_generic(Some("00000000000000000000"), Some("18")),
            Some("serif")
        );
        assert_eq!(declared_generic(None, Some("34")), Some("sans-serif"));
        assert_eq!(declared_generic(None, Some("49")), Some("monospace"));
        assert_eq!(declared_generic(None, Some("2")), None);
        // The last serif shape, the first and last without, and one past them.
        let shape = |digits: &str| declared_generic(Some(&format!("02{digits}0604020202020204")), None);
        assert_eq!(["0A", "0B", "0F", "10"].map(shape), [
            Some("serif"),
            Some("sans-serif"),
            Some("sans-serif"),
            None
        ]);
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
        assert_eq!(
            e[0]["paragraphs"][0]["bullet"]["font"],
            r#""Perpetua", serif"#
        );
        assert_eq!(e[0]["name"], "Perpetua", "only font fields change");
        assert_eq!(e[1]["font"]["family"], r#""Perpetua", serif"#);
    }

    #[test]
    fn fonts_the_deck_lacks_are_named_with_what_stands_in_for_them() {
        let zip = crate::tests::tiny_zip();
        let pkg = Package::open(&zip).unwrap();
        let pres = crate::xml::parse_xml(b"<p:presentation/>").unwrap();
        for (family, stand_in) in [
            ("Calibri", Some("Carlito")),
            ("Cambria", Some("Caladea")),
            ("Arial", Some("Liberation Sans")),
            ("Times New Roman", Some("Liberation Serif")),
            ("Courier New", Some("Liberation Mono")),
            ("Gotham", None),
        ] {
            let used = BTreeSet::from([UsedFont { family: family.into(), bold: false, italic: false }]);
            let out = look_up(&pkg, &pres, &Rels::default(), &used);
            let said = match stand_in {
                Some(font) => json!({"family": family, "result": "substituted", "as": font}),
                None => json!({"family": family, "result": "installed"}),
            };
            assert_eq!(out.report, [said]);
            assert_eq!(out.missing, [family], "the computer may still have it");
        }
    }

    #[test]
    fn a_deck_cannot_hand_over_more_fonts_than_the_cap() {
        let files: Vec<(String, Vec<u8>)> = (0..MAX_EMBEDDED_FACES + 3)
            .map(|i| (format!("fonts/f{i}.fntdata"), vec![0, 1, 0, 0, 7]))
            .collect();
        let link = |i: usize, path: &str| format!(r#"<Relationship Id="r{i}" Target="{path}"/>"#);
        let links: String = files
            .iter()
            .enumerate()
            .map(|(i, f)| link(i, &f.0))
            .collect();
        let font = |i: usize| {
            format!(
                r#"<p:embeddedFont><p:font typeface="F{i}"/><p:regular r:id="r{i}"/></p:embeddedFont>"#
            )
        };
        let fonts: String = (0..files.len()).map(font).collect();
        let pres = format!(
            "<p:presentation><p:embeddedFontLst>{fonts}</p:embeddedFontLst></p:presentation>"
        );
        let mut parts: Vec<(&str, Vec<u8>)> = files
            .iter()
            .map(|(path, font)| (path.as_str(), font.clone()))
            .collect();
        let rels = format!("<Relationships>{links}</Relationships>");
        parts.push(("_rels/deck.xml.rels", rels.into_bytes()));

        let deck = crate::tests::zip_of(&parts);
        let pkg = Package::open(&deck).unwrap();
        let pres = crate::xml::parse_xml(pres.as_bytes()).unwrap();
        let faces = embedded_faces(&pkg, &pres, &Rels::load(&pkg, "deck.xml"));

        let last = faces.last().map(|f| f.family.clone());
        assert_eq!(faces.len(), MAX_EMBEDDED_FACES);
        assert_eq!(last, Some(format!("F{}", MAX_EMBEDDED_FACES - 1)));
    }
}
