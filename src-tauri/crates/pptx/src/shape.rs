//! Shapes, text boxes and connectors.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::color::Rgba;
use crate::ctx::{n1, num, put, Obj, Walker};
use crate::fill::{first_fill, LineSpec, Paint};
use crate::geometry;
use crate::pkg::Rels;
use crate::style::Lvl;
use crate::text::{build_body, style_child_color, BodyOut, BodySpec, PhKind};
use crate::xform::{line_ends, place, read_xfrm, Affine, Frame, Xfrm};
use crate::xml::XmlNode;

/// A see-through fill or line.
const CLEAR: &str = "#00000000";

/// How an element's parent places it.
#[derive(Clone)]
pub(crate) struct Cx {
    pub m: Affine,
    pub group: Option<String>,
    /// What the group paints the shapes that leave their fill to it (`a:grpFill`).
    pub fill: Paint,
    /// Layout and master shapes, which land locked under the slide's own.
    pub decor: bool,
    /// Set when a fallback picture stands in for an object, like an equation.
    pub what: Option<&'static str>,
}

/// A box of the layout or the master, and the relationships of the part it's in.
pub(crate) type BoxOf<'a> = (&'a XmlNode, &'a Rels);

/// What a placeholder inherits from the layout and the master.
#[derive(Clone, Copy, Default)]
pub(crate) struct PhInfo<'a> {
    pub layout: Option<BoxOf<'a>>,
    pub master: Option<BoxOf<'a>>,
    pub kind: Option<PhKind>,
    pub role: Option<&'static str>,
}

pub(crate) fn ph_node(sp: &XmlNode) -> Option<&XmlNode> {
    sp.child("p:nvSpPr")
        .or_else(|| sp.child("p:nvPicPr"))
        .or_else(|| sp.child("p:nvGraphicFramePr"))
        .and_then(|n| n.child("p:nvPr"))
        .and_then(|n| n.child("p:ph"))
}

pub(crate) fn cnvpr(sp: &XmlNode) -> Option<&XmlNode> {
    [
        "p:nvSpPr",
        "p:nvPicPr",
        "p:nvCxnSpPr",
        "p:nvGraphicFramePr",
        "p:nvGrpSpPr",
    ]
    .iter()
    .find_map(|n| sp.child(n))
    .and_then(|n| n.child("p:cNvPr"))
}

/// Made with PowerPoint's Text Box button rather than drawn as a shape.
fn is_text_box(sp: &XmlNode) -> bool {
    sp.path(&["p:nvSpPr", "p:cNvSpPr"])
        .and_then(|n| n.attr_bool("txBox"))
        .unwrap_or(false)
}

fn fmla_value(s: &str) -> Option<f64> {
    s.strip_prefix("val ")?.trim().parse().ok()
}

fn adjust_of(chain: &[&XmlNode]) -> HashMap<String, f64> {
    for sp in chain {
        let Some(av) = sp
            .path(&["p:spPr", "a:prstGeom", "a:avLst"])
            .filter(|a| !a.children.is_empty())
        else {
            continue;
        };
        return av
            .children_named("a:gd")
            .filter_map(|g| Some((g.attr("name")?.to_string(), fmla_value(g.attr("fmla")?)?)))
            .collect();
    }
    HashMap::new()
}

fn first_geom<'a>(chain: &[&'a XmlNode]) -> Option<&'a XmlNode> {
    chain.iter().find_map(|sp| {
        let p = sp.child("p:spPr")?;
        p.child("a:prstGeom").or_else(|| p.child("a:custGeom"))
    })
}

/// A shape's geometry, from the first of the shape, its layout and its master
/// that names one.
struct Geo<'a> {
    node: Option<&'a XmlNode>,
    /// The preset's name, or "rect" for a drawn outline or none at all.
    preset: &'a str,
    adjust: HashMap<String, f64>,
}

/// A box inside a `w` by `h` frame as shares of it: left, top, width, height.
/// `left` and `top` are apart from `r` so a mirrored box keeps its size.
fn shares(left: f64, top: f64, r: [f64; 4], w: f64, h: f64) -> Value {
    json!([
        num(left / w, 4),
        num(top / h, 4),
        num((r[2] - r[0]) / w, 4),
        num((r[3] - r[1]) / h, 4)
    ])
}

