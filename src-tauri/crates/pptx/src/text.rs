//! Text bodies: paragraphs, runs, bullets, spacing, insets and autofit.

use serde_json::{json, Value};

use crate::color::{color_child, Rgba};
use crate::ctx::{n1, num, put, Obj, UsedFont, Walker};
use crate::pkg::{Picture, Rels};
use crate::style::{Bu, Lvl, Spc, StyleEnv};
use crate::xml::XmlNode;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PhKind {
    None,
    Title,
    Body,
    Other,
}

pub(crate) struct BodySpec<'a> {
    pub kind: PhKind,
    /// `a:lstStyle` nodes of the master's placeholder, then the layout's, each with the
    /// relationships of its part.
    pub lists: Vec<(&'a XmlNode, &'a Rels)>,
    /// `a:bodyPr` nodes from the master placeholder down to the slide shape.
    pub body_prs: Vec<&'a XmlNode>,
    /// Defaults from the shape style or table style, below any list style.
    pub base: Lvl,
    pub tx_body: Option<&'a XmlNode>,
}

pub(crate) struct BodyOut {
    pub body: Obj,
    pub has_text: bool,
}

struct RunR {
    text: String,
    lvl: Lvl,
    link: Option<Value>,
}

struct ParaR {
    lvl: Lvl,
    level: usize,
    runs: Vec<RunR>,
    end: Lvl,
}

const LINE: f64 = 1.2;

fn wingdings(c: &str, font: Option<&str>) -> Option<String> {
    let f = font?.to_ascii_lowercase();
    if f.contains("wingdings") {
        let m = match c {
            "§" | "\u{f0a7}" => "▪",
            "Ø" | "\u{f0d8}" => "➢",
            "ü" | "\u{f0fc}" => "✓",
            "q" | "\u{f071}" => "❑",
            "v" | "\u{f076}" => "❖",
            "n" | "\u{f06e}" => "■",
            "l" | "\u{f06c}" => "●",
            "o" | "\u{f06f}" => "○",
            "p" => "□",
            "á" => "⇨",
            "è" | "\u{f0e8}" => "➔",
            "þ" => "☑",
            "x" => "✗",
            "u" | "s" => "◆",
            _ => "•",
        };
        return Some(m.to_string());
    }
    if f.contains("symbol") {
        return Some(
            match c {
                "·" | "\u{f0b7}" => "•",
                "o" => "○",
                "§" => "▪",
                "-" => "–",
                other => other,
            }
            .to_string(),
        );
    }
    None
}

fn hyperlink(w: &Walker, rpr: &XmlNode) -> Option<Value> {
    let h = rpr.child("a:hlinkClick")?;
    let id = h.attr("r:id").filter(|s| !s.is_empty());
    if h.attr("action").is_some_and(|a| a.contains("hlinksldjump")) {
        let target = w.rels().path(id?)?;
        let idx = w.deck.slide_paths.iter().position(|p| p == target)?;
        return Some(json!({ "slide": idx }));
    }
    let id = id?;
    let url = w.rels().external_target(id)?;
    if url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:") {
        Some(json!({ "url": url }))
    } else {
        None
    }
}

fn read_paragraph(w: &Walker, env: &StyleEnv, chain: &[Lvl; 9], p: &XmlNode) -> ParaR {
    let ppr = p.child("a:pPr");
    let level = ppr
        .and_then(|n| n.attr_f("lvl"))
        .map_or(0, |v| (v.max(0.0) as usize).min(8));
    let mut lvl = chain[level].clone();
    if let Some(n) = ppr {
        lvl.over(&env.ppr(n, w.rels()));
    }
    let mut runs = Vec::new();
    // Breaks and tabs with no style of their own, which take the text around them.
    let mut bare: Vec<usize> = Vec::new();
    for c in &p.children {
        match c.name.as_str() {
            "a:r" | "a:fld" => {
                let mut rl = lvl.clone();
                let mut link = None;
                if let Some(rpr) = c.child("a:rPr") {
                    env.rpr(rpr, &mut rl);
                    link = hyperlink(w, rpr);
                    if link.is_some() {
                        if let Some(h) = w.color.theme.colors.get("hlink") {
                            if rpr.child("a:solidFill").is_none() {
                                rl.color = Some(format!("#{}", h.to_lowercase()));
                            }
                        }
                        if rl.u.is_none() {
                            rl.u = Some(true);
                        }
                    }
                }
                let raw = c.child("a:t").map_or("", |t| t.text.as_str());
                let mut text = if c.name == "a:fld" && c.attr("type") == Some("slidenum") {
                    w.slide_no.to_string()
                } else {
                    raw.to_string()
                };
                if rl.caps == Some(true) {
                    text = text.to_uppercase();
                }
                runs.push(RunR {
                    text,
                    lvl: rl,
                    link,
                });
            }
            "a:br" | "a:tab" => {
                let mut rl = lvl.clone();
                match c.child("a:rPr") {
                    Some(rpr) => env.rpr(rpr, &mut rl),
                    None => bare.push(runs.len()),
                }
                runs.push(RunR {
                    text: if c.name == "a:tab" { "    " } else { "\n" }.into(),
                    lvl: rl,
                    link: None,
                });
            }
            _ => {}
        }
    }
    for &i in &bare {
        let near = runs[..i]
            .iter()
            .rev()
            .chain(runs[i + 1..].iter())
            .find(|r| !bare_text(&r.text))
            .map(|r| r.lvl.clone());
        if let Some(l) = near {
            runs[i].lvl = l;
            runs[i].link = None;
        }
    }
    let mut end = lvl.clone();
    if let Some(e) = p.child("a:endParaRPr") {
        env.rpr(e, &mut end);
    }
    ParaR {
        lvl,
        level,
        runs,
        end,
    }
}

