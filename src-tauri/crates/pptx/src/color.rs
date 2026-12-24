//! Colour resolution: scheme slots, colour map and every OOXML modifier.

use std::collections::HashMap;
use std::sync::Arc;

use crate::theme::Theme;
use crate::xml::XmlNode;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rgba {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

impl Rgba {
    pub(crate) fn hex(self) -> String {
        let c = |v: f64| v.round().clamp(0.0, 255.0) as u8;
        if self.a < 0.999 {
            format!(
                "#{:02x}{:02x}{:02x}{:02x}",
                c(self.r),
                c(self.g),
                c(self.b),
                c(self.a * 255.0)
            )
        } else {
            format!("#{:02x}{:02x}{:02x}", c(self.r), c(self.g), c(self.b))
        }
    }

    pub(crate) fn from_hex(h: &str) -> Option<Rgba> {
        let h = h.trim_start_matches('#');
        if h.len() < 6 || !h.is_ascii() {
            return None;
        }
        let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok().map(f64::from);
        let a = if h.len() >= 8 {
            p(6).map_or(1.0, |v| v / 255.0)
        } else {
            1.0
        };
        Some(Rgba {
            r: p(0)?,
            g: p(2)?,
            b: p(4)?,
            a,
        })
    }
}

pub(crate) struct ColorCx {
    pub theme: Arc<Theme>,
    pub map: HashMap<String, String>,
}

pub(crate) fn is_color_node(n: &XmlNode) -> bool {
    matches!(
        n.name.as_str(),
        "a:srgbClr" | "a:schemeClr" | "a:sysClr" | "a:prstClr" | "a:scrgbClr" | "a:hslClr"
    )
}

pub(crate) fn color_child(parent: &XmlNode) -> Option<&XmlNode> {
    parent.children.iter().find(|c| is_color_node(c))
}

fn preset_color(name: &str) -> Option<&'static str> {
    Some(match name {
        "black" => "000000",
        "white" => "FFFFFF",
        "red" => "FF0000",
        "green" => "008000",
        "blue" => "0000FF",
        "yellow" => "FFFF00",
        "gray" | "grey" => "808080",
        "darkGray" | "darkGrey" => "A9A9A9",
        "lightGray" | "lightGrey" => "D3D3D3",
        "orange" => "FFA500",
        "purple" => "800080",
        "pink" => "FFC0CB",
        "brown" => "A52A2A",
        "cyan" | "aqua" => "00FFFF",
        "magenta" | "fuchsia" => "FF00FF",
        "lime" => "00FF00",
        "navy" => "000080",
        "maroon" => "800000",
        "olive" => "808000",
        "teal" => "008080",
        "silver" => "C0C0C0",
        "gold" => "FFD700",
        "darkRed" => "8B0000",
        "darkGreen" => "006400",
        "darkBlue" => "00008B",
        "lightBlue" => "ADD8E6",
        "lightGreen" => "90EE90",
        "lightYellow" => "FFFFE0",
        _ => return None,
    })
}

impl ColorCx {
    /// `ph` is the colour that `phClr` stands for, when a style reference supplies one.
    pub(crate) fn resolve(&self, node: &XmlNode, ph: Option<Rgba>) -> Option<Rgba> {
        let base = match node.name.as_str() {
            "a:srgbClr" => Rgba::from_hex(node.attr("val")?)?,
            "a:sysClr" => {
                let hex = node.attr("lastClr").map_or_else(
                    || match node.attr("val") {
                        Some("window" | "windowBackground") => "FFFFFF".to_string(),
                        _ => "000000".to_string(),
                    },
                    str::to_string,
                );
                Rgba::from_hex(&hex)?
            }
            "a:prstClr" => Rgba::from_hex(preset_color(node.attr("val")?)?)?,
            "a:scrgbClr" => {
                let ch = |n: &str| {
                    let v = node.attr_f(n).unwrap_or(0.0) / 100_000.0;
                    let v = v.clamp(0.0, 1.0);
                    linear_to_srgb(v) * 255.0
                };
                Rgba {
                    r: ch("r"),
                    g: ch("g"),
                    b: ch("b"),
                    a: 1.0,
                }
            }
            "a:hslClr" => {
                let h = node.attr_f("hue").unwrap_or(0.0) / 60_000.0;
                let s = node.attr_f("sat").unwrap_or(0.0) / 100_000.0;
                let l = node.attr_f("lum").unwrap_or(0.0) / 100_000.0;
                let (r, g, b) = hsl_to_rgb(h, s, l);
                Rgba { r, g, b, a: 1.0 }
            }
            "a:schemeClr" => {
                let key = node.attr("val")?;
                if key == "phClr" {
                    ph?
                } else {
                    let slot = self.map.get(key).map_or(key, String::as_str);
                    let hex = self
                        .theme
                        .colors
                        .get(slot)
                        .or_else(|| self.theme.colors.get(key))?;
                    Rgba::from_hex(hex)?
                }
            }
            _ => return None,
        };
        Some(apply_mods(node, base))
    }