/// Whether a box leaves at least half a pixel of its frame uncovered.
fn falls_short(r: [f64; 4], w: f64, h: f64) -> bool {
    r[0] > 0.5 || r[1] > 0.5 || w - r[2] > 0.5 || h - r[3] > 0.5
}

impl<'a> Geo<'a> {
    fn of(chain: &[&'a XmlNode]) -> Self {
        let node = first_geom(chain);
        Self {
            node,
            preset: node
                .filter(|g| g.name == "a:prstGeom")
                .and_then(|g| g.attr("prst"))
                .unwrap_or("rect"),
            adjust: adjust_of(chain),
        }
    }

    fn custom(&self) -> Option<&'a XmlNode> {
        self.node.filter(|g| g.name == "a:custGeom")
    }

    /// Writes how the outline is drawn. False when it's a drawn outline with no
    /// path, which draws nothing but its text.
    fn put_outline(&self, o: &mut Obj, f: &Frame) -> bool {
        let mut shape = "rect";
        let mut radius = 0.0;
        let mut path = None;
        let mut drawn = true;
        if let Some(g) = self.custom() {
            path = geometry::cust_geom_path(g, f.w, f.h);
            drawn = path.is_some();
        } else {
            match self.preset {
                "rect" | "textBox" | "flowChartProcess" => {}
                "roundRect" => {
                    let a = self.adjust.get("adj").copied().unwrap_or(16667.0) / 100_000.0;
                    radius = a.clamp(0.0, 0.5) * f.w.min(f.h);
                    put(o, "preset", "roundRect");
                    put(o, "adjust", json!(self.adjust));
                }
                "ellipse" | "flowChartConnector" => shape = "ellipse",
                other => {
                    path = geometry::preset_path(other, &self.adjust, f.w, f.h);
                    put(o, "preset", other);
                    if !self.adjust.is_empty() {
                        put(o, "adjust", json!(self.adjust));
                    }
                }
            }
        }
        // Only a path is mirrored: a plain rect or ellipse looks the same either way.
        if let Some(p) = path {
            shape = "path";
            put(o, "path", flip_path(&p, f.w, f.h, f.flip_x, f.flip_y));
        }
        put(o, "shape", shape);
        put(o, "radius", n1(radius));
        drawn
    }

    /// PowerPoint stretches a picture over the box a drawn outline takes up,
    /// which can be smaller than the shape's own frame.
    fn picture_box(&self, w: f64, h: f64) -> Option<Value> {
        let b = geometry::cust_geom_bounds(self.custom()?, w, h)?;
        (w > 0.0 && h > 0.0 && b[2] > b[0] && b[3] > b[1] && falls_short(b, w, h))
            .then(|| shares(b[0], b[1], b, w, h))
    }

    /// Words in a star or a cloud sit in the box the preset sets aside for
    /// them, not across the whole frame.
    fn words_box(&self, f: &Frame) -> Option<Value> {
        let (w, h) = (f.w, f.h);
        let r = match self.custom() {
            Some(g) => geometry::cust_geom_text_rect(g, w, h),
            None => geometry::preset_text_rect(self.preset, &self.adjust, w, h),
        }?;
        if !(w > 0.0 && h > 0.0 && falls_short(r, w, h)) {
            return None;
        }
        // The outline is mirrored, and its text box goes with it.
        let left = if f.flip_x { w - r[2] } else { r[0] };
        let top = if f.flip_y { h - r[3] } else { r[1] };
        Some(shares(left, top, r, w, h))
    }
}

/// A line's colour and width, with its dash, ends and shadow when it has them.
fn put_line(o: &mut Obj, line: LineSpec, stroke: String, width: f64, shadow: Option<Value>) {
    put(o, "stroke", stroke);
    put(o, "strokeWidth", n1(width));
    let extras = [
        ("shadow", shadow),
        ("dash", line.dash.map(Value::from)),
        ("lineCap", line.cap.map(Value::from)),
        ("head", line.head),
        ("tail", line.tail),
    ];
    for (key, value) in extras {
        if let Some(v) = value {
            put(o, key, v);
        }
    }
}

