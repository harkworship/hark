//! Fills, outlines and shadows, with theme style references.

use serde_json::{json, Value};

use crate::color::{color_child, Rgba};
use crate::ctx::{n1, Walker};
use crate::pkg::{Picture, Rels};
use crate::xml::XmlNode;

#[derive(Clone)]
pub(crate) enum Paint {
    None,
    Solid(Rgba),
    Grad { grad: Value, first: Rgba },
    Blip {
        picture: Picture,
        crop: Option<[f64; 4]>,
        /// How opaque the picture is drawn, from `a:alphaModFix`.
        alpha: Option<f64>,
    },
}

pub(crate) struct LineSpec {
    pub color: Option<Rgba>,
    pub width: f64,
    pub dash: Option<&'static str>,
    pub cap: Option<&'static str>,
    pub head: Option<Value>,
    pub tail: Option<Value>,
}

pub(crate) fn is_fill(n: &XmlNode) -> bool {
    matches!(
        n.name.as_str(),
        "a:noFill" | "a:solidFill" | "a:gradFill" | "a:blipFill" | "a:pattFill" | "a:grpFill"
    )
}

/// The fill set in the first of these property nodes that sets one.
pub(crate) fn first_fill<'n>(sppr: &[(&'n XmlNode, &'n Rels)]) -> Option<(&'n XmlNode, &'n Rels)> {
    sppr.iter()
        .find_map(|(n, rels)| Some((n.children.iter().find(|c| is_fill(c))?, *rels)))
}

/// Office's extension that holds the SVG version of a picture.
const SVG_BLIP: &str = "{96DAC541-7B7A-43D3-8B79-37D633B846F1}";

/// The relationship id of the picture an `a:blip` draws. Canva and Office
/// keep an SVG copy in an extension, sometimes with no PNG beside it. The SVG
/// wins because it stays sharp at any size, except under a duotone, which
/// only a raster picture can be recoloured with.
pub(crate) fn blip_embed(blip: &XmlNode) -> Option<&str> {
    let raster = blip.attr("r:embed").filter(|s| !s.is_empty());
    if raster.is_some() && blip.child("a:duotone").is_some() {
        return raster;
    }
    let svg = blip
        .path(&["a:extLst"])
        .into_iter()
        .flat_map(|l| l.children_named("a:ext"))
        .filter(|e| e.attr("uri") == Some(SVG_BLIP))
        .find_map(|e| e.children.iter().find(|c| c.name.ends_with(":svgBlip")))
        .and_then(|b| b.attr("r:embed"))
        .filter(|s| !s.is_empty());
    svg.or(raster)
}

fn arrow(n: &XmlNode) -> Option<Value> {
    let ty = match n.attr("type")? {
        "triangle" => "triangle",
        "stealth" => "stealth",
        "diamond" => "diamond",
        "oval" => "oval",
        "arrow" => "arrow",
        _ => return None,
    };
    let size = |a: &str| match n.attr(a) {
        Some("sm") => "sm",
        Some("lg") => "lg",
        _ => "med",
    };
    Some(json!({"type": ty, "w": size("w"), "len": size("len")}))
}

