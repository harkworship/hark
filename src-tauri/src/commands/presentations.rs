#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::too_many_lines,
    reason = "EMU→px math, z-index ordering, and the OOXML walk use lossy casts and are long by nature"
)]

//! PowerPoint `.pptx` import. A pure Rust converter from OOXML presentations
//! into Hark's `Presentation` model. It tries to keep the original formatting
//! and leaves every element editable in the slide editor.
//!
//! A `.pptx` is a ZIP of XML parts, and the look of a slide comes from several
//! of them:
//!   * `ppt/presentation.xml` has the slide size and order.
//!   * `ppt/theme/themeN.xml` has the color scheme (`tx1`, `accent1` and so
//!     on) and the major and minor fonts that most text and shapes point to.
//!   * In `ppt/slideMasters` and `ppt/slideLayouts`, placeholders inherit
//!     position, size, font, color and alignment from the layout, then the
//!     master.
//!   * `ppt/slides/slideN.xml` has the slide's own shapes and overrides.
//!
//! The converter resolves theme scheme colors with their lumMod, lumOff,
//! shade, tint and alpha modifiers. It also handles placeholder inheritance,
//! rich text per run, gradient fills and grouped shapes, and writes out
//! concrete values the editor understands. Embedded images become base64
//! data URLs so the deck needs no other files.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::Path;

use base64::Engine;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use zip::result::ZipError;
use zip::ZipArchive;

/// Hark design-space dimensions. Keep them in sync with `src/types/presentation.ts`.
const SLIDE_W: f64 = 1920.0;
const SLIDE_H: f64 = 1080.0;

/// Standard 16:9 slide size in EMU, used when `p:sldSz` is missing.
const DEFAULT_CX_EMU: f64 = 12_192_000.0;
const DEFAULT_CY_EMU: f64 = 6_858_000.0;

type Zip<'a> = ZipArchive<Cursor<&'a [u8]>>;

// ── Output model, serialized to the TS `Presentation` shape ──────────────────

