//! Shapes, text boxes and connectors.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::ctx::{n1, num, put, Obj, Walker};
use crate::fill::Paint;
use crate::geom_glue;
use crate::style::Lvl;
use crate::text::{build_body, style_child_color, BodySpec, PhKind};
use crate::xform::{line_ends, place, read_xfrm, Affine, Frame, Xfrm};
use crate::xml::XmlNode;

/// How an element's parent places it.
#[derive(Clone)]
pub(crate) struct Cx {
    pub m: Affine,
    pub group: Option<String>,
    /// Layout and master shapes, which land locked under the slide's own.
    pub decor: bool,
    /// Set when a fallback picture stands in for an object, like an equation.
    pub what: Option<&'static str>,
}

/// What a placeholder inherits from the layout and the master.
#[derive(Clone, Copy, Default)]
pub(crate) struct PhInfo<'a> {
    pub layout: Option<&'a XmlNode>,
    pub master: Option<&'a XmlNode>,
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

    pub(crate) fn sp_element(&mut self, sp: &XmlNode, cx: &Cx, ph: PhInfo<'_>) -> Option<Obj> {
        let mut chain: Vec<&XmlNode> = vec![sp];
        chain.extend(ph.layout);
        chain.extend(ph.master);
        let xf = match Self::xfrm_chain(&chain) {
            Some(xf) => xf,
            // Text with no box anywhere still comes through, in a wide box near the top.
            None if sp.child("p:txBody").is_some() => self.default_box(),
            None => return None,
        };
        let frame = place(&cx.m, &xf, self.deck.k);
        let sppr: Vec<&XmlNode> = chain.iter().filter_map(|n| n.child("p:spPr")).collect();
        let style = chain.iter().find_map(|n| n.child("p:style"));

        let paint = self.find_paint(&sppr, style);
        let line = self.find_line(&sppr, style);
        let shadow = self.shadow(&sppr, style);
        let geom = first_geom(&chain);
        let prst = geom
            .filter(|g| g.name == "a:prstGeom")
            .and_then(|g| g.attr("prst"))
            .unwrap_or("rect");
        let has_fill = !matches!(paint, Paint::None);
        let has_line = line.color.is_some() && line.width > 0.0;

        let mut base = Lvl::default();
        base.color = style_child_color(self, style, "a:fontRef");
        let kind = ph.kind.unwrap_or(PhKind::None);
        let tx = sp.child("p:txBody");
        let lists: Vec<&XmlNode> = [ph.master, ph.layout]
            .into_iter()
            .flatten()
            .filter_map(|n| n.path(&["p:txBody", "a:lstStyle"]))
            .collect();
        let body_prs: Vec<&XmlNode> = [ph.master, ph.layout, Some(sp)]
            .into_iter()
            .flatten()
            .filter_map(|n| n.path(&["p:txBody", "a:bodyPr"]))
            .collect();
        let out = build_body(
            self,
            &BodySpec {
                kind,
                lists,
                body_prs,
                base,
                tx_body: tx,
                is_table_cell: false,
            },
        );

        let is_box = sp
            .path(&["p:nvSpPr", "p:cNvSpPr"])
            .and_then(|n| n.attr_bool("txBox"))
            .unwrap_or(false);
        let plain_rect = matches!(prst, "rect" | "textBox");
        // A text box with its own fill, line or shadow stays a shape so the box still draws.
        let bare = !has_fill && !has_line && shadow.is_none();
        let as_text = out.has_text && bare && (is_box || plain_rect);

        if as_text {
            let mut o = self.base_obj("text", &frame, sp, cx, ph.role);
            for (k, v) in out.body {
                o.insert(k, v);
            }
            return Some(o);
        }
        if ph.kind.is_some() && !out.has_text && !has_fill && !has_line {
            return None;
        }
        if !out.has_text && !has_fill && !has_line && shadow.is_none() {
            return None;
        }

        let mut o = self.base_obj("shape", &frame, sp, cx, ph.role);
        let adj = adjust_of(&chain);
        let (w, h) = (frame.w, frame.h);
        let mut shape = "rect";
        let mut radius = 0.0;
        let mut path: Option<String> = None;
        match geom {
            Some(g) if g.name == "a:custGeom" => {
                path = geom_glue::cust_geom_path(g, w, h);
                // An outline with no path draws nothing but its text.
                if path.is_none() && !out.has_text {
                    return None;
                }
            }
            _ => match prst {
                "rect" | "textBox" | "flowChartProcess" => {}
                "roundRect" => {
                    let a = adj.get("adj").copied().unwrap_or(16667.0) / 100_000.0;
                    radius = a.clamp(0.0, 0.5) * w.min(h);
                    put(&mut o, "preset", "roundRect");
                    put(&mut o, "adjust", json!(adj));
                }
                "ellipse" | "flowChartConnector" => shape = "ellipse",
                other => {
                    path = geom_glue::preset_path(other, &adj, w, h);
                    put(&mut o, "preset", other);
                    if !adj.is_empty() {
                        put(&mut o, "adjust", json!(adj));
                    }
                }
            },
        }
        if let Some(p) = path {
            shape = "path";
            put(
                &mut o,
                "path",
                flip_path(&p, w, h, frame.flip_x, frame.flip_y),
            );
        } else if frame.flip_x || frame.flip_y {
            // A plain rect or ellipse looks the same mirrored.
        }
        put(&mut o, "shape", shape);
        put(&mut o, "radius", n1(radius));

        let mut fill = "#00000000".to_string();
        match &paint {
            Paint::Solid(c) => {
                fill = c.hex();
                put(&mut o, "fillType", "solid");
            }
            Paint::Grad { grad, first } => {
                fill = first.hex();
                put(&mut o, "fillType", "gradient");
                put(&mut o, "fillGradient", grad.clone());
            }
            Paint::Blip { embed, crop, .. } => {
                if let Some(p) = self.rels.path(embed).map(str::to_string) {
                    let src = self.deck.media.image(&p, *crop, w, h);
                    let mut fill = json!({"src": src, "fit": "stretch"});
                    // PowerPoint stretches a picture over the box a drawn outline
                    // takes up, which can be smaller than the shape's own frame.
                    if let Some(b) = geom
                        .filter(|g| g.name == "a:custGeom")
                        .and_then(|g| geom_glue::cust_geom_bounds(g, w, h))
                        .filter(|b| w > 0.0 && h > 0.0 && b[2] > b[0] && b[3] > b[1])
                        .filter(|b| b[0] > 0.5 || b[1] > 0.5 || w - b[2] > 0.5 || h - b[3] > 0.5)
                    {
                        fill["box"] = json!([
                            num(b[0] / w, 4),
                            num(b[1] / h, 4),
                            num((b[2] - b[0]) / w, 4),
                            num((b[3] - b[1]) / h, 4)
                        ]);
                    }
                    // The outline is mirrored above, so the picture has to be too.
                    if frame.flip_x {
                        fill["flipX"] = json!(true);
                    }
                    if frame.flip_y {
                        fill["flipY"] = json!(true);
                    }
                    put(&mut o, "imageFill", fill);
                }
            }
            Paint::None => {}
        }
        put(&mut o, "fill", fill);
        put(
            &mut o,
            "stroke",
            line.color
                .map_or_else(|| "#00000000".to_string(), |c| c.hex()),
        );
        put(
            &mut o,
            "strokeWidth",
            n1(if has_line { line.width } else { 0.0 }),
        );
        if let Some(s) = shadow {
            put(&mut o, "shadow", s);
        }
        if let Some(d) = line.dash {
            put(&mut o, "dash", d);
        }
        if let Some(c) = line.cap {
            put(&mut o, "lineCap", c);
        }
        if let Some(hd) = line.head {
            put(&mut o, "head", hd);
        }
        if let Some(t) = line.tail {
            put(&mut o, "tail", t);
        }
        // A faded picture with nothing else drawn on it fades as a whole.
        if let Paint::Blip { alpha: Some(a), .. } = paint {
            if !has_line && !out.has_text {
                put(&mut o, "opacity", num(a, 2));
            }
        }
        if out.has_text {
            put(&mut o, "text", Value::Object(out.body));
            // Words in a star or a cloud sit in the box the preset sets aside
            // for them, not across the whole frame.
            if let Some(r) = geom_glue::text_rect(geom, prst, &adj, w, h)
                .filter(|_| w > 0.0 && h > 0.0)
                .filter(|r| r[0] > 0.5 || r[1] > 0.5 || w - r[2] > 0.5 || h - r[3] > 0.5)
            {
                // The outline is mirrored above, and its text box goes with it.
                let x = if frame.flip_x { w - r[2] } else { r[0] };
                let y = if frame.flip_y { h - r[3] } else { r[1] };
                put(
                    &mut o,
                    "textBox",
                    json!([
                        num(x / w, 4),
                        num(y / h, 4),
                        num((r[2] - r[0]) / w, 4),
                        num((r[3] - r[1]) / h, 4)
                    ]),
                );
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
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len = dx.hypot(dy);
        let t = if line.width > 0.0 { line.width } else { 3.0 };
        let straight = matches!(prst, "line" | "straightConnector1" | "lineInv");
        let mut o;
        if straight || len < 0.5 {
            let mid = ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
            let frame = Frame {
                x: mid.0 - len / 2.0,
                y: mid.1 - t / 2.0,
                w: len,
                h: t,
                rotation: dy.atan2(dx).to_degrees(),
                flip_x: false,
                flip_y: false,
            };
            o = self.base_obj("shape", &frame, sp, cx, None);
            put(&mut o, "shape", "line");
        } else {
            let frame = place(&cx.m, &xf, k);
            let adj = adjust_of(&chain);
            let path = geom_glue::preset_path(prst, &adj, frame.w, frame.h);
            if let Some(p) = path {
                o = self.base_obj("shape", &frame, sp, cx, None);
                put(&mut o, "shape", "path");
                put(
                    &mut o,
                    "path",
                    flip_path(&p, frame.w, frame.h, frame.flip_x, frame.flip_y),
                );
                put(&mut o, "preset", prst);
            } else {
                let mid = ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
                let fr = Frame {
                    x: mid.0 - len / 2.0,
                    y: mid.1 - t / 2.0,
                    w: len,
                    h: t,
                    rotation: dy.atan2(dx).to_degrees(),
                    flip_x: false,
                    flip_y: false,
                };
                o = self.base_obj("shape", &fr, sp, cx, None);
                put(&mut o, "shape", "line");
            }
        }
        put(&mut o, "fill", "#00000000");
        put(&mut o, "radius", 0);
        put(
            &mut o,
            "stroke",
            line.color
                .map_or_else(|| "#000000".to_string(), |c| c.hex()),
        );
        put(&mut o, "strokeWidth", n1(t));
        if let Some(s) = shadow {
            put(&mut o, "shadow", s);
        }
        if let Some(d) = line.dash {
            put(&mut o, "dash", d);
        }
        if let Some(c) = line.cap {
            put(&mut o, "lineCap", c);
        }
        if let Some(hd) = line.head {
            put(&mut o, "head", hd);
        }
        if let Some(tl) = line.tail {
            put(&mut o, "tail", tl);
        }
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
}
