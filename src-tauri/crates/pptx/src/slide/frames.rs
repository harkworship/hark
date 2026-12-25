//! What a `p:graphicFrame` holds: a table, a chart, an embedded object or a diagram.

use crate::chart::{chart_element, NOT_DRAWN};
use crate::color::Rgba;
use crate::ctx::{Obj, Walker};
use crate::pkg::Rels;
use crate::shape::Cx;
use crate::style::Lvl;
use crate::text::{build_body, BodySpec, PhKind};
use crate::xform::{place, read_xfrm, Affine, Frame, Xfrm};
use crate::xml::XmlNode;

use super::placeholders::placed_by;

#[cfg(test)]
mod tests;

/// What a frame says it holds: `table`, `chart`, `ole`, `diagram`, or a kind Hark can't open.
fn kind_of(gf: &XmlNode) -> &str {
    let uri = gf.descendant("a:graphicData").and_then(|d| d.attr("uri"));
    uri.and_then(|u| u.rsplit_once('/'))
        .map_or("", |(_, kind)| kind)
}

/// Whether Hark can open what a frame holds. Not so for a slide zoom or a 3D model.
pub(super) fn can_open(gf: &XmlNode) -> bool {
    matches!(kind_of(gf), "table" | "chart" | "ole" | "diagram")
}

impl Walker<'_> {
    /// The element a frame becomes. A diagram's shapes go straight into `out` instead.
    pub(super) fn graphic_frame(
        &mut self,
        gf: &XmlNode,
        cx: &Cx,
        out: &mut Vec<Obj>,
    ) -> Option<Obj> {
        let Some(xf) = gf.child("p:xfrm").and_then(read_xfrm) else {
            return self.leave_out("An object with no place on the slide was left out.");
        };
        let frame = place(&cx.m, &xf, self.deck.k);
        let data = gf.descendant("a:graphicData");
        match kind_of(gf) {
            "table" => self.table_frame(gf, frame, cx),
            "chart" => self.chart(gf, data?, &frame, cx),
            "ole" => self.embedded_object(data?, &xf, cx),
            "diagram" => self.diagram(gf, &frame, &xf, cx, out),
            _ => self.leave_out("An object Hark can't open was left out."),
        }
    }

    /// A table, which is as big as its rows and columns whatever its frame says.
    fn table_frame(&mut self, gf: &XmlNode, frame: Frame, cx: &Cx) -> Option<Obj> {
        let (table, w, h) = self.table(gf)?;
        let mut o = self.base_obj("table", &Frame { w, h, ..frame }, gf, cx, None);
        o.extend(table);
        Some(o)
    }

    fn chart(&mut self, gf: &XmlNode, data: &XmlNode, frame: &Frame, cx: &Cx) -> Option<Obj> {
        let color = self.color;
        let fields = data
            .child("c:chart")
            .and_then(|c| c.attr("r:id"))
            .and_then(|id| self.rels().path(id))
            .and_then(|part| self.deck.pkg.read(part))
            .ok_or(NOT_DRAWN)
            .and_then(|xml| chart_element(&xml, &|n| color.resolve(n, None).map(Rgba::hex)));
        let mut fields = match fields {
            Ok(fields) => fields,
            Err(why) => return self.leave_out(why),
        };
        if fields.remove("flag").is_some() {
            self.issue(
                "chart-partial",
                None,
                "Hark drew this chart as near as it could. Some of its look is lost.",
            );
        }
        let mut o = self.base_obj("chart", frame, gf, cx, None);
        o.extend(fields);
        Some(o)
    }

    /// An object from another app, shown as the picture PowerPoint saved of it.
    fn embedded_object(&mut self, data: &XmlNode, xf: &Xfrm, cx: &Cx) -> Option<Obj> {
        let Some(pic) = data.descendant("p:pic") else {
            return self
                .leave_out("An object from another app has no picture, so it was left out.");
        };
        let inner = Cx {
            what: Some("ole"),
            ..cx.clone()
        };
        // In a group, it is the frame's place that moves with the group.
        if cx.group.is_none() && pic.path(&["p:spPr", "a:xfrm"]).is_some() {
            return self.pic_element(pic, &inner);
        }
        self.pic_element(&placed_by(pic, xfrm_node(xf)), &inner)
    }

    /// `SmartArt`: the drawing PowerPoint saved with it, or else its words as a list.
    fn diagram(
        &mut self,
        gf: &XmlNode,
        frame: &Frame,
        xf: &Xfrm,
        cx: &Cx,
        out: &mut Vec<Obj>,
    ) -> Option<Obj> {
        if self.diagram.is_some() {
            return self.leave_out("A diagram inside a diagram was left out.");
        }
        let (pkg, rels) = (self.deck.pkg, self.rels);
        let words_at = gf
            .descendant("dgm:relIds")
            .and_then(|r| r.attr("r:dm"))
            .and_then(|id| rels.path(id));
        let model = words_at.and_then(|p| pkg.read_xml(p));
        let drawn_at = model
            .as_ref()
            .and_then(|m| m.descendant("dsp:dataModelExt"))
            .and_then(|e| e.attr("relId"))
            .and_then(|id| rels.path(id));
        let drawing = drawn_at.and_then(|p| pkg.read_xml(p)).map(rename_dsp);
        let shapes = drawing
            .as_ref()
            .and_then(|d| d.descendant("p:spTree"))
            .filter(|tree| has_shapes(tree));
        if let (Some(part), Some(shapes)) = (drawn_at, shapes) {
            self.diagram = Some(Rels::load(pkg, part));
            self.diagram_shapes(shapes, xf, cx, out);
            self.diagram = None;
            return None;
        }
        let Some(text) = model.as_ref().and_then(as_list) else {
            return self
                .leave_out("This diagram has no saved drawing and no words, so it was left out.");
        };
        self.issue(
            "smartart-no-drawing",
            None,
            "This diagram has no saved drawing, so its text is shown as a list.",
        );
        let body_pr = XmlNode::new("a:bodyPr", &[], Vec::new());
        self.diagram = words_at.map(|p| Rels::load(pkg, p));
        let body = build_body(
            self,
            &BodySpec {
                kind: PhKind::None,
                lists: Vec::new(),
                body_prs: vec![&body_pr],
                base: Lvl::default(),
                tx_body: Some(&text),
            },
        );
        self.diagram = None;
        let mut o = self.base_obj("text", frame, gf, cx, None);
        o.extend(body.body);
        Some(o)
    }

    fn diagram_shapes(&mut self, tree: &XmlNode, xf: &Xfrm, cx: &Cx, out: &mut Vec<Obj>) {
        let group = cx.group.clone().unwrap_or_else(|| self.ids.next());
        let inner = Cx {
            m: cx.m.then(&Affine::translate(xf.x, xf.y)),
            group: Some(group),
            ..cx.clone()
        };
        self.walk_tree(tree, &inner, out);
    }
}

