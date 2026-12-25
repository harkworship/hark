//! One slide: what it takes from its layout and master, its objects, background, notes,
//! transition and animations.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::anim;
use crate::color::ColorCx;
use crate::ctx::{put, DeckCx, Inherit, Issue, Obj, UsedFont, Walker};
use crate::fill::Paint;
use crate::media::hex16;
use crate::pkg::{Package, Rels};
use crate::shape::{ph_node, Cx};
use crate::theme::Theme;
use crate::xform::Affine;
use crate::xml::{parse_xml, XmlNode};

mod background;
mod frames;
mod placeholders;
mod playback;
mod tree;

pub(crate) use background::LOST_BACKGROUND;

pub(crate) struct SlideOut {
    pub slide: Obj,
    pub issues: Vec<Issue>,
    pub fonts: BTreeSet<UsedFont>,
    /// The ids of the layout's and master's objects, and which one each is.
    pub shared: HashMap<String, String>,
    /// The layout or master the background is from. `None` when it's the slide's own.
    pub background_from: Option<String>,
}

/// A part of the file and what it links to. Empty when the file doesn't have it.
#[derive(Default)]
pub(crate) struct Part {
    pub path: String,
    pub xml: XmlNode,
    pub rels: Rels,
}

impl Part {
    /// The part that `from` links to as its layout, master or theme.
    fn linked(pkg: &Package, from: &Rels, suffix: &str) -> Part {
        from.first_of(suffix).map_or_else(Part::default, |p| Part {
            path: p.to_string(),
            xml: pkg.read_xml(p).unwrap_or_default(),
            rels: Rels::load(pkg, p),
        })
    }

    pub(crate) fn shapes(&self) -> Option<&XmlNode> {
        self.xml.path(&["p:cSld", "p:spTree"])
    }

    /// Whether the master's own shapes show through this one.
    fn shows_master(&self) -> bool {
        self.xml.attr("showMasterSp") != Some("0")
    }
}

/// A slide with the layout, master and theme it takes after.
struct Family {
    slide: Part,
    layout: Part,
    master: Part,
    theme: Part,
}

/// Which theme colour each colour name stands for: the master's list, then what the layout and
/// the slide change in it.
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

impl Family {
    fn of(pkg: &Package, slide: Part) -> Family {
        let layout = Part::linked(pkg, &slide.rels, "/slideLayout");
        let master = Part::linked(pkg, &layout.rels, "/slideMaster");
        let theme = Part::linked(pkg, &master.rels, "/theme");
        Family {
            slide,
            layout,
            master,
            theme,
        }
    }

    fn colors(&self) -> ColorCx {
        ColorCx {
            theme: Arc::new(Theme::parse(&self.theme.xml)),
            map: color_map(&[&self.master.xml, &self.layout.xml, &self.slide.xml]),
        }
    }
}

impl<'a> Walker<'a> {
    /// The master's and layout's own shapes, then the slide's on top.
    fn objects(&mut self, family: &'a Family) -> Vec<Obj> {
        let Family {
            slide,
            layout,
            master,
            ..
        } = family;
        let mut out = Vec::new();
        let decor = Cx {
            m: Affine::IDENTITY,
            group: None,
            fill: Paint::None,
            decor: true,
            what: None,
        };
        if slide.shows_master() && layout.shows_master() {
            self.shapes_of(master, &decor, &mut out);
        }
        if slide.shows_master() {
            self.shapes_of(layout, &decor, &mut out);
        }
        let own = Cx {
            decor: false,
            ..decor
        };
        self.shapes_of(slide, &own, &mut out);
        out
    }

    fn shapes_of(&mut self, part: &'a Part, cx: &Cx, out: &mut Vec<Obj>) {
        self.rels = &part.rels;
        let (issues, objects) = (self.issues.len(), out.len());
        if let Some(tree) = part.shapes() {
            self.walk_tree(tree, cx, out);
        }
        if cx.decor {
            // Every slide with this layout or master walks it the same way, so the
            // places in it tell one object, and one issue, from the next.
            for (n, i) in self.issues.iter_mut().skip(issues).enumerate() {
                i.shared = Some(format!("{} issue {n}", part.path));
            }
            for (n, o) in out.iter().skip(objects).enumerate() {
                if let Some(id) = o.get("id").and_then(Value::as_str) {
                    self.shared
                        .insert(id.to_string(), format!("{} object {n}", part.path));
                }
            }
        }
    }
}