fn bare_text(t: &str) -> bool {
    t == "\n" || t == "    "
}

/// How the words fit their box: Hark's name for it, the font scale and how much
/// of the line spacing is taken off.
fn fit_of(spec: &BodySpec) -> (Option<&'static str>, f64, f64) {
    for bp in spec.body_prs.iter().rev() {
        if let Some(n) = bp.child("a:normAutofit") {
            let scale = n.attr_f("fontScale").map_or(1.0, |v| v / 100_000.0);
            let red = n.attr_f("lnSpcReduction").map_or(0.0, |v| v / 100_000.0);
            return (Some("shrink"), scale, red);
        }
        if bp.child("a:spAutoFit").is_some() {
            return (Some("grow"), 1.0, 0.0);
        }
        if bp.child("a:noAutofit").is_some() {
            return (None, 1.0, 0.0);
        }
    }
    (None, 1.0, 0.0)
}

fn body_attr<'a>(spec: &BodySpec<'a>, name: &str) -> Option<&'a str> {
    spec.body_prs.iter().rev().find_map(|b| b.attr(name))
}

/// The nine levels a body starts from: the deck's defaults, the master's text
/// style for this kind of box, the shape's own style, then every list style from
/// the master placeholder down to the box.
fn style_chain(w: &Walker, env: &StyleEnv, spec: &BodySpec) -> [Lvl; 9] {
    let mut chain: [Lvl; 9] = Default::default();
    if let Some((d, rels)) = w.deck.default_text {
        env.apply_list(&mut chain, d, rels);
    }
    let style_name = match spec.kind {
        PhKind::Title => Some("p:titleStyle"),
        PhKind::Body => Some("p:bodyStyle"),
        PhKind::Other => Some("p:otherStyle"),
        PhKind::None => None,
    };
    if let (Some(name), Some(master)) = (style_name, w.inherit.master) {
        if let Some(s) = master.xml.path(&["p:txStyles", name]) {
            env.apply_list(&mut chain, s, &master.rels);
        }
    }
    for lvl in &mut chain {
        lvl.over(&spec.base);
    }
    for (l, rels) in &spec.lists {
        env.apply_list(&mut chain, l, rels);
    }
    if let Some(l) = spec.tx_body.and_then(|tx| tx.child("a:lstStyle")) {
        env.apply_list(&mut chain, l, w.rels());
    }
    chain
}

fn align_of(l: &Lvl) -> &'static str {
    match l.algn.as_deref() {
        Some("ctr") => "center",
        Some("r") => "right",
        Some("just" | "justLow" | "dist" | "thaiDist") => "justify",
        _ => "left",
    }
}

/// How one run looks once every default is filled in, sizes in design px.
struct Look {
    font: String,
    size: f64,
    bold: bool,
    italic: bool,
    underline: bool,
    color: String,
    spacing: f64,
}

/// Turns points and font units into design px for one box.
struct Scale {
    pt: f64,
    k: f64,
    font: f64,
    line_cut: f64,
    /// The theme's body font, for words that name none.
    theme_font: String,
}

impl Scale {
    fn size_pt(&self, l: &Lvl) -> f64 {
        l.sz.unwrap_or(18.0) * self.font
    }

