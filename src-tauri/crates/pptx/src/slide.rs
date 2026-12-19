//! One slide: the shape tree, placeholders, background, notes, transition and builds.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::anim;
use crate::color::{color_child, ColorCx};
use crate::ctx::{n1, put, DeckCx, Inherit, Issue, Obj, Walker};
use crate::fill::Paint;
use crate::geom_glue;
use crate::media::hex16;
use crate::pkg::{Package, Rels, MAX_ELEMENTS};
use crate::shape::{ph_node, Cx, PhInfo};
use crate::text::{build_body, BodySpec, PhKind};
use crate::theme::Theme;
use crate::xform::{group_transform, read_xfrm, Affine};
use crate::xml::XmlNode;

pub(crate) struct SlideOut {
    pub slide: Obj,
    pub issues: Vec<Issue>,
    pub fonts: HashMap<String, BTreeSet<char>>,
}

fn norm_layout(t: Option<&str>) -> &str {
    match t {
        Some("ctrTitle") => "title",
        None => "obj",
        Some(o) => o,
    }
}

fn norm_master(t: Option<&str>) -> &str {
    match t {
        Some("title" | "ctrTitle") => "title",
        Some(t @ ("dt" | "ftr" | "sldNum")) => t,
        _ => "body",
    }
}

fn ph_list(root: &XmlNode) -> Vec<&XmlNode> {
    root.path(&["p:cSld", "p:spTree"])
        .map(|t| {
            t.children
                .iter()
                .filter(|c| c.name == "p:sp" && ph_node(c).is_some())
                .collect()
        })
        .unwrap_or_default()
}

/// The layout placeholder a slide one takes after: the same index, else the
/// same type. A slide placeholder with an index only falls back to one of the
/// same type that has no index, so a second content box doesn't take after
/// another numbered box that happens to be first.
fn ph_match<'b>(list: &[&'b XmlNode], ph: &XmlNode) -> Option<&'b XmlNode> {
    let idx = ph.attr("idx");
    if let Some(i) = idx {
        if let Some(m) = list
            .iter()
            .find(|s| ph_node(s).and_then(|p| p.attr("idx")) == Some(i))
        {
            return Some(m);
        }
    }
    let ty = norm_layout(ph.attr("type"));
    list.iter()
        .find(|s| {
            ph_node(s).is_some_and(|p| {
                norm_layout(p.attr("type")) == ty && (idx.is_none() || p.attr("idx").is_none())
            })
        })
        .copied()
}

fn master_match<'b>(list: &[&'b XmlNode], ph: &XmlNode) -> Option<&'b XmlNode> {
    let ty = norm_master(ph.attr("type"));
    list.iter()
        .find(|s| ph_node(s).is_some_and(|p| norm_master(p.attr("type")) == ty))
        .copied()
}

fn kind_and_role(ty: Option<&str>) -> (PhKind, Option<&'static str>) {
    match ty {
        Some("title" | "ctrTitle") => (PhKind::Title, Some("title")),
        Some("subTitle") => (PhKind::Body, Some("subtitle")),
        Some("body") | None => (PhKind::Body, Some("body")),
        Some("dt") => (PhKind::Other, Some("date")),
        Some("ftr") => (PhKind::Other, Some("footer")),
        Some("sldNum") => (PhKind::Other, Some("slideNumber")),
        Some(_) => (PhKind::Body, None),
    }
}

fn node(name: &str) -> XmlNode {
    XmlNode {
        name: name.into(),
        ..XmlNode::default()
    }
}

fn rename_dsp(n: &mut XmlNode) {
    if let Some(rest) = n.name.strip_prefix("dsp:") {
        n.name = format!("p:{rest}");
    }
    for c in &mut n.children {
        rename_dsp(c);
    }
}

