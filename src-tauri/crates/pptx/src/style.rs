//! Text styles: one level of paragraph and run properties, and the nine-level
//! inheritance chain (text styles, master, layout, slide).

use crate::color::{ColorCx, Rgba};
use crate::pkg::{Picture, Rels};
use crate::xml::XmlNode;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Spc {
    /// A fraction of the line, so 1.0 is 100%.
    Pct(f64),
    Pts(f64),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Bu {
    None,
    Char(String),
    Auto(String, u32),
    Blip(Picture),
}

#[derive(Clone, Default, Debug)]
pub(crate) struct Lvl {
    pub algn: Option<String>,
    pub mar_l: Option<f64>,
    pub indent: Option<f64>,
    pub ln_spc: Option<Spc>,
    pub spc_bef: Option<Spc>,
    pub spc_aft: Option<Spc>,
    pub bu: Option<Bu>,
    pub bu_clr: Option<String>,
    pub bu_sz: Option<f64>,
    pub bu_font: Option<String>,
    pub sz: Option<f64>,
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<bool>,
    pub strike: Option<bool>,
    pub baseline: Option<f64>,
    pub spc: Option<f64>,
    pub caps: Option<bool>,
    pub color: Option<String>,
    pub font: Option<String>,
    pub highlight: Option<String>,
    pub shadow: Option<serde_json::Value>,
    pub glow: Option<serde_json::Value>,
    pub outline: Option<serde_json::Value>,
}

macro_rules! over {
    ($s:ident, $o:ident, $($f:ident),*) => {
        $( if $o.$f.is_some() { $s.$f = $o.$f.clone(); } )*
    };
}

impl Lvl {
    pub(crate) fn over(&mut self, o: &Lvl) {
        over!(
            self, o, algn, mar_l, indent, ln_spc, spc_bef, spc_aft, bu, bu_clr, bu_sz, bu_font, sz,
            b, i, u, strike, baseline, spc, caps, color, font, highlight, shadow, glow, outline
        );
    }
}

/// A percentage in thousandths, as Transitional writes it ("90000"), or with a
/// percent sign, as Strict does ("90%").
pub(crate) fn pct_val(n: &XmlNode) -> Option<f64> {
    let v = n.attr("val")?.trim();
    match v.strip_suffix('%') {
        Some(p) => p.trim().parse::<f64>().ok().map(|p| p * 1000.0),
        None => v.parse().ok(),
    }
}

fn spc_of(n: &XmlNode) -> Option<Spc> {
    if let Some(p) = n.child("a:spcPct").and_then(pct_val) {
        return Some(Spc::Pct(p / 100_000.0));
    }
    n.child("a:spcPts")
        .and_then(|c| c.attr_f("val"))
        .map(|p| Spc::Pts(p / 100.0))
}

pub(crate) struct StyleEnv<'a> {
    pub color: &'a ColorCx,
    pub k: f64,
}