#[derive(Serialize)]
struct Size {
    w: f64,
    h: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GradStop {
    color: String,
    position: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Gradient {
    #[serde(rename = "type")]
    kind: String, // "linear" | "radial"
    angle: f64,
    stops: Vec<GradStop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cy: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shape: Option<String>,
}

#[derive(Serialize)]
struct BgImage {
    src: String,
    fit: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Background {
    #[serde(rename = "type")]
    kind: String,
    color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    gradient: Option<Gradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<BgImage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Master {
    background: Background,
    elements: Vec<Element>,
    text_defaults: serde_json::Value,
    shape_defaults: serde_json::Value,
}

#[derive(Serialize)]
struct Slide {
    id: String,
    background: Background,
    elements: Vec<Element>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Element {
    Text(TextEl),
    Image(ImageEl),
    Shape(ShapeEl),
}

/// One styled span. A field that is set overrides the box default of its
/// `TextEl`, and a missing field inherits it. The first run sets the box
/// defaults, so it has no overrides and text with one style stays simple.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Run {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_weight: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    underline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    letter_spacing: Option<f64>,
}

#[derive(Serialize)]
struct Para {
    runs: Vec<Run>,
    #[serde(skip_serializing_if = "Option::is_none")]
    align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    list: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextEl {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rotation: f64,
    opacity: f64,
    z_index: i32,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    paragraphs: Option<Vec<Para>>,
    font_family: String,
    font_size: f64,
    font_weight: i32,
    color: String,
    italic: bool,
    underline: bool,
    align: String,
    v_align: String,
    line_height: f64,
    letter_spacing: f64,
    list: String,
    shadow: Option<serde_json::Value>,
    outline: Option<serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageEl {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rotation: f64,
    opacity: f64,
    z_index: i32,
    src: String,
    fit: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShapeEl {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rotation: f64,
    opacity: f64,
    z_index: i32,
    shape: String,
    fill: String,
    fill_type: String,
    fill_gradient: Option<Gradient>,
    stroke: String,
    stroke_width: f64,
    radius: f64,
    shadow: Option<serde_json::Value>,
    start_angle: f64,
    end_angle: f64,
    line_cap: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Presentation {
    id: String,
    title: String,
    size: Size,
    master: Master,
    slides: Vec<Slide>,
    created_at: u64,
    updated_at: u64,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn solid_bg(color: &str) -> Background {
    Background {
        kind: "solid".into(),
        color: color.into(),
        gradient: None,
        image: None,
    }
}

fn default_master() -> Master {
    Master {
        background: solid_bg("#000000"),
        elements: vec![],
        text_defaults: serde_json::json!({}),
        shape_defaults: serde_json::json!({}),
    }
}

// ── Minimal XML DOM on top of quick-xml ──────────────────────────────────────

/// Return the local part of an XML tag or attribute name (`"p:sp"` → `"sp"`).
fn local_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

/// Parse an OOXML `xsd:boolean` attribute (`"1"` or `"true"`).
fn xml_bool(val: &str) -> bool {
    matches!(val.trim(), "1" | "true" | "True" | "TRUE")
}

/// A parsed XML element. Names keep their prefix as written, while lookups
/// match by local name so both standard (`p:`, `a:`, `r:`) and default/custom
/// namespace documents parse identically.
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<XmlNode>,
    text: String,
}

impl XmlNode {
    fn local(&self) -> &str {
        local_name(&self.name)
    }

    fn attr(&self, name: &str) -> Option<&str> {
        if let Some((_, v)) = self.attrs.iter().find(|(k, _)| k == name) {
            return Some(v.as_str());
        }
        // For namespaced attributes like `r:id` or `r:embed`, accept alternate
        // namespace prefixes (e.g. `rel:id`) without matching an unprefixed
        // attribute such as `id="256"` on `<sldId>`.
        if let Some((_, want_local)) = name.split_once(':') {
            return self
                .attrs
                .iter()
                .find(|(k, _)| k.split_once(':').is_some_and(|(_, l)| l == want_local))
                .map(|(_, v)| v.as_str());
        }
        None
    }

    fn child(&self, name: &str) -> Option<&XmlNode> {
        let want = local_name(name);
        self.children.iter().find(|c| c.local() == want)
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        let want = local_name(name);
        self.children.iter().filter(move |c| c.local() == want)
    }

    fn descendant(&self, name: &str) -> Option<&XmlNode> {
        self.descendant_local(local_name(name))
    }

    fn descendant_local(&self, want: &str) -> Option<&XmlNode> {
        for c in &self.children {
            if c.local() == want {
                return Some(c);
            }
            if let Some(d) = c.descendant_local(want) {
                return Some(d);
            }
        }
        None
    }
}

fn node_from(e: &BytesStart) -> Result<XmlNode, String> {
    let name = String::from_utf8_lossy(e.name().as_ref()).into_owned();
    let mut attrs = Vec::new();
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        let key = String::from_utf8_lossy(a.key.as_ref()).into_owned();
        let val = a
            .unescape_value()
            .map_err(|err| err.to_string())?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(XmlNode {
        name,
        attrs,
        children: Vec::new(),
        text: String::new(),
    })
}

fn parse_xml(bytes: &[u8]) -> Result<XmlNode, String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let mut reader = Reader::from_reader(bytes);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> = vec![XmlNode {
        name: "#root".into(),
        attrs: Vec::new(),
        children: Vec::new(),
        text: String::new(),
    }];

    loop {
        match reader.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) => stack.push(node_from(&e)?),
            Event::Empty(e) => {
                let node = node_from(&e)?;
                if let Some(top) = stack.last_mut() {
                    top.children.push(node);
                }
            }
            Event::Text(e) => {
                let t = e.unescape().map_err(|err| err.to_string())?;
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&t);
                }
            }
            Event::End(_) => {
                if stack.len() > 1 {
                    let node = stack.pop().unwrap();
                    stack.last_mut().unwrap().children.push(node);
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    stack
        .pop()
        .and_then(|root| root.children.into_iter().next())
        .ok_or_else(|| "empty XML document".to_string())
}

// ── ZIP and relationship helpers ─────────────────────────────────────────────

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

fn read_entry(zip: &mut Zip, name: &str) -> Result<Vec<u8>, String> {
    read_entry_opt(zip, name)?.ok_or_else(|| format!("{name}: specified file not found in archive"))
}

fn read_entry_opt(zip: &mut Zip, name: &str) -> Result<Option<Vec<u8>>, String> {
    match zip.by_name(name) {
        Ok(mut f) => {
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            return Ok(Some(buf));
        }
        Err(ZipError::FileNotFound) => {}
        Err(e) => return Err(format!("{name}: {e}")),
    }

    // Relationship targets are URI references and some generators differ in
    // casing or leading slashes inside the ZIP. Fall back only on a miss.
    let decoded = percent_decode(name);
    let matched = zip
        .file_names()
        .find(|entry| {
            let norm = entry.trim_start_matches(['/', '\\']);
            norm.eq_ignore_ascii_case(name) || norm.eq_ignore_ascii_case(&decoded)
        })
        .map(str::to_string);
    let Some(actual) = matched else {
        return Ok(None);
    };
    let mut f = zip.by_name(&actual).map_err(|e| format!("{actual}: {e}"))?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(Some(buf))
}

/// Read and parse an XML part. Returns `None` if it's missing.
fn read_xml_opt(zip: &mut Zip, name: &str) -> Result<Option<XmlNode>, String> {
    match read_entry_opt(zip, name)? {
        Some(bytes) => Ok(Some(parse_xml(&bytes)?)),
        None => Ok(None),
    }
}

/// Resolve an OOXML relationship `Target`, which may be package-root-relative
/// (`"/ppt/slides/slide1.xml"`) or relative with `..` against `base_dir`.
/// `("ppt/slides", "../media/x.png")` gives `"ppt/media/x.png"`.
fn resolve_rel(base_dir: &str, target: &str) -> String {
    let mut parts: Vec<&str> = if target.starts_with('/') || target.starts_with('\\') {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in target.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn split_path(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// The `_rels` path for a part. `ppt/slides/slide1.xml` gives
/// `ppt/slides/_rels/slide1.xml.rels`.
fn rels_path_for(part: &str) -> String {
    let (dir, file) = split_path(part);
    if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    }
}

#[derive(Default)]
struct Rels {
    by_id: HashMap<String, String>,
    by_type: Vec<(String, String)>, // (Type, Target)
}

impl Rels {
    fn target_id(&self, id: &str) -> Option<&str> {
        self.by_id.get(id).map(String::as_str)
    }
    /// First target whose relationship Type ends with `suffix`, such as "slideLayout".
    fn target_type(&self, suffix: &str) -> Option<&str> {
        self.by_type
            .iter()
            .find(|(t, _)| t.rsplit('/').next() == Some(suffix))
            .map(|(_, target)| target.as_str())
    }
}

fn parse_rels(bytes: &[u8]) -> Result<Rels, String> {
    let root = parse_xml(bytes)?;
    let mut rels = Rels::default();
    for r in root.children_named("Relationship") {
        if r.attr("TargetMode")
            .is_some_and(|m| m.eq_ignore_ascii_case("external"))
        {
            continue;
        }
        let target = r.attr("Target").unwrap_or("").to_string();
        if let Some(id) = r.attr("Id") {
            rels.by_id.insert(id.to_string(), target.clone());
        }
        if let Some(ty) = r.attr("Type") {
            rels.by_type.push((ty.to_string(), target));
        }
    }
    Ok(rels)
}

fn read_rels(zip: &mut Zip, part: &str) -> Result<Rels, String> {
    match read_entry_opt(zip, &rels_path_for(part))? {
        Some(b) => parse_rels(&b),
        None => Ok(Rels::default()),
    }
}

// ── Color resolution, with theme scheme and modifiers ────────────────────────

fn parse_f(s: &str) -> Option<f64> {
    s.trim().parse().ok()
}

/// Context from the theme and master, shared while parsing one slide.
struct DeckCtx {
    /// Maps a scheme slot such as `dk1`, `lt1` or `accent1` to its `#rrggbb`.
    clr_scheme: HashMap<String, String>,
    /// The master's color map, such as `tx1` to `dk1` and `bg1` to `lt1`.
    clr_map: HashMap<String, String>,
    font_major: String,
    font_minor: String,
    /// Scale factors from EMU to px.
    sx: f64,
    sy: f64,
}

impl DeckCtx {
    /// The scale for text sizes. A deck that isn't 16:9 is stretched to fill
    /// the slide, but text can't stretch, so it takes the smaller factor and
    /// still fits its box the way it did in PowerPoint.
    fn text_scale(&self) -> f64 {
        self.sx.min(self.sy)
    }
}

fn sys_default(name: &str) -> &'static str {
    match name {
        "window" | "windowBackground" => "FFFFFF",
        _ => "000000", // windowText and friends
    }
}

/// The first child of `parent` that is a color element, if any.
fn color_child(parent: &XmlNode) -> Option<&XmlNode> {
    parent.children.iter().find(|c| {
        matches!(
            c.local(),
            "srgbClr" | "schemeClr" | "sysClr" | "prstClr" | "scrgbClr"
        )
    })
}

fn preset_color_hex(name: &str) -> Option<&'static str> {
    match name.to_ascii_lowercase().as_str() {
        "black" => Some("000000"),
        "white" => Some("FFFFFF"),
        "red" => Some("FF0000"),
        "darkred" | "dkred" => Some("8B0000"),
        "crimson" => Some("DC143C"),
        "coral" => Some("FF7F50"),
        "salmon" => Some("FA8072"),
        "tomato" => Some("FF6347"),
        "green" => Some("008000"),
        "darkgreen" | "dkgreen" => Some("006400"),
        "forestgreen" => Some("228B22"),
        "lime" => Some("00FF00"),
        "blue" => Some("0000FF"),
        "darkblue" | "dkblue" => Some("00008B"),
        "navy" => Some("000080"),
        "midnightblue" => Some("191970"),
        "royalblue" => Some("4169E1"),
        "steelblue" => Some("4682B4"),
        "skyblue" => Some("87CEEB"),
        "cyan" | "aqua" => Some("00FFFF"),
        "teal" => Some("008080"),
        "turquoise" => Some("40E0D0"),
        "yellow" => Some("FFFF00"),
        "gold" => Some("FFD700"),
        "orange" => Some("FFA500"),
        "darkorange" => Some("FF8C00"),
        "magenta" | "fuchsia" => Some("FF00FF"),
        "purple" => Some("800080"),
        "indigo" => Some("4B0082"),
        "violet" => Some("EE82EE"),
        "plum" => Some("DDA0DD"),
        "lavender" => Some("E6E6FA"),
        "pink" => Some("FFC0CB"),
        "maroon" => Some("800000"),
        "olive" => Some("808000"),
        "brown" => Some("A52A2A"),
        "chocolate" => Some("D2691E"),
        "sienna" => Some("A0522D"),
        "peru" => Some("CD853F"),
        "tan" => Some("D2B48C"),
        "wheat" => Some("F5DEB3"),
        "khaki" => Some("F0E68C"),
        "beige" => Some("F5F5DC"),
        "ivory" => Some("FFFFF0"),
        "gray" | "grey" => Some("808080"),
        "darkgray" | "darkgrey" | "dkgray" | "dkgrey" => Some("A9A9A9"),
        "dimgray" | "dimgrey" => Some("696969"),
        "slategray" | "slategrey" => Some("708090"),
        "lightgray" | "lightgrey" | "ltgray" | "ltgrey" => Some("D3D3D3"),
        "silver" => Some("C0C0C0"),
        _ => None,
    }
}

/// Resolve a color element to a CSS color, `#rrggbb` or `#rrggbbaa`.
fn resolve_color(node: &XmlNode, ctx: &DeckCtx) -> Option<String> {
    let base = match node.local() {
        "srgbClr" => node.attr("val")?.to_uppercase(),
        "sysClr" => node
            .attr("lastClr")
            .map(str::to_uppercase)
            .unwrap_or_else(|| sys_default(node.attr("val").unwrap_or("")).to_string()),
        "schemeClr" => {
            let key = node.attr("val")?;
            let slot = ctx.clr_map.get(key).map_or(key, String::as_str);
            ctx.clr_scheme
                .get(slot)
                .or_else(|| ctx.clr_scheme.get(key))?
                .trim_start_matches('#')
                .to_uppercase()
        }
        "scrgbClr" => {
            let chan = |k: &str| {
                let v = node.attr(k).and_then(parse_f).unwrap_or(0.0);
                ((v / 100_000.0).clamp(0.0, 1.0) * 255.0).round() as u8
            };
            format!("{:02X}{:02X}{:02X}", chan("r"), chan("g"), chan("b"))
        }
        "prstClr" => preset_color_hex(node.attr("val")?)?.to_string(),
        _ => return None,
    };
    let (mut r, mut g, mut b) = hex_to_rgb(&base)?;
    apply_color_mods(node, &mut r, &mut g, &mut b);
    let ri = r.round().clamp(0.0, 255.0) as u8;
    let gi = g.round().clamp(0.0, 255.0) as u8;
    let bi = b.round().clamp(0.0, 255.0) as u8;
    let mut out = format!("#{ri:02x}{gi:02x}{bi:02x}");
    if let Some(alpha) = node.child("a:alpha").and_then(|a| a.attr("val")).and_then(parse_f) {
        let a = ((alpha / 100_000.0).clamp(0.0, 1.0) * 255.0).round() as u8;
        out.push_str(&format!("{a:02x}"));
    }
    Some(out)
}

fn hex_to_rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let h = hex.trim_start_matches('#');
    if h.len() < 6 {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()? as f64;
    let g = u8::from_str_radix(&h[2..4], 16).ok()? as f64;
    let b = u8::from_str_radix(&h[4..6], 16).ok()? as f64;
    Some((r, g, b))
}

/// Apply the OOXML luminance, shade and tint modifiers. lumMod and lumOff work
/// in HSL, and shade and tint work in RGB. Each `@val` is in thousandths of a
/// percent, so 60000 is 60%.
fn apply_color_mods(node: &XmlNode, r: &mut f64, g: &mut f64, b: &mut f64) {
    let modv = |name: &str| node.child(name).and_then(|n| n.attr("val")).and_then(parse_f);

    let lum_mod = modv("a:lumMod");
    let lum_off = modv("a:lumOff");
    if lum_mod.is_some() || lum_off.is_some() {
        let (h, s, mut l) = rgb_to_hsl(*r, *g, *b);
        if let Some(m) = lum_mod {
            l *= m / 100_000.0;
        }
        if let Some(o) = lum_off {
            l += o / 100_000.0;
        }
        let (nr, ng, nb) = hsl_to_rgb(h, s, l.clamp(0.0, 1.0));
        *r = nr;
        *g = ng;
        *b = nb;
    }
    if let Some(shade) = modv("a:shade") {
        let k = shade / 100_000.0;
        *r *= k;
        *g *= k;
        *b *= k;
    }
    if let Some(tint) = modv("a:tint") {
        let k = tint / 100_000.0;
        *r = *r * k + 255.0 * (1.0 - k);
        *g = *g * k + 255.0 * (1.0 - k);
        *b = *b * k + 255.0 * (1.0 - k);
    }
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    let d = max - min;
    if d.abs() < 1e-9 {
        return (0.0, 0.0, l);
    }
    let s = d / (1.0 - (2.0 * l - 1.0).abs());
    let h = if (max - r).abs() < 1e-9 {
        ((g - b) / d).rem_euclid(6.0)
    } else if (max - g).abs() < 1e-9 {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h * 60.0, s, l)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s.abs() < 1e-9 {
        let v = l * 255.0;
        return (v, v, v);
    }
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = h / 60.0;
    let x = c * (1.0 - (hp.rem_euclid(2.0) - 1.0).abs());
    let (r1, g1, b1) = match hp as i32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    ((r1 + m) * 255.0, (g1 + m) * 255.0, (b1 + m) * 255.0)
}

/// Resolve a `solidFill` child of `node` to a color.
fn solid_fill_color(node: &XmlNode, ctx: &DeckCtx) -> Option<String> {
    let fill = node.child("a:solidFill")?;
    resolve_color(color_child(fill)?, ctx)
}

// ── Gradient parsing ─────────────────────────────────────────────────────────

fn parse_gradient(grad: &XmlNode, ctx: &DeckCtx) -> Option<Gradient> {
    let stops: Vec<GradStop> = grad
        .descendant("a:gsLst")?
        .children_named("a:gs")
        .filter_map(|gs| {
            let pos = gs.attr("pos").and_then(parse_f).unwrap_or(0.0) / 1000.0;
            let color = resolve_color(color_child(gs)?, ctx)?;
            Some(GradStop {
                color,
                position: pos.clamp(0.0, 100.0),
            })
        })
        .collect();
    if stops.len() < 2 {
        return None;
    }
    if let Some(lin) = grad.descendant("a:lin") {
        // `ang` is in 60000ths of a degree, clockwise from 3 o'clock. Our
        // renderer rotates the default left-to-right gradient by angle minus
        // 90, so add 90.
        let ang = lin.attr("ang").and_then(parse_f).unwrap_or(0.0) / 60_000.0;
        Some(Gradient {
            kind: "linear".into(),
            angle: (ang + 90.0).rem_euclid(360.0),
            stops,
            cx: None,
            cy: None,
            radius: None,
            shape: None,
        })
    } else {
        // Radial and path gradients become a centered radial.
        Some(Gradient {
            kind: "radial".into(),
            angle: 0.0,
            stops,
            cx: Some(50.0),
            cy: Some(50.0),
            radius: Some(75.0),
            shape: Some("ellipse".into()),
        })
    }
}

// ── Geometry ─────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
struct EmuBox {
    x: f64,
    y: f64,
    cx: f64,
    cy: f64,
    rot: f64,
}

fn read_xfrm_emu(xfrm: &XmlNode) -> Option<EmuBox> {
    let off = xfrm.child("a:off");
    let ext = xfrm.child("a:ext");
    Some(EmuBox {
        x: off.and_then(|n| n.attr("x")).and_then(parse_f).unwrap_or(0.0),
        y: off.and_then(|n| n.attr("y")).and_then(parse_f).unwrap_or(0.0),
        cx: ext.and_then(|n| n.attr("cx")).and_then(parse_f).unwrap_or(0.0),
        cy: ext.and_then(|n| n.attr("cy")).and_then(parse_f).unwrap_or(0.0),
        rot: xfrm.attr("rot").and_then(parse_f).map_or(0.0, |r| r / 60_000.0),
    })
}

/// Maps a child shape's local EMU coordinates to absolute slide EMU. It is the
/// identity at the top level and gets composed for each `p:grpSp` group.
#[derive(Clone, Copy)]
struct Xf {
    ax: f64,
    ay: f64,
    sx: f64,
    sy: f64,
}

impl Xf {
    const IDENTITY: Xf = Xf {
        ax: 0.0,
        ay: 0.0,
        sx: 1.0,
        sy: 1.0,
    };

    /// Compose with a group's transform. `self` places the group's box `o` and
    /// `e`, and `ch` and `che` are its child space.
    fn descend(self, grp: &XmlNode) -> Xf {
        let Some(xf) = grp.descendant("a:xfrm") else {
            return self;
        };
        let o = read_xfrm_emu(xf).unwrap_or(EmuBox {
            x: 0.0,
            y: 0.0,
            cx: 0.0,
            cy: 0.0,
            rot: 0.0,
        });
        let ch_off = xf.child("a:chOff");
        let ch_ext = xf.child("a:chExt");
        let cox = ch_off.and_then(|n| n.attr("x")).and_then(parse_f).unwrap_or(0.0);
        let coy = ch_off.and_then(|n| n.attr("y")).and_then(parse_f).unwrap_or(0.0);
        let cex = ch_ext.and_then(|n| n.attr("cx")).and_then(parse_f).unwrap_or(o.cx).max(1.0);
        let cey = ch_ext.and_then(|n| n.attr("cy")).and_then(parse_f).unwrap_or(o.cy).max(1.0);
        let group_abs_off_x = self.ax + o.x * self.sx;
        let group_abs_off_y = self.ay + o.y * self.sy;
        let new_sx = o.cx * self.sx / cex;
        let new_sy = o.cy * self.sy / cey;
        Xf {
            ax: group_abs_off_x - cox * new_sx,
            ay: group_abs_off_y - coy * new_sy,
            sx: new_sx,
            sy: new_sy,
        }
    }

    /// Convert a local EMU box to design-space px with this transform and the deck scale.
    fn to_px(self, b: EmuBox, ctx: &DeckCtx) -> (f64, f64, f64, f64, f64) {
        let x = (self.ax + b.x * self.sx) * ctx.sx;
        let y = (self.ay + b.y * self.sy) * ctx.sy;
        let mut w = b.cx * self.sx * ctx.sx;
        let mut h = b.cy * self.sy * ctx.sy;
        if w < 1.0 {
            w = 400.0;
        }
        if h < 1.0 {
            h = 200.0;
        }
        (x.round(), y.round(), w.round(), h.round(), b.rot)
    }
}

// ── Placeholder inheritance ──────────────────────────────────────────────────

/// `(type, idx)` key identifying a placeholder. Type defaults to `"body"`.
fn ph_key(sp: &XmlNode) -> Option<(String, String)> {
    let ph = sp.descendant("p:ph")?;
    let ty = ph.attr("type").unwrap_or("body").to_string();
    let idx = ph.attr("idx").unwrap_or("").to_string();
    Some((ty, idx))
}

/// What a slide placeholder takes from the matching layout or master one.
#[derive(Clone, Copy)]
struct PhInfo {
    xfrm: Option<EmuBox>,
    ln: Option<LnSpc>,
    list: Option<&'static str>,
}

/// Placeholders by `(type, idx)`.
type PhMap = HashMap<(String, String), PhInfo>;

/// Every placeholder in a layout or master tree: its box, and the line spacing
/// and bullets its own list style sets.
fn placeholders(root: &XmlNode, ctx: &DeckCtx) -> PhMap {
    let mut map = HashMap::new();
    if let Some(tree) = root.descendant("p:spTree") {
        for sp in tree.children_named("p:sp") {
            let Some(key) = ph_key(sp) else { continue };
            let lvl1 = sp
                .descendant("p:txBody")
                .and_then(|b| b.child("a:lstStyle"))
                .and_then(|s| s.child("a:lvl1pPr"));
            // When two placeholders share a key, the first that sets a value wins.
            let info = map.entry(key).or_insert(PhInfo { xfrm: None, ln: None, list: None });
            info.xfrm = info.xfrm.or_else(|| sp.descendant("a:xfrm").and_then(read_xfrm_emu));
            info.ln = info.ln.or_else(|| ln_spc(lvl1, ctx));
            info.list = info.list.or_else(|| paragraph_list(lvl1));
        }
    }
    map
}

#[derive(Clone, Copy, PartialEq)]
enum Category {
    Title,
    Body,
    Other,
}

fn category_of(ph_type: Option<&str>) -> Category {
    match ph_type {
        Some("title" | "ctrTitle") => Category::Title,
        Some("body" | "subTitle") | None => Category::Body,
        _ => Category::Other,
    }
}

// ── Text style resolution ────────────────────────────────────────────────────

#[derive(Clone)]
struct Style {
    font_family: String,
    font_size: f64,
    font_weight: i32,
    italic: bool,
    underline: bool,
    color: String,
    letter_spacing: f64,
    /// `cap="all"`. The text is written in capitals on import.
    all_caps: bool,
}

fn global_style() -> Style {
    Style {
        font_family: "Inter, sans-serif".into(),
        font_size: 36.0,
        font_weight: 400,
        italic: false,
        underline: false,
        color: "#000000".into(),
        letter_spacing: 0.0,
        all_caps: false,
    }
}

fn resolve_typeface(tf: &str, ctx: &DeckCtx) -> String {
    match tf {
        "+mj-lt" | "+mj-ea" | "+mj-cs" => ctx.font_major.clone(),
        "+mn-lt" | "+mn-ea" | "+mn-cs" => ctx.font_minor.clone(),
        "" => ctx.font_minor.clone(),
        other => other.to_string(),
    }
}

/// Apply the properties of an `a:rPr` or `a:defRPr` element to a style in place.
fn apply_rpr(style: &mut Style, rpr: &XmlNode, ctx: &DeckCtx) {
    if let Some(sz) = rpr.attr("sz").and_then(parse_f) {
        style.font_size = (sz * 127.0 * ctx.text_scale()).round();
    }
    if let Some(b) = rpr.attr("b") {
        style.font_weight = if xml_bool(b) { 700 } else { 400 };
    }
    if let Some(i) = rpr.attr("i") {
        style.italic = xml_bool(i);
    }
    if let Some(u) = rpr.attr("u") {
        style.underline = !matches!(u, "none" | "0" | "false");
    }
    if let Some(cap) = rpr.attr("cap") {
        style.all_caps = cap == "all";
    }
    if let Some(spc) = rpr.attr("spc").and_then(parse_f) {
        style.letter_spacing = (spc * 127.0 * ctx.text_scale()).round();
    }
    if let Some(c) = solid_fill_color(rpr, ctx) {
        style.color = c;
    }
    if let Some(tf) = rpr.child("a:latin").and_then(|l| l.attr("typeface")) {
        style.font_family = resolve_typeface(tf, ctx);
    }
}

/// The default style and alignment for a placeholder category. They come from
/// the level-1 paragraph defaults in the master's `p:txStyles` and from the
/// font scheme.
fn placeholder_defaults(
    master: Option<&XmlNode>,
    cat: Category,
    ctx: &DeckCtx,
) -> (Style, Option<String>) {
    let mut style = global_style();
    style.font_family = if cat == Category::Title {
        ctx.font_major.clone()
    } else {
        ctx.font_minor.clone()
    };
    let mut align = None;

    let style_name = match cat {
        Category::Title => "p:titleStyle",
        Category::Body => "p:bodyStyle",
        Category::Other => "p:otherStyle",
    };
    if let Some(lvl1) = master
        .and_then(|m| m.descendant("p:txStyles"))
        .and_then(|ts| ts.child(style_name))
        .and_then(|s| s.child("a:lvl1pPr"))
    {
        if let Some(defrpr) = lvl1.child("a:defRPr") {
            apply_rpr(&mut style, defrpr, ctx);
        }
        align = lvl1.attr("algn").map(map_align);
    }
    (style, align)
}

/// The level-1 paragraph style the master's text styles give a placeholder
/// category. Plain text boxes don't take it.
fn master_lvl1(master: Option<&XmlNode>, cat: Category) -> Option<&XmlNode> {
    let style_name = match cat {
        Category::Title => "p:titleStyle",
        Category::Body => "p:bodyStyle",
        Category::Other => "p:otherStyle",
    };
    master?.descendant("p:txStyles")?.child(style_name)?.child("a:lvl1pPr")
}

fn map_align(a: &str) -> String {
    match a {
        "ctr" => "center",
        "r" => "right",
        "just" => "justify",
        _ => "left",
    }
    .to_string()
}

/// Detect a paragraph's list style from its bullet properties.
fn paragraph_list(ppr: Option<&XmlNode>) -> Option<&'static str> {
    let ppr = ppr?;
    if ppr.child("a:buNone").is_some() {
        return Some("none");
    }
    if ppr.child("a:buAutoNum").is_some() {
        return Some("number");
    }
    if ppr.child("a:buChar").is_some() {
        return Some("bullet");
    }
    None
}

/// Line spacing from an `a:lnSpc`: a share of single spacing, or a fixed
/// height in px.
#[derive(Clone, Copy)]
enum LnSpc {
    Pct(f64),
    Px(f64),
}

/// Single spacing in PowerPoint is about 1.2 times the font size, the same
/// as CSS `line-height: normal` for most fonts.
const SINGLE_LINE: f64 = 1.2;

/// The line spacing an `a:pPr` or `a:lvlNpPr` sets, if any.
fn ln_spc(ppr: Option<&XmlNode>, ctx: &DeckCtx) -> Option<LnSpc> {
    let l = ppr?.child("a:lnSpc")?;
    if let Some(v) = l.child("a:spcPct").and_then(|p| p.attr("val")) {
        // Transitional files write 85000, strict ones 85%.
        let pct = match v.strip_suffix('%') {
            Some(p) => parse_f(p)?,
            None => parse_f(v)? / 1000.0,
        };
        return (pct > 0.0).then_some(LnSpc::Pct(pct));
    }
    let pts = l.child("a:spcPts").and_then(|p| p.attr("val")).and_then(parse_f)?;
    (pts > 0.0).then_some(LnSpc::Px(pts * 127.0 * ctx.text_scale()))
}

/// A CSS line height for `font_size`, kept within a range text stays readable in.
fn line_height(spc: LnSpc, font_size: f64) -> f64 {
    let lh = match spc {
        LnSpc::Pct(pct) => SINGLE_LINE * pct / 100.0,
        LnSpc::Px(px) if font_size > 0.0 => px / font_size,
        LnSpc::Px(_) => SINGLE_LINE,
    };
    (lh.clamp(0.5, 4.0) * 1000.0).round() / 1000.0
}

/// Build a run with only the properties that differ from the box defaults.
fn run_overrides(text: String, s: &Style, base: &Style) -> Run {
    let neq = |a: f64, b: f64| (a - b).abs() > 0.01;
    Run {
        text,
        font_family: (s.font_family != base.font_family).then(|| s.font_family.clone()),
        font_size: neq(s.font_size, base.font_size).then_some(s.font_size),
        font_weight: (s.font_weight != base.font_weight).then_some(s.font_weight),
        color: (s.color != base.color).then(|| s.color.clone()),
        italic: (s.italic != base.italic).then_some(s.italic),
        underline: (s.underline != base.underline).then_some(s.underline),
        letter_spacing: neq(s.letter_spacing, base.letter_spacing).then_some(s.letter_spacing),
    }
}

struct ParsedText {
    paragraphs: Vec<Para>,
    box_style: Style,
    align: String,
    v_align: String,
    line_height: f64,
}

/// Resolve a text body into rich paragraphs. `base` is the default for the
/// placeholder or category. The first run sets the box style, so text with one
/// style needs no overrides. Line spacing comes from the first paragraph, then
/// the body's own list style, then `base_ln`. Bullets come from the paragraph,
/// then the body's list style, then `base_list`.
fn parse_txbody(
    txbody: &XmlNode,
    base: &Style,
    base_align: &str,
    base_ln: Option<LnSpc>,
    base_list: Option<&'static str>,
    ctx: &DeckCtx,
) -> ParsedText {
    let v_align = match txbody.descendant("a:bodyPr").and_then(|b| b.attr("anchor")) {
        Some("ctr") => "middle",
        Some("b") => "bottom",
        _ => "top",
    }
    .to_string();

    // First pass. Resolve each run's text and style, and each paragraph's
    // alignment and list style.
    struct RawPara {
        runs: Vec<(String, Style)>,
        align: String,
        list: Option<String>,
    }
    let body_list = paragraph_list(txbody.child("a:lstStyle").and_then(|s| s.child("a:lvl1pPr")));
    let mut raw: Vec<RawPara> = Vec::new();
    for p in txbody.children_named("a:p") {
        let ppr = p.child("a:pPr");
        let p_defrpr = ppr.and_then(|x| x.child("a:defRPr"));
        let align = ppr
            .and_then(|x| x.attr("algn"))
            .map_or_else(|| base_align.to_string(), map_align);
        // PowerPoint draws no bullet on an empty line.
        let list = if p_text(p).trim().is_empty() {
            Some("none")
        } else {
            paragraph_list(ppr).or(body_list).or(base_list)
        }
        .map(String::from);

        let mut p_style = base.clone();
        if let Some(dr) = p_defrpr {
            apply_rpr(&mut p_style, dr, ctx);
        }
        let mut runs: Vec<(String, Style)> = Vec::new();
        for child in &p.children {
            let text = match child.local() {
                "r" | "fld" => child.child("a:t").map(|t| t.text.clone()).unwrap_or_default(),
                "br" => "\n".to_string(),
                "tab" => "    ".to_string(),
                _ => continue,
            };
            if text.is_empty() {
                continue;
            }
            let rpr = child.child("a:rPr");
            // A break or tab without its own properties takes the text before
            // it, so it can't make its line taller than the text around it.
            let mut st = match (rpr, runs.last()) {
                (None, Some((_, prev))) if matches!(child.local(), "br" | "tab") => prev.clone(),
                _ => p_style.clone(),
            };
            if let Some(rpr) = rpr {
                apply_rpr(&mut st, rpr, ctx);
            }
            let text = if st.all_caps { text.to_uppercase() } else { text };
            runs.push((text, st));
        }
        raw.push(RawPara { runs, align, list });
    }

    // The box takes its style from the first real run and its alignment from
    // the first paragraph.
    let box_style = raw
        .iter()
        .flat_map(|p| p.runs.iter())
        .find(|(t, _)| t != "\n")
        .map_or_else(|| base.clone(), |(_, s)| s.clone());
    let align = raw.first().map_or_else(|| base_align.to_string(), |p| p.align.clone());
    let spc = txbody
        .children_named("a:p")
        .next()
        .and_then(|p| ln_spc(p.child("a:pPr"), ctx))
        .or_else(|| ln_spc(txbody.child("a:lstStyle").and_then(|s| s.child("a:lvl1pPr")), ctx))
        .or(base_ln)
        .unwrap_or(LnSpc::Pct(100.0));
    let line_height = line_height(spc, box_style.font_size);

    let paragraphs = raw
        .into_iter()
        .map(|p| {
            let runs = if p.runs.is_empty() {
                vec![Run::default()] // preserve blank lines
            } else {
                p.runs
                    .into_iter()
                    .map(|(t, s)| run_overrides(t, &s, &box_style))
                    .collect()
            };
            Para {
                align: (p.align != align).then_some(p.align),
                list: p.list,
                runs,
            }
        })
        .collect();

    ParsedText {
        paragraphs,
        box_style,
        align,
        v_align,
        line_height,
    }
}

// ── Shape, picture and group parsing ─────────────────────────────────────────

/// The first value `get` finds in the placeholder matching `key`: the same
/// type and index, then the same type, then the same index.
fn lookup_placeholder<T>(
    map: &PhMap,
    key: &(String, String),
    get: impl Fn(&PhInfo) -> Option<T>,
) -> Option<T> {
    if let Some(v) = map.get(key).and_then(&get) {
        return Some(v);
    }
    if key.1.is_empty() {
        return None;
    }
    map.get(&(key.0.clone(), String::new()))
        .and_then(&get)
        .or_else(|| map.iter().filter(|((_, idx), _)| idx == &key.1).find_map(|(_, i)| get(i)))
}

/// The first value `get` finds in the master placeholder of the same type.
/// Masters match by type only: their index numbers belong to other kinds of
/// placeholder, such as the date at idx 2.
fn lookup_master<T>(
    map: &PhMap,
    key: &(String, String),
    get: impl Fn(&PhInfo) -> Option<T>,
) -> Option<T> {
    map.get(key)
        .and_then(&get)
        .or_else(|| map.iter().filter(|((ty, _), _)| ty == &key.0).find_map(|(_, i)| get(i)))
}

/// Geometry for a shape. Uses its own `a:xfrm`, then the matching layout or
/// master placeholder, then a default box.
fn shape_geometry(
    sp: &XmlNode,
    layout_ph: &PhMap,
    master_ph: &PhMap,
) -> EmuBox {
    if let Some(b) = sp.descendant("a:xfrm").and_then(read_xfrm_emu) {
        if b.cx > 0.0 && b.cy > 0.0 {
            return b;
        }
    }
    if let Some(key) = ph_key(sp) {
        if let Some(b) = lookup_placeholder(layout_ph, &key, |i| i.xfrm)
            .or_else(|| lookup_master(master_ph, &key, |i| i.xfrm))
        {
            return b;
        }
    }
    // A large default box in EMU, about 160,140,1600×300 px at standard scale.
    EmuBox {
        x: 1_016_000.0,
        y: 889_000.0,
        cx: 10_160_000.0,
        cy: 1_905_000.0,
        rot: 0.0,
    }
}

fn next_z(out: &[Element]) -> i32 {
    i32::try_from(out.len()).unwrap_or(i32::MAX)
}

fn round_rect_radius(sp: &XmlNode, w: f64, h: f64) -> f64 {
    let adj = sp
        .descendant("a:prstGeom")
        .and_then(|g| g.child("a:avLst"))
        .and_then(|lst| {
            lst.children_named("a:gd")
                .find(|gd| matches!(gd.attr("name"), None | Some("adj" | "adj1")))
        })
        .and_then(|gd| gd.attr("fmla"))
        .and_then(|f| f.strip_prefix("val "))
        .and_then(parse_f)
        .unwrap_or(16_667.0)
        .clamp(0.0, 50_000.0);
    ((adj / 100_000.0) * w.min(h)).round()
}

fn style_ref_color(sp: &XmlNode, ref_name: &str, ctx: &DeckCtx) -> Option<String> {
    let r = sp.child("p:style")?.child(ref_name)?;
    if r.attr("idx") == Some("0") {
        return None;
    }
    resolve_color(color_child(r)?, ctx)
}

#[allow(clippy::too_many_arguments)]
fn parse_sp(
    sp: &XmlNode,
    xf: Xf,
    out: &mut Vec<Element>,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    layout_ph: &PhMap,
    master_ph: &PhMap,
) {
    let geom = shape_geometry(sp, layout_ph, master_ph);
    let (x, y, w, h, rotation) = xf.to_px(geom, ctx);

    // Emit the shape's visual surface first (picture fill, solid/gradient fill,
    // or visible border) so any text inside the same shape layers above it.
    if let Some(sppr) = sp.descendant("p:spPr") {
        if let Some(embed) = sppr
            .child("a:blipFill")
            .and_then(|bf| bf.descendant("a:blip"))
            .and_then(|b| b.attr("r:embed"))
        {
            out.push(Element::Image(ImageEl {
                id: new_id(),
                x,
                y,
                w,
                h,
                rotation,
                opacity: 1.0,
                z_index: next_z(out),
                src: format!("rel:{embed}"),
                fit: "cover".into(),
            }));
        } else {
            let prst = sp
                .descendant("a:prstGeom")
                .and_then(|g| g.attr("prst"))
                .unwrap_or("rect");
            let (shape, radius) = match prst {
                "ellipse" => ("ellipse", 0.0),
                "line" | "straightConnector1" => ("line", 0.0),
                "roundRect" => ("rect", round_rect_radius(sp, w, h)),
                _ => ("rect", 0.0),
            };

            let no_fill = sppr.child("a:noFill").is_some();
            let grad = sppr.child("a:gradFill").and_then(|g| parse_gradient(g, ctx));
            let solid = solid_fill_color(sppr, ctx).or_else(|| {
                if no_fill || grad.is_some() {
                    None
                } else {
                    style_ref_color(sp, "a:fillRef", ctx)
                }
            });

            let ln = sppr.child("a:ln");
            let ln_no_fill = ln.is_some_and(|l| l.child("a:noFill").is_some());
            let explicit_stroke = ln
                .filter(|_| !ln_no_fill)
                .and_then(|l| solid_fill_color(l, ctx));
            let stroke_width = if ln_no_fill {
                0.0
            } else {
                ln.and_then(|l| l.attr("w"))
                    .and_then(parse_f)
                    .map_or(
                        if shape == "line" {
                            6.0
                        } else if explicit_stroke.is_some() {
                            2.0
                        } else {
                            0.0
                        },
                        |lw| {
                            if lw <= 0.0 {
                                0.0
                            } else {
                                (lw * ctx.sx).round().max(1.0)
                            }
                        },
                    )
            };

            let has_surface =
                grad.is_some() || solid.is_some() || (stroke_width > 0.0 && explicit_stroke.is_some());
            if has_surface {
                let fill = solid
                    .or_else(|| grad.as_ref().and_then(|g| g.stops.first().map(|s| s.color.clone())))
                    .unwrap_or_else(|| "transparent".into());
                let stroke = explicit_stroke.unwrap_or_else(|| fill.clone());
                out.push(Element::Shape(ShapeEl {
                    id: new_id(),
                    x,
                    y,
                    w,
                    h,
                    rotation,
                    opacity: 1.0,
                    z_index: next_z(out),
                    shape: shape.into(),
                    fill,
                    fill_type: if grad.is_some() { "gradient".into() } else { "solid".into() },
                    fill_gradient: grad,
                    stroke,
                    stroke_width,
                    radius,
                    shadow: None,
                    start_angle: 0.0,
                    end_angle: 360.0,
                    line_cap: "round".into(),
                }));
            }
        }
    }

    let ph = sp.descendant("p:ph");
    let txbody = sp.descendant("p:txBody");
    let has_text = txbody
        .map(|b| b.children_named("a:p").any(|p| !p_text(p).trim().is_empty()))
        .unwrap_or(false);

    if has_text {
        let cat = category_of(ph.and_then(|p| p.attr("type")));
        let (mut base, base_align) = placeholder_defaults(master, cat, ctx);
        if ph.is_none() {
            if let Some(c) = style_ref_color(sp, "a:fontRef", ctx) {
                base.color = c;
            }
        }
        // A placeholder's spacing and bullets come from the layout's
        // placeholder, then the master's, then the master's text styles.
        let key = ph_key(sp);
        let lvl1 = key.as_ref().and_then(|_| master_lvl1(master, cat));
        let base_ln = key
            .as_ref()
            .and_then(|key| {
                lookup_placeholder(layout_ph, key, |i| i.ln)
                    .or_else(|| lookup_master(master_ph, key, |i| i.ln))
            })
            .or_else(|| ln_spc(lvl1, ctx));
        let base_list = key
            .as_ref()
            .and_then(|key| {
                lookup_placeholder(layout_ph, key, |i| i.list)
                    .or_else(|| lookup_master(master_ph, key, |i| i.list))
            })
            .or_else(|| paragraph_list(lvl1));
        let pt = parse_txbody(
            txbody.unwrap(),
            &base,
            base_align.as_deref().unwrap_or("left"),
            base_ln,
            base_list,
            ctx,
        );
        let text = pt
            .paragraphs
            .iter()
            .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
        let list = element_list(&pt.paragraphs);
        let s = &pt.box_style;
        out.push(Element::Text(TextEl {
            id: new_id(),
            x,
            y,
            w,
            h,
            rotation,
            opacity: 1.0,
            z_index: next_z(out),
            text,
            paragraphs: Some(pt.paragraphs),
            font_family: s.font_family.clone(),
            font_size: s.font_size,
            font_weight: s.font_weight,
            color: s.color.clone(),
            italic: s.italic,
            underline: s.underline,
            align: pt.align,
            v_align: pt.v_align,
            line_height: pt.line_height,
            letter_spacing: s.letter_spacing,
            list,
            shadow: None,
            outline: None,
        }));
    }
}

/// The box's list kind: the first line with text that sets one. Empty lines
/// always say "none", so they're skipped.
fn element_list(paragraphs: &[Para]) -> String {
    paragraphs
        .iter()
        .filter(|p| p.runs.iter().any(|r| !r.text.trim().is_empty()))
        .find_map(|p| p.list.clone())
        .unwrap_or_else(|| "none".into())
}

fn p_text(p: &XmlNode) -> String {
    let mut s = String::new();
    for child in &p.children {
        if matches!(child.local(), "r" | "fld") {
            if let Some(t) = child.child("a:t") {
                s.push_str(&t.text);
            }
        }
    }
    s
}

/// Flatten an OOXML table (`p:graphicFrame` containing `a:tbl`) into cell
/// background shapes and text boxes.
fn parse_table(
    gf: &XmlNode,
    xf: Xf,
    out: &mut Vec<Element>,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
) {
    let Some(tbl_box) = gf.descendant("p:xfrm").and_then(read_xfrm_emu) else {
        return;
    };
    let Some(tbl) = gf.descendant("a:tbl") else {
        return;
    };
    let rows: Vec<&XmlNode> = tbl.children_named("a:tr").collect();
    if rows.is_empty() {
        return;
    }

    let mut col_ws: Vec<f64> = tbl
        .child("a:tblGrid")
        .map(|g| {
            g.children_named("a:gridCol")
                .filter_map(|c| c.attr("w").and_then(parse_f))
                .collect()
        })
        .unwrap_or_default();
    if col_ws.is_empty() {
        let ncols = rows[0].children_named("a:tc").count().max(1);
        col_ws = vec![tbl_box.cx / ncols as f64; ncols];
    }
    let col_sum: f64 = col_ws.iter().sum();
    if col_sum > 0.0 && tbl_box.cx > 0.0 {
        let scale = tbl_box.cx / col_sum;
        for cw in &mut col_ws {
            *cw *= scale;
        }
    }

    let mut row_hs: Vec<f64> = rows
        .iter()
        .map(|r| {
            r.attr("h")
                .and_then(parse_f)
                .filter(|&h| h > 0.0)
                .unwrap_or(tbl_box.cy / rows.len() as f64)
        })
        .collect();
    let row_sum: f64 = row_hs.iter().sum();
    if row_sum > 0.0 && tbl_box.cy > 0.0 {
        let scale = tbl_box.cy / row_sum;
        for rh in &mut row_hs {
            *rh *= scale;
        }
    }

    let (base, base_align) = placeholder_defaults(master, Category::Body, ctx);
    let mut row_y = tbl_box.y;

    for (ri, tr) in rows.iter().enumerate() {
        let mut col_x = tbl_box.x;
        let cells: Vec<&XmlNode> = tr.children_named("a:tc").collect();
        for (ci, tc) in cells.iter().enumerate() {
            let cw = col_ws.get(ci).copied().unwrap_or(0.0);
            let merged = tc.attr("hMerge").is_some_and(xml_bool)
                || tc.attr("vMerge").is_some_and(xml_bool);
            if !merged && ci < col_ws.len() {
                let col_span = tc
                    .attr("gridSpan")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(1)
                    .max(1);
                let row_span = tc
                    .attr("rowSpan")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(1)
                    .max(1);
                let cell_w: f64 = col_ws.iter().skip(ci).take(col_span).sum();
                let cell_h: f64 = row_hs.iter().skip(ri).take(row_span).sum();
                let cell_box = EmuBox {
                    x: col_x,
                    y: row_y,
                    cx: cell_w,
                    cy: cell_h,
                    rot: 0.0,
                };
                let (cx, cy, w, h, _) = xf.to_px(cell_box, ctx);
                let tcpr = tc.child("a:tcPr");

                if let Some(pr) = tcpr {
                    let grad = pr.child("a:gradFill").and_then(|g| parse_gradient(g, ctx));
                    let solid = solid_fill_color(pr, ctx);
                    let border = ["a:lnB", "a:lnT", "a:lnL", "a:lnR"]
                        .iter()
                        .find_map(|ln| pr.child(ln).and_then(|l| solid_fill_color(l, ctx)));
                    if grad.is_some() || solid.is_some() || border.is_some() {
                        let fill = solid
                            .or_else(|| {
                                grad.as_ref()
                                    .and_then(|g| g.stops.first().map(|s| s.color.clone()))
                            })
                            .unwrap_or_else(|| "transparent".into());
                        let stroke_width = if border.is_some() { 1.0 } else { 0.0 };
                        let stroke = border.unwrap_or_else(|| fill.clone());
                        out.push(Element::Shape(ShapeEl {
                            id: new_id(),
                            x: cx,
                            y: cy,
                            w,
                            h,
                            rotation: 0.0,
                            opacity: 1.0,
                            z_index: next_z(out),
                            shape: "rect".into(),
                            fill,
                            fill_type: if grad.is_some() {
                                "gradient".into()
                            } else {
                                "solid".into()
                            },
                            fill_gradient: grad,
                            stroke,
                            stroke_width,
                            radius: 0.0,
                            shadow: None,
                            start_angle: 0.0,
                            end_angle: 360.0,
                            line_cap: "round".into(),
                        }));
                    }
                }

                if let Some(txbody) = tc.child("a:txBody") {
                    let has_text = txbody
                        .children_named("a:p")
                        .any(|p| !p_text(p).trim().is_empty());
                    if has_text {
                        let pad = |attr: &str, default_emu: f64| {
                            tcpr.and_then(|p| p.attr(attr))
                                .and_then(parse_f)
                                .unwrap_or(default_emu)
                        };
                        let mar_l = pad("marL", 91_440.0) * ctx.sx;
                        let mar_r = pad("marR", 91_440.0) * ctx.sx;
                        let mar_t = pad("marT", 45_720.0) * ctx.sy;
                        let mar_b = pad("marB", 45_720.0) * ctx.sy;
                        let mut pt = parse_txbody(
                            txbody,
                            &base,
                            base_align.as_deref().unwrap_or("left"),
                            None,
                            None,
                            ctx,
                        );
                        if let Some(anchor) = tcpr.and_then(|p| p.attr("anchor")) {
                            pt.v_align = match anchor {
                                "ctr" => "middle",
                                "b" => "bottom",
                                _ => "top",
                            }
                            .to_string();
                        }
                        let text = pt
                            .paragraphs
                            .iter()
                            .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
                            .collect::<Vec<_>>()
                            .join("\n");
                        let list = element_list(&pt.paragraphs);
                        let s = &pt.box_style;
                        out.push(Element::Text(TextEl {
                            id: new_id(),
                            x: (cx + mar_l).round(),
                            y: (cy + mar_t).round(),
                            w: (w - mar_l - mar_r).max(16.0).round(),
                            h: (h - mar_t - mar_b).max(16.0).round(),
                            rotation: 0.0,
                            opacity: 1.0,
                            z_index: next_z(out),
                            text,
                            paragraphs: Some(pt.paragraphs),
                            font_family: s.font_family.clone(),
                            font_size: s.font_size,
                            font_weight: s.font_weight,
                            color: s.color.clone(),
                            italic: s.italic,
                            underline: s.underline,
                            align: pt.align,
                            v_align: pt.v_align,
                            line_height: pt.line_height,
                            letter_spacing: s.letter_spacing,
                            list,
                            shadow: None,
                            outline: None,
                        }));
                    }
                }
            }
            col_x += cw;
        }
        row_y += row_hs[ri];
    }
}

fn parse_pic(pic: &XmlNode, xf: Xf, z: usize, ctx: &DeckCtx) -> Option<Element> {
    let geom = pic.descendant("a:xfrm").and_then(read_xfrm_emu)?;
    let (x, y, w, h, rotation) = xf.to_px(geom, ctx);
    let embed = pic.descendant("a:blip").and_then(|b| b.attr("r:embed"))?;
    Some(Element::Image(ImageEl {
        id: new_id(),
        x,
        y,
        w,
        h,
        rotation,
        opacity: 1.0,
        z_index: z as i32,
        src: format!("rel:{embed}"),
        fit: "cover".into(),
    }))
}

fn parse_cxn(cxn: &XmlNode, xf: Xf, z: usize, ctx: &DeckCtx) -> Option<Element> {
    let geom = cxn.descendant("a:xfrm").and_then(read_xfrm_emu)?;
    let (x, y, w, h, rotation) = xf.to_px(geom, ctx);
    let stroke = cxn
        .descendant("a:ln")
        .and_then(|ln| solid_fill_color(ln, ctx))
        .unwrap_or_else(|| "#ffffff".into());
    Some(Element::Shape(ShapeEl {
        id: new_id(),
        x,
        y,
        w,
        h,
        rotation,
        opacity: 1.0,
        z_index: z as i32,
        shape: "line".into(),
        fill: "#000000".into(),
        fill_type: "solid".into(),
        fill_gradient: None,
        stroke,
        stroke_width: 6.0,
        radius: 0.0,
        shadow: None,
        start_angle: 0.0,
        end_angle: 360.0,
        line_cap: "round".into(),
    }))
}

fn has_tree_item(node: &XmlNode) -> bool {
    node.children.iter().any(|c| {
        matches!(
            c.local(),
            "sp" | "pic" | "cxnSp" | "grpSp" | "graphicFrame" | "AlternateContent"
        )
    })
}

/// Walk a shape tree, a slide `p:spTree` or a `p:grpSp`, and flatten the groups.
fn parse_tree(
    tree: &XmlNode,
    xf: Xf,
    out: &mut Vec<Element>,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    layout_ph: &PhMap,
    master_ph: &PhMap,
) {
    for child in &tree.children {
        parse_item(child, xf, out, ctx, master, layout_ph, master_ph);
    }
}

/// Parse one item of a shape tree: a shape, picture, connector, group, table
/// or `mc:AlternateContent`.
fn parse_item(
    child: &XmlNode,
    xf: Xf,
    out: &mut Vec<Element>,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    layout_ph: &PhMap,
    master_ph: &PhMap,
) {
    match child.local() {
        "sp" => parse_sp(child, xf, out, ctx, master, layout_ph, master_ph),
        "pic" => {
            if let Some(e) = parse_pic(child, xf, out.len(), ctx) {
                out.push(e);
            }
        }
        "cxnSp" => {
            if let Some(e) = parse_cxn(child, xf, out.len(), ctx) {
                out.push(e);
            }
        }
        "grpSp" => {
            parse_tree(child, xf.descend(child), out, ctx, master, layout_ph, master_ph);
        }
        "graphicFrame" => {
            parse_table(child, xf, out, ctx, master);
        }
        "AlternateContent" => {
            let branch = child
                .child("mc:Fallback")
                .filter(|f| has_tree_item(f))
                .or_else(|| child.child("mc:Choice"));
            if let Some(b) = branch {
                parse_tree(b, xf, out, ctx, master, layout_ph, master_ph);
            }
        }
        _ => {}
    }
}

/// True for a tree item that is a placeholder (`p:nvPr/p:ph`) or is hidden.
fn is_placeholder_or_hidden(item: &XmlNode) -> bool {
    let Some(nv) = item.children.iter().find(|c| c.local().starts_with("nv")) else {
        return false;
    };
    let hidden = nv
        .child("p:cNvPr")
        .and_then(|c| c.attr("hidden"))
        .is_some_and(xml_bool);
    hidden || nv.child("p:nvPr").and_then(|p| p.child("p:ph")).is_some()
}

/// The shape outlines Hark draws as PowerPoint does. Any other outline is
/// drawn as a rectangle.
const DRAWN_PRESETS: [&str; 5] = ["rect", "roundRect", "ellipse", "line", "straightConnector1"];

/// False when `item` holds a shape whose outline Hark can't draw, such as a
/// freeform or a triangle.
fn has_drawable_outlines(item: &XmlNode) -> bool {
    if item.local() == "sp" {
        let Some(sppr) = item.child("p:spPr") else { return true };
        if sppr.child("a:custGeom").is_some() {
            return false;
        }
        return sppr
            .child("a:prstGeom")
            .and_then(|g| g.attr("prst"))
            .map_or(true, |p| DRAWN_PRESETS.contains(&p));
    }
    item.children.iter().all(has_drawable_outlines)
}

/// The shapes and pictures a layout or master draws on every slide that uses
/// it, such as a full-slide colour block, a logo or a rule. Placeholders are
/// left out: they only say where the slide's own text goes. So is decoration
/// Hark can't draw the right shape for: a theme's freeform sweep drawn as a
/// box would cover the edge of every slide.
fn part_decor(
    zip: &mut Zip,
    (part, path): (Part, &str),
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    (layout_ph, master_ph): (&PhMap, &PhMap),
    media_cache: &mut HashMap<String, HashMap<String, String>>,
) -> Vec<Element> {
    let (node, rels, dir) = part;
    let mut out = Vec::new();
    let Some(tree) = node.descendant("p:spTree") else {
        return out;
    };
    let drawn = tree
        .children
        .iter()
        .filter(|c| !is_placeholder_or_hidden(c) && has_drawable_outlines(c));
    for item in drawn {
        parse_item(item, Xf::IDENTITY, &mut out, ctx, master, layout_ph, master_ph);
    }
    if out.iter().any(|e| matches!(e, Element::Image(_))) {
        // Every slide on this layout or master shares its pictures, so they
        // are read from the file once.
        let media = media_cache
            .entry(path.to_string())
            .or_insert_with(|| collect_media(zip, tree, rels, dir));
        resolve_images(&mut out, media);
    }
    out
}

/// Swap each `rel:<id>` picture source for the part's media, and drop pictures
/// whose file isn't there.
fn resolve_images(elements: &mut Vec<Element>, media: &HashMap<String, String>) {
    for el in elements.iter_mut() {
        if let Element::Image(img) = el {
            if let Some(embed) = img.src.strip_prefix("rel:") {
                img.src = media.get(embed).cloned().unwrap_or_default();
            }
        }
    }
    elements.retain(|e| !matches!(e, Element::Image(img) if img.src.is_empty()));
}

fn set_z(el: &mut Element, z: i32) {
    match el {
        Element::Text(t) => t.z_index = z,
        Element::Image(i) => i.z_index = z,
        Element::Shape(s) => s.z_index = z,
    }
}

/// `showMasterSp="0"` on a slide or layout hides the shapes of the parts above it.
fn shows_master_shapes(node: &XmlNode) -> bool {
    node.attr("showMasterSp").map_or(true, xml_bool)
}

// ── Background resolution ────────────────────────────────────────────────────

/// Resolve a solid, gradient or image `p:bg` element into a Background. Image
/// fills come from `media`, which the caller builds from the part's rels.
fn resolve_bg(
    bg: &XmlNode,
    ctx: &DeckCtx,
    media: &HashMap<String, String>,
) -> Option<Background> {
    let pr = bg.descendant("p:bgPr").unwrap_or(bg);
    if let Some(color) = solid_fill_color(pr, ctx) {
        return Some(solid_bg(&color));
    }
    if let Some(grad) = pr.child("a:gradFill").and_then(|g| parse_gradient(g, ctx)) {
        return Some(Background {
            kind: "gradient".into(),
            color: grad.stops.first().map_or("#000000", |s| s.color.as_str()).into(),
            gradient: Some(grad),
            image: None,
        });
    }
    if let Some(embed) = pr
        .descendant("a:blip")
        .and_then(|b| b.attr("r:embed"))
    {
        if let Some(src) = media.get(embed) {
            return Some(Background {
                kind: "image".into(),
                color: "#000000".into(),
                gradient: None,
                image: Some(BgImage {
                    src: src.clone(),
                    fit: "cover".into(),
                }),
            });
        }
    }
    if let Some(color) = bg
        .child("p:bgRef")
        .and_then(color_child)
        .and_then(|c| resolve_color(c, ctx))
    {
        return Some(solid_bg(&color));
    }
    None
}

/// Read the media part that `rId` points to, through `rels` and `base_dir`,
/// into a data URL.
fn media_data_url(zip: &mut Zip, rels: &Rels, base_dir: &str, rid: &str) -> Option<String> {
    let target = rels.target_id(rid)?;
    let path = resolve_rel(base_dir, target);
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tiff" | "tif" => "image/tiff",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    let bytes = read_entry_opt(zip, &path).ok().flatten()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{b64}"))
}

/// Collect every embedded image referenced in `root` as a data URL, keyed by
/// relationship id so shapes and backgrounds can both look them up.
fn collect_media(
    zip: &mut Zip,
    root: &XmlNode,
    rels: &Rels,
    base_dir: &str,
) -> HashMap<String, String> {
    let mut ids = Vec::new();
    collect_embed_ids(root, &mut ids);
    let mut out = HashMap::new();
    for rid in ids {
        if !out.contains_key(&rid) {
            if let Some(url) = media_data_url(zip, rels, base_dir, &rid) {
                out.insert(rid, url);
            }
        }
    }
    out
}

fn collect_embed_ids(node: &XmlNode, out: &mut Vec<String>) {
    if node.local() == "blip" {
        if let Some(id) = node.attr("r:embed") {
            out.push(id.to_string());
        }
    }
    for c in &node.children {
        collect_embed_ids(c, out);
    }
}

// ── Theme and context construction ───────────────────────────────────────────

fn apply_clr_map_ovr(node: Option<&XmlNode>, clr_map: &mut HashMap<String, String>) {
    let Some(ovr) = node
        .and_then(|n| n.descendant("p:clrMapOvr"))
        .and_then(|c| c.child("a:overrideClrMapping"))
    else {
        return;
    };
    for (k, v) in &ovr.attrs {
        if !k.starts_with("xmlns") {
            clr_map.insert(k.clone(), v.clone());
        }
    }
}

fn build_ctx(theme: Option<&XmlNode>, master: Option<&XmlNode>, sx: f64, sy: f64) -> DeckCtx {
    let mut clr_scheme = HashMap::new();
    let mut font_major = "Calibri Light".to_string();
    let mut font_minor = "Calibri".to_string();

    if let Some(theme_el) = theme.and_then(|t| t.descendant("a:themeElements")) {
        if let Some(scheme) = theme_el.descendant("a:clrScheme") {
            for slot in &scheme.children {
                // Turn a slot name like "a:dk1" into "dk1".
                let key = slot.local().to_string();
                let base = DeckCtx {
                    clr_scheme: HashMap::new(),
                    clr_map: HashMap::new(),
                    font_major: String::new(),
                    font_minor: String::new(),
                    sx,
                    sy,
                };
                if let Some(color) = color_child(slot).and_then(|c| resolve_color(c, &base)) {
                    clr_scheme.insert(key, color.trim_start_matches('#').to_uppercase());
                }
            }
        }
        if let Some(fonts) = theme_el.descendant("a:fontScheme") {
            if let Some(mj) = fonts
                .child("a:majorFont")
                .and_then(|f| f.child("a:latin"))
                .and_then(|l| l.attr("typeface"))
            {
                if !mj.is_empty() {
                    font_major = mj.to_string();
                }
            }
            if let Some(mn) = fonts
                .child("a:minorFont")
                .and_then(|f| f.child("a:latin"))
                .and_then(|l| l.attr("typeface"))
            {
                if !mn.is_empty() {
                    font_minor = mn.to_string();
                }
            }
        }
    }

    let mut clr_map = HashMap::new();
    if let Some(cmap) = master.and_then(|m| m.child("p:clrMap")) {
        for (k, v) in &cmap.attrs {
            clr_map.insert(k.clone(), v.clone());
        }
    }

    DeckCtx {
        clr_scheme,
        clr_map,
        font_major,
        font_minor,
        sx,
        sy,
    }
}

// ── Top-level parse ──────────────────────────────────────────────────────────

fn parse_pptx(bytes: &[u8]) -> Result<Presentation, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("open pptx: {e}"))?;

    let root_rels = read_rels(&mut zip, "")?;
    let pres_path = root_rels.target_type("officeDocument").map_or_else(
        || "ppt/presentation.xml".to_string(),
        |t| resolve_rel("", t),
    );
    let pres_dir = split_path(&pres_path).0.to_string();

    let pres = parse_xml(&read_entry(&mut zip, &pres_path)?)?;
    let (cx, cy) = pres
        .descendant("p:sldSz")
        .and_then(|n| Some((parse_f(n.attr("cx")?)?, parse_f(n.attr("cy")?)?)))
        .filter(|&(cx, cy)| cx > 0.0 && cy > 0.0)
        .unwrap_or((DEFAULT_CX_EMU, DEFAULT_CY_EMU));
    let sx = SLIDE_W / cx;
    let sy = SLIDE_H / cy;

    let rids: Vec<String> = pres
        .descendant("p:sldIdLst")
        .map(|lst| {
            lst.children_named("p:sldId")
                .filter_map(|s| s.attr("r:id").map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let pres_rels = read_rels(&mut zip, &pres_path)?;

    let mut slides = Vec::new();
    let mut decor_media = HashMap::new();
    for rid in rids {
        let Some(target) = pres_rels.target_id(&rid) else {
            continue;
        };
        let slide_path = resolve_rel(&pres_dir, target);
        let Some(slide) = read_xml_opt(&mut zip, &slide_path)? else {
            continue;
        };
        let slide_dir = split_path(&slide_path).0.to_string();
        let slide_rels = read_rels(&mut zip, &slide_path)?;

        // Follow the slide to its layout, master and theme.
        let layout_path = slide_rels
            .target_type("slideLayout")
            .map(|t| resolve_rel(&slide_dir, t));
        let layout = match &layout_path {
            Some(p) => read_xml_opt(&mut zip, p)?,
            None => None,
        };
        let layout_dir = layout_path.as_deref().map(|p| split_path(p).0.to_string());
        let layout_rels = match &layout_path {
            Some(p) => read_rels(&mut zip, p)?,
            None => Rels::default(),
        };

        let master_path = layout
            .as_ref()
            .zip(layout_dir.as_ref())
            .and_then(|(_, dir)| layout_rels.target_type("slideMaster").map(|t| resolve_rel(dir, t)));
        let master = match &master_path {
            Some(p) => read_xml_opt(&mut zip, p)?,
            None => None,
        };
        let master_dir = master_path.as_deref().map(|p| split_path(p).0.to_string());
        let master_rels = match &master_path {
            Some(p) => read_rels(&mut zip, p)?,
            None => Rels::default(),
        };

        let theme_path = master
            .as_ref()
            .zip(master_dir.as_ref())
            .and_then(|(_, dir)| master_rels.target_type("theme").map(|t| resolve_rel(dir, t)));
        let theme = match &theme_path {
            Some(p) => read_xml_opt(&mut zip, p)?,
            None => None,
        };

        let mut ctx = build_ctx(theme.as_ref(), master.as_ref(), sx, sy);
        apply_clr_map_ovr(layout.as_ref(), &mut ctx.clr_map);
        apply_clr_map_ovr(Some(&slide), &mut ctx.clr_map);
        let layout_ph = layout.as_ref().map(|l| placeholders(l, &ctx)).unwrap_or_default();
        let master_ph = master.as_ref().map(|m| placeholders(m, &ctx)).unwrap_or_default();

        // The master's shapes go at the back, then the layout's, then the slide's own.
        let mut elements = Vec::new();
        let master_part = master.as_ref().zip(master_dir.as_ref()).map(|(n, d)| (n, &master_rels, d.as_str()));
        let layout_part = layout.as_ref().zip(layout_dir.as_ref()).map(|(n, d)| (n, &layout_rels, d.as_str()));
        if shows_master_shapes(&slide) {
            let phs = (&layout_ph, &master_ph);
            let master_shown = layout.as_ref().map_or(true, shows_master_shapes);
            if let Some(m) = master_part.zip(master_path.as_deref()).filter(|_| master_shown) {
                elements.extend(part_decor(&mut zip, m, &ctx, master.as_ref(), phs, &mut decor_media));
            }
            if let Some(l) = layout_part.zip(layout_path.as_deref()) {
                elements.extend(part_decor(&mut zip, l, &ctx, master.as_ref(), phs, &mut decor_media));
            }
        }

        let mut own = Vec::new();
        if let Some(tree) = slide.descendant("p:spTree") {
            parse_tree(
                tree,
                Xf::IDENTITY,
                &mut own,
                &ctx,
                master.as_ref(),
                &layout_ph,
                &master_ph,
            );
        }
        let slide_media = collect_media(&mut zip, &slide, &slide_rels, &slide_dir);
        resolve_images(&mut own, &slide_media);
        elements.extend(own);
        for (z, el) in elements.iter_mut().enumerate() {
            set_z(el, i32::try_from(z).unwrap_or(i32::MAX));
        }

        // Background comes from the slide, then the layout, then the master,
        // each with its own media.
        let background = resolve_background(
            &mut zip,
            &ctx,
            (&slide, &slide_rels, slide_dir.as_str()),
            layout_part,
            master_part,
        );

        let hidden = slide.attr("show").is_some_and(|v| !xml_bool(v)).then_some(true);

        slides.push(Slide {
            id: new_id(),
            background,
            elements,
            hidden,
        });
    }

    if slides.is_empty() {
        return Err("no slides found in presentation".into());
    }

    Ok(Presentation {
        id: new_id(),
        title: "Imported Presentation".into(),
        size: Size {
            w: SLIDE_W,
            h: SLIDE_H,
        },
        master: default_master(),
        slides,
        created_at: 0,
        updated_at: 0,
    })
}

type Part<'a> = (&'a XmlNode, &'a Rels, &'a str);

/// Resolve the background by checking the slide, then the layout, then the master.
fn resolve_background(
    zip: &mut Zip,
    ctx: &DeckCtx,
    slide: Part,
    layout: Option<Part>,
    master: Option<Part>,
) -> Background {
    for part in [Some(slide), layout, master].into_iter().flatten() {
        let (node, rels, dir) = part;
        if let Some(bg) = node.descendant("p:bg") {
            // Build only this part's media. It's cheap because a background
            // references at most one image.
            let media = collect_media(zip, bg, rels, dir);
            if let Some(resolved) = resolve_bg(bg, ctx, &media) {
                return resolved;
            }
        }
    }
    solid_bg("#ffffff")
}

// ── Tauri commands ───────────────────────────────────────────────────────────

/// Parse `bytes` into a deck's JSON, with each picture stored as a file in the
/// deck picture store and named by its ref, so no base64 reaches the frontend
/// or the saved library.
// ── Embedded fonts ───────────────────────────────────────────────────────────

/// A font face a PowerPoint carries in `p:embeddedFontLst`.
struct EmbeddedFace {
    family: String,
    weight: u16,
    style: &'static str,
    data: Vec<u8>,
}

/// The most faces, the largest face and the most font bytes in all that Hark
/// takes from one file. Embedded faces are rarely over a few hundred KB, and
/// the total keeps a small hostile file from holding a gigabyte of memory.
const MAX_EMBEDDED_FACES: usize = 32;
const MAX_EMBEDDED_FACE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_EMBEDDED_FONT_BYTES: u64 = 48 * 1024 * 1024;

/// The font faces the file carries. Fonts are a nicety, so anything odd about
/// them is skipped rather than failing the import.
fn pptx_fonts(bytes: &[u8]) -> Vec<EmbeddedFace> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut budget = MAX_EMBEDDED_FONT_BYTES;
    let Ok(mut zip) = ZipArchive::new(Cursor::new(bytes)) else { return out };
    let Ok(root_rels) = read_rels(&mut zip, "") else { return out };
    let pres_path = root_rels.target_type("officeDocument").map_or_else(
        || "ppt/presentation.xml".to_string(),
        |t| resolve_rel("", t),
    );
    let pres_dir = split_path(&pres_path).0.to_string();
    let Ok(Some(pres)) = read_xml_opt(&mut zip, &pres_path) else { return out };
    let Some(list) = pres.descendant("p:embeddedFontLst") else { return out };
    let Ok(rels) = read_rels(&mut zip, &pres_path) else { return out };
    let slots = [
        ("p:regular", 400, "normal"),
        ("p:bold", 700, "normal"),
        ("p:italic", 400, "italic"),
        ("p:boldItalic", 700, "italic"),
    ];
    for font in list.children_named("p:embeddedFont") {
        let Some(family) = font.child("p:font").and_then(|f| f.attr("typeface")) else { continue };
        for (slot, weight, style) in slots {
            if out.len() >= MAX_EMBEDDED_FACES || budget == 0 {
                return out;
            }
            let Some(target) = font.child(slot).and_then(|s| s.attr("r:id")).and_then(|id| rels.target_id(id)) else {
                continue;
            };
            let path = resolve_rel(&pres_dir, target);
            if !seen.insert(path.clone()) {
                continue;
            }
            let Some(raw) = read_capped(&mut zip, &path, &mut budget) else { continue };
            let Some(data) = font_from_fntdata(raw) else { continue };
            out.push(EmbeddedFace { family: family.trim().to_string(), weight, style, data });
        }
    }
    out
}

/// One font part, up to a face's limit and what's left of `budget`. Every
/// byte read counts against the budget, even from a part that turns out too
/// big, so a file can't make Hark unpack more than the budget in all.
fn read_capped(zip: &mut Zip, name: &str, budget: &mut u64) -> Option<Vec<u8>> {
    let max = MAX_EMBEDDED_FACE_BYTES.min(*budget);
    let f = zip.by_name(name).ok()?;
    if f.size() > max {
        return None;
    }
    let mut buf = Vec::new();
    let read = f.take(max + 1).read_to_end(&mut buf);
    *budget = budget.saturating_sub(buf.len() as u64);
    read.ok()?;
    (buf.len() as u64 <= max).then_some(buf)
}

fn is_sfnt(data: &[u8]) -> bool {
    matches!(data.get(..4), Some([0, 1, 0, 0] | b"OTTO" | b"true"))
}

/// The TrueType or OpenType font inside a `.fntdata` part. PowerPoint stores
/// them as Embedded OpenType: a little-endian header, then the font as the last
/// `FontDataSize` bytes, sometimes XORed with 0x50. Faces packed with
/// MicroType Express compression are left out, and so are subsets: the deck
/// fonts are shared by every deck, and a subset would drop letters elsewhere.
fn font_from_fntdata(raw: Vec<u8>) -> Option<Vec<u8>> {
    const SUBSET: usize = 0x1;
    const COMPRESSED: usize = 0x4;
    const XOR_ENCRYPTED: usize = 0x1000_0000;
    if is_sfnt(&raw) {
        return Some(raw);
    }
    let le32 = |i: usize| raw.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    let (eot_size, data_size, flags) = (le32(0)?, le32(4)?, le32(12)?);
    let magic = raw.get(34..36).map(|b| u16::from_le_bytes([b[0], b[1]]))?;
    if magic != 0x504C || eot_size > raw.len() || data_size == 0 || data_size > eot_size {
        return None;
    }
    if flags & (SUBSET | COMPRESSED) != 0 {
        return None;
    }
    let mut font = raw[eot_size - data_size..eot_size].to_vec();
    if flags & XOR_ENCRYPTED != 0 {
        for b in &mut font {
            *b ^= 0x50;
        }
    }
    is_sfnt(&font).then_some(font)
}

/// Add the file's fonts to the deck fonts, leaving out families this computer
/// already has: a face embedded as a subset would otherwise hide the full one.
/// Returns how many faces were new.
fn install_fonts(root: &Path, bytes: &[u8], installed: &dyn Fn(&str) -> bool) -> usize {
    let mut added = 0;
    for face in pptx_fonts(bytes) {
        if installed(&face.family) {
            continue;
        }
        match hark_decks::add_font(root, &face.family, face.weight, face.style, &face.data) {
            Ok(true) => added += 1,
            Ok(false) => {}
            Err(e) => log::warn!("[pptx] left out the font {}: {e}", face.family),
        }
    }
    added
}

/// One imported deck as JSON, and how many font faces it added.
fn deck_json(root: &Path, bytes: &[u8], installed: &dyn Fn(&str) -> bool) -> Result<(String, usize), String> {
    let deck = parse_pptx(bytes)?;
    let fonts = install_fonts(root, bytes, installed);
    let mut value = serde_json::to_value(&deck).map_err(|e| e.to_string())?;
    hark_decks::externalize(root, &mut value);
    Ok((serde_json::to_string(&value).map_err(|e| e.to_string())?, fonts))
}

/// Import each file with `read`, then tell the windows if any fonts arrived.
async fn import_all<T: Send + 'static>(
    app: &tauri::AppHandle,
    items: Vec<T>,
    read: fn(&T) -> Result<Vec<u8>, String>,
) -> Result<Vec<String>, String> {
    use tauri::Emitter;
    let root = super::decks::root(app)?;
    let (decks, fonts) = super::decks::blocking(move || {
        let system = super::harkpres::system_faces();
        let installed = |family: &str| !system(family).is_empty();
        let mut decks = Vec::with_capacity(items.len());
        let mut fonts = 0;
        for item in &items {
            match read(item).and_then(|bytes| deck_json(&root, &bytes, &installed)) {
                Ok((json, added)) => {
                    decks.push(json);
                    fonts += added;
                }
                // Fonts from the files before this one are kept, so the
                // windows still hear about them.
                Err(e) => return Ok((Err(e), fonts)),
            }
        }
        Ok::<_, String>((Ok(decks), fonts))
    })
    .await?;
    if fonts > 0 {
        if let Err(e) = app.emit(super::harkpres::FONTS_CHANGED, ()) {
            log::warn!("[pptx] couldn't tell the windows about new fonts: {e}");
        }
    }
    decks
}

#[tauri::command]
pub async fn import_pptx(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    import_all(&app, paths, |p| std::fs::read(p).map_err(|e| format!("read {p}: {e}"))).await
}

#[derive(Deserialize)]
pub struct PptxUpload {
    name: String,
    /// Base64-encoded file contents.
    data: String,
}

#[tauri::command]
pub async fn import_pptx_bytes(app: tauri::AppHandle, files: Vec<PptxUpload>) -> Result<Vec<String>, String> {
    import_all(&app, files, |f| {
        base64::engine::general_purpose::STANDARD
            .decode(f.data.as_bytes())
            .map_err(|e| format!("decode {}: {e}", f.name))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn ctx_for(sx: f64) -> DeckCtx {
        DeckCtx {
            clr_scheme: HashMap::new(),
            clr_map: HashMap::new(),
            font_major: "Calibri Light".into(),
            font_minor: "Calibri".into(),
            sx,
            sy: sx,
        }
    }

    /// Build a `.pptx` with a theme, master, layout and one slide. The slide's
    /// title inherits its style from the master and theme, and its body has
    /// runs with different styles.
    fn sample_pptx() -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            let add = |zip: &mut ZipWriter<Cursor<&mut Vec<u8>>>, name: &str, data: &[u8]| {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            };

            add(
                &mut zip,
                "ppt/presentation.xml",
                br#"<p:presentation xmlns:p="p" xmlns:r="r">
                  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
                  <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
            );
            add(
                &mut zip,
                "ppt/_rels/presentation.xml.rels",
                br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>"#,
            );

            // Theme with scheme colors, dk1 set through sysClr, and a font scheme.
            add(
                &mut zip,
                "ppt/theme/theme1.xml",
                br#"<a:theme xmlns:a="a"><a:themeElements>
                  <a:clrScheme name="x">
                    <a:dk1><a:sysClr val="windowText" lastClr="1F1F1F"/></a:dk1>
                    <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
                    <a:dk2><a:srgbClr val="333333"/></a:dk2>
                    <a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
                    <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
                    <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
                    <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
                    <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
                    <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
                    <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
                    <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
                    <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
                  </a:clrScheme>
                  <a:fontScheme name="x">
                    <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
                    <a:minorFont><a:latin typeface="Verdana"/></a:minorFont>
                  </a:fontScheme>
                </a:themeElements></a:theme>"#,
            );

            // Master with clrMap, txStyles and one placeholder geometry. Title is
            // 40pt tx1 and body is 18pt.
            add(
                &mut zip,
                "ppt/slideMasters/slideMaster1.xml",
                br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
                  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"
                    accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5"
                    accent6="accent6" hlink="hlink" folHlink="folHlink"/>
                  <p:cSld><p:spTree>
                    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
                      <p:spPr><a:xfrm><a:off x="838200" y="365125"/>
                        <a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr></p:sp>
                  </p:spTree></p:cSld>
                  <p:txStyles>
                    <p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4000">
                      <a:solidFill><a:schemeClr val="tx1"/></a:solidFill>
                      <a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
                    <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>
                    <p:otherStyle/>
                  </p:txStyles></p:sldMaster>"#,
            );
            add(
                &mut zip,
                "ppt/slideMasters/_rels/slideMaster1.xml.rels",
                br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/theme" Target="../theme/theme1.xml"/></Relationships>"#,
            );

            // Layout that points to the master.
            add(
                &mut zip,
                "ppt/slideLayouts/slideLayout1.xml",
                br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#,
            );
            add(
                &mut zip,
                "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
                br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#,
            );

            // Slide with a title placeholder that has no geometry or size and so
            // inherits them, a body with mixed runs, an ellipse filled with the
            // accent1 scheme color and a grouped rectangle.
            add(
                &mut zip,
                "ppt/slides/slide1.xml",
                br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld>
                  <p:bg><p:bgPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:bgPr></p:bg>
                  <p:spTree>
                    <p:sp>
                      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
                      <p:spPr/>
                      <p:txBody><a:bodyPr anchor="ctr"/><a:p><a:r><a:t>Welcome</a:t></a:r></a:p></p:txBody>
                    </p:sp>
                    <p:sp>
                      <p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
                      <p:spPr><a:xfrm><a:off x="838200" y="2000000"/>
                        <a:ext cx="10515600" cy="2000000"/></a:xfrm></p:spPr>
                      <p:txBody><a:p>
                        <a:r><a:t>Give thanks to </a:t></a:r>
                        <a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="D4AF37"/></a:solidFill></a:rPr><a:t>the LORD</a:t></a:r>
                      </a:p></p:txBody>
                    </p:sp>
                    <p:sp>
                      <p:spPr><a:xfrm><a:off x="914400" y="4572000"/>
                        <a:ext cx="1828800" cy="1828800"/></a:xfrm>
                        <a:prstGeom prst="ellipse"/>
                        <a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr>
                      <p:txBody><a:p/></p:txBody>
                    </p:sp>
                    <p:grpSp>
                      <p:grpSpPr><a:xfrm><a:off x="6000000" y="4000000"/><a:ext cx="2000000" cy="1000000"/>
                        <a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="1000000"/></a:xfrm></p:grpSpPr>
                      <p:sp>
                        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm>
                          <a:prstGeom prst="rect"/>
                          <a:solidFill><a:srgbClr val="00B050"/></a:solidFill></p:spPr>
                        <p:txBody><a:p/></p:txBody>
                      </p:sp>
                    </p:grpSp>
                  </p:spTree></p:cSld></p:sld>"#,
            );
            add(
                &mut zip,
                "ppt/slides/_rels/slide1.xml.rels",
                br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#,
            );

            zip.finish().unwrap();
        }
        buf
    }

    #[test]
    fn slide_count_size_and_scheme_background() {
        let deck = parse_pptx(&sample_pptx()).unwrap();
        assert_eq!(deck.slides.len(), 1);
        assert_eq!(deck.size.w, 1920.0);
        // The background's schemeClr accent1 resolves to the theme hex.
        assert_eq!(deck.slides[0].background.color, "#4472c4");
    }

    fn texts(deck: &Presentation) -> Vec<&TextEl> {
        deck.slides[0]
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Text(t) => Some(t),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn title_inherits_master_and_theme() {
        let deck = parse_pptx(&sample_pptx()).unwrap();
        let title = texts(&deck).into_iter().find(|t| t.text == "Welcome").unwrap();
        // Size comes from the master titleStyle, 40pt as 80px. The font comes
        // from the theme major font, the color from tx1 mapped to dk1's sysClr
        // lastClr, and align and anchor from the master body.
        assert_eq!(title.font_size, 80.0);
        assert_eq!(title.font_family, "Georgia");
        assert_eq!(title.color, "#1f1f1f");
        assert_eq!(title.align, "center");
        assert_eq!(title.v_align, "middle");
        // Geometry comes from the master placeholder. 838200 EMU is 132px.
        assert_eq!(title.x, 132.0);
    }

    #[test]
    fn body_preserves_mixed_runs() {
        let deck = parse_pptx(&sample_pptx()).unwrap();
        let body = texts(&deck)
            .into_iter()
            .find(|t| t.text.starts_with("Give thanks"))
            .unwrap();
        let paras = body.paragraphs.as_ref().unwrap();
        assert_eq!(paras.len(), 1);
        assert_eq!(paras[0].runs.len(), 2);
        // The first run sets the box style with no overrides. The second run
        // overrides it.
        assert!(paras[0].runs[0].color.is_none());
        assert_eq!(paras[0].runs[1].text, "the LORD");
        assert_eq!(paras[0].runs[1].color.as_deref(), Some("#d4af37"));
        assert_eq!(paras[0].runs[1].font_weight, Some(700));
        assert_eq!(body.text, "Give thanks to the LORD");
    }

    #[test]
    fn scheme_fill_and_grouped_shape() {
        let deck = parse_pptx(&sample_pptx()).unwrap();
        let shapes: Vec<&ShapeEl> = deck.slides[0]
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) => Some(s),
                _ => None,
            })
            .collect();
        // Ellipse filled with schemeClr accent1.
        let ellipse = shapes.iter().find(|s| s.shape == "ellipse").unwrap();
        assert_eq!(ellipse.fill, "#4472c4");
        // The grouped rect's child at local (0,0) maps to the group's absolute
        // offset, 6000000 EMU or about 945px, because chOff and chExt match the
        // group ext.
        let rect = shapes.iter().find(|s| s.shape == "rect").unwrap();
        assert_eq!(rect.fill, "#00b050");
        assert_eq!(rect.x, 945.0);
    }

