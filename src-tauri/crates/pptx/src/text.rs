//! Text bodies: paragraphs, runs, bullets, spacing, insets and autofit.

use serde_json::{json, Value};

use crate::color::color_child;
use crate::ctx::{n1, num, put, Obj, Walker};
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
    /// `a:lstStyle` nodes from the master placeholder down to the slide shape.
    pub lists: Vec<&'a XmlNode>,
    /// `a:bodyPr` nodes from the master placeholder down to the slide shape.
    pub body_prs: Vec<&'a XmlNode>,
    /// Defaults from the shape style or table style, below any list style.
    pub base: Lvl,
    pub tx_body: Option<&'a XmlNode>,
    pub is_table_cell: bool,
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
            "u" => "◆",
            "s" => "◆",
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
        let target = w.rels.path(id?)?;
        let idx = w.deck.slide_paths.iter().position(|p| p == target)?;
        return Some(json!({ "slide": idx }));
    }
    let id = id?;
    let url = w.rels.external_target(id)?;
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
        lvl.over(&env.ppr(n));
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
                let raw = c.child("a:t").map(|t| t.text.as_str()).unwrap_or("");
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

fn fit_of(w: &Walker, spec: &BodySpec) -> (Option<&'static str>, f64, f64) {
    let _ = w;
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

pub(crate) fn build_body(w: &mut Walker, spec: &BodySpec) -> BodyOut {
    let env = StyleEnv {
        color: w.color,
        k: w.deck.k,
    };
    let mut chain: [Lvl; 9] = Default::default();
    if let Some(d) = &w.deck.default_text {
        env.apply_list(&mut chain, d);
    }
    let style_name = match spec.kind {
        PhKind::Title => Some("p:titleStyle"),
        PhKind::Body => Some("p:bodyStyle"),
        PhKind::Other => Some("p:otherStyle"),
        PhKind::None => None,
    };
    if let (Some(name), Some(tx)) = (style_name, w.inherit.tx_styles) {
        if let Some(s) = tx.child(name) {
            env.apply_list(&mut chain, s);
        }
    }
    for lvl in &mut chain {
        lvl.over(&spec.base);
    }
    for l in &spec.lists {
        env.apply_list(&mut chain, l);
    }
    if let Some(tx) = spec.tx_body {
        if let Some(l) = tx.child("a:lstStyle") {
            env.apply_list(&mut chain, l);
        }
    }

    let (fit, font_scale, ln_red) = fit_of(w, spec);
    let pt = w.pt();

    let mut paras: Vec<ParaR> = Vec::new();
    if let Some(tx) = spec.tx_body {
        for p in tx.children_named("a:p") {
            paras.push(read_paragraph(w, &env, &chain, p));
        }
    }
    let has_text = paras
        .iter()
        .any(|p| p.runs.iter().any(|r| !r.text.trim().is_empty()));

    // Box defaults come from the first run that has text, else the first paragraph.
    let first: Lvl = paras
        .iter()
        .flat_map(|p| p.runs.iter())
        .find(|r| !r.text.trim().is_empty())
        .map(|r| r.lvl.clone())
        .or_else(|| paras.first().map(|p| p.end.clone()))
        .unwrap_or_else(|| chain[0].clone());

    let size_pt = |l: &Lvl| l.sz.unwrap_or(18.0) * font_scale;
    let box_size = size_pt(&first) * pt;
    let box_font = first
        .font
        .clone()
        .unwrap_or_else(|| w.color.theme.minor.clone());
    let box_bold = first.b.unwrap_or(false);
    let box_italic = first.i.unwrap_or(false);
    let box_under = first.u.unwrap_or(false);
    let box_color = first.color.clone().unwrap_or_else(|| "#000000".into());
    let box_spc = first.spc.unwrap_or(0.0) * pt;
    let box_align = |l: &Lvl| match l.algn.as_deref() {
        Some("ctr") => "center",
        Some("r") => "right",
        Some("just" | "justLow" | "dist" | "thaiDist") => "justify",
        _ => "left",
    };
    let first_para_lvl = paras
        .first()
        .map_or_else(|| chain[0].clone(), |p| p.lvl.clone());
    let box_align_v = box_align(&first_para_lvl);
    let line_of = |l: &Lvl| -> (Value, bool) {
        match &l.ln_spc {
            Some(Spc::Pct(p)) => (num(((p - ln_red).max(0.5)) * LINE, 3), false),
            Some(Spc::Pts(p)) => (json!({ "px": n1(p * pt * font_scale) }), true),
            None => (num(LINE, 3), false),
        }
    };
    // The box default is always a multiple; exact spacing stays on each paragraph.
    let box_lh = match line_of(&first_para_lvl) {
        (v, false) => v,
        (_, true) => num(LINE, 3),
    };

    let mut text_parts: Vec<String> = Vec::new();
    let mut out_paras: Vec<Value> = Vec::new();
    let mut any_bullet = false;
    for p in &paras {
        let mut po = Obj::new();
        let mut runs_out: Vec<Value> = Vec::new();
        let mut ptext = String::new();
        let psize_pt = p
            .runs
            .first()
            .map_or_else(|| size_pt(&p.end), |r| size_pt(&r.lvl));
        for r in &p.runs {
            ptext.push_str(&r.text);
            let mut ro = Obj::new();
            put(&mut ro, "text", r.text.clone());
            let fam = r
                .lvl
                .font
                .clone()
                .unwrap_or_else(|| w.color.theme.minor.clone());
            if fam != box_font {
                put(&mut ro, "fontFamily", fam.clone());
            }
            let sz = size_pt(&r.lvl) * pt;
            if (sz - box_size).abs() > 0.05 {
                put(&mut ro, "fontSize", n1(sz));
            }
            let bold = r.lvl.b.unwrap_or(false);
            if bold != box_bold {
                put(&mut ro, "fontWeight", if bold { 700 } else { 400 });
            }
            let col = r.lvl.color.clone().unwrap_or_else(|| "#000000".into());
            if col != box_color {
                put(&mut ro, "color", col);
            }
            let it = r.lvl.i.unwrap_or(false);
            if it != box_italic {
                put(&mut ro, "italic", it);
            }
            let un = r.lvl.u.unwrap_or(false);
            if un != box_under {
                put(&mut ro, "underline", un);
            }
            let sp = r.lvl.spc.unwrap_or(0.0) * pt;
            if (sp - box_spc).abs() > 0.05 {
                put(&mut ro, "letterSpacing", n1(sp));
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
            if !r.text.is_empty() && r.text != "\n" {
                let key = format!(
                    "{}|{}|{}",
                    fam,
                    if bold { "b" } else { "r" },
                    if it { "i" } else { "n" }
                );
                w.fonts.entry(key).or_default().extend(r.text.chars());
            }
            runs_out.push(Value::Object(ro));
        }
        if runs_out.is_empty() {
            let mut ro = Obj::new();
            put(&mut ro, "text", "");
            let sz = size_pt(&p.end) * pt;
            if (sz - box_size).abs() > 0.05 {
                put(&mut ro, "fontSize", n1(sz));
            }
            runs_out.push(Value::Object(ro));
        }
        put(&mut po, "runs", Value::Array(runs_out));
        // A paragraph smaller than the box says so, or its line stays box height.
        let tallest = p
            .runs
            .iter()
            .map(|r| size_pt(&r.lvl))
            .fold(None, |m: Option<f64>, s| Some(m.map_or(s, |m| m.max(s))))
            .unwrap_or_else(|| size_pt(&p.end))
            * pt;
        if tallest < box_size - 0.05 {
            put(&mut po, "fontSize", n1(tallest));
        }
        let al = box_align(&p.lvl);
        if al != box_align_v {
            put(&mut po, "align", al);
        }
        let (lh, _) = line_of(&p.lvl);
        if lh != box_lh {
            put(&mut po, "lineHeight", lh);
        }
        let space = |s: &Option<Spc>| -> f64 {
            match s {
                Some(Spc::Pct(v)) => v * psize_pt * pt * LINE,
                Some(Spc::Pts(v)) => v * pt,
                None => 0.0,
            }
        };
        let sb = space(&p.lvl.spc_bef) * if font_scale < 1.0 { font_scale } else { 1.0 };
        let sa = space(&p.lvl.spc_aft) * if font_scale < 1.0 { font_scale } else { 1.0 };
        if sb > 0.05 {
            put(&mut po, "spaceBefore", n1(sb));
        }
        if sa > 0.05 {
            put(&mut po, "spaceAfter", n1(sa));
        }
        if p.level > 0 {
            put(&mut po, "level", p.level);
        }
        let mar = p.lvl.mar_l.unwrap_or(0.0) * w.deck.k;
        let ind = p.lvl.indent.unwrap_or(0.0) * w.deck.k;
        if mar.abs() > 0.05 {
            put(&mut po, "indent", n1(mar));
        }
        if ind.abs() > 0.05 {
            put(&mut po, "hanging", n1(ind));
        }
        match &p.lvl.bu {
            Some(Bu::Char(c)) if !ptext.trim().is_empty() => {
                let mapped = wingdings(c, p.lvl.bu_font.as_deref());
                let mut b = Obj::new();
                put(&mut b, "char", mapped.clone().unwrap_or_else(|| c.clone()));
                if mapped.is_none() {
                    if let Some(f) = &p.lvl.bu_font {
                        put(&mut b, "font", f.clone());
                    }
                }
                bullet_extras(&mut b, &p.lvl);
                put(&mut po, "list", "bullet");
                put(&mut po, "bullet", Value::Object(b));
                any_bullet = true;
            }
            Some(Bu::Auto(kind, start)) if !ptext.trim().is_empty() => {
                let mut b = Obj::new();
                put(&mut b, "auto", kind.clone());
                if *start > 1 {
                    put(&mut b, "start", *start);
                }
                bullet_extras(&mut b, &p.lvl);
                put(&mut po, "list", "number");
                put(&mut po, "bullet", Value::Object(b));
                any_bullet = true;
            }
            Some(Bu::Blip(id)) if !ptext.trim().is_empty() => {
                let mut b = Obj::new();
                if let Some(path) = w.rels.path(id) {
                    let key = w.deck.media.image(path, None, 64.0, 64.0);
                    put(&mut b, "image", key);
                    bullet_extras(&mut b, &p.lvl);
                    put(&mut po, "list", "bullet");
                    put(&mut po, "bullet", Value::Object(b));
                    any_bullet = true;
                }
            }
            _ => {}
        }
        text_parts.push(ptext);
        out_paras.push(Value::Object(po));
    }
    let _ = any_bullet;

    let mut body = Obj::new();
    let text = text_parts.join("\n");
    put(&mut body, "text", text.clone());
    if !out_paras.is_empty() {
        put(&mut body, "paragraphs", Value::Array(out_paras));
    }
    put(&mut body, "fontFamily", box_font);
    put(&mut body, "fontSize", n1(box_size));
    put(&mut body, "fontWeight", if box_bold { 700 } else { 400 });
    put(&mut body, "color", box_color);
    put(&mut body, "italic", box_italic);
    put(&mut body, "underline", box_under);
    put(&mut body, "align", box_align_v);
    let anchor = match body_attr(spec, "anchor") {
        Some("ctr") => "middle",
        Some("b") => "bottom",
        _ => "top",
    };
    put(&mut body, "vAlign", anchor);
    put(&mut body, "lineHeight", box_lh);
    put(&mut body, "letterSpacing", n1(box_spc));
    if let Some(s) = &first.shadow {
        put(&mut body, "shadow", s.clone());
    } else {
        put(&mut body, "shadow", Value::Null);
    }
    if let Some(o) = &first.outline {
        put(&mut body, "outline", o.clone());
    } else {
        put(&mut body, "outline", Value::Null);
    }
    if first.shadow.is_none() {
        if let Some(g) = &first.glow {
            put(&mut body, "effect", g.clone());
        }
    }
    if let Some(f) = fit {
        put(&mut body, "fit", f);
    }

    let k = w.deck.k;
    let inset = |name: &str, dflt: f64| {
        body_attr(spec, name)
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(dflt)
            * k
    };
    let (l, t, r, b) = (
        inset("lIns", 91_440.0),
        inset("tIns", 45_720.0),
        inset("rIns", 91_440.0),
        inset("bIns", 45_720.0),
    );
    let dflt = (91_440.0 * k, 45_720.0 * k);
    let std_inset = (l - 14.4).abs() < 0.05
        && (r - 14.4).abs() < 0.05
        && (t - 7.2).abs() < 0.05
        && (b - 7.2).abs() < 0.05;
    let _ = dflt;
    if !std_inset || spec.is_table_cell {
        put(
            &mut body,
            "inset",
            json!({"l": n1(l), "t": n1(t), "r": n1(r), "b": n1(b)}),
        );
    }
    if let Some(cols) = body_attr(spec, "numCol")
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|c| *c > 1)
    {
        let gap = body_attr(spec, "spcCol")
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0)
            * k;
        put(&mut body, "columns", json!({"count": cols, "gap": n1(gap)}));
    }
    match body_attr(spec, "vert") {
        Some("vert" | "eaVert" | "wordArtVert" | "mongolianVert") => {
            put(&mut body, "vertical", "vert");
        }
        Some("vert270") => put(&mut body, "vertical", "vert270"),
        _ => {}
    }
    let wordart = spec.body_prs.iter().any(|b| {
        b.child("a:prstTxWarp")
            .and_then(|n| n.attr("prst"))
            .is_some_and(|p| p != "textNoShape")
    });
    if wordart && has_text {
        w.issue("wordart", None, "Warped text is shown as plain text.");
    }

    BodyOut { body, has_text }
}