/// A flat frame `t` high from `a` to `b`, turned to follow them.
fn line_frame(a: (f64, f64), b: (f64, f64), t: f64) -> Frame {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len = dx.hypot(dy);
    Frame {
        x: f64::midpoint(a.0, b.0) - len / 2.0,
        y: f64::midpoint(a.1, b.1) - t / 2.0,
        w: len,
        h: t,
        rotation: dy.atan2(dx).to_degrees(),
        flip_x: false,
        flip_y: false,
    }
}

/// Mirror absolute SVG path data about the box. Relative commands flip their offsets.
fn flip_path(d: &str, w: f64, h: f64, fx: bool, fy: bool) -> String {
    if !fx && !fy {
        return d.to_string();
    }
    let mut out = String::with_capacity(d.len());
    let mut cmd = ' ';
    let mut tok = String::new();
    let mut toks: Vec<(char, Vec<f64>)> = Vec::new();
    let mut cur: Vec<f64> = Vec::new();
    let flush = |tok: &mut String, cur: &mut Vec<f64>| {
        if let Ok(v) = tok.parse::<f64>() {
            cur.push(v);
        }
        tok.clear();
    };
    for ch in d.chars() {
        if ch.is_ascii_alphabetic() && ch != 'e' && ch != 'E' {
            flush(&mut tok, &mut cur);
            if cmd != ' ' {
                toks.push((cmd, std::mem::take(&mut cur)));
            }
            cmd = ch;
        } else if ch == ',' || ch.is_whitespace() {
            flush(&mut tok, &mut cur);
        } else if ch == '-' && !tok.is_empty() && !tok.ends_with(['e', 'E']) {
            flush(&mut tok, &mut cur);
            tok.push(ch);
        } else {
            tok.push(ch);
        }
    }
    flush(&mut tok, &mut cur);
    if cmd != ' ' {
        toks.push((cmd, cur));
    }
    let f = |v: f64| format!("{}", (v * 100.0).round() / 100.0);
    for (c, vals) in toks {
        out.push(c);
        let rel = c.is_ascii_lowercase();
        let mx = |v: f64| {
            if !fx {
                v
            } else if rel {
                -v
            } else {
                w - v
            }
        };
        let my = |v: f64| {
            if !fy {
                v
            } else if rel {
                -v
            } else {
                h - v
            }
        };
        let mut parts: Vec<String> = Vec::new();
        for (i, v) in vals.iter().enumerate() {
            let s = match c.to_ascii_uppercase() {
                'H' => f(mx(*v)),
                'V' => f(my(*v)),
                'A' => match i % 7 {
                    2 if fx != fy => f(-*v),
                    4 if fx != fy => f(1.0 - *v),
                    5 => f(mx(*v)),
                    6 => f(my(*v)),
                    _ => f(*v),
                },
                _ => f(if i % 2 == 0 { mx(*v) } else { my(*v) }),
            };
            parts.push(s);
        }
        if !parts.is_empty() {
            out.push(' ');
        }
        out.push_str(&parts.join(" "));
        out.push(' ');
    }
    out.trim_end().to_string()
}

