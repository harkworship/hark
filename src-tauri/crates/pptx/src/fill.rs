//! Fills, outlines and shadows, with theme style references.

use serde_json::{json, Value};

use crate::color::{color_child, Rgba};
use crate::ctx::{n1, Walker};
use crate::pkg::{Picture, Rels};
use crate::xml::XmlNode;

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
        for (n, rels) in sppr {
            if let Some(f) = n.children.iter().find(|c| is_fill(c)) {
                return self.paint_from(f, None, rels);
            }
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
    use crate::text::tests::with_walker;
    use crate::xml::parse_xml;

    #[test]
    fn style_refs_use_the_theme_and_phclr() {
        let mut theme = crate::theme::Theme::for_tests(&[("accent1", "4472C4")]);
        theme.fills =
            vec![parse_xml(br#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#).unwrap()];
        theme.lines = vec![parse_xml(
            br#"<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill><a:prstDash val="sysDash"/></a:ln>"#,
        )
        .unwrap()];
        let color = crate::color::ColorCx {
            theme: std::sync::Arc::new(theme),
            map: std::collections::HashMap::default(),
        };
        let style = parse_xml(
            br#"<p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef>
            <a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></p:style>"#,
        )
        .unwrap();
        let zip = crate::tests::tiny_zip();
        let pkg = crate::pkg::Package::open(&zip).unwrap();
        let deck = crate::ctx::DeckCx {
            pkg: &pkg,
            media: crate::media::MediaTable::default(),
            k: 1.0 / 6350.0,
            w: 1920.0,
            h: 1080.0,
            default_text: None,
            tables: crate::table::TableStyles::default(),
            slide_paths: vec![],
            id_prefix: String::new(),
        };
        let rels = crate::pkg::Rels::default();
        let w = Walker::new(&deck, &color, &rels, 1, 1);
        match w.find_paint(&[], Some(&style)) {
            Paint::Solid(c) => assert_eq!(c.hex(), "#4472c4"),
            _ => panic!("expected a solid fill"),
        }
        let l = w.find_line(&[], Some(&style));
        assert_eq!(l.width, 3.0);
        assert_eq!(l.dash, Some("dash"));
        assert!(l.color.unwrap().r < f64::from(0x44));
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
}