    fn look(&self, l: &Lvl) -> Look {
        Look {
            font: l.font.clone().unwrap_or_else(|| self.theme_font.clone()),
            size: self.size_pt(l) * self.pt,
            bold: l.b.unwrap_or(false),
            italic: l.i.unwrap_or(false),
            underline: l.u.unwrap_or(false),
            color: l.color.clone().unwrap_or_else(|| "#000000".into()),
            spacing: l.spc.unwrap_or(0.0) * self.pt,
        }
    }

    /// The line height, and whether it's an exact one rather than a multiple.
    fn line(&self, l: &Lvl) -> (Value, bool) {
        match &l.ln_spc {
            Some(Spc::Pct(p)) => (num(((p - self.line_cut).max(0.5)) * LINE, 3), false),
            Some(Spc::Pts(p)) => (json!({ "px": n1(p * self.pt * self.font) }), true),
            None => (num(LINE, 3), false),
        }
    }

    /// The space over or under a paragraph whose first words are `size_pt` tall.
    fn space(&self, s: Option<&Spc>, size_pt: f64) -> f64 {
        let px = match s {
            Some(Spc::Pct(v)) => v * size_pt * self.pt * LINE,
            Some(Spc::Pts(v)) => v * self.pt,
            None => 0.0,
        };
        px * if self.font < 1.0 { self.font } else { 1.0 }
    }
}

/// What the box says once, so its paragraphs and runs only carry differences.
struct BoxLook {
    look: Look,
    align: &'static str,
    line_height: Value,
}

/// The fields of one run that differ from the box.
fn run_json(r: &RunR, look: &Look, of_box: &Look) -> Value {
    let mut ro = Obj::new();
    put(&mut ro, "text", r.text.clone());
    if look.font != of_box.font {
        put(&mut ro, "fontFamily", look.font.clone());
    }
    if (look.size - of_box.size).abs() > 0.05 {
        put(&mut ro, "fontSize", n1(look.size));
    }
    if look.bold != of_box.bold {
        put(&mut ro, "fontWeight", weight(look.bold));
    }
    if look.color != of_box.color {
        put(&mut ro, "color", look.color.clone());
    }
    if look.italic != of_box.italic {
        put(&mut ro, "italic", look.italic);
    }
    if look.underline != of_box.underline {
        put(&mut ro, "underline", look.underline);
    }
    if (look.spacing - of_box.spacing).abs() > 0.05 {
        put(&mut ro, "letterSpacing", n1(look.spacing));
    }
    if r.lvl.strike == Some(true) {
        put(&mut ro, "strike", true);
    }
    if let Some(b) = r.lvl.baseline.filter(|b| b.abs() > 0.1) {
        put(&mut ro, "baseline", num(b, 1));
    }
    if let Some(h) = &r.lvl.highlight {
        put(&mut ro, "highlight", h.clone());
    }
    if let Some(l) = &r.link {
        put(&mut ro, "link", l.clone());
    }
    Value::Object(ro)
}

fn weight(bold: bool) -> i32 {
    if bold {
        700
    } else {
        400
    }
}

/// Notes the font some words are set in, for the report.
fn note_font(w: &mut Walker, look: &Look, text: &str) {
    if !text.is_empty() && text != "\n" {
        w.fonts.insert(UsedFont {
            family: look.font.clone(),
            bold: look.bold,
            italic: look.italic,
        });
    }
}

/// The runs of a paragraph, or one empty run that keeps an empty line's height.
fn runs_json(w: &mut Walker, scale: &Scale, p: &ParaR, of_box: &Look) -> Value {
    if p.runs.is_empty() {
        let mut ro = Obj::new();
        put(&mut ro, "text", "");
        let sz = scale.size_pt(&p.end) * scale.pt;
        if (sz - of_box.size).abs() > 0.05 {
            put(&mut ro, "fontSize", n1(sz));
        }
        return json!([ro]);
    }
    p.runs
        .iter()
        .map(|r| {
            let look = scale.look(&r.lvl);
            note_font(w, &look, &r.text);
            run_json(r, &look, of_box)
        })
        .collect()
}

