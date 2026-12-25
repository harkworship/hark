//! The shape tree: each object in it becomes the Hark elements it stands for.

use serde_json::Value;

use crate::ctx::{Obj, Walker};
use crate::fill::is_fill;
use crate::pkg::MAX_ELEMENTS;
use crate::shape::{cnvpr, ph_node, Cx};
use crate::xform::{group_transform, Affine};
use crate::xml::XmlNode;

use super::frames::can_open;

impl Walker<'_> {
    pub(super) fn walk_tree(&mut self, tree: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        for c in &tree.children {
            // Hidden layout and master parts can't be shown from Hark, so they're left out.
            // Their placeholders only say where the slide's own go.
            if cx.decor && (is_hidden(c) || (c.name == "p:sp" && ph_node(c).is_some())) {
                continue;
            }
            let before = self.issues.len();
            let element = match c.name.as_str() {
                "p:sp" => {
                    let ph = self.find_ph(c).unwrap_or_default();
                    self.sp_element(c, cx, ph)
                }
                "p:cxnSp" => self.cxn_element(c, cx),
                "p:pic" => self.placed_pic(c, cx),
                "p:graphicFrame" => self.graphic_frame(c, cx, out),
                "p:grpSp" => {
                    self.group(c, cx, out);
                    None
                }
                "mc:AlternateContent" => {
                    self.alternate(c, cx, out);
                    None
                }
                _ => None,
            };
            self.push_el(out, before, element);
        }
    }

    /// Everything in a group, which shares one Hark group with the groups around it.
    fn group(&mut self, grp: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        // A group with no transform leaves its children where they are.
        let placed = match grp.path(&["p:grpSpPr", "a:xfrm"]) {
            Some(x) => group_transform(x),
            None => Some(Affine::IDENTITY),
        };
        let Some(placed) = placed else {
            self.leave_out("A group Hark can't place was left out.");
            return;
        };
        let group = cx.group.clone().unwrap_or_else(|| self.ids.next());
        // A gradient or a picture fills each shape by itself, where PowerPoint spreads it
        // over the whole group.
        let fill = grp
            .child("p:grpSpPr")
            .and_then(|p| p.children.iter().find(|c| is_fill(c)))
            .filter(|f| f.name != "a:grpFill")
            .map_or_else(|| cx.fill.clone(), |f| self.paint_from(f, None, self.rels()));
        let inner = Cx {
            m: cx.m.then(&placed),
            group: Some(group),
            fill,
            ..cx.clone()
        };
        self.walk_tree(grp, &inner, out);
    }

    /// Adds an element, up to the most a slide can have. The issues raised since
    /// `before` were about it, so they get its id.
    pub(super) fn push_el(&mut self, out: &mut Vec<Obj>, before: usize, o: Option<Obj>) {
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

    /// An object saved twice: in a newer form, and as a picture or simpler shapes for
    /// older apps. Hark takes the newer one unless it's a kind it can't draw.
    fn alternate(&mut self, alt: &XmlNode, cx: &Cx, out: &mut Vec<Obj>) {
        let choice = alt.child("mc:Choice");
        let fallback = alt.child("mc:Fallback").filter(|f| !f.children.is_empty());
        let (pick, what) = match choice {
            Some(c) if c.descendant("a14:m").is_some() => (fallback, Some("equation")),
            Some(c) if c.descendant("p:contentPart").is_some() => (fallback, Some("ink")),
            Some(c)
                if c.descendant("cx:chart").is_some()
                    || c.descendant("a:graphicData")
                        .is_some_and(|g| g.attr("uri").is_some_and(|u| u.contains("chartex"))) =>
            {
                if fallback.is_some() {
                    self.issue(
                        "chart-kind",
                        None,
                        "This kind of chart isn't drawn by Hark, so its picture is shown instead.",
                    );
                }
                (fallback, Some("other"))
            }
            // A slide zoom or a 3D model. With no picture, the frame itself says it's left out.
            Some(c)
                if fallback.is_some()
                    && c.child("p:graphicFrame").is_some_and(|gf| !can_open(gf)) =>
            {
                (fallback, Some("other"))
            }
            Some(c) => (Some(c), cx.what),
            None => (fallback, cx.what),
        };
        let Some(pick) = pick else {
            if choice.is_some() {
                self.leave_out("An object Hark can't draw has no picture, so it was left out.");
            }
            return;
        };
        let inner = Cx { what, ..cx.clone() };
        self.walk_tree(pick, &inner, out);
    }
}

fn is_hidden(n: &XmlNode) -> bool {
    cnvpr(n).and_then(|p| p.attr_bool("hidden")) == Some(true)
}