/// Whether a drawing holds anything besides its own settings.
fn has_shapes(tree: &XmlNode) -> bool {
    tree.children
        .iter()
        .any(|c| !matches!(c.name.as_str(), "p:nvGrpSpPr" | "p:grpSpPr" | "p:extLst"))
}

/// A position read from the file, written back as the element it came from.
fn xfrm_node(xf: &Xfrm) -> XmlNode {
    let pair = |name, (a, b): (&str, f64), (c, d): (&str, f64)| {
        XmlNode::new(
            name,
            &[(a, &b.to_string()), (c, &d.to_string())],
            Vec::new(),
        )
    };
    XmlNode::new(
        "a:xfrm",
        &[],
        vec![
            pair("a:off", ("x", xf.x), ("y", xf.y)),
            pair("a:ext", ("cx", xf.cx), ("cy", xf.cy)),
        ],
    )
}

/// A diagram's drawing uses its own names for the shapes a slide has.
fn rename_dsp(mut n: XmlNode) -> XmlNode {
    if let Some(rest) = n.name.strip_prefix("dsp:") {
        n.name = format!("p:{rest}");
    }
    n.children = n.children.into_iter().map(rename_dsp).collect();
    n
}

/// A diagram's words as a bulleted text box. `None` when it has none.
fn as_list(model: &XmlNode) -> Option<XmlNode> {
    let mut points = Vec::new();
    model.find_all("dgm:pt", &mut points);
    let mut children = vec![XmlNode::new("a:bodyPr", &[], Vec::new())];
    children.extend(
        points
            .iter()
            .filter(|p| matches!(p.attr("type"), None | Some("node")))
            .filter_map(|p| p.child("dgm:t"))
            .flat_map(|t| t.children_named("a:p"))
            .filter(|p| {
                p.descendant("a:t")
                    .is_some_and(|t| !t.text.trim().is_empty())
            })
            .map(bulleted),
    );
    (children.len() > 1).then(|| XmlNode::new("p:txBody", &[], children))
}

/// A copy of a paragraph with a bullet in place of its own settings.
fn bulleted(p: &XmlNode) -> XmlNode {
    let bullet = XmlNode::new("a:buChar", &[("char", "\u{2022}")], Vec::new());
    let settings = XmlNode::new(
        "a:pPr",
        &[("marL", "285750"), ("indent", "-285750")],
        vec![bullet],
    );
    let mut p = p.clone();
    p.children.retain(|c| c.name != "a:pPr");
    p.children.insert(0, settings);
    p
}