/// A paragraph's own size, alignment, line height, spacing and indent, where
/// they differ from the box.
fn put_layout(po: &mut Obj, scale: &Scale, p: &ParaR, of_box: &BoxLook) {
    // A paragraph smaller than the box says so, or its line stays box height.
    let tallest = p
        .runs
        .iter()
        .map(|r| scale.size_pt(&r.lvl))
        .reduce(f64::max)
        .unwrap_or_else(|| scale.size_pt(&p.end))
        * scale.pt;
    if tallest < of_box.look.size - 0.05 {
        put(po, "fontSize", n1(tallest));
    }
    let align = align_of(&p.lvl);
    if align != of_box.align {
        put(po, "align", align);
    }
    let (line_height, _) = scale.line(&p.lvl);
    if line_height != of_box.line_height {
        put(po, "lineHeight", line_height);
    }
    let first_size = scale.size_pt(p.runs.first().map_or(&p.end, |r| &r.lvl));
    let before = scale.space(p.lvl.spc_bef.as_ref(), first_size);
    let after = scale.space(p.lvl.spc_aft.as_ref(), first_size);
    if before > 0.05 {
        put(po, "spaceBefore", n1(before));
    }
    if after > 0.05 {
        put(po, "spaceAfter", n1(after));
    }
    if p.level > 0 {
        put(po, "level", p.level);
    }
    let margin = p.lvl.mar_l.unwrap_or(0.0) * scale.k;
    let indent = p.lvl.indent.unwrap_or(0.0) * scale.k;
    if margin.abs() > 0.05 {
        put(po, "indent", n1(margin));
    }
    if indent.abs() > 0.05 {
        put(po, "hanging", n1(indent));
    }
}

/// The bullet, number or picture in front of a paragraph. None when its picture is lost.
fn put_bullet(w: &Walker, po: &mut Obj, lvl: &Lvl) {
    let mut b = Obj::new();
    let list = match &lvl.bu {
        Some(Bu::Char(c)) => {
            let mapped = wingdings(c, lvl.bu_font.as_deref());
            if mapped.is_none() {
                if let Some(f) = &lvl.bu_font {
                    put(&mut b, "font", f.clone());
                }
            }
            put(&mut b, "char", mapped.unwrap_or_else(|| c.clone()));
            "bullet"
        }
        Some(Bu::Auto(kind, start)) => {
            put(&mut b, "auto", kind.clone());
            if *start > 1 {
                put(&mut b, "start", *start);
            }
            "number"
        }
        Some(Bu::Blip(picture)) => {
            let Some(path) = w.held(picture) else {
                return;
            };
            put(&mut b, "image", w.deck.media.image(path, None, 64.0, 64.0));
            "bullet"
        }
        Some(Bu::None) | None => return,
    };
    if let Some(c) = &lvl.bu_clr {
        put(&mut b, "color", c.clone());
    }
    if let Some(s) = lvl.bu_sz.filter(|s| (s - 1.0).abs() > 0.01) {
        put(&mut b, "size", num(s, 3));
    }
    put(po, "list", list);
    put(po, "bullet", Value::Object(b));
}

/// Where the words sit in the box: anchor, insets, columns and direction.
fn put_box(body: &mut Obj, spec: &BodySpec, k: f64) {
    let anchor = match body_attr(spec, "anchor") {
        Some("ctr") => "middle",
        Some("b") => "bottom",
        _ => "top",
    };
    put(body, "vAlign", anchor);
    let emu = |name: &str| body_attr(spec, name).and_then(|v| v.parse::<f64>().ok());
    let inset = |name: &str, dflt: f64| n1(emu(name).unwrap_or(dflt) * k);
    // Always written: a plain text element reads a missing inset as none, so
    // leaving out PowerPoint's default would push its words to the edge.
    put(
        body,
        "inset",
        json!({
            "l": inset("lIns", 91_440.0),
            "t": inset("tIns", 45_720.0),
            "r": inset("rIns", 91_440.0),
            "b": inset("bIns", 45_720.0),
        }),
    );
    let columns = body_attr(spec, "numCol").and_then(|v| v.parse::<u32>().ok());
    if let Some(count) = columns.filter(|c| *c > 1) {
        let gap = emu("spcCol").unwrap_or(0.0) * k;
        put(body, "columns", json!({"count": count, "gap": n1(gap)}));
    }
    match body_attr(spec, "vert") {
        Some("vert" | "eaVert" | "wordArtVert" | "mongolianVert") => {
            put(body, "vertical", "vert");
        }
        Some("vert270") => put(body, "vertical", "vert270"),
        _ => {}
    }
}

/// The styling every run shares unless it says otherwise.
fn put_look(body: &mut Obj, of_box: BoxLook, first: Lvl) {
    let look = of_box.look;
    put(body, "fontFamily", look.font);
    put(body, "fontSize", n1(look.size));
    put(body, "fontWeight", weight(look.bold));
    put(body, "color", look.color);
    put(body, "italic", look.italic);
    put(body, "underline", look.underline);
    put(body, "align", of_box.align);
    put(body, "lineHeight", of_box.line_height);
    put(body, "letterSpacing", n1(look.spacing));
    if first.shadow.is_none() {
        if let Some(g) = first.glow {
            put(body, "effect", g);
        }
    }
    put(body, "shadow", first.shadow);
    put(body, "outline", first.outline);
}

