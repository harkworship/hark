//! Placeholders: which layout and master box a slide's box takes after.

use crate::ctx::{Obj, Walker};
use crate::shape::{ph_node, Cx, PhInfo};
use crate::slide::Part;
use crate::text::PhKind;
use crate::xml::XmlNode;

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

/// The placeholders of a layout or a master.
fn ph_list(part: &Part) -> Vec<&XmlNode> {
    part.shapes()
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

/// The master placeholder a layout one takes after, by what it holds.
fn master_match<'b>(list: &[&'b XmlNode], ph: &XmlNode) -> Option<&'b XmlNode> {
    let ty = norm_master(ph.attr("type"));
    list.iter()
        .find(|s| ph_node(s).is_some_and(|p| norm_master(p.attr("type")) == ty))
        .copied()
}

/// How a placeholder's text is styled, and what Hark calls it.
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

/// A copy of `shape` placed by `xfrm`, for one that leaves out where it goes.
pub(super) fn placed_by(shape: &XmlNode, xfrm: XmlNode) -> XmlNode {
    let mut copy = shape.clone();
    let mut props = copy
        .child("p:spPr")
        .cloned()
        .unwrap_or_else(|| XmlNode::new("p:spPr", &[], Vec::new()));
    props.children.insert(0, xfrm);
    copy.children.retain(|n| n.name != "p:spPr");
    copy.children.push(props);
    copy
}

impl<'a> Walker<'a> {
    /// What a slide's placeholder takes from its layout and master. `None` when it isn't one.
    pub(super) fn find_ph(&self, sp: &XmlNode) -> Option<PhInfo<'a>> {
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
            layout: layout.zip(self.inherit.layout.map(|p| &p.rels)),
            master: master.zip(self.inherit.master.map(|p| &p.rels)),
            kind: Some(kind),
            role,
        })
    }

    /// A picture, where the slide puts it, or else its layout or master.
    pub(super) fn placed_pic(&mut self, pic: &XmlNode, cx: &Cx) -> Option<Obj> {
        let place = |n: &XmlNode| n.path(&["p:spPr", "a:xfrm"]).cloned();
        let inherited = || {
            let ph = self.find_ph(pic)?;
            [ph.layout, ph.master]
                .into_iter()
                .flatten()
                .find_map(|(n, _)| place(n))
        };
        match place(pic).is_none().then(inherited).flatten() {
            Some(xfrm) => self.pic_element(&placed_by(pic, xfrm), cx),
            None => self.pic_element(pic, cx),
        }
    }
}