impl Walker<'_> {
    pub(crate) fn gradient(&self, g: &XmlNode, ph: Option<Rgba>) -> Option<(Value, Rgba)> {
        let mut stops: Vec<(f64, Rgba)> = g
            .child("a:gsLst")?
            .children_named("a:gs")
            .filter_map(|gs| {
                let pos = gs.attr_f("pos").unwrap_or(0.0) / 1000.0;
                let c = self.color.resolve(color_child(gs)?, ph)?;
                Some((pos.clamp(0.0, 100.0), c))
            })
            .collect();
        if stops.is_empty() {
            return None;
        }
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        let first = stops[0].1;
        if stops.len() < 2 {
            return None;
        }
        let list: Vec<Value> = stops
            .iter()
            .map(|(p, c)| json!({"color": c.hex(), "position": n1(*p)}))
            .collect();
        let grad = if let Some(path) = g.child("a:path") {
            let rect = path.child("a:fillToRect");
            let side = |n: &str| rect.and_then(|r| r.attr_f(n)).unwrap_or(50_000.0);
            let cx = f64::midpoint(side("l"), 100_000.0 - side("r")) / 1000.0;
            let cy = f64::midpoint(side("t"), 100_000.0 - side("b")) / 1000.0;
            json!({
                "type": "radial", "angle": 0, "stops": list,
                "cx": n1(cx), "cy": n1(cy), "radius": 70,
                "shape": if path.attr("path") == Some("circle") { "circle" } else { "ellipse" },
            })
        } else {
            let ang = g
                .child("a:lin")
                .and_then(|l| l.attr_f("ang"))
                .unwrap_or(0.0)
                / 60_000.0;
            json!({"type": "linear", "angle": n1((ang + 90.0).rem_euclid(360.0)), "stops": list})
        };
        Some((grad, first))
    }

    /// What `node` paints. `rels` are those of the part it's written in, which find the
    /// picture of a picture fill.
    pub(crate) fn paint_from(&self, node: &XmlNode, ph: Option<Rgba>, rels: &Rels) -> Paint {
        match node.name.as_str() {
            "a:solidFill" => color_child(node)
                .and_then(|c| self.color.resolve(c, ph))
                .map_or(Paint::None, Paint::Solid),
            "a:gradFill" => self.gradient(node, ph).map_or_else(
                || {
                    node.child("a:gsLst")
                        .and_then(|l| l.children.first())
                        .and_then(color_child)
                        .and_then(|c| self.color.resolve(c, ph))
                        .map_or(Paint::None, Paint::Solid)
                },
                |(grad, first)| Paint::Grad { grad, first },
            ),
            "a:pattFill" => node
                .child("a:fgClr")
                .and_then(color_child)
                .and_then(|c| self.color.resolve(c, ph))
                .map_or(Paint::None, Paint::Solid),
            "a:blipFill" => {
                let blip = node.child("a:blip");
                // A picture that is only linked to isn't in the file, and is reported as lost.
                let id = blip.and_then(|b| blip_embed(b).or_else(|| b.attr("r:link")));
                id.map_or(Paint::None, |id| Paint::Blip {
                    picture: rels.picture(id),
                    crop: crate::pic::src_rect(node).and_then(|(c, _)| c),
                    alpha: blip
                        .and_then(|b| b.child("a:alphaModFix"))
                        .and_then(|a| a.attr_f("amt"))
                        .map(|v| (v / 100_000.0).clamp(0.0, 1.0)),
                })
            }
            _ => Paint::None,
        }
    }

    /// The first fill found in the property nodes, else the style's `a:fillRef`. Each node
    /// comes with the relationships of its own part.
    pub(crate) fn find_paint(&self, sppr: &[(&XmlNode, &Rels)], style: Option<&XmlNode>) -> Paint {
        if let Some((fill, rels)) = first_fill(sppr) {
            return self.paint_from(fill, None, rels);
        }
        let Some(r) = style.and_then(|s| s.child("a:fillRef")) else {
            return Paint::None;
        };
        let idx = r.attr_f("idx").unwrap_or(0.0) as usize;
        let ph = color_child(r).and_then(|c| self.color.resolve(c, None));
        let t = &self.color.theme;
        let node = match idx {
            1..=999 => t.fills.get(idx - 1),
            1001.. => t.bg_fills.get(idx - 1001),
            _ => None,
        };
        match (node, ph) {
            (Some(n), _) => {
                let rels = self.inherit.theme.map_or(self.rels(), |t| &t.rels);
                self.paint_from(n, ph, rels)
            }
            // A theme with no format list: the style still names a colour to fill with.
            (None, Some(c)) if (1..=999).contains(&idx) => Paint::Solid(c),
            _ => Paint::None,
        }
    }

    pub(crate) fn find_line(&self, sppr: &[&XmlNode], style: Option<&XmlNode>) -> LineSpec {
        let mut lns: Vec<(&XmlNode, Option<Rgba>)> = sppr
            .iter()
            .filter_map(|n| n.child("a:ln"))
            .map(|l| (l, None))
            .collect();
        if let Some(r) = style.and_then(|s| s.child("a:lnRef")) {
            let idx = r.attr_f("idx").unwrap_or(0.0) as usize;
            if idx > 0 {
                if let Some(l) = self.color.theme.lines.get(idx - 1) {
                    let ph = color_child(r).and_then(|c| self.color.resolve(c, None));
                    lns.push((l, ph));
                }
            }
        }
        let mut spec = LineSpec {
            color: None,
            width: 0.0,
            dash: None,
            cap: None,
            head: None,
            tail: None,
        };
        let mut width = None;
        let mut fill_done = false;
        for (l, ph) in &lns {
            if width.is_none() {
                width = l.attr_f("w");
            }
            if !fill_done {
                if let Some(f) = l.children.iter().find(|c| is_fill(c)) {
                    fill_done = true;
                    spec.color = match self.paint_from(f, *ph, self.rels()) {
                        Paint::Solid(c) => Some(c),
                        Paint::Grad { first, .. } => Some(first),
                        _ => None,
                    };
                }
            }
            if spec.dash.is_none() {
                spec.dash = l.child("a:prstDash").and_then(|d| match d.attr("val")? {
                    "dash" | "sysDash" => Some("dash"),
                    "dot" | "sysDot" => Some("dot"),
                    "dashDot" | "sysDashDot" | "sysDashDotDot" => Some("dashDot"),
                    "lgDash" | "lgDashDot" | "lgDashDotDot" => Some("longDash"),
                    _ => None,
                });
            }
            if spec.cap.is_none() {
                spec.cap = match l.attr("cap") {
                    Some("rnd") => Some("round"),
                    Some("sq") => Some("square"),
                    Some("flat") => Some("butt"),
                    _ => None,
                };
            }
            if spec.head.is_none() {
                spec.head = l.child("a:headEnd").and_then(arrow);
            }
            if spec.tail.is_none() {
                spec.tail = l.child("a:tailEnd").and_then(arrow);
            }
        }
        spec.width = width.unwrap_or(if spec.color.is_some() { 9525.0 } else { 0.0 }) * self.deck.k;
        spec
    }

    pub(crate) fn shadow(&self, sppr: &[&XmlNode], style: Option<&XmlNode>) -> Option<Value> {
        let mut effs: Vec<(&XmlNode, Option<Rgba>)> = sppr
            .iter()
            .filter_map(|n| n.child("a:effectLst"))
            .map(|e| (e, None))
            .collect();
        if let Some(r) = style.and_then(|s| s.child("a:effectRef")) {
            let idx = r.attr_f("idx").unwrap_or(0.0) as usize;
            if idx > 0 {
                if let Some(e) = self
                    .color
                    .theme
                    .effects
                    .get(idx - 1)
                    .and_then(|s| s.child("a:effectLst"))
                {
                    let ph = color_child(r).and_then(|c| self.color.resolve(c, None));
                    effs.push((e, ph));
                }
            }
        }
        // An explicit empty effect list switches the style's shadow off.
        let (e, ph) = effs.into_iter().next()?;
        let s = e.child("a:outerShdw")?;
        let color = self
            .color
            .resolve_fill_parent(s, ph)
            .map_or_else(|| "#00000066".to_string(), Rgba::hex);
        let dist = s.attr_f("dist").unwrap_or(0.0) * self.deck.k;
        let dir = s.attr_f("dir").unwrap_or(0.0) / 60_000.0;
        let (sn, cs) = dir.to_radians().sin_cos();
        Some(json!({
            "color": color,
            "blur": n1(s.attr_f("blurRad").unwrap_or(0.0) * self.deck.k),
            "x": n1(dist * cs),
            "y": n1(dist * sn),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::ColorCx;
    use crate::text::tests::{with_colours, with_walker};
    use crate::theme::Theme;
    use crate::xml::parse_xml;

    fn node(xml: &str) -> XmlNode {
        parse_xml(xml.as_bytes()).unwrap()
    }

    fn colours(theme: Theme) -> ColorCx {
        ColorCx {
            theme: std::sync::Arc::new(theme),
            map: std::collections::HashMap::default(),
        }
    }

    /// A paint in one word: its colour, or what kind it is.
    fn word(paint: &Paint) -> String {
        match paint {
            Paint::None => "none".into(),
            Paint::Solid(c) => c.hex(),
            Paint::Grad { .. } => "gradient".into(),
            Paint::Blip { .. } => "picture".into(),
        }
    }

    #[test]
    fn style_refs_use_the_theme_and_phclr() {
        let mut theme = Theme::for_tests(&[("accent1", "4472C4")]);
        theme.fills =
            vec![parse_xml(br#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#).unwrap()];
        theme.lines = vec![parse_xml(
            br#"<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill><a:prstDash val="sysDash"/></a:ln>"#,
        )
        .unwrap()];
        let style = parse_xml(
            br#"<p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef>
            <a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></p:style>"#,
        )
        .unwrap();
        with_colours(&colours(theme), |w| {
            assert_eq!(word(&w.find_paint(&[], Some(&style))), "#4472c4");
            let l = w.find_line(&[], Some(&style));
            assert_eq!(l.width, 3.0);
            assert_eq!(l.dash, Some("dash"));
            assert!(l.color.unwrap().r < f64::from(0x44));
        });
    }

    #[test]
    fn a_style_names_a_fill_a_background_or_nothing() {
        let mut theme = Theme::for_tests(&[("accent1", "4472C4")]);
        let solid = |hex: &str| node(&format!(r#"<a:solidFill><a:srgbClr val="{hex}"/></a:solidFill>"#));
        theme.fills = vec![solid("111111"), solid("222222")];
        theme.bg_fills = vec![solid("333333"), solid("444444")];
        with_colours(&colours(theme), |w| {
            for (idx, want) in [
                (0, "none"),
                (1, "#111111"),
                (2, "#222222"),
                // The theme has no third fill, so the style's own colour is used.
                (3, "#4472c4"),
                (1000, "none"),
                (1001, "#333333"),
                (1002, "#444444"),
                (1003, "none"),
            ] {
                let style = node(&format!(
                    r#"<p:style><a:fillRef idx="{idx}"><a:schemeClr val="accent1"/></a:fillRef></p:style>"#
                ));
                assert_eq!(word(&w.find_paint(&[], Some(&style))), want, "{idx}");
            }
        });
    }

    #[test]
    fn a_shape_casts_its_styles_shadow_unless_it_says_otherwise() {
        let mut theme = Theme::for_tests(&[("accent1", "4472C4")]);
        theme.effects = vec![node(
            r#"<a:effectStyle><a:effectLst><a:outerShdw blurRad="127000" dist="63500" dir="5400000"><a:schemeClr val="phClr"/></a:outerShdw></a:effectLst></a:effectStyle>"#,
        )];
        let style = |idx: u8| {
            node(&format!(
                r#"<p:style><a:effectRef idx="{idx}"><a:schemeClr val="accent1"/></a:effectRef></p:style>"#
            ))
        };
        let off = node("<p:spPr><a:effectLst/></p:spPr>");
        let own = node(
            r#"<p:spPr><a:effectLst><a:outerShdw dist="63500"><a:srgbClr val="FF0000"/></a:outerShdw></a:effectLst></p:spPr>"#,
        );
        with_colours(&colours(theme), |w| {
            assert_eq!(
                w.shadow(&[], Some(&style(1))).unwrap(),
                json!({"color": "#4472c4", "blur": 20, "x": 0, "y": 10})
            );
            assert!(w.shadow(&[], Some(&style(0))).is_none());
            assert!(w.shadow(&[&off], Some(&style(1))).is_none());
            assert_eq!(
                w.shadow(&[&own], Some(&style(1))).unwrap(),
                json!({"color": "#ff0000", "blur": 0, "x": 10, "y": 0})
            );
        });
    }

    #[test]
    fn a_line_keeps_its_dashes_its_ends_and_its_arrows() {
        with_walker(|w| {
            let line = |attrs: &str, inside: &str| {
                let sp = node(&format!("<p:spPr><a:ln {attrs}>{inside}</a:ln></p:spPr>"));
                w.find_line(&[&sp], None)
            };
            for (names, dash) in [
                ("dash sysDash", Some("dash")),
                ("dot sysDot", Some("dot")),
                ("dashDot sysDashDot sysDashDotDot", Some("dashDot")),
                ("lgDash lgDashDot lgDashDotDot", Some("longDash")),
                ("solid", None),
            ] {
                for name in names.split(' ') {
                    assert_eq!(line("", &format!(r#"<a:prstDash val="{name}"/>"#)).dash, dash, "{name}");
                }
            }
            for (name, cap) in [("rnd", "round"), ("sq", "square"), ("flat", "butt")] {
                assert_eq!(line(&format!(r#"cap="{name}""#), "").cap, Some(cap), "{name}");
            }
            for kind in ["triangle", "stealth", "diamond", "oval", "arrow"] {
                let ends = line("", &format!(r#"<a:headEnd type="{kind}" w="sm"/><a:tailEnd type="{kind}" len="lg"/>"#));
                assert_eq!(ends.head, Some(json!({"type": kind, "w": "sm", "len": "med"})));
                assert_eq!(ends.tail, Some(json!({"type": kind, "w": "med", "len": "lg"})));
            }
            assert!(line("", r#"<a:headEnd type="none"/>"#).head.is_none());
            // A line with a colour and no width is as thin as PowerPoint draws it.
            let red = r#"<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>"#;
            assert!((line("", red).width - 1.5).abs() < 1e-9);
            assert!(line("", "").width.abs() < 1e-9);
        });
    }

    #[test]
    fn a_pattern_or_a_gradient_of_one_colour_is_painted_plain() {
        let red = r#"<a:srgbClr val="FF0000"/>"#;
        with_walker(|w| {
            for (xml, want) in [
                (format!(r#"<a:pattFill prst="pct5"><a:bgClr><a:srgbClr val="00FF00"/></a:bgClr><a:fgClr>{red}</a:fgClr></a:pattFill>"#), "#ff0000"),
                (format!(r#"<a:gradFill><a:gsLst><a:gs pos="0">{red}</a:gs></a:gsLst></a:gradFill>"#), "#ff0000"),
                (format!(r#"<a:gradFill><a:gsLst><a:gs pos="0">{red}</a:gs><a:gs pos="100000">{red}</a:gs></a:gsLst></a:gradFill>"#), "gradient"),
                ("<a:gradFill/>".into(), "none"),
                ("<a:solidFill/>".into(), "none"),
            ] {
                assert_eq!(word(&w.paint_from(&node(&xml), None, w.rels())), want, "{xml}");
            }
        });
    }

    #[test]
    fn explicit_fill_beats_style_and_no_fill_wins() {
        with_walker(|w| {
            let sp = parse_xml(br#"<p:spPr><a:noFill/><a:ln w="12700"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill><a:headEnd type="triangle" w="lg"/></a:ln></p:spPr>"#).unwrap();
            let paint = w.find_paint(&[(&sp, w.rels())], None);
            assert!(matches!(paint, Paint::None));
            let l = w.find_line(&[&sp], None);
            assert_eq!(l.color.unwrap().hex(), "#00ff00");
            assert_eq!(l.head.unwrap()["w"], "lg");
        });
    }

    #[test]
    fn gradients_sort_stops_and_add_ninety_degrees() {
        with_walker(|w| {
            let g = parse_xml(br#"<a:gradFill><a:gsLst><a:gs pos="100000"><a:srgbClr val="000000"/></a:gs><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>"#).unwrap();
            let (v, first) = w.gradient(&g, None).unwrap();
            assert_eq!(first.hex(), "#ffffff");
            assert_eq!(v["angle"], 180);
            assert_eq!(v["stops"][0]["position"], 0);
        });
    }

    #[test]
    fn a_round_gradient_starts_where_the_file_puts_its_middle() {
        let stops = r#"<a:gsLst><a:gs pos="0"><a:srgbClr val="000000"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs></a:gsLst>"#;
        with_walker(|w| {
            let middle = |path: &str| {
                let v = w.gradient(&node(&format!("<a:gradFill>{stops}{path}</a:gradFill>")), None).unwrap().0;
                (v["type"].clone(), v["shape"].clone(), v["cx"].clone(), v["cy"].clone())
            };
            let corner = r#"<a:path path="circle"><a:fillToRect l="100000" b="100000"/></a:path>"#;
            assert_eq!(
                middle(&corner.replace(r#"b="100000""#, r#"t="0" r="0" b="100000""#)),
                (json!("radial"), json!("circle"), json!(100), json!(0))
            );
            assert_eq!(
                middle(r#"<a:path path="rect"/>"#),
                (json!("radial"), json!("ellipse"), json!(50), json!(50))
            );
        });
    }
}