impl StyleEnv<'_> {
    /// Run properties from `a:rPr`, `a:defRPr` or `a:endParaRPr`.
    pub(crate) fn rpr(&self, n: &XmlNode, l: &mut Lvl) {
        if let Some(v) = n.attr_f("sz") {
            l.sz = Some(v / 100.0);
        }
        if let Some(v) = n.attr_bool("b") {
            l.b = Some(v);
        }
        if let Some(v) = n.attr_bool("i") {
            l.i = Some(v);
        }
        if let Some(v) = n.attr("u") {
            l.u = Some(v != "none");
        }
        if let Some(v) = n.attr("strike") {
            l.strike = Some(v != "noStrike");
        }
        if let Some(v) = n.attr_f("baseline") {
            l.baseline = Some(v / 1000.0);
        }
        if let Some(v) = n.attr_f("spc") {
            l.spc = Some(v / 100.0);
        }
        if let Some(v) = n.attr("cap") {
            l.caps = Some(v == "all");
        }
        if let Some(f) = n.child("a:solidFill") {
            if let Some(c) = self.color.resolve_fill_parent(f, None) {
                l.color = Some(c.hex());
            }
        }
        if let Some(face) = n.child("a:latin").and_then(|f| f.attr("typeface")) {
            if let Some(name) = self.color.theme.font(face) {
                l.font = Some(name);
            }
        }
        if let Some(h) = n.child("a:highlight") {
            if let Some(c) = self.color.resolve_fill_parent(h, None) {
                l.highlight = Some(c.hex());
            }
        }
        if let Some(e) = n.child("a:effectLst") {
            if let Some(s) = e.child("a:outerShdw") {
                let color = self
                    .color
                    .resolve_fill_parent(s, None)
                    .map_or_else(|| "#00000080".to_string(), Rgba::hex);
                let dist = s.attr_f("dist").unwrap_or(0.0) * self.k;
                let dir = s.attr_f("dir").unwrap_or(0.0) / 60_000.0;
                let (sn, cs) = dir.to_radians().sin_cos();
                l.shadow = Some(serde_json::json!({
                    "color": color,
                    "blur": round1(s.attr_f("blurRad").unwrap_or(0.0) * self.k),
                    "x": round1(dist * cs),
                    "y": round1(dist * sn),
                }));
            }
            if let Some(g) = e.child("a:glow") {
                if let Some(c) = self.color.resolve_fill_parent(g, None) {
                    l.glow = Some(
                        serde_json::json!({"type": "glow", "intensity": 60, "color": c.hex()}),
                    );
                }
            }
        }
        if let Some(ln) = n.child("a:ln") {
            if let Some(c) = ln
                .child("a:solidFill")
                .and_then(|f| self.color.resolve_fill_parent(f, None))
            {
                let w = ln.attr_f("w").unwrap_or(12700.0) * self.k;
                l.outline = Some(serde_json::json!({"color": c.hex(), "width": round1(w)}));
            }
        }
    }

    /// Paragraph properties from `a:pPr` or `a:lvlNpPr`, including its `a:defRPr`. `rels` are
    /// those of the part it's written in, which find a bullet's picture.
    pub(crate) fn ppr(&self, n: &XmlNode, rels: &Rels) -> Lvl {
        let mut l = Lvl::default();
        if let Some(v) = n.attr("algn") {
            l.algn = Some(v.to_string());
        }
        if let Some(v) = n.attr_f("marL") {
            l.mar_l = Some(v);
        }
        if let Some(v) = n.attr_f("indent") {
            l.indent = Some(v);
        }
        if let Some(c) = n.child("a:lnSpc") {
            l.ln_spc = spc_of(c);
        }
        if let Some(c) = n.child("a:spcBef") {
            l.spc_bef = spc_of(c);
        }
        if let Some(c) = n.child("a:spcAft") {
            l.spc_aft = spc_of(c);
        }
        for c in &n.children {
            match c.name.as_str() {
                "a:buNone" => l.bu = Some(Bu::None),
                "a:buChar" => {
                    if let Some(ch) = c.attr("char") {
                        l.bu = Some(Bu::Char(ch.to_string()));
                    }
                }
                "a:buAutoNum" => {
                    l.bu = Some(Bu::Auto(
                        c.attr("type").unwrap_or("arabicPeriod").to_string(),
                        c.attr_f("startAt").map_or(1, |v| v.max(1.0) as u32),
                    ));
                }
                "a:buBlip" => {
                    if let Some(id) = c.descendant("a:blip").and_then(|b| b.attr("r:embed")) {
                        l.bu = Some(Bu::Blip(rels.picture(id)));
                    }
                }
                "a:buClr" => {
                    if let Some(col) = self.color.resolve_fill_parent(c, None) {
                        l.bu_clr = Some(col.hex());
                    }
                }
                "a:buSzPct" => l.bu_sz = pct_val(c).map(|v| v / 100_000.0),
                "a:buFont" => {
                    if let Some(f) = c.attr("typeface") {
                        l.bu_font = Some(f.to_string());
                    }
                }
                _ => {}
            }
        }
        if let Some(d) = n.child("a:defRPr") {
            self.rpr(d, &mut l);
        }
        l
    }

    /// Fold `a:lstStyle`-like nodes (level by level) over `chain`. `rels` are those of the
    /// part the list is written in.
    pub(crate) fn apply_list(&self, chain: &mut [Lvl; 9], list: &XmlNode, rels: &Rels) {
        if let Some(def) = list.child("a:defPPr") {
            let d = self.ppr(def, rels);
            for lvl in chain.iter_mut() {
                lvl.over(&d);
            }
        }
        for (i, lvl) in chain.iter_mut().enumerate() {
            if let Some(n) = list.child(&format!("a:lvl{}pPr", i + 1)) {
                lvl.over(&self.ppr(n, rels));
            }
        }
    }
}

