//! What a `p:graphicFrame` holds: a table, a chart, an embedded object or a diagram.

use crate::chart::chart_element;
use crate::color::Rgba;
use crate::ctx::{Obj, Walker};
use crate::shape::Cx;
use crate::style::Lvl;
use crate::text::{build_body, BodySpec, PhKind};
use crate::xform::{place, read_xfrm, Affine, Frame, Xfrm};
use crate::xml::XmlNode;

use super::placeholders::placed_by;

impl Walker<'_> {
    /// The element a frame becomes. A diagram's shapes go straight into `out` instead.
    pub(super) fn graphic_frame(
        &mut self,
        gf: &XmlNode,
        cx: &Cx,
        out: &mut Vec<Obj>,
    ) -> Option<Obj> {
        let xf = gf.child("p:xfrm").and_then(read_xfrm)?;
        let frame = place(&cx.m, &xf, self.deck.k);
        let data = gf.descendant("a:graphicData");
        let uri = data.and_then(|d| d.attr("uri")).unwrap_or("");
        match uri.rsplit_once('/').map_or("", |(_, kind)| kind) {
            "table" => self.table_frame(gf, frame, cx),
            "chart" => self.chart(gf, data?, &frame, cx),
            "ole" => self.embedded_object(data?, &xf, cx),
            "diagram" => self.diagram(gf, &frame, &xf, cx, out),
            _ => self.leave_out("An object Hark can't open was left out."),
        }
    }

    /// Nothing for this frame, and a line in the report so the operator hears of it.
    fn leave_out(&mut self, why: &str) -> Option<Obj> {
        self.issue("object-dropped", None, why);
        None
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
            .and_then(|id| self.rels.path(id))
            .and_then(|part| self.deck.pkg.read(part))
            .and_then(|xml| chart_element(&xml, &|n| color.resolve(n, None).map(Rgba::hex)));
        let Some(mut fields) = fields else {
            return self.leave_out("Hark can't draw this chart yet, so it was left out.");
        };
        if fields.remove("flag").is_some() {
            self.issue(
                "chart-kind",
                None,
                "Hark drew this chart as the nearest kind it knows.",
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
            m: Affine::IDENTITY,
            ..cx.clone()
        };
        if pic.path(&["p:spPr", "a:xfrm"]).is_some() {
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
        if self.in_diagram {
            return self.leave_out("A diagram inside a diagram was left out.");
        }
        let model = gf
            .descendant("dgm:relIds")
            .and_then(|r| r.attr("r:dm"))
            .and_then(|id| self.part(id));
        let drawing = model
            .as_ref()
            .and_then(|m| m.descendant("dsp:dataModelExt"))
            .and_then(|e| e.attr("relId"))
            .and_then(|id| self.part(id));
        if let Some(mut drawing) = drawing {
            rename_dsp(&mut drawing);
            self.diagram_shapes(&drawing, xf, cx, out);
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
        let mut o = self.base_obj("text", frame, gf, cx, None);
        o.extend(body.body);
        Some(o)
    }

    fn diagram_shapes(&mut self, drawing: &XmlNode, xf: &Xfrm, cx: &Cx, out: &mut Vec<Obj>) {
        let Some(tree) = drawing.descendant("p:spTree") else {
            return;
        };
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

    /// The part of the file a relationship id points at.
    fn part(&self, id: &str) -> Option<XmlNode> {
        self.deck.pkg.read_xml(self.rels.path(id)?)
    }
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
fn rename_dsp(n: &mut XmlNode) {
    if let Some(rest) = n.name.strip_prefix("dsp:") {
        n.name = format!("p:{rest}");
    }
    for c in &mut n.children {
        rename_dsp(c);
    }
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