fn is_warped(spec: &BodySpec) -> bool {
    spec.body_prs.iter().any(|b| {
        b.child("a:prstTxWarp")
            .and_then(|n| n.attr("prst"))
            .is_some_and(|p| p != "textNoShape")
    })
}

/// Whether PowerPoint would put today's date or time in the text.
fn has_live_date(spec: &BodySpec) -> bool {
    spec.tx_body
        .iter()
        .flat_map(|tx| tx.children_named("a:p"))
        .flat_map(|p| p.children_named("a:fld"))
        .filter(|f| f.attr("type").is_some_and(|t| t.starts_with("datetime")))
        .any(|f| f.child("a:t").is_some_and(|t| !t.text.trim().is_empty()))
}

pub(crate) fn build_body(w: &mut Walker, spec: &BodySpec) -> BodyOut {
    let env = StyleEnv {
        color: w.color,
        k: w.deck.k,
    };
    let chain = style_chain(w, &env, spec);
    let paras: Vec<ParaR> = spec
        .tx_body
        .iter()
        .flat_map(|tx| tx.children_named("a:p"))
        .map(|p| read_paragraph(w, &env, &chain, p))
        .collect();
    let (fit, font_scale, line_cut) = fit_of(spec);
    let scale = Scale {
        pt: w.pt(),
        k: w.deck.k,
        font: font_scale,
        line_cut,
        theme_font: w.color.theme.minor.clone(),
    };

    // Box defaults come from the first run that has text, else the first paragraph.
    let with_text = paras
        .iter()
        .flat_map(|p| p.runs.iter())
        .find(|r| !r.text.trim().is_empty());
    let has_text = with_text.is_some();
    let first: Lvl = with_text
        .map(|r| &r.lvl)
        .or_else(|| paras.first().map(|p| &p.end))
        .unwrap_or(&chain[0])
        .clone();
    let first_para = paras.first().map_or(&chain[0], |p| &p.lvl);
    let of_box = BoxLook {
        look: scale.look(&first),
        align: align_of(first_para),
        // The box default is always a multiple; exact spacing stays on each paragraph.
        line_height: match scale.line(first_para) {
            (v, false) => v,
            (_, true) => num(LINE, 3),
        },
    };

    let mut texts: Vec<String> = Vec::with_capacity(paras.len());
    let mut out_paras: Vec<Value> = Vec::with_capacity(paras.len());
    let mut lost: Vec<&Picture> = Vec::new();
    for p in &paras {
        let mut po = Obj::new();
        put(&mut po, "runs", runs_json(w, &scale, p, &of_box.look));
        put_layout(&mut po, &scale, p, &of_box);
        let text: String = p.runs.iter().map(|r| r.text.as_str()).collect();
        if !text.trim().is_empty() {
            put_bullet(w, &mut po, &p.lvl);
            if let Some(Bu::Blip(picture)) = &p.lvl.bu {
                if w.held(picture).is_none() && !lost.contains(&picture) {
                    lost.push(picture);
                }
            }
        }
        texts.push(text);
        out_paras.push(Value::Object(po));
    }

    // One line for the whole list, not one for each point.
    for picture in lost {
        w.lost_picture(
            picture,
            "The picture used as a bullet is missing from the deck, so it was left out.",
        );
    }

    let mut body = Obj::new();
    put(&mut body, "text", texts.join("\n"));
    if !out_paras.is_empty() {
        put(&mut body, "paragraphs", Value::Array(out_paras));
    }
    put_look(&mut body, of_box, first);
    if let Some(f) = fit {
        put(&mut body, "fit", f);
    }
    put_box(&mut body, spec, scale.k);
    if has_text && is_warped(spec) {
        w.issue("wordart", None, "Warped text is shown as plain text.");
    }
    if has_live_date(spec) {
        w.issue("date-fixed", None, "A date that updates itself stays as it was saved.");
    }
    BodyOut { body, has_text }
}