impl Walker<'_> {
    /// The id, frame and common fields every element carries.
    pub(crate) fn base_obj(
        &mut self,
        kind: &str,
        f: &Frame,
        node: &XmlNode,
        cx: &Cx,
        role: Option<&str>,
    ) -> Obj {
        let id = self.ids.next();
        let nv = cnvpr(node);
        if let Some(sid) = nv.and_then(|n| n.attr("id")) {
            if !cx.decor {
                self.spids
                    .entry(sid.to_string())
                    .or_default()
                    .push(id.clone());
            }
        }
        let mut o = Obj::new();
        put(&mut o, "id", id);
        put(&mut o, "type", kind);
        put(&mut o, "x", n1(f.x));
        put(&mut o, "y", n1(f.y));
        put(&mut o, "w", n1(f.w));
        put(&mut o, "h", n1(f.h));
        put(&mut o, "rotation", n1(f.rotation));
        put(&mut o, "opacity", 1);
        put(&mut o, "zIndex", 0);
        if let Some(n) = nv.and_then(|n| n.attr("name")).filter(|s| !s.is_empty()) {
            put(&mut o, "name", n);
        }
        if let Some(a) = nv.and_then(|n| n.attr("descr")).filter(|s| !s.is_empty()) {
            put(&mut o, "alt", a);
        }
        if nv.and_then(|n| n.attr_bool("hidden")).unwrap_or(false) {
            put(&mut o, "hidden", true);
        }
        if cx.decor {
            put(&mut o, "locked", true);
            put(&mut o, "role", "decor");
        } else if let Some(r) = role {
            put(&mut o, "role", r);
        }
        if let Some(g) = &cx.group {
            put(&mut o, "groupId", g.clone());
        }
        o
    }

    /// 160, 140, 1600 by 300 on a 1920 by 1080 slide, in the slide's own EMU.
    fn default_box(&self) -> Xfrm {
        let d = self.deck;
        let (w, h) = (d.w / d.k, d.h / d.k);
        Xfrm {
            x: w / 12.0,
            y: h * 140.0 / 1080.0,
            cx: w * 10.0 / 12.0,
            cy: h * 300.0 / 1080.0,
            rot: 0.0,
            flip_h: false,
            flip_v: false,
        }
    }

    fn xfrm_chain(chain: &[&XmlNode]) -> Option<Xfrm> {
        chain.iter().find_map(|sp| {
            sp.child("p:spPr")
                .and_then(|p| p.child("a:xfrm"))
                .and_then(read_xfrm)
        })
    }

    /// The shape's words, styled from the master and the layout down.
    fn words(&mut self, sp: &XmlNode, ph: PhInfo<'_>, style: Option<&XmlNode>) -> BodyOut {
        let base = Lvl {
            color: style_child_color(self, style, "a:fontRef"),
            ..Lvl::default()
        };
        let lists = [ph.master, ph.layout]
            .into_iter()
            .flatten()
            .filter_map(|(n, rels)| Some((n.path(&["p:txBody", "a:lstStyle"])?, rels)))
            .collect();
        let body_prs = [ph.master, ph.layout]
            .into_iter()
            .flatten()
            .map(|(n, _)| n)
            .chain([sp])
            .filter_map(|n| n.path(&["p:txBody", "a:bodyPr"]))
            .collect();
        build_body(
            self,
            &BodySpec {
                kind: ph.kind.unwrap_or(PhKind::None),
                lists,
                body_prs,
                base,
                tx_body: sp.child("p:txBody"),
            },
        )
    }

    /// The shape's fill. A picture that isn't in the file leaves it see-through.
    fn put_fill(&mut self, o: &mut Obj, paint: &Paint, geo: &Geo, f: &Frame) {
        let mut color = CLEAR.to_string();
        match paint {
            Paint::Solid(c) => {
                color = c.hex();
                put(o, "fillType", "solid");
            }
            Paint::Grad { grad, first } => {
                color = first.hex();
                put(o, "fillType", "gradient");
                put(o, "fillGradient", grad.clone());
            }
            Paint::Blip { picture, crop, .. } => {
                if let Some(p) = self.held(picture) {
                    let src = self.deck.media.image(p, *crop, f.w, f.h);
                    let mut fill = json!({"src": src, "fit": "stretch"});
                    if let Some(b) = geo.picture_box(f.w, f.h) {
                        fill["box"] = b;
                    }
                    // The outline is mirrored, so the picture has to be too.
                    if f.flip_x {
                        fill["flipX"] = json!(true);
                    }
                    if f.flip_y {
                        fill["flipY"] = json!(true);
                    }
                    put(o, "imageFill", fill);
                } else {
                    self.lost_picture(
                        picture,
                        "The picture inside a shape is missing from the deck, so it was left out.",
                    );
                }
            }
            Paint::None => {}
        }
        put(o, "fill", color);
    }

    pub(crate) fn sp_element(&mut self, sp: &XmlNode, cx: &Cx, ph: PhInfo<'_>) -> Option<Obj> {
        let inherited = || [ph.layout, ph.master].into_iter().flatten();
        let chain: Vec<&XmlNode> = [sp]
            .into_iter()
            .chain(inherited().map(|(n, _)| n))
            .collect();
        let xf = match Self::xfrm_chain(&chain) {
            Some(xf) => xf,
            // Text with no box anywhere still comes through, in a wide box near the top.
            None if sp.child("p:txBody").is_some() => self.default_box(),
            None => return None,
        };
        let frame = place(&cx.m, &xf, self.deck.k);
        let sppr: Vec<&XmlNode> = chain.iter().filter_map(|n| n.child("p:spPr")).collect();
        let style = chain.iter().find_map(|n| n.child("p:style"));
        let fills: Vec<(&XmlNode, &Rels)> = [(sp, self.rels())]
            .into_iter()
            .chain(inherited())
            .filter_map(|(n, rels)| Some((n.child("p:spPr")?, rels)))
            .collect();
        let paint = match first_fill(&fills) {
            Some((f, _)) if f.name == "a:grpFill" => cx.fill.clone(),
            _ => self.find_paint(&fills, style),
        };
        let line = self.find_line(&sppr, style);
        let has_line = line.color.is_some() && line.width > 0.0;
        let drawn = has_line || !matches!(paint, Paint::None);
        let shadow = self.shadow(&sppr, style);
        let geo = Geo::of(&chain);
        let words = self.words(sp, ph, style);

        // A text box with its own fill, line or shadow stays a shape so the box still draws.
        let bare = !drawn && shadow.is_none();
        if words.has_text && bare && (is_text_box(sp) || matches!(geo.preset, "rect" | "textBox")) {
            let mut o = self.base_obj("text", &frame, sp, cx, ph.role);
            o.extend(words.body);
            return Some(o);
        }
        if !words.has_text && (bare || ph.kind.is_some() && !drawn) {
            return None;
        }

        let mut o = self.base_obj("shape", &frame, sp, cx, ph.role);
        if !geo.put_outline(&mut o, &frame) && !words.has_text {
            return None;
        }
        self.put_fill(&mut o, &paint, &geo, &frame);
        let stroke = line.color.map_or_else(|| CLEAR.to_string(), Rgba::hex);
        let width = if has_line { line.width } else { 0.0 };
        put_line(&mut o, line, stroke, width, shadow);
        // A faded picture with nothing else drawn on it fades as a whole.
        if let Paint::Blip { alpha: Some(a), .. } = paint {
            if !has_line && !words.has_text {
                put(&mut o, "opacity", num(a, 2));
            }
        }
        if words.has_text {
            put(&mut o, "text", Value::Object(words.body));
            if let Some(b) = geo.words_box(&frame) {
                put(&mut o, "textBox", b);
            }
        }
        Some(o)
    }

    pub(crate) fn cxn_element(&mut self, sp: &XmlNode, cx: &Cx) -> Option<Obj> {
        let xf = sp
            .child("p:spPr")
            .and_then(|p| p.child("a:xfrm"))
            .and_then(read_xfrm)?;
        let chain = [sp];
        let sppr: Vec<&XmlNode> = vec![sp.child("p:spPr")?];
        let style = sp.child("p:style");
        let line = self.find_line(&sppr, style);
        let shadow = self.shadow(&sppr, style);
        let prst = first_geom(&chain)
            .and_then(|g| g.attr("prst"))
            .unwrap_or("line");
        let k = self.deck.k;
        let (a, b) = line_ends(&cx.m, &xf, k);
        let width = if line.width > 0.0 { line.width } else { 3.0 };
        let flat = line_frame(a, b, width);
        let straight = matches!(prst, "line" | "straightConnector1" | "lineInv") || flat.w < 0.5;
        let bent = place(&cx.m, &xf, k);
        let path = (!straight)
            .then(|| geometry::preset_path(prst, &adjust_of(&chain), bent.w, bent.h))
            .flatten();
        let mut o;
        if let Some(p) = path {
            o = self.base_obj("shape", &bent, sp, cx, None);
            put(&mut o, "shape", "path");
            let p = flip_path(&p, bent.w, bent.h, bent.flip_x, bent.flip_y);
            put(&mut o, "path", p);
            put(&mut o, "preset", prst);
        } else {
            o = self.base_obj("shape", &flat, sp, cx, None);
            put(&mut o, "shape", "line");
        }
        put(&mut o, "fill", CLEAR);
        put(&mut o, "radius", 0);
        let stroke = line.color.map_or_else(|| "#000000".to_string(), Rgba::hex);
        put_line(&mut o, line, stroke, width, shadow);
        Some(o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::tests::with_walker;
    use crate::xml::parse_xml;

    fn cx() -> Cx {
        Cx {
            m: Affine::IDENTITY,
            group: None,
            fill: Paint::None,
            decor: false,
            what: None,
        }
    }

    #[test]
    fn flips_mirror_absolute_paths() {
        assert_eq!(
            flip_path("M 0 0 L 10 5 Z", 10.0, 10.0, true, false),
            "M 10 0 L 0 5 Z"
        );
        assert_eq!(
            flip_path("M0,0 L10,5", 10.0, 10.0, false, true),
            "M 0 10 L 10 5"
        );
        assert_eq!(flip_path("M 1 1 H 4", 10.0, 10.0, true, false), "M 9 1 H 6");
    }

    #[test]
    fn text_box_becomes_text_and_filled_shape_keeps_its_text() {
        let tb = parse_xml(
            br#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="6350000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp>"#,
        )
        .unwrap();
        let rr = parse_xml(
            br#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="3175000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 50000"/></a:avLst></a:prstGeom>
            <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:ln w="25400"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:ln></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>In</a:t></a:r></a:p></p:txBody></p:sp>"#,
        )
        .unwrap();
        with_walker(|w| {
            // SAFETY of lifetimes: the nodes outlive the closure's walker use.
            let tb: &XmlNode = Box::leak(Box::new(tb));
            let rr: &XmlNode = Box::leak(Box::new(rr));
            let o = w.sp_element(tb, &cx(), PhInfo::default()).unwrap();
            assert_eq!(o["type"], "text");
            assert_eq!(o["x"], 100);
            assert_eq!(o["text"], "Hello");
            let s = w.sp_element(rr, &cx(), PhInfo::default()).unwrap();
            assert_eq!(s["type"], "shape");
            assert_eq!(s["shape"], "rect");
            assert_eq!(s["radius"], 250);
            assert_eq!(s["fill"], "#ff0000");
            assert_eq!(s["strokeWidth"], 4);
            assert_eq!(s["text"]["text"], "In");
        });
    }

    #[test]
    fn filled_text_box_keeps_its_fill() {
        let tb = parse_xml(
            br#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
            <a:solidFill><a:srgbClr val="000000"><a:alpha val="80000"/></a:srgbClr></a:solidFill></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>Band</a:t></a:r></a:p></p:txBody></p:sp>"#,
        )
        .unwrap();
        with_walker(|w| {
            let tb: &XmlNode = Box::leak(Box::new(tb));
            let s = w.sp_element(tb, &cx(), PhInfo::default()).unwrap();
            assert_eq!(s["type"], "shape");
            assert_eq!(s["fill"], "#000000cc");
            assert_eq!(s["text"]["text"], "Band");
        });
    }

    #[test]
    fn diagonal_connector_is_a_rotated_line() {
        let c = parse_xml(
            br#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="4" name="L"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
            <p:spPr><a:xfrm flipV="1"><a:off x="0" y="0"/><a:ext cx="6350000" cy="6350000"/></a:xfrm><a:prstGeom prst="line"/>
            <a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>"#,
        )
        .unwrap();
        with_walker(|w| {
            let c: &XmlNode = Box::leak(Box::new(c));
            let o = w.cxn_element(c, &cx()).unwrap();
            assert_eq!(o["shape"], "line");
            assert_eq!(o["rotation"], -45);
            assert_eq!(o["tail"]["type"], "triangle");
        });
    }

    #[test]
    fn a_line_is_a_flat_box_turned_to_follow_its_ends() {
        let near = |a: f64, b: f64| (a - b).abs() < 1e-9;
        for (a, b, angle) in [
            ((0.0, 0.0), (30.0, 40.0), 53.130_102_354_155_98),
            ((30.0, 40.0), (0.0, 0.0), -126.869_897_645_844_02),
            ((10.0, 60.0), (10.0, 10.0), -90.0),
        ] {
            let f = line_frame(a, b, 4.0);
            assert!(near(f.w, 50.0) && near(f.h, 4.0), "{a:?} to {b:?}");
            assert!(near(f.x + f.w / 2.0, f64::midpoint(a.0, b.0)));
            assert!(near(f.y + f.h / 2.0, f64::midpoint(a.1, b.1)));
            assert!(near(f.rotation, angle), "{} is not {angle}", f.rotation);
            assert!(!f.flip_x && !f.flip_y, "the turn already says which way");
        }
    }
}