pub(crate) fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::tests::cx;
    use crate::xml::parse_xml;

    #[test]
    fn levels_inherit_in_order() {
        let c = cx();
        let env = StyleEnv {
            color: &c,
            k: 1.0 / 6350.0,
        };
        let mut chain: [Lvl; 9] = Default::default();
        let master = parse_xml(
            br#"<p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600" algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc>
            <a:buChar char="x"/><a:defRPr sz="2800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr>
            <a:lvl2pPr marL="685800"><a:defRPr sz="2400"/></a:lvl2pPr></p:bodyStyle>"#,
        )
        .unwrap();
        let layout = parse_xml(
            br#"<a:lstStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr><a:lvl2pPr algn="ctr"/></a:lstStyle>"#,
        )
        .unwrap();
        env.apply_list(&mut chain, &master, &Rels::default());
        env.apply_list(&mut chain, &layout, &Rels::default());
        assert_eq!(chain[0].sz, Some(32.0));
        assert_eq!(chain[0].color.as_deref(), Some("#000000"));
        assert_eq!(chain[0].bu, Some(Bu::Char("x".into())));
        assert_eq!(chain[0].ln_spc, Some(Spc::Pct(0.9)));
        assert_eq!(chain[1].sz, Some(24.0));
        assert_eq!(chain[1].algn.as_deref(), Some("ctr"));
        assert_eq!(chain[1].mar_l, Some(685_800.0));
        assert!(chain[8].sz.is_none());
    }

    #[test]
    fn runs_read_strike_baseline_and_spacing() {
        let c = cx();
        let env = StyleEnv { color: &c, k: 1.0 };
        let n = parse_xml(
            br#"<a:rPr sz="1400" b="1" strike="sngStrike" baseline="30000" spc="200" u="sng"/>"#,
        )
        .unwrap();
        let mut l = Lvl::default();
        env.rpr(&n, &mut l);
        assert_eq!(l.sz, Some(14.0));
        assert_eq!(l.b, Some(true));
        assert_eq!(l.strike, Some(true));
        assert_eq!(l.baseline, Some(30.0));
        assert_eq!(l.spc, Some(2.0));
        assert_eq!(l.u, Some(true));
    }

    fn run_style(attrs: &str, inside: &str) -> Lvl {
        let c = cx();
        let mut l = Lvl::default();
        let n = parse_xml(format!("<a:rPr {attrs}>{inside}</a:rPr>").as_bytes()).unwrap();
        StyleEnv { color: &c, k: 1.0 / 6350.0 }.rpr(&n, &mut l);
        l
    }

    #[test]
    fn a_run_can_switch_off_what_its_box_switched_on() {
        let off = run_style(r#"b="0" i="0" u="none" strike="noStrike" cap="none""#, "");
        assert_eq!((off.b, off.i, off.u), (Some(false), Some(false), Some(false)));
        assert_eq!((off.strike, off.caps), (Some(false), Some(false)));
        let on = run_style(r#"i="1" u="dbl" strike="dblStrike" cap="all" baseline="-25000""#, "");
        assert_eq!((on.i, on.u, on.strike, on.caps), (Some(true), Some(true), Some(true), Some(true)));
        assert_eq!(on.baseline, Some(-25.0));
        assert_eq!(run_style(r#"cap="small""#, "").caps, Some(false));
        let unsaid = run_style("", "");
        assert_eq!((unsaid.b, unsaid.i, unsaid.u, unsaid.strike, unsaid.caps), (None, None, None, None, None));
    }

    #[test]
    fn words_keep_their_highlight_glow_shadow_and_outline() {
        let red = r#"<a:srgbClr val="FF0000"/>"#;
        let l = run_style(
            "",
            &format!(
                r#"<a:highlight>{red}</a:highlight><a:ln w="12700"><a:solidFill>{red}</a:solidFill></a:ln>
                <a:effectLst><a:glow rad="63500">{red}</a:glow>
                <a:outerShdw blurRad="127000" dist="63500" dir="5400000">{red}</a:outerShdw></a:effectLst>"#
            ),
        );
        assert_eq!(l.highlight.as_deref(), Some("#ff0000"));
        assert_eq!(l.glow.unwrap()["color"], "#ff0000");
        assert_eq!(l.outline.unwrap(), serde_json::json!({"color": "#ff0000", "width": 2.0}));
        assert_eq!(
            l.shadow.unwrap(),
            serde_json::json!({"color": "#ff0000", "blur": 20.0, "x": 0.0, "y": 10.0})
        );
    }

    #[test]
    fn spacing_is_a_share_of_the_line_or_a_size_in_points() {
        let c = cx();
        let env = StyleEnv { color: &c, k: 1.0 };
        let l = env.ppr(
            &parse_xml(
                br#"<a:pPr><a:lnSpc><a:spcPct val="90%"/></a:lnSpc><a:spcBef><a:spcPts val="600"/></a:spcBef>
                <a:spcAft><a:spcPct val="20000"/></a:spcAft></a:pPr>"#,
            )
            .unwrap(),
            &Rels::default(),
        );
        assert_eq!(l.ln_spc, Some(Spc::Pct(0.9)));
        assert_eq!(l.spc_bef, Some(Spc::Pts(6.0)));
        assert_eq!(l.spc_aft, Some(Spc::Pct(0.2)));
    }

    #[test]
    fn what_a_list_says_for_every_level_gives_way_to_a_level_of_its_own() {
        let c = cx();
        let env = StyleEnv { color: &c, k: 1.0 };
        let mut chain: [Lvl; 9] = Default::default();
        let list = parse_xml(
            br#"<a:lstStyle><a:defPPr algn="r"/><a:lvl1pPr algn="ctr"/><a:lvl9pPr algn="l"/></a:lstStyle>"#,
        )
        .unwrap();
        env.apply_list(&mut chain, &list, &Rels::default());
        let sides: Vec<_> = chain.iter().map(|l| l.algn.as_deref().unwrap()).collect();
        assert_eq!(sides, ["ctr", "r", "r", "r", "r", "r", "r", "r", "l"]);
    }

    #[test]
    fn bullets_cover_every_kind() {
        let c = cx();
        let env = StyleEnv { color: &c, k: 1.0 };
        let n = parse_xml(br#"<a:pPr><a:buClr><a:srgbClr val="FF0000"/></a:buClr><a:buSzPct val="80000"/><a:buFont typeface="Wingdings"/><a:buAutoNum type="alphaLcParen" startAt="3"/></a:pPr>"#).unwrap();
        let l = env.ppr(&n, &Rels::default());
        assert_eq!(l.bu, Some(Bu::Auto("alphaLcParen".into(), 3)));
        assert_eq!(l.bu_clr.as_deref(), Some("#ff0000"));
        assert_eq!(l.bu_sz, Some(0.8));
        assert_eq!(l.bu_font.as_deref(), Some("Wingdings"));
        let bare = env.ppr(&parse_xml(b"<a:pPr><a:buAutoNum/></a:pPr>").unwrap(), &Rels::default());
        assert_eq!(bare.bu, Some(Bu::Auto("arabicPeriod".into(), 1)));
        let drawn = env.ppr(
            &parse_xml(br#"<a:pPr><a:buBlip><a:blip r:embed="rId7"/></a:buBlip></a:pPr>"#).unwrap(),
            &Rels::default(),
        );
        assert!(matches!(drawn.bu, Some(Bu::Blip(p)) if p.id == "rId7"));
        let none = env.ppr(
            &parse_xml(br"<a:pPr><a:buNone/></a:pPr>").unwrap(),
            &Rels::default(),
        );
        assert_eq!(none.bu, Some(Bu::None));
    }
}