    #[test]
    fn color_modifiers_lummod_lumoff() {
        // accent1 #4472C4 with lumMod 50% should come out clearly darker.
        let mut ctx = ctx_for(1920.0 / 12_192_000.0);
        ctx.clr_scheme.insert("accent1".into(), "4472C4".into());
        let node = parse_xml(
            br#"<a:schemeClr xmlns:a="a" val="accent1"><a:lumMod val="50000"/></a:schemeClr>"#,
        )
        .unwrap();
        let c = resolve_color(&node, &ctx).unwrap();
        assert_ne!(c, "#4472c4");
        // No channel should be brighter than the original.
        let (r, _, _) = hex_to_rgb(c.trim_start_matches('#')).unwrap();
        assert!(r < 0x44 as f64);
    }

    #[test]
    fn resolve_rel_handles_parent_dirs() {
        assert_eq!(resolve_rel("ppt", "slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(resolve_rel("ppt/slides", "../media/i.png"), "ppt/media/i.png");
        assert_eq!(resolve_rel("ppt", "/ppt/slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(resolve_rel("ppt/slides", "/ppt/media/i.png"), "ppt/media/i.png");
        assert_eq!(resolve_rel("ppt/slides", "\\ppt\\media\\i.png"), "ppt/media/i.png");
    }

    #[test]
    fn root_relative_rels_bom_bgref_and_zero_stroke() {
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            let add = |zip: &mut ZipWriter<Cursor<&mut Vec<u8>>>, name: &str, data: &[u8]| {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            };

            // OpenXML SDK / Walnut-style package: UTF-8 BOM on .rels and leading-slash targets.
            add(
                &mut zip,
                "_rels/.rels",
                b"\xEF\xBB\xBF<?xml version=\"1.0\" encoding=\"utf-8\"?><Relationships xmlns=\"rel\">\
                  <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"/deck/pres.xml\"/>\
                  </Relationships>",
            );
            add(
                &mut zip,
                "deck/pres.xml",
                br#"<?xml version="1.0" encoding="utf-8"?><p:presentation xmlns:p="p" xmlns:r="r">
                  <p:sldIdLst><p:sldId id="256" r:id="Rslide1"/></p:sldIdLst>
                  <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
            );
            add(
                &mut zip,
                "deck/_rels/pres.xml.rels",
                b"\xEF\xBB\xBF<?xml version=\"1.0\" encoding=\"utf-8\"?><Relationships xmlns=\"rel\">\
                  <Relationship Id=\"Rext\" Type=\"http://x/slide\" Target=\"https://example.com\" TargetMode=\"External\"/>\
                  <Relationship Id=\"Rslide1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"/deck/slides/slide1.xml\"/>\
                  </Relationships>",
            );
            add(
                &mut zip,
                "deck/theme/theme1.xml",
                br#"<a:theme xmlns:a="a"><a:themeElements>
                  <a:clrScheme name="x">
                    <a:dk1><a:srgbClr val="111E37"/></a:dk1>
                    <a:lt1><a:srgbClr val="F5F7FC"/></a:lt1>
                  </a:clrScheme>
                  <a:fontScheme name="x">
                    <a:majorFont><a:latin typeface="Aptos"/></a:majorFont>
                    <a:minorFont><a:latin typeface="Aptos"/></a:minorFont>
                  </a:fontScheme>
                </a:themeElements></a:theme>"#,
            );
            add(
                &mut zip,
                "deck/slideMasters/slideMaster1.xml",
                br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
                  <p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree/></p:cSld>
                  <p:clrMap bg1="lt1" tx1="dk1"/>
                </p:sldMaster>"#,
            );
            add(
                &mut zip,
                "deck/slideMasters/_rels/slideMaster1.xml.rels",
                b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
                  <Relationship Id=\"Rth\" Type=\"http://x/theme\" Target=\"/deck/theme/theme1.xml\"/>\
                  </Relationships>",
            );
            add(
                &mut zip,
                "deck/slideLayouts/slideLayout1.xml",
                br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#,
            );
            add(
                &mut zip,
                "deck/slideLayouts/_rels/slideLayout1.xml.rels",
                b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
                  <Relationship Id=\"Rm\" Type=\"http://x/slideMaster\" Target=\"/deck/slideMasters/slideMaster1.xml\"/>\
                  </Relationships>",
            );
            add(&mut zip, "deck/media/my image.png", &[0x89, b'P', b'N', b'G']);
            add(
                &mut zip,
                "deck/slides/_rels/slide1.xml.rels",
                b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
                  <Relationship Id=\"Rl\" Type=\"http://x/slideLayout\" Target=\"/deck/slideLayouts/slideLayout1.xml\"/>\
                  <Relationship Id=\"Rimg\" Type=\"http://x/image\" Target=\"/deck/media/my%20image.png\"/>\
                  </Relationships>",
            );
            add(
                &mut zip,
                "deck/slides/slide1.xml",
                br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
                  <p:pic>
                    <p:blipFill><a:blip r:embed="Rimg"/></p:blipFill>
                    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="6000000"/></a:xfrm></p:spPr>
                  </p:pic>
                  <p:sp>
                    <p:spPr>
                      <a:xfrm><a:off x="685800" y="6286500"/><a:ext cx="10820400" cy="19050"/></a:xfrm>
                      <a:prstGeom prst="rect"/>
                      <a:solidFill><a:srgbClr val="D5DEEE"/></a:solidFill>
                      <a:ln w="0"><a:noFill/></a:ln>
                    </p:spPr>
                  </p:sp>
                  <p:sp>
                    <p:spPr><a:xfrm><a:off x="1000000" y="6400000"/><a:ext cx="500000" cy="300000"/></a:xfrm></p:spPr>
                    <p:txBody><a:p><a:fld type="slidenum"><a:t>01</a:t></a:fld></a:p></p:txBody>
                  </p:sp>
                </p:spTree></p:cSld></p:sld>"#,
            );

            zip.finish().unwrap();
        }

        let deck = parse_pptx(&buf).unwrap();
        assert_eq!(deck.slides.len(), 1);
        assert_eq!(deck.slides[0].background.color, "#f5f7fc");

        let img = deck.slides[0]
            .elements
            .iter()
            .find_map(|e| match e {
                Element::Image(i) => Some(i),
                _ => None,
            })
            .expect("image should resolve from root-relative percent-encoded target");
        assert!(img.src.starts_with("data:image/png;base64,"));

        let shape = deck.slides[0]
            .elements
            .iter()
            .find_map(|e| match e {
                Element::Shape(s) => Some(s),
                _ => None,
            })
            .expect("solid rect should exist");
        assert_eq!(shape.stroke_width, 0.0);

        let field_text = texts(&deck)
            .into_iter()
            .find(|t| t.text == "01")
            .expect("a:fld-only text box should be preserved");
        assert_eq!(field_text.text, "01");
    }

    #[test]
    fn empty_zip_is_an_error() {
        let mut buf = Vec::new();
        {
            let zip = ZipWriter::new(Cursor::new(&mut buf));
            zip.finish().unwrap();
        }
        assert!(parse_pptx(&buf).is_err());
    }

    /// Build a minimal valid single-slide `.pptx` ZIP from raw XML strings.
    /// A one-slide deck. `parts` replaces the default part of the same name or adds a new one.
    fn pptx_with(parts: &[(&str, &[u8])]) -> Vec<u8> {
        let mut all: Vec<(&str, &[u8])> = vec![
            ("ppt/presentation.xml", br#"<p:presentation xmlns:p="p" xmlns:r="r">
                  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
                  <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#),
            ("ppt/_rels/presentation.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>"#),
            ("ppt/theme/theme1.xml", br#"<a:theme xmlns:a="a"><a:themeElements><a:clrScheme name="x">
                  <a:dk1><a:srgbClr val="111111"/></a:dk1>
                  <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
                  <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
                </a:clrScheme></a:themeElements></a:theme>"#),
            ("ppt/slideMasters/slideMaster1.xml", br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
                  <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
                  <p:cSld><p:spTree>
                    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
                      <p:spPr><a:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
                  </p:spTree></p:cSld></p:sldMaster>"#),
            ("ppt/slideMasters/_rels/slideMaster1.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/theme" Target="../theme/theme1.xml"/></Relationships>"#),
            ("ppt/slideLayouts/slideLayout1.xml", br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#),
            ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
                  Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#),
            ("ppt/slides/slide1.xml", br#"<p:sld xmlns:p="p"><p:cSld><p:spTree/></p:cSld></p:sld>"#),
            (
                "ppt/slides/_rels/slide1.xml.rels",
                br#"<Relationships xmlns="rel"><Relationship Id="rIdL"
                  Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#,
            ),
        ];
        for &(name, data) in parts {
            match all.iter_mut().find(|(n, _)| *n == name) {
                Some(slot) => slot.1 = data,
                None => all.push((name, data)),
            }
        }
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            for (name, data) in all {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            }
            zip.finish().unwrap();
        }
        buf
    }

    fn single_slide_pptx(
        slide_xml: &[u8],
        slide_rels: Option<&[u8]>,
        media: &[(&str, &[u8])],
    ) -> Vec<u8> {
        let mut parts: Vec<(&str, &[u8])> = vec![("ppt/slides/slide1.xml", slide_xml)];
        if let Some(rels) = slide_rels {
            parts.push(("ppt/slides/_rels/slide1.xml.rels", rels));
        }
        parts.extend_from_slice(media);
        pptx_with(&parts)
    }

    #[test]
    fn filled_shape_with_text_style_refs_and_clrmap_override() {
        let bytes = single_slide_pptx(
            br#"<p:sld xmlns:p="p" xmlns:a="a">
              <p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" accent1="accent1"/></p:clrMapOvr>
              <p:cSld>
                <p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg>
                <p:spTree>
                  <p:sp>
                    <p:spPr>
                      <a:xfrm><a:off x="635000" y="635000"/><a:ext cx="3175000" cy="635000"/></a:xfrm>
                      <a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 50000"/></a:avLst></a:prstGeom>
                      <a:solidFill><a:srgbClr val="FFC23C"/></a:solidFill>
                    </p:spPr>
                    <p:txBody><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="1F1A3D"/></a:solidFill></a:rPr><a:t>PILL</a:t></a:r></a:p></p:txBody>
                  </p:sp>
                  <p:sp>
                    <p:spPr><a:xfrm><a:off x="635000" y="2000000"/><a:ext cx="2540000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
                    <p:style>
                      <a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef>
                      <a:fontRef idx="minor"><a:schemeClr val="tx1"/></a:fontRef>
                    </p:style>
                    <p:txBody><a:p><a:r><a:t>Styled Card</a:t></a:r></a:p></p:txBody>
                  </p:sp>
                </p:spTree>
              </p:cSld></p:sld>"#,
            None,
            &[],
        );
        let deck = parse_pptx(&bytes).unwrap();
        // Slide clrMapOvr remaps bg1 -> dk1 (#111111) and tx1 -> lt1 (#ffffff).
        assert_eq!(deck.slides[0].background.color, "#111111");

        let shapes: Vec<&ShapeEl> = deck.slides[0]
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) => Some(s),
                _ => None,
            })
            .collect();
        assert_eq!(shapes.len(), 2, "both filled text shapes should emit background shapes");
        let pill = shapes.iter().find(|s| s.fill == "#ffc23c").unwrap();
        assert_eq!(pill.radius, 50.0, "adj=50000 on 100px tall pill gives 50px radius");
        let card = shapes.iter().find(|s| s.fill == "#2563eb").unwrap();
        assert_eq!(card.shape, "rect");

        let card_text = texts(&deck).into_iter().find(|t| t.text == "Styled Card").unwrap();
        assert_eq!(card_text.color, "#ffffff", "fontRef + clrMapOvr should produce light text");
        assert!(card_text.z_index > card.z_index, "text must layer above its shape fill");
    }

    #[test]
    fn table_graphic_frame_flattens_cells_and_spans() {
        let bytes = single_slide_pptx(
            br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
              <p:graphicFrame>
                <p:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></p:xfrm>
                <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
                  <a:tbl>
                    <a:tblGrid><a:gridCol w="3175000"/><a:gridCol w="3175000"/></a:tblGrid>
                    <a:tr h="635000">
                      <a:tc gridSpan="2">
                        <a:txBody><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Schedule</a:t></a:r></a:p></a:txBody>
                        <a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="0F3D2E"/></a:solidFill></a:tcPr>
                      </a:tc>
                      <a:tc hMerge="1"><a:txBody><a:p/></a:txBody><a:tcPr/></a:tc>
                    </a:tr>
                    <a:tr h="635000">
                      <a:tc><a:txBody><a:p><a:r><a:t>9:00</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                      <a:tc><a:txBody><a:p><a:r><a:t>Worship</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                    </a:tr>
                  </a:tbl>
                </a:graphicData></a:graphic>
              </p:graphicFrame>
            </p:spTree></p:cSld></p:sld>"#,
            None,
            &[],
        );
        let deck = parse_pptx(&bytes).unwrap();
        let all_texts = texts(&deck);
        let header = all_texts.iter().find(|t| t.text == "Schedule").expect("header cell text");
        assert_eq!(header.v_align, "middle");
        assert!(all_texts.iter().any(|t| t.text == "9:00"));
        assert!(all_texts.iter().any(|t| t.text == "Worship"));

        let header_bg = deck.slides[0]
            .elements
            .iter()
            .find_map(|e| match e {
                Element::Shape(s) if s.fill == "#0f3d2e" => Some(s),
                _ => None,
            })
            .expect("header cell background shape");
        assert_eq!(header_bg.w, 1000.0, "gridSpan=2 should span full table width");
    }

    #[test]
    fn google_libreoffice_keynote_quirks_and_hidden_slide() {
        let bytes = single_slide_pptx(
            br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:mc="mc" show="0">
              <p:cSld><p:spTree>
                <p:sp>
                  <p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
                  <p:spPr/>
                  <p:txBody><a:p>
                    <a:r><a:rPr b="true" i="true"><a:solidFill><a:prstClr val="white"/></a:solidFill></a:rPr><a:t>A</a:t></a:r>
                    <a:tab/>
                    <a:r><a:rPr><a:solidFill><a:scrgbClr r="100000" g="50000" b="0"/></a:solidFill></a:rPr><a:t>B</a:t></a:r>
                  </a:p></p:txBody>
                </p:sp>
                <p:sp>
                  <p:spPr>
                    <a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>
                    <a:blipFill><a:blip r:embed="rImg"/></a:blipFill>
                  </p:spPr>
                </p:sp>
                <mc:AlternateContent>
                  <mc:Choice Requires="p14"><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Choice</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>
                  <mc:Fallback><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Fallback</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>
                </mc:AlternateContent>
              </p:spTree></p:cSld></p:sld>"#,
            Some(
                br#"<Relationships xmlns="rel">
                  <Relationship Id="rIdL" Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
                  <Relationship Id="rImg" Type="http://x/image" Target="../media/photo.png"/>
                </Relationships>"#,
            ),
            &[("ppt/media/photo.png", &[0x89, b'P', b'N', b'G'])],
        );
        let deck = parse_pptx(&bytes).unwrap();
        assert_eq!(deck.slides[0].hidden, Some(true));

        let body = texts(&deck).into_iter().find(|t| t.text.contains('A')).unwrap();
        assert_eq!(body.font_weight, 700, "b=\"true\" must parse as bold");
        assert!(body.italic, "i=\"true\" must parse as italic");
        assert_eq!(body.color, "#ffffff", "prstClr white");
        assert_eq!(body.x, 100.0, "body idx=1 falls back to master body placeholder geometry");
        assert!(body.text.contains("    B"), "a:tab preserved");
        let second_run = body.paragraphs.as_ref().unwrap()[0]
            .runs
            .iter()
            .find(|r| r.text == "B")
            .unwrap();
        assert_eq!(second_run.color.as_deref(), Some("#ff8000"), "scrgbClr 100%/50%/0%");

        assert!(
            deck.slides[0].elements.iter().any(|e| matches!(e, Element::Image(i) if i.src.starts_with("data:image/png;base64,"))),
            "picture-filled shape (a:blipFill in p:spPr) should emit an Image element"
        );
        assert!(
            texts(&deck).iter().any(|t| t.text == "Fallback"),
            "mc:AlternateContent should unwrap mc:Fallback"
        );
    }

    #[test]
    fn strict_ooxml_default_namespace_4x3_and_unsupported_media() {
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            let add = |zip: &mut ZipWriter<Cursor<&mut Vec<u8>>>, name: &str, data: &[u8]| {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            };
            // Default-namespace XML (no `p:` prefix) + custom `rel:` prefix + Strict OOXML URI + 4:3 size.
            add(
                &mut zip,
                "ppt/presentation.xml",
                br#"<presentation xmlns="http://purl.oclc.org/ooxml/presentationml/main"
                    xmlns:rel="http://purl.oclc.org/ooxml/officeDocument/relationships">
                  <sldIdLst>
                    <sldId id="256" rel:id="rId1"/>
                    <sldId id="257" rel:id="rIdMissing"/>
                  </sldIdLst>
                  <sldSz cx="9144000" cy="6858000"/></presentation>"#,
            );
            add(
                &mut zip,
                "ppt/_rels/presentation.xml.rels",
                br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/slide" Target="slides/slide1.xml"/>
                </Relationships>"#,
            );
            add(
                &mut zip,
                "ppt/slides/slide1.xml",
                br#"<sld xmlns="http://purl.oclc.org/ooxml/presentationml/main"
                    xmlns:dml="http://purl.oclc.org/ooxml/drawingml/main"
                    xmlns:rel="http://purl.oclc.org/ooxml/officeDocument/relationships">
                  <cSld><spTree>
                    <pic>
                      <blipFill><dml:blip rel:embed="rEmf"/></blipFill>
                      <spPr><dml:xfrm><dml:off x="0" y="0"/><dml:ext cx="9144000" cy="6858000"/></dml:xfrm></spPr>
                    </pic>
                    <sp>
                      <spPr><dml:xfrm><dml:off x="4572000" y="3429000"/><dml:ext cx="4572000" cy="3429000"/></dml:xfrm></spPr>
                      <txBody><dml:p><dml:r><dml:rPr sz="2400"/><dml:t>Strict 4:3</dml:t></dml:r></dml:p></txBody>
                    </sp>
                  </spTree></cSld></sld>"#,
            );
            add(
                &mut zip,
                "ppt/slides/_rels/slide1.xml.rels",
                br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rEmf" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/image" Target="../media/vector.emf"/>
                </Relationships>"#,
            );
            add(&mut zip, "ppt/media/vector.emf", b"not-a-web-image");
            zip.finish().unwrap();
        }
        let deck = parse_pptx(&buf).unwrap();
        assert_eq!(deck.slides.len(), 1);
        let t = texts(&deck).into_iter().find(|t| t.text == "Strict 4:3").unwrap();
        assert_eq!(t.x, 960.0, "half of 4:3 width scales to 960px");
        assert_eq!(t.y, 540.0, "half of 4:3 height scales to 540px");
        assert_eq!(t.font_size, 48.0, "24 pt text keeps its height on a stretched 4:3 slide");
        assert!(
            !deck.slides[0].elements.iter().any(|e| matches!(e, Element::Image(_))),
            "unsupported .emf image should be dropped cleanly without failing import"
        );
    }

    const LAYOUT_RELS: &[u8] = br#"<Relationships xmlns="rel">
      <Relationship Id="rId1" Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
      <Relationship Id="rIdBadge" Type="http://x/image" Target="../media/badge.png"/></Relationships>"#;

    /// A layout like Gamma's: a full-slide colour block and a badge picture
    /// drawn on the layout, a title placeholder and a hidden shape.
    const DECOR_LAYOUT: &[u8] = br#"<p:sldLayout xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Block"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm><a:prstGeom prst="rect"/>
        <a:solidFill><a:srgbClr val="23403B"/></a:solidFill></p:spPr></p:sp>
      <p:pic><p:nvPicPr><p:cNvPr id="3" name="Badge"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdBadge"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="100" y="100"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr></p:pic>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm>
        <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="5" name="Gone" hidden="1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
        <a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr></p:sp>
    </p:spTree></p:cSld></p:sldLayout>"#;

    const DECOR_MASTER: &[u8] = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="0" y="6000000"/><a:ext cx="12192000" cy="63500"/></a:xfrm><a:prstGeom prst="rect"/>
          <a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></p:spPr></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
      </p:spTree></p:cSld></p:sldMaster>"#;

    fn decor_slide(show_master_sp: &str) -> String {
        format!(
            r#"<p:sld xmlns:p="p" xmlns:a="a" {show_master_sp}><p:cSld><p:spTree>
              <p:sp><p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
                <p:txBody><a:p><a:r><a:t>Protect life</a:t></a:r></a:p></p:txBody></p:sp>
            </p:spTree></p:cSld></p:sld>"#
        )
    }

    /// Each element of the first slide as a short label, back to front.
    fn layers(deck: &Presentation) -> Vec<String> {
        let mut els: Vec<&Element> = deck.slides[0].elements.iter().collect();
        els.sort_by_key(|e| match e {
            Element::Text(t) => t.z_index,
            Element::Image(i) => i.z_index,
            Element::Shape(s) => s.z_index,
        });
        els.iter()
            .map(|e| match e {
                Element::Text(t) => format!("text {}", t.text),
                Element::Image(i) => format!("image {}", i.src.split(',').next().unwrap_or("")),
                Element::Shape(s) => format!("shape {}", s.fill),
            })
            .collect()
    }

    #[test]
    fn layout_and_master_shapes_sit_behind_the_slide() {
        let slide = decor_slide("");
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", DECOR_MASTER),
            ("ppt/slideLayouts/slideLayout1.xml", DECOR_LAYOUT),
            ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", LAYOUT_RELS),
            ("ppt/media/badge.png", &[0x89, b'P', b'N', b'G']),
            ("ppt/slides/slide1.xml", slide.as_bytes()),
        ]))
        .unwrap();
        assert_eq!(
            layers(&deck),
            [
                "shape #abcdef",
                "shape #23403b",
                "image data:image/png;base64",
                "text Protect life"
            ]
        );
    }

    #[test]
    fn decor_with_outlines_hark_cannot_draw_is_left_out() {
        let shape = |geom: &str, color: &str| {
            format!(
                r#"<p:sp><p:nvSpPr><p:cNvPr id="4" name="D"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="6858000"/></a:xfrm>{geom}
                <a:solidFill><a:srgbClr val="{color}"/></a:solidFill></p:spPr></p:sp>"#
            )
        };
        let tree = [
            shape("<a:custGeom><a:pathLst/></a:custGeom>", "111111"),
            shape(r#"<a:prstGeom prst="triangle"/>"#, "222222"),
            format!("<p:grpSp><p:grpSpPr/>{}</p:grpSp>", shape(r#"<a:prstGeom prst="chevron"/>"#, "333333")),
            shape(r#"<a:prstGeom prst="ellipse"/>"#, "444444"),
        ]
        .concat();
        let master = String::from_utf8(DECOR_MASTER.to_vec())
            .unwrap()
            .replacen("<p:cSld><p:spTree>", &format!("<p:cSld><p:spTree>{tree}"), 1);
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master.as_bytes()),
            ("ppt/slideLayouts/slideLayout1.xml", DECOR_LAYOUT),
            ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", LAYOUT_RELS),
            ("ppt/media/badge.png", &[0x89, b'P', b'N', b'G']),
            ("ppt/slides/slide1.xml", decor_slide("").as_bytes()),
        ]))
        .unwrap();
        assert_eq!(
            layers(&deck),
            [
                "shape #444444",
                "shape #abcdef",
                "shape #23403b",
                "image data:image/png;base64",
                "text Protect life"
            ]
        );
    }

    #[test]
    fn show_master_sp_off_hides_the_parts_above() {
        let parts = |slide: &'static [u8], layout: &'static [u8]| {
            parse_pptx(&pptx_with(&[
                ("ppt/slideMasters/slideMaster1.xml", DECOR_MASTER),
                ("ppt/slideLayouts/slideLayout1.xml", layout),
                ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", LAYOUT_RELS),
                ("ppt/media/badge.png", &[0x89, b'P', b'N', b'G']),
                ("ppt/slides/slide1.xml", slide),
            ]))
            .unwrap()
        };
        let slide_off = decor_slide(r#"showMasterSp="0""#);
        let deck = parts(slide_off.leak().as_bytes(), DECOR_LAYOUT);
        assert_eq!(layers(&deck), ["text Protect life"]);

        let layout_off = String::from_utf8(DECOR_LAYOUT.to_vec())
            .unwrap()
            .replacen("<p:sldLayout ", r#"<p:sldLayout showMasterSp="0" "#, 1);
        let deck = parts(decor_slide("").leak().as_bytes(), layout_off.leak().as_bytes());
        assert_eq!(
            layers(&deck),
            ["shape #23403b", "image data:image/png;base64", "text Protect life"]
        );
    }

    #[test]
    fn line_spacing_follows_the_paragraph_list_style_and_master() {
        let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
          <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
          <p:cSld><p:spTree/></p:cSld>
          <p:txStyles><p:titleStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="90000"/></a:lnSpc></a:lvl1pPr></p:titleStyle></p:txStyles>
        </p:sldMaster>"#;
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:pPr><a:lnSpc><a:spcPct val="85000"/></a:lnSpc></a:pPr><a:r><a:t>Pct</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="150%"/></a:lnSpc></a:lvl1pPr></a:lstStyle>
            <a:p><a:r><a:t>Strict</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:pPr><a:lnSpc><a:spcPts val="3600"/></a:lnSpc></a:pPr><a:r><a:rPr sz="3600"/><a:t>Points</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:cNvPr id="9" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>Plain</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master),
            ("ppt/slides/slide1.xml", slide),
        ]))
        .unwrap();
        let lh = |text: &str| texts(&deck).iter().find(|t| t.text == text).unwrap().line_height;
        assert_eq!(lh("Pct"), 1.02);
        assert_eq!(lh("Strict"), 1.8);
        assert_eq!(lh("Points"), 1.0);
        assert_eq!(lh("Title"), 1.08);
        assert_eq!(lh("Plain"), 1.2);
    }