impl<'a> Walker<'a> {
    fn find_ph(&self, sp: &XmlNode) -> Option<PhInfo<'a>> {
        let ph = ph_node(sp)?;
        let layout_list = self.inherit.layout.map(ph_list).unwrap_or_default();
        let master_list = self.inherit.master.map(ph_list).unwrap_or_default();
        let layout = ph_match(&layout_list, ph);
        let master = master_match(&master_list, layout.and_then(ph_node).unwrap_or(ph));
        let ty = ph
            .attr("type")
            .or_else(|| layout.and_then(ph_node).and_then(|p| p.attr("type")));
        let (kind, role) = kind_and_role(ty);
        Some(PhInfo {
            layout,
            master,
            kind: Some(kind),
            role,
        })
    }

    fn push_el(&mut self, out: &mut Vec<Obj>, before: usize, o: Option<Obj>) {
        let Some(o) = o else {
            return;
        };
        if self.elements >= MAX_ELEMENTS {
            if self.elements == MAX_ELEMENTS {
                self.elements += 1;
                self.issue(
                    "too-many-elements",
                    None,
                    "This slide has more than 5,000 objects, so the rest were left out.",
                );
            }
            return;
        }
        self.elements += 1;
        if let Some(id) = o.get("id").and_then(Value::as_str) {
            for i in self.issues.iter_mut().skip(before) {
                if i.element.is_none() {
                    i.element = Some(id.to_string());
                }
            }
        }
        out.push(o);
    }

    pub(crate) fn walk_tree(&mut self, tree: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        for c in &tree.children {
            // Hidden layout and master parts can't be shown from Hark, so they're left out.
            if cx.decor
                && crate::shape::cnvpr(c)
                    .and_then(|n| n.attr_bool("hidden"))
                    .unwrap_or(false)
            {
                continue;
            }
            let before = self.issues.len();
            match c.name.as_str() {
                "p:sp" => {
                    let ph = if cx.decor {
                        if ph_node(c).is_some() {
                            continue;
                        }
                        PhInfo::default()
                    } else {
                        self.find_ph(c).unwrap_or_default()
                    };
                    let o = self.sp_element(c, cx, ph);
                    self.push_el(out, before, o);
                }
                "p:cxnSp" => {
                    let o = self.cxn_element(c, cx);
                    self.push_el(out, before, o);
                }
                "p:pic" => {
                    let o = self.pic_with_inherit(c, cx);
                    self.push_el(out, before, o);
                }
                "p:grpSp" => {
                    // A group with no transform leaves its children where they are.
                    let g = match c.path(&["p:grpSpPr", "a:xfrm"]) {
                        None => Affine::IDENTITY,
                        Some(x) => match group_transform(x) {
                            Some(g) => g,
                            None => continue,
                        },
                    };
                    let group = cx.group.clone().unwrap_or_else(|| self.ids.next());
                    let inner = Cx {
                        m: cx.m.then(&g),
                        group: Some(group),
                        ..cx.clone()
                    };
                    self.walk_tree(c, &inner, out);
                }
                "p:graphicFrame" => self.graphic_frame(c, cx, out),
                "mc:AlternateContent" => self.alternate(c, cx, out),
                _ => {}
            }
        }
    }

    fn pic_with_inherit(&mut self, c: &XmlNode, cx: &Cx) -> Option<Obj> {
        if c.path(&["p:spPr", "a:xfrm"]).is_none() {
            if let Some(ph) = ph_node(c) {
                let layout_list = self.inherit.layout.map(ph_list).unwrap_or_default();
                let xf = ph_match(&layout_list, ph).and_then(|l| l.path(&["p:spPr", "a:xfrm"]))?;
                let mut copy = c.clone();
                let mut sppr = copy
                    .child("p:spPr")
                    .cloned()
                    .unwrap_or_else(|| node("p:spPr"));
                sppr.children.insert(0, xf.clone());
                copy.children.retain(|n| n.name != "p:spPr");
                copy.children.push(sppr);
                return self.pic_element(&copy, cx);
            }
            return None;
        }
        self.pic_element(c, cx)
    }

    fn alternate(&mut self, alt: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        let choice = alt.child("mc:Choice");
        let fallback = alt.child("mc:Fallback");
        let (pick, what) = match choice {
            Some(c) if c.descendant("a14:m").is_some() => (fallback, Some("equation")),
            Some(c) if c.descendant("p:contentPart").is_some() => (fallback, Some("ink")),
            Some(c)
                if c.descendant("cx:chart").is_some()
                    || c.descendant("a:graphicData")
                        .is_some_and(|g| g.attr("uri").is_some_and(|u| u.contains("chartex"))) =>
            {
                self.issue(
                    "chart-kind",
                    None,
                    "This kind of chart isn't drawn by Hark, so its picture is shown instead.",
                );
                (fallback, Some("other"))
            }
            Some(c) => (Some(c), cx.what),
            None => (fallback, cx.what),
        };
        let Some(pick) = pick else {
            return;
        };
        let inner = Cx { what, ..cx.clone() };
        self.walk_tree(pick, &inner, out);
    }

    fn graphic_frame(&mut self, gf: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        let before = self.issues.len();
        let Some(xf) = gf.child("p:xfrm").and_then(read_xfrm) else {
            return;
        };
        let frame = crate::xform::place(&cx.m, &xf, self.deck.k);
        let data = gf.descendant("a:graphicData");
        let uri = data.and_then(|d| d.attr("uri")).unwrap_or("");
        if uri.ends_with("/table") {
            if let Some((t, tw, th)) = self.table(gf) {
                let mut f = frame;
                f.w = tw;
                f.h = th;
                let mut o = self.base_obj("table", &f, gf, cx, None);
                for (k, v) in t {
                    o.insert(k, v);
                }
                self.push_el(out, before, Some(o));
            }
        } else if uri.ends_with("/chart") {
            let id = data
                .and_then(|d| d.child("c:chart"))
                .and_then(|c| c.attr("r:id"));
            let bytes = id
                .and_then(|i| self.rels.path(i))
                .and_then(|p| self.deck.pkg.read(p));
            let color = self.color;
            let fields = bytes.and_then(|b| {
                geom_glue::chart_element(&b, &|n| color.resolve(n, None).map(|c| c.hex()))
            });
            if let Some(Value::Object(mut fields)) = fields {
                if fields.remove("flag").is_some() {
                    self.issue(
                        "chart-kind",
                        None,
                        "Hark drew this chart as the nearest kind it knows.",
                    );
                }
                let mut o = self.base_obj("chart", &frame, gf, cx, None);
                for (k, v) in fields {
                    o.insert(k, v);
                }
                if !o.contains_key("font") {
                    let fam = self.color.theme.minor.clone();
                    put(
                        &mut o,
                        "font",
                        json!({"family": fam, "size": n1(self.pt() * 12.0), "color": "#000000"}),
                    );
                }
                self.push_el(out, before, Some(o));
            } else {
                self.issue(
                    "chart-kind",
                    None,
                    "Hark can't draw this chart yet, so it was left out.",
                );
            }
        } else if uri.ends_with("/ole") {
            if let Some(pic) = data.and_then(|d| d.descendant("p:pic")) {
                let mut copy = pic.clone();
                if copy.path(&["p:spPr", "a:xfrm"]).is_none() {
                    let mut sppr = copy
                        .child("p:spPr")
                        .cloned()
                        .unwrap_or_else(|| node("p:spPr"));
                    let mut x = node("a:xfrm");
                    let mut off = node("a:off");
                    off.attrs = vec![
                        ("x".into(), xf.x.to_string()),
                        ("y".into(), xf.y.to_string()),
                    ];
                    let mut ext = node("a:ext");
                    ext.attrs = vec![
                        ("cx".into(), xf.cx.to_string()),
                        ("cy".into(), xf.cy.to_string()),
                    ];
                    x.children = vec![off, ext];
                    sppr.children.insert(0, x);
                    copy.children.retain(|n| n.name != "p:spPr");
                    copy.children.push(sppr);
                }
                let inner = Cx {
                    what: Some("ole"),
                    m: Affine::IDENTITY,
                    ..cx.clone()
                };
                let o = self.pic_element(&copy, &inner);
                self.push_el(out, before, o);
            }
        } else if uri.ends_with("/diagram") {
            self.smartart(gf, &frame, &xf, cx, out);
        } else {
            self.issue(
                "object-dropped",
                None,
                "An object Hark can't open was left out.",
            );
        }
    }

    fn smartart(
        &mut self,
        gf: &XmlNode,
        frame: &crate::xform::Frame,
        xf: &crate::xform::Xfrm,
        cx: &Cx,
        out: &mut Vec<Obj>,
    ) {
        if self.in_diagram {
            self.issue(
                "object-dropped",
                None,
                "A diagram inside a diagram was left out.",
            );
            return;
        }
        let before = self.issues.len();
        let dm_id = gf.descendant("dgm:relIds").and_then(|r| r.attr("r:dm"));
        let dm = dm_id
            .and_then(|i| self.rels.path(i))
            .and_then(|p| self.deck.pkg.read_xml(p));
        let drawing = dm
            .as_ref()
            .and_then(|d| d.descendant("dsp:dataModelExt"))
            .and_then(|e| e.attr("relId"))
            .and_then(|i| self.rels.path(i))
            .and_then(|p| self.deck.pkg.read_xml(p));
        if let Some(mut d) = drawing {
            rename_dsp(&mut d);
            if let Some(tree) = d.descendant("p:spTree") {
                let group = cx.group.clone().unwrap_or_else(|| self.ids.next());
                let inner = Cx {
                    m: cx.m.then(&Affine::translate(xf.x, xf.y)),
                    group: Some(group),
                    ..cx.clone()
                };
                self.in_diagram = true;
                self.walk_tree(tree, &inner, out);
                self.in_diagram = false;
            }
            return;
        }
        let paras: Vec<XmlNode> = dm
            .as_ref()
            .map(|d| {
                let mut pts = Vec::new();
                d.find_all("dgm:pt", &mut pts);
                pts.iter()
                    .filter(|p| matches!(p.attr("type"), None | Some("node")))
                    .filter_map(|p| p.child("dgm:t"))
                    .flat_map(|t| t.children_named("a:p").cloned())
                    .filter(|p| {
                        p.descendant("a:t")
                            .is_some_and(|t| !t.text.trim().is_empty())
                    })
                    .map(|mut p| {
                        let mut ppr = node("a:pPr");
                        ppr.attrs = vec![
                            ("marL".into(), "285750".into()),
                            ("indent".into(), "-285750".into()),
                        ];
                        let mut bu = node("a:buChar");
                        bu.attrs = vec![("char".into(), "\u{2022}".into())];
                        ppr.children = vec![bu];
                        p.children.retain(|c| c.name != "a:pPr");
                        p.children.insert(0, ppr);
                        p
                    })
                    .collect()
            })
            .unwrap_or_default();
        self.issue(
            "smartart-no-drawing",
            None,
            "This diagram has no saved drawing, so its text is shown as a list.",
        );
        if paras.is_empty() {
            return;
        }
        let mut tx = node("p:txBody");
        tx.children.push(node("a:bodyPr"));
        tx.children.extend(paras);
        let bp = node("a:bodyPr");
        let body = build_body(
            self,
            &BodySpec {
                kind: PhKind::None,
                lists: Vec::new(),
                body_prs: vec![&bp],
                base: crate::style::Lvl::default(),
                tx_body: Some(&tx),
            },
        );
        let mut o = self.base_obj("text", frame, gf, cx, None);
        for (k, v) in body.body {
            o.insert(k, v);
        }
        self.push_el(out, before, Some(o));
    }

    /// The first background set on the slide, its layout or its master. Each comes
    /// with its own relationships, and a theme background style (`p:bgRef` 1001 and
    /// up) finds its picture through the theme's.
    fn bg_value(&mut self, roots: &[(&XmlNode, &Rels)], theme_rels: &Rels) -> Value {
        let color = self.color;
        for &(r, rels) in roots {
            let Some(bg) = r.path(&["p:cSld", "p:bg"]) else {
                continue;
            };
            let found = if let Some(pr) = bg.child("p:bgPr") {
                pr.children
                    .iter()
                    .find(|c| {
                        matches!(
                            c.name.as_str(),
                            "a:noFill" | "a:solidFill" | "a:gradFill" | "a:blipFill" | "a:pattFill"
                        )
                    })
                    .map(|f| (f, None, rels))
            } else if let Some(rf) = bg.child("p:bgRef") {
                let idx = rf.attr_f("idx").unwrap_or(0.0) as usize;
                let ph = color_child(rf).and_then(|c| color.resolve(c, None));
                let t = &color.theme;
                let n = match idx {
                    1001.. => t.bg_fills.get(idx - 1001),
                    1..=999 => t.fills.get(idx - 1),
                    _ => None,
                };
                // A theme with no background styles: the reference's own colour is the fill.
                if let (None, Some(c), 1..) = (n, ph, idx) {
                    return json!({"type": "solid", "color": c.hex()});
                }
                n.map(|n| (n, ph, theme_rels))
            } else {
                None
            };
            let Some((node, ph, rels)) = found else {
                continue;
            };
            return match self.paint_from(node, ph) {
                Paint::Solid(c) => json!({"type": "solid", "color": c.hex()}),
                Paint::Grad { grad, first } => {
                    json!({"type": "gradient", "color": first.hex(), "gradient": grad})
                }
                Paint::Blip { embed, .. } => match rels.path(&embed) {
                    Some(p) => {
                        let duo = node
                            .path(&["a:blip", "a:duotone"])
                            .and_then(|d| duotone_colors(color, d, ph));
                        let src = self.deck.media.image_duotone(p, None, duo, 1920.0, 1080.0);
                        json!({"type": "image", "color": "#000000", "image": {"src": src, "fit": "stretch"}})
                    }
                    None => json!({"type": "solid", "color": "#ffffff"}),
                },
                Paint::None => json!({"type": "none", "color": "#ffffff"}),
            };
        }
        json!({"type": "solid", "color": "#ffffff"})
    }
}

