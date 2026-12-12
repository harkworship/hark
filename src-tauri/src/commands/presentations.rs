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

use std::collections::HashMap;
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

/// A parsed XML element. Names keep their namespace prefix as written, such as
/// `"p:sp"` or `"a:off"`. PowerPoint always uses the standard `p:`, `a:` and
/// `r:` prefixes, so matching the prefixed name is simpler than resolving URIs.
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<XmlNode>,
    text: String,
}

impl XmlNode {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.name == name)
    }

    fn descendant(&self, name: &str) -> Option<&XmlNode> {
        for c in &self.children {
            if c.name == name {
                return Some(c);
            }
            if let Some(d) = c.descendant(name) {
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

fn read_entry(zip: &mut Zip, name: &str) -> Result<Vec<u8>, String> {
    let mut f = zip.by_name(name).map_err(|e| format!("{name}: {e}"))?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn read_entry_opt(zip: &mut Zip, name: &str) -> Result<Option<Vec<u8>>, String> {
    match zip.by_name(name) {
        Ok(mut f) => {
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(Some(buf))
        }
        Err(ZipError::FileNotFound) => Ok(None),
        Err(e) => Err(format!("{name}: {e}")),
    }
}

/// Read and parse an XML part. Returns `None` if it's missing.
fn read_xml_opt(zip: &mut Zip, name: &str) -> Result<Option<XmlNode>, String> {
    match read_entry_opt(zip, name)? {
        Some(bytes) => Ok(Some(parse_xml(&bytes)?)),
        None => Ok(None),
    }
}

/// Resolve an OOXML relationship `Target`, which may contain `..`, against the
/// directory of the part that references it. `("ppt/slides", "../media/x.png")`
/// gives `"ppt/media/x.png"`.
fn resolve_rel(base_dir: &str, target: &str) -> String {
    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in target.split('/') {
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
            .find(|(t, _)| t.ends_with(suffix))
            .map(|(_, target)| target.as_str())
    }
}

fn parse_rels(bytes: &[u8]) -> Result<Rels, String> {
    let root = parse_xml(bytes)?;
    let mut rels = Rels::default();
    for r in root.children_named("Relationship") {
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
            c.name.as_str(),
            "a:srgbClr" | "a:schemeClr" | "a:sysClr" | "a:prstClr" | "a:scrgbClr"
        )
    })
}

/// Resolve a color element to a CSS color, `#rrggbb` or `#rrggbbaa`.
fn resolve_color(node: &XmlNode, ctx: &DeckCtx) -> Option<String> {
    let base = match node.name.as_str() {
        "a:srgbClr" => node.attr("val")?.to_uppercase(),
        "a:sysClr" => node
            .attr("lastClr")
            .map(str::to_uppercase)
            .unwrap_or_else(|| sys_default(node.attr("val").unwrap_or("")).to_string()),
        "a:schemeClr" => {
            let key = node.attr("val")?;
            let slot = ctx.clr_map.get(key).map_or(key, String::as_str);
            ctx.clr_scheme
                .get(slot)
                .or_else(|| ctx.clr_scheme.get(key))?
                .trim_start_matches('#')
                .to_uppercase()
        }
        _ => return None, // prstClr/scrgbClr: uncommon, skip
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

/// Map `(type, idx)` to `EmuBox` for every placeholder in a layout or master tree.
fn placeholder_geometry(root: &XmlNode) -> HashMap<(String, String), EmuBox> {
    let mut map = HashMap::new();
    if let Some(tree) = root.descendant("p:spTree") {
        for sp in tree.children_named("p:sp") {
            if let (Some(key), Some(xfrm)) = (ph_key(sp), sp.descendant("a:xfrm")) {
                if let Some(b) = read_xfrm_emu(xfrm) {
                    map.entry(key).or_insert(b);
                }
            }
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
        style.font_size = (sz * 127.0 * ctx.sx).round();
    }
    if let Some(b) = rpr.attr("b") {
        style.font_weight = if b == "1" { 700 } else { 400 };
    }
    if let Some(i) = rpr.attr("i") {
        style.italic = i == "1";
    }
    if let Some(u) = rpr.attr("u") {
        style.underline = u != "none";
    }
    if let Some(spc) = rpr.attr("spc").and_then(parse_f) {
        style.letter_spacing = (spc * 127.0 * ctx.sx).round();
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
fn paragraph_list(ppr: Option<&XmlNode>) -> Option<String> {
    let ppr = ppr?;
    if ppr.child("a:buNone").is_some() {
        return Some("none".into());
    }
    if ppr.child("a:buAutoNum").is_some() {
        return Some("number".into());
    }
    if ppr.child("a:buChar").is_some() {
        return Some("bullet".into());
    }
    None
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
}

/// Resolve a text body into rich paragraphs. `base` is the default for the
/// placeholder or category. The first run sets the box style, so text with one
/// style needs no overrides.
fn parse_txbody(txbody: &XmlNode, base: &Style, base_align: &str, ctx: &DeckCtx) -> ParsedText {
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
    let mut raw: Vec<RawPara> = Vec::new();
    for p in txbody.children_named("a:p") {
        let ppr = p.child("a:pPr");
        let p_defrpr = ppr.and_then(|x| x.child("a:defRPr"));
        let align = ppr
            .and_then(|x| x.attr("algn"))
            .map_or_else(|| base_align.to_string(), map_align);
        let list = paragraph_list(ppr);

        let mut runs: Vec<(String, Style)> = Vec::new();
        for child in &p.children {
            match child.name.as_str() {
                "a:r" | "a:fld" => {
                    let text = child.child("a:t").map(|t| t.text.clone()).unwrap_or_default();
                    if text.is_empty() {
                        continue;
                    }
                    let mut st = base.clone();
                    if let Some(dr) = p_defrpr {
                        apply_rpr(&mut st, dr, ctx);
                    }
                    if let Some(rpr) = child.child("a:rPr") {
                        apply_rpr(&mut st, rpr, ctx);
                    }
                    runs.push((text, st));
                }
                "a:br" => runs.push(("\n".to_string(), base.clone())),
                _ => {}
            }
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
    }
}

// ── Shape, picture and group parsing ─────────────────────────────────────────

/// Geometry for a shape. Uses its own `a:xfrm`, then the matching layout or
/// master placeholder, then a default box.
fn shape_geometry(
    sp: &XmlNode,
    layout_ph: &HashMap<(String, String), EmuBox>,
    master_ph: &HashMap<(String, String), EmuBox>,
) -> EmuBox {
    if let Some(b) = sp.descendant("a:xfrm").and_then(read_xfrm_emu) {
        if b.cx > 0.0 && b.cy > 0.0 {
            return b;
        }
    }
    if let Some(key) = ph_key(sp) {
        if let Some(b) = layout_ph.get(&key).or_else(|| master_ph.get(&key)) {
            return *b;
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

#[allow(clippy::too_many_arguments)]
fn parse_sp(
    sp: &XmlNode,
    xf: Xf,
    z: usize,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    layout_ph: &HashMap<(String, String), EmuBox>,
    master_ph: &HashMap<(String, String), EmuBox>,
) -> Option<Element> {
    let geom = shape_geometry(sp, layout_ph, master_ph);
    let (x, y, w, h, rotation) = xf.to_px(geom, ctx);
    let cat = category_of(sp.descendant("p:ph").and_then(|p| p.attr("type")));
    let (base, base_align) = placeholder_defaults(master, cat, ctx);

    let txbody = sp.descendant("p:txBody");
    let has_text = txbody
        .map(|b| b.children_named("a:p").any(|p| !p_text(p).trim().is_empty()))
        .unwrap_or(false);

    if has_text {
        let pt = parse_txbody(txbody.unwrap(), &base, base_align.as_deref().unwrap_or("left"), ctx);
        let text = pt
            .paragraphs
            .iter()
            .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
        let list = pt
            .paragraphs
            .iter()
            .find_map(|p| p.list.clone())
            .unwrap_or_else(|| "none".into());
        let s = &pt.box_style;
        return Some(Element::Text(TextEl {
            id: new_id(),
            x,
            y,
            w,
            h,
            rotation,
            opacity: 1.0,
            z_index: z as i32,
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
            line_height: 1.2,
            letter_spacing: s.letter_spacing,
            list,
            shadow: None,
            outline: None,
        }));
    }

    // Without text this is a basic shape, and only worth keeping if it has a fill.
    let sppr = sp.descendant("p:spPr")?;
    let prst = sp
        .descendant("a:prstGeom")
        .and_then(|g| g.attr("prst"))
        .unwrap_or("rect");
    let (shape, radius) = match prst {
        "ellipse" => ("ellipse", 0.0),
        "line" | "straightConnector1" => ("line", 0.0),
        "roundRect" => ("rect", 24.0),
        _ => ("rect", 0.0),
    };

    let grad = sppr.child("a:gradFill").and_then(|g| parse_gradient(g, ctx));
    let solid = solid_fill_color(sppr, ctx);
    if grad.is_none() && solid.is_none() {
        return None; // Skip an empty placeholder or a shape with no fill.
    }
    let fill = solid
        .or_else(|| grad.as_ref().and_then(|g| g.stops.first().map(|s| s.color.clone())))
        .unwrap_or_else(|| "#000000".into());
    let stroke = sppr
        .child("a:ln")
        .and_then(|ln| solid_fill_color(ln, ctx))
        .unwrap_or_else(|| fill.clone());
    let stroke_width = sppr
        .child("a:ln")
        .and_then(|ln| ln.attr("w"))
        .and_then(parse_f)
        .map_or(if shape == "line" { 6.0 } else { 0.0 }, |w| {
            (w * ctx.sx).round().max(1.0)
        });

    Some(Element::Shape(ShapeEl {
        id: new_id(),
        x,
        y,
        w,
        h,
        rotation,
        opacity: 1.0,
        z_index: z as i32,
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
    }))
}

fn p_text(p: &XmlNode) -> String {
    let mut s = String::new();
    for r in p.children_named("a:r") {
        if let Some(t) = r.child("a:t") {
            s.push_str(&t.text);
        }
    }
    s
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

/// Walk a shape tree, a slide `p:spTree` or a `p:grpSp`, and flatten the groups.
fn parse_tree(
    tree: &XmlNode,
    xf: Xf,
    out: &mut Vec<Element>,
    ctx: &DeckCtx,
    master: Option<&XmlNode>,
    layout_ph: &HashMap<(String, String), EmuBox>,
    master_ph: &HashMap<(String, String), EmuBox>,
) {
    for child in &tree.children {
        match child.name.as_str() {
            "p:sp" => {
                if let Some(e) = parse_sp(child, xf, out.len(), ctx, master, layout_ph, master_ph) {
                    out.push(e);
                }
            }
            "p:pic" => {
                if let Some(e) = parse_pic(child, xf, out.len(), ctx) {
                    out.push(e);
                }
            }
            "p:cxnSp" => {
                if let Some(e) = parse_cxn(child, xf, out.len(), ctx) {
                    out.push(e);
                }
            }
            "p:grpSp" => {
                parse_tree(child, xf.descend(child), out, ctx, master, layout_ph, master_ph);
            }
            _ => {}
        }
    }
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
    if node.name == "a:blip" {
        if let Some(id) = node.attr("r:embed") {
            out.push(id.to_string());
        }
    }
    for c in &node.children {
        collect_embed_ids(c, out);
    }
}

// ── Theme and context construction ───────────────────────────────────────────

fn build_ctx(theme: Option<&XmlNode>, master: Option<&XmlNode>, sx: f64, sy: f64) -> DeckCtx {
    let mut clr_scheme = HashMap::new();
    let mut font_major = "Calibri Light".to_string();
    let mut font_minor = "Calibri".to_string();

    if let Some(theme_el) = theme.and_then(|t| t.descendant("a:themeElements")) {
        if let Some(scheme) = theme_el.descendant("a:clrScheme") {
            for slot in &scheme.children {
                // Turn a slot name like "a:dk1" into "dk1".
                let key = slot.name.trim_start_matches("a:").to_string();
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

    let pres = parse_xml(&read_entry(&mut zip, "ppt/presentation.xml")?)?;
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

    let pres_rels = read_rels(&mut zip, "ppt/presentation.xml")?;

    let mut slides = Vec::new();
    for rid in rids {
        let Some(target) = pres_rels.target_id(&rid) else {
            continue;
        };
        let slide_path = resolve_rel("ppt", target);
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

        let ctx = build_ctx(theme.as_ref(), master.as_ref(), sx, sy);
        let layout_ph = layout.as_ref().map(placeholder_geometry).unwrap_or_default();
        let master_ph = master.as_ref().map(placeholder_geometry).unwrap_or_default();

        let mut elements = Vec::new();
        if let Some(tree) = slide.descendant("p:spTree") {
            parse_tree(
                tree,
                Xf::IDENTITY,
                &mut elements,
                &ctx,
                master.as_ref(),
                &layout_ph,
                &master_ph,
            );
        }

        // Resolve image placeholders against the slide's media.
        let slide_media = collect_media(&mut zip, &slide, &slide_rels, &slide_dir);
        for el in &mut elements {
            if let Element::Image(img) = el {
                if let Some(embed) = img.src.strip_prefix("rel:") {
                    img.src = slide_media.get(embed).cloned().unwrap_or_default();
                }
            }
        }
        elements.retain(|e| !matches!(e, Element::Image(img) if img.src.is_empty()));

        // Background comes from the slide, then the layout, then the master,
        // each with its own media.
        let background = resolve_background(
            &mut zip,
            &ctx,
            (&slide, &slide_rels, slide_dir.as_str()),
            layout.as_ref().zip(layout_dir.as_ref()).map(|(n, d)| (n, &layout_rels, d.as_str())),
            master.as_ref().zip(master_dir.as_ref()).map(|(n, d)| (n, &master_rels, d.as_str())),
        );

        slides.push(Slide {
            id: new_id(),
            background,
            elements,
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
fn deck_json(root: &Path, bytes: &[u8]) -> Result<String, String> {
    let deck = parse_pptx(bytes)?;
    let mut value = serde_json::to_value(&deck).map_err(|e| e.to_string())?;
    hark_decks::externalize(root, &mut value);
    serde_json::to_string(&value).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_pptx(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    let root = super::decks::root(&app)?;
    super::decks::blocking(move || {
        paths
            .iter()
            .map(|p| {
                let bytes = std::fs::read(p).map_err(|e| format!("read {p}: {e}"))?;
                deck_json(&root, &bytes)
            })
            .collect()
    })
    .await
}

#[derive(Deserialize)]
pub struct PptxUpload {
    name: String,
    /// Base64-encoded file contents.
    data: String,
}

#[tauri::command]
pub async fn import_pptx_bytes(app: tauri::AppHandle, files: Vec<PptxUpload>) -> Result<Vec<String>, String> {
    let root = super::decks::root(&app)?;
    super::decks::blocking(move || {
        files
            .iter()
            .map(|f| {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(f.data.as_bytes())
                    .map_err(|e| format!("decode {}: {e}", f.name))?;
                deck_json(&root, &bytes)
            })
            .collect()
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
}