/// The speaker notes, a line for each paragraph, without the empty ones at the end.
fn notes_of(pkg: &Package, rels: &Rels) -> Vec<String> {
    let Some(notes) = rels.first_of("/notesSlide").and_then(|p| pkg.read_xml(p)) else {
        return Vec::new();
    };
    let mut lines: Vec<String> = notes
        .path(&["p:cSld", "p:spTree"])
        .into_iter()
        .flat_map(|tree| tree.children_named("p:sp"))
        .filter(|sp| ph_node(sp).and_then(|p| p.attr("type")) == Some("body"))
        .filter_map(|sp| sp.child("p:txBody"))
        .flat_map(|t| t.children_named("a:p"))
        .map(plain_text)
        .collect();
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines
}

fn plain_text(para: &XmlNode) -> String {
    para.children
        .iter()
        .map(|r| match r.name.as_str() {
            "a:r" | "a:fld" => r.child("a:t").map_or("", |t| t.text.as_str()),
            "a:br" => {
                "
"
            }
            _ => "",
        })
        .collect()
}

/// What a slide was made from, so a new import can tell which slides changed. Media goes
/// in by name, size and the zip's checksum, so a slide with a big video doesn't unpack it
/// again just to hash it.
fn content_hash(pkg: &Package, slide_xml: &[u8], slide_rels: &Rels, layout_path: &str) -> String {
    let mut all = Sha256::new();
    all.update(slide_xml);
    if let Some(l) = pkg.read(layout_path) {
        all.update(&l);
    }
    let mut media: Vec<&str> = slide_rels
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
    let slide = Part {
        path: path.to_string(),
        xml: parse_xml(&raw).map_err(|e| format!("The slide can't be read: {e}"))?,
        rels: Rels::load(pkg, path),
    };
    let family = Family::of(pkg, slide);
    let color = family.colors();
    let Family {
        slide,
        layout,
        master,
        theme,
    } = &family;

    let mut w = Walker::new(deck, &color, &slide.rels, index as u64 + 1, index + 1);
    w.inherit = Inherit {
        layout: Some(layout),
        master: Some(master),
        theme: Some(theme),
    };
    // The slide takes the first id, before anything on it.
    let slide_id = w.ids.next();
    let mut elements = w.objects(&family);
    let before = w.issues.len();
    let (background, from) = w.bg_value([slide, layout, master], &theme.rels);
    let background_from = from
        .filter(|part| part.path != slide.path)
        .map(|part| format!("{} background", part.path));
    for i in w.issues.iter_mut().skip(before) {
        i.shared.clone_from(&background_from);
    }
    w.apply_timing(&slide.xml, &mut elements);
    for (z, el) in elements.iter_mut().enumerate() {
        put(el, "zIndex", z);
    }

    let mut out = Obj::new();
    put(&mut out, "id", slide_id);
    put(&mut out, "background", background);
    put(
        &mut out,
        "elements",
        elements.into_iter().map(Value::Object).collect::<Vec<_>>(),
    );
    if let Some(t) = anim::transition(&slide.xml) {
        put(&mut out, "transition", t.spec);
        if let Some(n) = t.changed {
            w.issue(
                "transition-changed",
                None,
                &format!("The {n} transition became a crossfade."),
            );
        }
    }
    if slide.xml.attr("show") == Some("0") {
        put(&mut out, "hidden", true);
    }
    let notes = notes_of(pkg, &slide.rels);
    if !notes.is_empty() {
        put(&mut out, "notes", notes);
    }
    let hash = content_hash(pkg, &raw, &slide.rels, &layout.path);
    put(&mut out, "origin", json!({"sldId": sld_id, "hash": hash}));

    Ok(SlideOut {
        slide: out,
        issues: w.issues,
        fonts: w.fonts,
        shared: w.shared,
        background_from,
    })
}