    #[test]
    fn line_breaks_take_the_size_of_the_text_around_them() {
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p>
              <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>One</a:t></a:r>
              <a:br><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr></a:br>
              <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>Two</a:t></a:r>
              <a:br/><a:tab/>
              <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>Three</a:t></a:r>
            </a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&single_slide_pptx(slide, None, &[])).unwrap();
        let t = texts(&deck).into_iter().next().unwrap();
        assert_eq!(t.font_size, 42.0);
        let runs = &t.paragraphs.as_ref().unwrap()[0].runs;
        assert_eq!(runs.len(), 6);
        for r in runs {
            assert!(r.font_size.is_none() && r.font_family.is_none(), "{:?} has its own size or font", r.text);
        }
    }

    #[test]
    fn placeholders_take_spacing_from_the_layout_then_the_master() {
        let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
          <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="110000"/></a:lnSpc></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
          </p:spTree></p:cSld>
          <p:txStyles><p:titleStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="90000"/></a:lnSpc></a:lvl1pPr></p:titleStyle></p:txStyles>
        </p:sldMaster>"#;
        let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="80000"/></a:lnSpc></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sldLayout>"#;
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p><a:r><a:t>Body</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="100000"/></a:lnSpc></a:lvl1pPr></a:lstStyle>
            <a:p><a:r><a:t>Own</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master),
            ("ppt/slideLayouts/slideLayout1.xml", layout),
            ("ppt/slides/slide1.xml", slide),
        ]))
        .unwrap();
        let lh = |text: &str| texts(&deck).iter().find(|t| t.text == text).unwrap().line_height;
        assert_eq!(lh("Title"), 0.96, "the layout's title placeholder wins over the master's title style");
        assert_eq!(lh("Body"), 1.32, "the master's body placeholder");
        assert_eq!(lh("Own"), 1.2, "the slide's own list style wins");
        // The title still takes its box from the layout placeholder.
        let title = texts(&deck).into_iter().find(|t| t.text == "Title").unwrap();
        assert_eq!((title.w, title.h), (1000.0, 100.0));
    }

    #[test]
    fn all_caps_text_is_written_in_capitals() {
        let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
          <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
          <p:cSld><p:spTree/></p:cSld>
          <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr cap="all"/></a:lvl1pPr></p:titleStyle></p:txStyles>
        </p:sldMaster>"#;
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p><a:r><a:t>Sermon </a:t></a:r><a:r><a:rPr cap="none"/><a:t>notes</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:rPr cap="all"/><a:t>Text: </a:t></a:r><a:r><a:rPr cap="small"/><a:t>Psalms</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master),
            ("ppt/slides/slide1.xml", slide),
        ]))
        .unwrap();
        let all: Vec<String> = texts(&deck).iter().map(|t| t.text.clone()).collect();
        assert!(all.contains(&"SERMON notes".to_string()), "{all:?}");
        assert!(all.contains(&"TEXT: Psalms".to_string()), "{all:?}");
    }

    #[test]
    fn placeholders_take_bullets_from_the_layout_then_the_master() {
        let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
          <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
          <p:cSld><p:spTree/></p:cSld>
          <p:txStyles><p:bodyStyle><a:lvl1pPr><a:buChar char="&#8226;"/></a:lvl1pPr></p:bodyStyle></p:txStyles>
        </p:sldMaster>"#;
        let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="2"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:lstStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sldLayout>"#;
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p><a:r><a:t>One</a:t></a:r></a:p><a:p/>
            <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Two</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="2"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p><a:r><a:t>Plain</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>Box</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master),
            ("ppt/slideLayouts/slideLayout1.xml", layout),
            ("ppt/slides/slide1.xml", slide),
        ]))
        .unwrap();
        let lists = |text: &str| -> Vec<Option<String>> {
            let t = texts(&deck).into_iter().find(|t| t.text.starts_with(text)).unwrap();
            t.paragraphs.as_ref().unwrap().iter().map(|p| p.list.clone()).collect()
        };
        let some = |s: &str| Some(s.to_string());
        assert_eq!(lists("One"), vec![some("bullet"), some("none"), some("number")], "the master's bullets, none on the empty line");
        assert_eq!(lists("Plain"), vec![some("none")], "the layout's placeholder wins over the master");
        assert_eq!(lists("Box"), vec![None], "a plain text box takes no bullets from the master");
    }

    #[test]
    fn master_placeholders_match_by_type_not_index() {
        // A second content box (idx 3) matches the master's body, not its
        // footer, which happens to share the index.
        let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
          <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:lstStyle><a:lvl1pPr><a:buAutoNum type="arabicPeriod"/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="ftr" idx="3"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:lstStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sldMaster>"#;
        let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="3"/></p:nvPr></p:nvSpPr><p:txBody><a:p/></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sldLayout>"#;
        let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph idx="3"/></p:nvPr></p:nvSpPr><p:spPr/>
            <p:txBody><a:p/><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#;
        let deck = parse_pptx(&pptx_with(&[
            ("ppt/slideMasters/slideMaster1.xml", master),
            ("ppt/slideLayouts/slideLayout1.xml", layout),
            ("ppt/slides/slide1.xml", slide),
        ]))
        .unwrap();
        let t = texts(&deck).into_iter().find(|t| t.text.contains("Second")).unwrap();
        let lists: Vec<_> = t.paragraphs.as_ref().unwrap().iter().map(|p| p.list.clone()).collect();
        assert_eq!(lists, vec![Some("none".to_string()), Some("number".to_string())]);
        assert_eq!(t.list, "number", "a leading empty line doesn't set the box's list");
    }

    #[test]
    fn font_reads_count_against_the_budget_even_when_too_big() {
        let data = vec![7u8; 4096];
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("f.fntdata", opts).unwrap();
            zip.write_all(&data).unwrap();
            zip.finish().unwrap();
        }
        // Make the headers claim the part is empty, as a hostile file could.
        for sig in [&b"PK\x03\x04"[..], &b"PK\x01\x02"[..]] {
            let at = buf.windows(4).position(|w| w == sig).unwrap();
            let size_at = at + if sig[2] == 3 { 22 } else { 24 };
            buf[size_at..size_at + 4].copy_from_slice(&0u32.to_le_bytes());
        }
        let mut zip = ZipArchive::new(Cursor::new(buf.as_slice())).unwrap();
        let mut budget = 1000;
        assert!(read_capped(&mut zip, "f.fntdata", &mut budget).is_none());
        assert_eq!(budget, 0, "the bytes unpacked before giving up are spent");
        assert!(read_capped(&mut zip, "f.fntdata", &mut budget).is_none());
    }

    /// An EOT wrapper around `font`, the way PowerPoint stores `.fntdata`.
    fn eot(font: &[u8], flags: u32) -> Vec<u8> {
        let header = 120usize;
        let total = header + font.len();
        let mut out = vec![0u8; header];
        out[0..4].copy_from_slice(&u32::try_from(total).unwrap().to_le_bytes());
        out[4..8].copy_from_slice(&u32::try_from(font.len()).unwrap().to_le_bytes());
        out[8..12].copy_from_slice(&0x0002_0001u32.to_le_bytes());
        out[12..16].copy_from_slice(&flags.to_le_bytes());
        out[34..36].copy_from_slice(&0x504Cu16.to_le_bytes());
        if flags & 0x1000_0000 != 0 {
            out.extend(font.iter().map(|b| b ^ 0x50));
        } else {
            out.extend_from_slice(font);
        }
        out
    }

    #[test]
    fn fntdata_unwraps_eot() {
        let font = [0u8, 1, 0, 0, 9, 9, 9, 9];
        assert_eq!(font_from_fntdata(font.to_vec()).unwrap(), font, "a bare font passes through");
        assert_eq!(font_from_fntdata(eot(&font, 0)).unwrap(), font);
        assert_eq!(font_from_fntdata(eot(&font, 0x1000_0000)).unwrap(), font, "XORed");
        assert!(font_from_fntdata(eot(&font, 0x4)).is_none(), "MicroType Express is left out");
        assert!(font_from_fntdata(eot(&font, 0x1)).is_none(), "subsets are left out");
        assert!(font_from_fntdata(eot(b"ttcf1234", 0)).is_none());
        let mut bad = eot(&font, 0);
        bad[34] = 0;
        assert!(font_from_fntdata(bad).is_none());
        let mut short = eot(&font, 0);
        short.truncate(100);
        assert!(font_from_fntdata(short).is_none());
        assert!(font_from_fntdata(vec![1, 2, 3]).is_none());
    }

    #[test]
    fn embedded_fonts_are_read_from_the_font_list() {
        let regular = eot(&[0, 1, 0, 0, 1], 0);
        let bold = eot(b"OTTO\x02", 0x1000_0000);
        let pres = br#"<p:presentation xmlns:p="p" xmlns:r="r">
          <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
          <p:sldSz cx="12192000" cy="6858000"/>
          <p:embeddedFontLst>
            <p:embeddedFont><p:font typeface="Commissioner SemiBold"/><p:regular r:id="rF1"/><p:bold r:id="rF2"/><p:italic r:id="rMissing"/></p:embeddedFont>
            <p:embeddedFont><p:font typeface="Broken"/><p:regular r:id="rF3"/></p:embeddedFont>
            <p:embeddedFont><p:font typeface="Again"/><p:regular r:id="rF1"/></p:embeddedFont>
          </p:embeddedFontLst></p:presentation>"#;
        let rels = br#"<Relationships xmlns="rel">
          <Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/>
          <Relationship Id="rF1" Type="http://x/font" Target="fonts/font1.fntdata"/>
          <Relationship Id="rF2" Type="http://x/font" Target="fonts/font2.fntdata"/>
          <Relationship Id="rF3" Type="http://x/font" Target="fonts/font3.fntdata"/></Relationships>"#;
        let bytes = pptx_with(&[
            ("ppt/presentation.xml", pres),
            ("ppt/_rels/presentation.xml.rels", rels),
            ("ppt/fonts/font1.fntdata", &regular),
            ("ppt/fonts/font2.fntdata", &bold),
            ("ppt/fonts/font3.fntdata", b"garbage"),
        ]);
        let faces: Vec<_> = pptx_fonts(&bytes)
            .into_iter()
            .map(|f| (f.family, f.weight, f.style, f.data))
            .collect();
        assert_eq!(
            faces,
            [
                ("Commissioner SemiBold".to_string(), 400, "normal", vec![0, 1, 0, 0, 1]),
                ("Commissioner SemiBold".to_string(), 700, "normal", b"OTTO\x02".to_vec()),
            ]
        );
        assert!(pptx_fonts(&sample_pptx()).is_empty());
    }
}