fn bullet_extras(b: &mut Obj, l: &Lvl) {
    if let Some(c) = &l.bu_clr {
        put(b, "color", c.clone());
    }
    if let Some(s) = l.bu_sz.filter(|s| (s - 1.0).abs() > 0.01) {
        put(b, "size", num(s, 3));
    }
}

/// The first colour inside a `p:style` child such as `a:fontRef`.
pub(crate) fn style_child_color(w: &Walker, style: Option<&XmlNode>, name: &str) -> Option<String> {
    let c = color_child(style?.child(name)?)?;
    w.color.resolve(c, None).map(|c| c.hex())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::color::tests::cx;
    use crate::ctx::DeckCx;
    use crate::media::MediaTable;
    use crate::pkg::{Package, Rels};
    use crate::table::TableStyles;
    use crate::xml::parse_xml;

    pub(crate) fn with_walker<R>(f: impl FnOnce(&mut Walker) -> R) -> R {
        let pkg = Package::open(crate::tests::tiny_zip()).unwrap();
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
        let color = cx();
        let rels = Rels::default();
        let mut w = Walker::new(&deck, &color, &rels, 1, 3);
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
        with_walker(|w| {
            build_body(
                w,
                &BodySpec {
                    kind: PhKind::Body,
                    lists: lists.iter().collect(),
                    body_prs: bps.iter().collect(),
                    base: Lvl::default(),
                    tx_body: Some(&tx),
                    is_table_cell: false,
                },
            )
        })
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
    fn insets_anchor_and_columns() {
        let out = body(
            r#"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>"#,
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
            r#"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[r#"<a:bodyPr><a:spAutoFit/></a:bodyPr>"#],
        );
        assert_eq!(grow.body["fit"], "grow");
        let plain = body(
            r#"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>"#,
            &[],
            &[r#"<a:bodyPr><a:normAutofit/></a:bodyPr>"#],
        );
        assert_eq!(plain.body["fit"], "shrink");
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
        let tx = parse_xml(br#"<p:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>"#).unwrap();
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
                    is_table_cell: false,
                },
            );
            assert_eq!(w.issues[0].code, "wordart");
        });
    }
}