/// The two colours of an `a:duotone`, dark then light, as RGB.
fn duotone_colors(color: &ColorCx, d: &XmlNode, ph: Option<crate::color::Rgba>) -> Option<[[u8; 3]; 2]> {
    let mut it = d.children.iter().filter_map(|c| color.resolve(c, ph));
    let rgb = |c: crate::color::Rgba| [c.r, c.g, c.b].map(|v| v.round().clamp(0.0, 255.0) as u8);
    Some([rgb(it.next()?), rgb(it.next()?)])
}

fn notes_of(pkg: &Package, rels: &Rels) -> Vec<String> {
    let Some(x) = rels.first_of("/notesSlide").and_then(|p| pkg.read_xml(p)) else {
        return Vec::new();
    };
    let mut lines: Vec<String> = Vec::new();
    if let Some(tree) = x.path(&["p:cSld", "p:spTree"]) {
        for sp in tree.children_named("p:sp") {
            if ph_node(sp).and_then(|p| p.attr("type")) != Some("body") {
                continue;
            }
            for p in sp
                .path(&["p:txBody"])
                .into_iter()
                .flat_map(|t| t.children_named("a:p"))
            {
                let mut s = String::new();
                for r in &p.children {
                    match r.name.as_str() {
                        "a:r" | "a:fld" => {
                            s.push_str(r.child("a:t").map_or("", |t| t.text.as_str()));
                        }
                        "a:br" => s.push('\n'),
                        _ => {}
                    }
                }
                lines.push(s);
            }
        }
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines
}

fn color_map(roots: &[&XmlNode]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(m) = roots.first().and_then(|r| r.child("p:clrMap")) {
        for (k, v) in &m.attrs {
            map.insert(k.clone(), v.clone());
        }
    }
    for r in &roots[1..] {
        if let Some(o) = r
            .child("p:clrMapOvr")
            .and_then(|c| c.child("a:overrideClrMapping"))
        {
            for (k, v) in &o.attrs {
                map.insert(k.clone(), v.clone());
            }
        }
    }
    map
}

fn load(pkg: &Package, rels: &Rels, suffix: &str) -> (XmlNode, Rels, String) {
    match rels.first_of(suffix) {
        Some(p) => (
            pkg.read_xml(p).unwrap_or_default(),
            Rels::load(pkg, p),
            p.to_string(),
        ),
        None => (XmlNode::default(), Rels::default(), String::new()),
    }
}

fn content_hash(
    pkg: &Package,
    slide_path: &str,
    layout_path: &str,
    rels: &Rels,
    xml_bytes: &[u8],
) -> String {
    // Media goes in by name, size and the zip's checksum, so a slide with a
    // big video doesn't unpack it again just to hash it.
    let mut all = Sha256::new();
    all.update(xml_bytes);
    if let Some(l) = pkg.read(layout_path) {
        all.update(&l);
    }
    let mut media: Vec<&str> = rels
        .by_target()
        .filter(|p| p.contains("/media/") || p.contains("/embeddings/"))
        .collect();
    media.sort_unstable();
    media.dedup();
    for m in media {
        if let Some((size, crc)) = pkg.stamp(m) {
            all.update(m.as_bytes());
            all.update(size.to_le_bytes());
            all.update(crc.to_le_bytes());
        }
    }
    let _ = slide_path;
    hex16(&all.finalize())
}

pub(crate) fn convert_slide(
    deck: &DeckCx,
    index: usize,
    path: &str,
    sld_id: u32,
) -> Result<SlideOut, String> {
    let pkg = deck.pkg;
    let raw = pkg
        .read(path)
        .ok_or("The slide is missing from the file.")?;
    let slide_xml =
        crate::xml::parse_xml(&raw).map_err(|e| format!("The slide can't be read: {e}"))?;
    let slide_rels = Rels::load(pkg, path);
    let (layout_xml, layout_rels, layout_path) = load(pkg, &slide_rels, "/slideLayout");
    let (master_xml, master_rels, _) = load(pkg, &layout_rels, "/slideMaster");
    let theme = master_rels
        .first_of("/theme")
        .and_then(|p| pkg.read_xml(p))
        .map(|t| Theme::parse(&t))
        .unwrap_or_else(|| Theme::parse(&XmlNode::default()));
    let color = ColorCx {
        theme: Arc::new(theme),
        map: color_map(&[&master_xml, &layout_xml, &slide_xml]),
    };

    let mut w = Walker::new(deck, &color, &slide_rels, index as u64 + 1, index + 1);
    w.inherit = Inherit {
        layout: Some(&layout_xml),
        master: Some(&master_xml),
        tx_styles: master_xml.child("p:txStyles"),
    };

    let slide_id = w.ids.next();
    let show_master = slide_xml.attr("showMasterSp") != Some("0");
    let layout_shows_master = layout_xml.attr("showMasterSp") != Some("0");
    let decor = Cx {
        m: Affine::IDENTITY,
        group: None,
        decor: true,
        what: None,
    };
    let mut elements: Vec<Obj> = Vec::new();
    if show_master && layout_shows_master {
        if let Some(t) = master_xml.path(&["p:cSld", "p:spTree"]) {
            w.rels = &master_rels;
            w.walk_tree(t, &decor, &mut elements);
        }
    }
    if show_master {
        if let Some(t) = layout_xml.path(&["p:cSld", "p:spTree"]) {
            w.rels = &layout_rels;
            w.walk_tree(t, &decor, &mut elements);
        }
    }
    w.rels = &slide_rels;
    let theme_rels = master_rels
        .first_of("/theme")
        .map(|p| Rels::load(pkg, p))
        .unwrap_or_default();
    let background = w.bg_value(
        &[
            (&slide_xml, &slide_rels),
            (&layout_xml, &layout_rels),
            (&master_xml, &master_rels),
        ],
        &theme_rels,
    );
    let tree = slide_xml.path(&["p:cSld", "p:spTree"]);
    if let Some(t) = tree {
        let cx = Cx {
            m: Affine::IDENTITY,
            group: None,
            decor: false,
            what: None,
        };
        w.walk_tree(t, &cx, &mut elements);
    }

    let timing = anim::timing(&slide_xml);
    for (spid, b) in anim::by_shape(&timing) {
        let Some(ids) = w.spids.get(spid) else {
            continue;
        };
        for el in elements.iter_mut() {
            if el
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|i| ids.iter().any(|x| x == i))
            {
                el.insert("animation".into(), b.anim.clone());
            }
        }
    }
    // Sound only starts by itself when the file says so. Video keeps its own controls.
    let media = [(&timing.autoplay, "autoplay"), (&timing.looped, "loop")];
    for (spids, key) in media {
        for id in spids.iter().filter_map(|s| w.spids.get(s)).flatten() {
            for el in elements.iter_mut() {
                let kind = el.get("type").and_then(Value::as_str);
                let wanted = kind == Some("audio") || (kind == Some("video") && key == "loop");
                if wanted && el.get("id").and_then(Value::as_str) == Some(id.as_str()) {
                    el.insert(key.into(), Value::from(true));
                }
            }
        }
    }
    let waits = timing
        .on_click
        .iter()
        .filter(|s| !timing.autoplay.contains(s))
        .filter_map(|s| w.spids.get(s))
        .flatten()
        .any(|id| {
            elements.iter().any(|el| {
                el.get("type").and_then(Value::as_str) == Some("audio")
                    && el.get("id").and_then(Value::as_str) == Some(id.as_str())
            })
        });
    if waits {
        w.issue(
            "sound-on-click",
            None,
            "A sound on this slide starts on a click in PowerPoint. Hark doesn't play it.",
        );
    }

    let mut dropped = timing.dropped.clone();
    dropped.sort_unstable();
    dropped.dedup();
    for d in dropped {
        w.issue(
            "animation-dropped",
            None,
            &format!("The {d} animations on this slide aren't played."),
        );
    }

    for (z, el) in elements.iter_mut().enumerate() {
        el.insert("zIndex".into(), Value::from(z));
    }

    let mut slide = Obj::new();
    put(&mut slide, "id", slide_id);
    put(&mut slide, "background", background);
    put(
        &mut slide,
        "elements",
        Value::Array(elements.into_iter().map(Value::Object).collect()),
    );
    if let Some(t) = anim::transition(&slide_xml) {
        put(&mut slide, "transition", t.spec);
        if let Some(n) = t.changed {
            w.issue(
                "transition-changed",
                None,
                &format!("The {n} transition became a crossfade."),
            );
        }
    }
    if slide_xml.attr("show") == Some("0") {
        put(&mut slide, "hidden", true);
    }
    let notes = notes_of(pkg, &slide_rels);
    if !notes.is_empty() {
        put(&mut slide, "notes", Value::from(notes));
    }
    let hash = content_hash(pkg, path, &layout_path, &slide_rels, &raw);
    put(&mut slide, "origin", json!({"sldId": sld_id, "hash": hash}));

    Ok(SlideOut {
        slide,
        issues: w.issues,
        fonts: w.fonts,
    })
}