    pub(crate) fn resolve_fill_parent(&self, parent: &XmlNode, ph: Option<Rgba>) -> Option<Rgba> {
        self.resolve(color_child(parent)?, ph)
    }
}

fn srgb_to_linear(v: f64) -> f64 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(v: f64) -> f64 {
    if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn apply_mods(node: &XmlNode, base: Rgba) -> Rgba {
    let mut c = base;
    for m in &node.children {
        let v = m.attr_f("val").unwrap_or(0.0) / 100_000.0;
        match m.name.as_str() {
            "a:lumMod" | "a:lumOff" | "a:lum" | "a:hueMod" | "a:hueOff" | "a:hue" | "a:satMod"
            | "a:satOff" | "a:sat" => {
                let (mut h, mut s, mut l) = rgb_to_hsl(c.r, c.g, c.b);
                match m.name.as_str() {
                    "a:lumMod" => l *= v,
                    "a:lumOff" => l += v,
                    "a:lum" => l = v,
                    "a:satMod" => s *= v,
                    "a:satOff" => s += v,
                    "a:sat" => s = v,
                    "a:hueMod" => h *= v,
                    "a:hueOff" => h += m.attr_f("val").unwrap_or(0.0) / 60_000.0,
                    _ => h = m.attr_f("val").unwrap_or(0.0) / 60_000.0,
                }
                let (r, g, b) =
                    hsl_to_rgb(h.rem_euclid(360.0), s.clamp(0.0, 1.0), l.clamp(0.0, 1.0));
                c = Rgba { r, g, b, a: c.a };
            }
            "a:shade" | "a:tint" => {
                let ch = |x: f64| {
                    let lin = srgb_to_linear((x / 255.0).clamp(0.0, 1.0));
                    let out = if m.name == "a:shade" {
                        lin * v
                    } else {
                        lin * v + (1.0 - v)
                    };
                    linear_to_srgb(out.clamp(0.0, 1.0)) * 255.0
                };
                c = Rgba {
                    r: ch(c.r),
                    g: ch(c.g),
                    b: ch(c.b),
                    a: c.a,
                };
            }
            "a:alpha" => c.a = v.clamp(0.0, 1.0),
            "a:alphaMod" => c.a = (c.a * v).clamp(0.0, 1.0),
            "a:alphaOff" => c.a = (c.a + v).clamp(0.0, 1.0),
            "a:comp" => {
                let (h, s, l) = rgb_to_hsl(c.r, c.g, c.b);
                let (r, g, b) = hsl_to_rgb((h + 180.0).rem_euclid(360.0), s, l);
                c = Rgba { r, g, b, a: c.a };
            }
            "a:inv" => {
                c = Rgba {
                    r: 255.0 - c.r,
                    g: 255.0 - c.g,
                    b: 255.0 - c.b,
                    a: c.a,
                };
            }
            "a:gray" => {
                let y = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
                c = Rgba {
                    r: y,
                    g: y,
                    b: y,
                    a: c.a,
                };
            }
            _ => {}
        }
    }
    c
}

pub(crate) fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = f64::midpoint(max, min);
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

pub(crate) fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::xml::parse_xml;

    pub(crate) fn cx() -> ColorCx {
        let theme =
            Theme::for_tests(&[("accent1", "4472C4"), ("dk1", "000000"), ("lt1", "FFFFFF")]);
        let mut map = HashMap::new();
        map.insert("tx1".to_string(), "dk1".to_string());
        map.insert("bg1".to_string(), "lt1".to_string());
        ColorCx {
            theme: Arc::new(theme),
            map,
        }
    }

    fn res(xml: &str) -> String {
        let n = parse_xml(xml.as_bytes()).unwrap();
        cx().resolve(&n, Some(Rgba::from_hex("FF0000").unwrap()))
            .unwrap()
            .hex()
    }

    #[test]
    fn scheme_through_colour_map() {
        assert_eq!(res(r#"<a:schemeClr val="tx1"/>"#), "#000000");
        assert_eq!(res(r#"<a:schemeClr val="bg1"/>"#), "#ffffff");
        assert_eq!(res(r#"<a:schemeClr val="accent1"/>"#), "#4472c4");
    }

    #[test]
    fn placeholder_colour() {
        assert_eq!(res(r#"<a:schemeClr val="phClr"/>"#), "#ff0000");
    }

    #[test]
    fn lum_mod_and_off_work_in_hsl() {
        let c = res(r#"<a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr>"#);
        let r = Rgba::from_hex(&c).unwrap();
        assert!(r.r < f64::from(0x44) && r.b < f64::from(0xC4));
        let lighter = res(
            r#"<a:schemeClr val="accent1"><a:lumMod val="40000"/><a:lumOff val="60000"/></a:schemeClr>"#,
        );
        let l = Rgba::from_hex(&lighter).unwrap();
        assert!(l.r > f64::from(0xB0) && l.b > f64::from(0xE0));
    }

    #[test]
    fn tint_runs_in_linear_light() {
        let c = res(r#"<a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr>"#);
        let r = Rgba::from_hex(&c).unwrap();
        assert!((r.r - f64::from(0xCF)).abs() <= 2.0, "{c}");
        assert!((r.g - f64::from(0xD5)).abs() <= 2.0, "{c}");
        assert!((r.b - f64::from(0xEA)).abs() <= 2.0, "{c}");
    }

    #[test]
    fn shade_darkens_and_alpha_is_kept() {
        let c = res(
            r#"<a:srgbClr val="FFFFFF"><a:shade val="50000"/><a:alpha val="50000"/></a:srgbClr>"#,
        );
        let r = Rgba::from_hex(&c).unwrap();
        assert!(r.r < 200.0 && r.r > 150.0);
        assert!((r.a - 0.5).abs() < 0.01);
        assert_eq!(c.len(), 9);
    }

    #[test]
    fn comp_inv_gray() {
        let dark_red = |how: &str| res(&format!(r#"<a:srgbClr val="800000">{how}</a:srgbClr>"#));
        assert_eq!(dark_red("<a:inv/>"), "#7fffff");
        assert_eq!(dark_red("<a:comp/>"), "#008080");
        // Red looks darker than a third of white.
        assert_eq!(dark_red("<a:gray/>"), "#262626");
    }

    #[test]
    fn every_way_to_write_a_colour_is_read() {
        for (xml, hex) in [
            (r#"<a:srgbClr val="12AB9F"/>"#, "#12ab9f"),
            (r#"<a:sysClr val="windowText" lastClr="123456"/>"#, "#123456"),
            (r#"<a:sysClr val="window"/>"#, "#ffffff"),
            (r#"<a:sysClr val="windowText"/>"#, "#000000"),
            (r#"<a:scrgbClr r="100000" g="0" b="0"/>"#, "#ff0000"),
            (r#"<a:scrgbClr r="0" g="100000" b="0"/>"#, "#00ff00"),
            (r#"<a:hslClr hue="7200000" sat="100000" lum="50000"/>"#, "#00ff00"),
            (r#"<a:hslClr hue="14400000" sat="100000" lum="50000"/>"#, "#0000ff"),
        ] {
            assert_eq!(res(xml), hex, "{xml}");
        }
    }

    #[test]
    fn a_colour_with_a_name_is_the_one_powerpoint_means() {
        for (names, hex) in [
            ("black", "#000000"),
            ("white", "#ffffff"),
            ("red", "#ff0000"),
            ("green", "#008000"),
            ("lime", "#00ff00"),
            ("blue", "#0000ff"),
            ("yellow", "#ffff00"),
            ("gray grey", "#808080"),
            ("darkGray darkGrey", "#a9a9a9"),
            ("lightGray lightGrey", "#d3d3d3"),
            ("silver", "#c0c0c0"),
            ("orange", "#ffa500"),
            ("gold", "#ffd700"),
            ("purple", "#800080"),
            ("pink", "#ffc0cb"),
            ("brown", "#a52a2a"),
            ("cyan aqua", "#00ffff"),
            ("magenta fuchsia", "#ff00ff"),
            ("navy", "#000080"),
            ("maroon", "#800000"),
            ("olive", "#808000"),
            ("teal", "#008080"),
            ("darkRed", "#8b0000"),
            ("darkGreen", "#006400"),
            ("darkBlue", "#00008b"),
            ("lightBlue", "#add8e6"),
            ("lightGreen", "#90ee90"),
            ("lightYellow", "#ffffe0"),
        ] {
            for name in names.split(' ') {
                assert_eq!(res(&format!(r#"<a:prstClr val="{name}"/>"#)), hex, "{name}");
            }
        }
    }

    #[test]
    fn every_change_to_a_colour_is_made_the_way_it_says() {
        for (changes, hex) in [
            (r#"<a:hueOff val="7200000"/>"#, "#00ff00"),
            (r#"<a:hue val="14400000"/>"#, "#0000ff"),
            (r#"<a:sat val="0"/>"#, "#808080"),
            (r#"<a:satOff val="-100000"/>"#, "#808080"),
            (r#"<a:lum val="100000"/>"#, "#ffffff"),
            (r#"<a:lumOff val="50000"/>"#, "#ffffff"),
            (r#"<a:lumMod val="0"/>"#, "#000000"),
            (r#"<a:alpha val="50000"/>"#, "#ff000080"),
            (r#"<a:alphaOff val="-50000"/>"#, "#ff000080"),
            (r#"<a:alpha val="50000"/><a:alphaMod val="50000"/>"#, "#ff000040"),
        ] {
            let xml = format!(r#"<a:srgbClr val="FF0000">{changes}</a:srgbClr>"#);
            assert_eq!(res(&xml), hex, "{changes}");
        }
    }

    #[test]
    fn hue_and_sat_mods() {
        let c = res(r#"<a:srgbClr val="4472C4"><a:satMod val="0"/></a:srgbClr>"#);
        let r = Rgba::from_hex(&c).unwrap();
        assert!((r.r - r.b).abs() < 1.0);
        let h = res(r#"<a:srgbClr val="00FF00"><a:hueMod val="200000"/></a:srgbClr>"#);
        assert_eq!(h, "#0000ff");
    }
}