/// The first colour inside a `p:style` child such as `a:fontRef`.
pub(crate) fn style_child_color(w: &Walker, style: Option<&XmlNode>, name: &str) -> Option<String> {
    let c = color_child(style?.child(name)?)?;
    w.color.resolve(c, None).map(Rgba::hex)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::color::tests::cx;
    use crate::color::ColorCx;
    use crate::ctx::DeckCx;
    use crate::media::MediaTable;
    use crate::pkg::Package;
    use crate::table::TableStyles;
    use crate::xml::parse_xml;

    pub(crate) fn with_walker<R>(f: impl FnOnce(&mut Walker) -> R) -> R {
        with_colours(&cx(), f)
    }

    /// The same, in a deck with other theme colours and styles.
    pub(crate) fn with_colours<R>(color: &ColorCx, f: impl FnOnce(&mut Walker) -> R) -> R {
        let zip = crate::tests::tiny_zip();
        let pkg = Package::open(&zip).unwrap();
        let deck = DeckCx {
            pkg: &pkg,
            media: MediaTable::default(),
            k: 1.0 / 6350.0,
            w: 1920.0,
            h: 1080.0,
            default_text: None,
            tables: TableStyles::default(),
            slide_paths: vec![
                "ppt/slides/slide1.xml".into(),
                "ppt/slides/slide2.xml".into(),
            ],
            id_prefix: String::new(),
        };
        let rels = Rels::default();
        let mut w = Walker::new(&deck, color, &rels, 1, 3);
        f(&mut w)
    }

    fn body(xml: &str, lists: &[&str], bps: &[&str]) -> BodyOut {
        let tx = parse_xml(xml.as_bytes()).unwrap();
        let lists: Vec<XmlNode> = lists
            .iter()
            .map(|s| parse_xml(s.as_bytes()).unwrap())
            .collect();
        let bps: Vec<XmlNode> = bps
            .iter()
            .map(|s| parse_xml(s.as_bytes()).unwrap())
            .collect();
        let rels = Rels::default();
        with_walker(|w| {
            build_body(
                w,
                &BodySpec {
                    kind: PhKind::Body,
                    lists: lists.iter().map(|l| (l, &rels)).collect(),
                    body_prs: bps.iter().collect(),
                    base: Lvl::default(),
                    tx_body: Some(&tx),
                },
            )
        })
    }

    #[test]
    fn a_date_that_updates_itself_is_kept_and_told() {
        let told = |field: &str| {
            let xml = format!("<p:txBody><a:p>{field}</a:p></p:txBody>");
            let tx = parse_xml(xml.as_bytes()).unwrap();
            with_walker(|w| {
                let out = build_body(
                    w,
                    &BodySpec {
                        kind: PhKind::Other,
                        lists: Vec::new(),
                        body_prs: Vec::new(),
                        base: Lvl::default(),
                        tx_body: Some(&tx),
                    },
                );
                let codes: Vec<_> = w.issues.iter().map(|i| i.code.clone()).collect();
                (out.body["text"].clone(), codes)
            })
        };
        for kind in ["datetime1", "datetimeFigureOut"] {
            let (text, codes) = told(&format!(
                r#"<a:fld type="{kind}"><a:t>12/20/2026</a:t></a:fld><a:fld type="{kind}"><a:t>Sunday</a:t></a:fld>"#
            ));
            assert_eq!(text, "12/20/2026Sunday");
            assert_eq!(codes, ["date-fixed"], "{kind}");
        }
        assert!(told(r#"<a:fld type="slidenum"><a:t>9</a:t></a:fld>"#).1.is_empty());
        assert!(told(r#"<a:fld type="datetime1"><a:t> </a:t></a:fld>"#).1.is_empty());
        assert!(told("<a:r><a:t>12/20/2026</a:t></a:r>").1.is_empty());
    }

    #[test]
    fn spacing_indent_and_bullets() {
        let out = body(
            r#"<p:txBody><a:bodyPr/><a:p><a:pPr marL="342900" indent="-342900"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc>
            <a:spcBef><a:spcPts val="600"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/></a:pPr>
            <a:r><a:rPr sz="1600"/><a:t>One</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[],
        );
        assert_eq!(out.body["fontSize"], 32);
        let p = &out.body["paragraphs"][0];
        assert_eq!(p["indent"], 54);
        assert_eq!(p["hanging"], -54);
        assert_eq!(p["spaceBefore"], 12);
        assert_eq!(p["list"], "bullet");
        assert_eq!(p["bullet"]["char"], "•");
        assert_eq!(out.body["lineHeight"].as_f64().unwrap(), 1.08);
    }

    #[test]
    fn a_numbered_list_keeps_where_it_starts() {
        let item = |start: &str| {
            format!(
                r#"<a:p><a:pPr><a:buAutoNum type="arabicPeriod" {start}/></a:pPr><a:r><a:t>x</a:t></a:r></a:p>"#
            )
        };
        let items = item("") + &item(r#"startAt="1""#) + &item(r#"startAt="2""#);
        let out = body(&format!("<p:txBody>{items}</p:txBody>"), &[], &[]);
        let starts: Vec<&Value> = out.body["paragraphs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| &p["bullet"]["start"])
            .collect();
        assert_eq!(starts, [&Value::Null, &Value::Null, &json!(2)]);
    }

    #[test]
    fn small_gaps_between_paragraphs_are_kept() {
        let out = body(
            r#"<p:txBody><a:p><a:pPr><a:spcBef><a:spcPts val="50"/></a:spcBef><a:spcAft><a:spcPts val="25"/></a:spcAft></a:pPr><a:r><a:t>x</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[],
        );
        let p = &out.body["paragraphs"][0];
        assert_eq!(
            (&p["spaceBefore"], &p["spaceAfter"]),
            (&json!(1), &json!(0.5))
        );
    }

    /// The bullet in front of a line with these paragraph settings.
    fn bullet(settings: &str) -> Value {
        let xml = format!("<p:txBody><a:p><a:pPr>{settings}</a:pPr><a:r><a:t>x</a:t></a:r></a:p></p:txBody>");
        body(&xml, &[], &[]).body["paragraphs"][0]["bullet"].clone()
    }

    #[test]
    fn a_bullet_from_a_symbol_font_becomes_the_shape_it_drew() {
        let drawn = |font: &str, c: &str| {
            let b = bullet(&format!(r#"<a:buFont typeface="{font}"/><a:buChar char="{c}"/>"#));
            (b["char"].as_str().unwrap().to_string(), b.get("font").is_some())
        };
        for (chars, shape) in [
            ("§\u{f0a7}", "▪"),
            ("Ø\u{f0d8}", "➢"),
            ("ü\u{f0fc}", "✓"),
            ("q\u{f071}", "❑"),
            ("v\u{f076}", "❖"),
            ("n\u{f06e}", "■"),
            ("l\u{f06c}", "●"),
            ("o\u{f06f}", "○"),
            ("p", "□"),
            ("á", "⇨"),
            ("è\u{f0e8}", "➔"),
            ("þ", "☑"),
            ("x", "✗"),
            ("us", "◆"),
            ("Z", "•"),
        ] {
            for c in chars.chars() {
                assert_eq!(drawn("Wingdings", &c.to_string()), (shape.into(), false), "{c:?}");
            }
        }
        for (c, shape) in [("·", "•"), ("\u{f0b7}", "•"), ("o", "○"), ("§", "▪"), ("-", "–"), ("+", "+")] {
            assert_eq!(drawn("Symbol", c), (shape.into(), false), "{c:?}");
        }
        // Any other font draws its own, so its name is kept.
        assert_eq!(drawn("Courier New", "o"), ("o".into(), true));
    }

    #[test]
    fn a_bullet_keeps_its_own_size_and_colour_and_none_is_none() {
        let own = bullet(
            r#"<a:buClr><a:srgbClr val="FF0000"/></a:buClr><a:buSzPct val="80000"/><a:buChar char="*"/>"#,
        );
        assert_eq!(own, json!({"char": "*", "color": "#ff0000", "size": 0.8}));
        assert_eq!(bullet(r#"<a:buSzPct val="100000"/><a:buChar char="*"/>"#), json!({"char": "*"}));
        assert_eq!(bullet("<a:buNone/>"), Value::Null);
    }

    #[test]
    fn words_line_up_and_turn_the_way_the_file_says() {
        let look = |align: &str, settings: &str| {
            let xml = format!("<p:txBody><a:p><a:pPr {align}/><a:r><a:t>x</a:t></a:r></a:p></p:txBody>");
            body(&xml, &[], &[&format!("<a:bodyPr {settings}/>")]).body
        };
        for (names, side) in [("l", "left"), ("ctr", "center"), ("r", "right"), ("just justLow dist thaiDist", "justify")] {
            for name in names.split(' ') {
                assert_eq!(look(&format!(r#"algn="{name}""#), "")["align"], side, "{name}");
            }
        }
        for (name, place) in [("t", "top"), ("ctr", "middle"), ("b", "bottom")] {
            assert_eq!(look("", &format!(r#"anchor="{name}""#))["vAlign"], place, "{name}");
        }
        assert_eq!(look("", "")["vAlign"], "top");
        for name in ["vert", "eaVert", "wordArtVert", "mongolianVert"] {
            assert_eq!(look("", &format!(r#"vert="{name}""#))["vertical"], "vert", "{name}");
        }
        assert_eq!(look("", r#"vert="vert270""#)["vertical"], "vert270");
        assert!(look("", r#"vert="horz""#).get("vertical").is_none());
    }

    #[test]
    fn exact_line_spacing_and_the_gap_between_letters_are_kept() {
        let out = body(
            r#"<p:txBody><a:p><a:pPr><a:lnSpc><a:spcPts val="2400"/></a:lnSpc></a:pPr><a:r><a:rPr spc="300"/><a:t>x</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[],
        );
        assert_eq!(out.body["paragraphs"][0]["lineHeight"], json!({"px": 48}));
        assert_eq!(out.body["lineHeight"].as_f64().unwrap(), 1.2);
        assert_eq!(out.body["letterSpacing"], 6);
    }

    #[test]
    fn insets_anchor_and_columns() {
        let out = body(
            r"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>",
            &[],
            &[r#"<a:bodyPr anchor="ctr" lIns="0" rIns="0" numCol="2" spcCol="127000"/>"#],
        );
        assert_eq!(out.body["vAlign"], "middle");
        assert_eq!(out.body["inset"]["l"], 0);
        assert_eq!(out.body["inset"]["t"], 7.2);
        assert_eq!(out.body["columns"]["count"], 2);
        assert_eq!(out.body["columns"]["gap"], 20);
    }

    #[test]
    fn autofit_scales_sizes_and_line_height() {
        let out = body(
            r#"<p:txBody><a:p><a:pPr><a:lnSpc><a:spcPct val="100000"/></a:lnSpc></a:pPr><a:r><a:rPr sz="2000"/><a:t>x</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[r#"<a:bodyPr><a:normAutofit fontScale="50000" lnSpcReduction="20000"/></a:bodyPr>"#],
        );
        assert_eq!(out.body["fontSize"], 20);
        assert_eq!(out.body["fit"], "shrink");
        assert_eq!(out.body["lineHeight"].as_f64().unwrap(), 0.96);
        let grow = body(
            r"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>",
            &[],
            &[r"<a:bodyPr><a:spAutoFit/></a:bodyPr>"],
        );
        assert_eq!(grow.body["fit"], "grow");
        let plain = body(
            r"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>",
            &[],
            &[r"<a:bodyPr><a:normAutofit/></a:bodyPr>"],
        );
        assert_eq!(plain.body["fit"], "shrink");
        // The slide's own box has the last word over its layout's.
        let off = body(
            r"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>",
            &[],
            &[
                r#"<a:bodyPr><a:normAutofit fontScale="50000"/></a:bodyPr>"#,
                r"<a:bodyPr><a:noAutofit/></a:bodyPr>",
            ],
        );
        assert!(off.body.get("fit").is_none());
        assert_eq!(off.body["fontSize"], 36);
    }

    #[test]
    fn list_styles_feed_paragraph_levels() {
        let out = body(
            r#"<p:txBody><a:p><a:pPr lvl="1"/><a:r><a:t>deep</a:t></a:r></a:p></p:txBody>"#,
            &[
                r#"<a:lstStyle><a:lvl2pPr marL="685800"><a:defRPr sz="2400" b="1"/></a:lvl2pPr></a:lstStyle>"#,
            ],
            &[],
        );
        assert_eq!(out.body["fontSize"], 48);
        assert_eq!(out.body["fontWeight"], 700);
        assert_eq!(out.body["paragraphs"][0]["level"], 1);
        assert_eq!(out.body["paragraphs"][0]["indent"], 108);
    }

    #[test]
    fn runs_keep_only_what_differs() {
        let out = body(
            r#"<p:txBody><a:p><a:r><a:rPr sz="1800"/><a:t>a </a:t></a:r>
            <a:r><a:rPr sz="1800" b="1" strike="sngStrike" baseline="30000"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>b</a:t></a:r>
            <a:br/><a:fld type="slidenum"><a:t>9</a:t></a:fld></a:p></p:txBody>"#,
            &[],
            &[],
        );
        let runs = out.body["paragraphs"][0]["runs"].as_array().unwrap();
        assert!(runs[0].get("color").is_none());
        assert_eq!(runs[1]["fontWeight"], 700);
        assert_eq!(runs[1]["color"], "#ff0000");
        assert_eq!(runs[1]["strike"], true);
        assert_eq!(runs[1]["baseline"], 30);
        assert_eq!(runs[2]["text"], "\n");
        assert_eq!(runs[3]["text"], "3");
    }

    #[test]
    fn warped_text_is_flagged() {
        let tx = parse_xml(br"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>").unwrap();
        let bp = parse_xml(br#"<a:bodyPr><a:prstTxWarp prst="textArchUp"/></a:bodyPr>"#).unwrap();
        with_walker(|w| {
            build_body(
                w,
                &BodySpec {
                    kind: PhKind::None,
                    lists: vec![],
                    body_prs: vec![&bp],
                    base: Lvl::default(),
                    tx_body: Some(&tx),
                },
            );
            assert_eq!(w.issues[0].code, "wordart");
        });
    }
}
