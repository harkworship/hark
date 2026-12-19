//! Tables: style resolution, spans, banding and borders baked into each cell.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::color::{color_child, Rgba};
use crate::ctx::{n1, put, Obj, Walker};
use crate::style::Lvl;
use crate::text::{build_body, BodySpec, PhKind};
use crate::xml::{parse_xml, XmlNode};

const MAX_COLS: usize = 200;
const MAX_ROWS: usize = 1000;
const MAX_CELLS: usize = 10_000;

const MEDIUM_2: [(&str, &str); 7] = [
    ("{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}", "accent1"),
    ("{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}", "accent2"),
    ("{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}", "accent3"),
    ("{00A15C55-8517-42AA-B614-E9B94910E393}", "accent4"),
    ("{7DF18680-E054-41AD-8BC1-D1AEF772440D}", "accent5"),
    ("{93296810-A885-4BE3-A3E7-6D5BEEA58F35}", "accent6"),
    ("{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}", "dk1"),
];
const NO_GRID: &str = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}";
const GRID: &str = "{5940675A-B579-460E-94D1-54222C63F5DA}";
const DEFAULT_STYLE: &str = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";

fn medium_2(id: &str, accent: &str) -> String {
    let line = |w: u32| {
        format!(r#"<a:ln w="{w}"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln>"#)
    };
    let all = ["left", "right", "top", "bottom", "insideH", "insideV"]
        .iter()
        .map(|s| format!("<a:{s}>{}</a:{s}>", line(12700)))
        .collect::<String>();
    let head = |side: &str| {
        format!(
            r#"<a:tcBdr><a:{side}>{}</a:{side}></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="{accent}"/></a:solidFill></a:fill>"#,
            line(38100)
        )
    };
    let solid =
        format!(r#"<a:fill><a:solidFill><a:schemeClr val="{accent}"/></a:solidFill></a:fill>"#);
    let (tint, band) = if accent == "dk1" {
        (20000, 40000)
    } else {
        (20000, 40000)
    };
    let tinted = |t: u32| {
        format!(
            r#"<a:fill><a:solidFill><a:schemeClr val="{accent}"><a:tint val="{t}"/></a:schemeClr></a:solidFill></a:fill>"#
        )
    };
    let white =
        r#"<a:tcTxStyle b="on"><a:fontRef idx="minor"/><a:schemeClr val="lt1"/></a:tcTxStyle>"#;
    format!(
        r#"<a:tblStyle styleId="{id}">
<a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"/><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>{all}</a:tcBdr>{}</a:tcStyle></a:wholeTbl>
<a:band1H><a:tcStyle><a:tcBdr/>{}</a:tcStyle></a:band1H>
<a:band1V><a:tcStyle><a:tcBdr/>{}</a:tcStyle></a:band1V>
<a:lastCol>{white}<a:tcStyle><a:tcBdr/>{solid}</a:tcStyle></a:lastCol>
<a:firstCol>{white}<a:tcStyle><a:tcBdr/>{solid}</a:tcStyle></a:firstCol>
<a:lastRow>{white}<a:tcStyle>{}</a:tcStyle></a:lastRow>
<a:firstRow>{white}<a:tcStyle>{}</a:tcStyle></a:firstRow>
</a:tblStyle>"#,
        tinted(tint),
        tinted(band),
        tinted(band),
        head("top"),
        head("bottom"),
    )
}

fn plain(id: &str, grid: bool) -> String {
    let ln = r#"<a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#;
    let bdr = if grid {
        ["left", "right", "top", "bottom", "insideH", "insideV"]
            .iter()
            .map(|s| format!("<a:{s}>{ln}</a:{s}>"))
            .collect::<String>()
    } else {
        String::new()
    };
    format!(
        r#"<a:tblStyle styleId="{id}"><a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"/><a:schemeClr val="tx1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>{bdr}</a:tcBdr><a:fill><a:noFill/></a:fill></a:tcStyle></a:wholeTbl></a:tblStyle>"#
    )
}

/// Table styles by id: the built-in ones plus whatever `tableStyles.xml` defines.
pub(crate) struct TableStyles {
    map: HashMap<String, XmlNode>,
}

impl Default for TableStyles {
    fn default() -> Self {
        let mut map = HashMap::new();
        for (id, accent) in MEDIUM_2 {
            if let Ok(n) = parse_xml(medium_2(id, accent).as_bytes()) {
                map.insert(id.to_string(), n);
            }
        }
        for (id, grid) in [(NO_GRID, false), (GRID, true)] {
            if let Ok(n) = parse_xml(plain(id, grid).as_bytes()) {
                map.insert(id.to_string(), n);
            }
        }
        TableStyles { map }
    }
}

impl TableStyles {
    pub(crate) fn with_part(root: Option<&XmlNode>) -> TableStyles {
        let mut s = TableStyles::default();
        if let Some(r) = root {
            for st in r.children_named("a:tblStyle") {
                if let Some(id) = st.attr("styleId") {
                    s.map.insert(id.to_string(), st.clone());
                }
            }
        }
        s
    }

    fn get(&self, id: Option<&str>) -> Option<&XmlNode> {
        id.and_then(|i| self.map.get(i))
            .or_else(|| self.map.get(DEFAULT_STYLE))
    }
}

struct Part<'a> {
    node: &'a XmlNode,
}

fn side_name(side: char, edge: bool) -> &'static str {
    match (side, edge) {
        ('l', true) => "a:left",
        ('r', true) => "a:right",
        ('t', true) => "a:top",
        ('b', true) => "a:bottom",
        ('l' | 'r', false) => "a:insideV",
        _ => "a:insideH",
    }
}

impl Walker<'_> {
    fn style_fill(&self, parts: &[Part]) -> Option<String> {
        for p in parts.iter().rev() {
            if let Some(f) = p.node.path(&["a:tcStyle", "a:fill"]) {
                return match f.children.first() {
                    Some(c) if c.name == "a:solidFill" => color_child(c)
                        .and_then(|c| self.color.resolve(c, None))
                        .map(Rgba::hex),
                    _ => Some(String::new()),
                };
            }
        }
        None
    }

    fn style_line(&self, parts: &[Part], name: &str) -> Option<Value> {
        for p in parts.iter().rev() {
            let Some(b) = p.node.path(&["a:tcStyle", "a:tcBdr", name]) else {
                continue;
            };
            return self.line_json(b.child("a:ln"));
        }
        None
    }

    fn line_json(&self, ln: Option<&XmlNode>) -> Option<Value> {
        let ln = ln?;
        let fill = ln.children.iter().find(|c| {
            matches!(
                c.name.as_str(),
                "a:solidFill" | "a:noFill" | "a:gradFill" | "a:pattFill"
            )
        })?;
        if fill.name == "a:noFill" {
            return None;
        }
        let color = match fill.name.as_str() {
            "a:solidFill" => color_child(fill).and_then(|c| self.color.resolve(c, None))?,
            _ => return None,
        };
        let w = ln.attr_f("w").unwrap_or(12700.0) * self.deck.k;
        let mut o = Obj::new();
        put(&mut o, "color", color.hex());
        put(&mut o, "width", n1(w));
        if let Some(d) = ln.child("a:prstDash").and_then(|d| d.attr("val")) {
            let dash = match d {
                "dash" | "sysDash" => Some("dash"),
                "dot" | "sysDot" => Some("dot"),
                "dashDot" | "sysDashDot" => Some("dashDot"),
                "lgDash" => Some("longDash"),
                _ => None,
            };
            if let Some(dash) = dash {
                put(&mut o, "dash", dash);
            }
        }
        Some(Value::Object(o))
    }

    pub(crate) fn table(&mut self, gf: &XmlNode) -> Option<(Obj, f64, f64)> {
        let tbl = gf.descendant("a:tbl")?;
        let pr = tbl.child("a:tblPr");
        let flag = |n: &str| pr.and_then(|p| p.attr_bool(n)).unwrap_or(false);
        let (first_row, band_rows, first_col) =
            (flag("firstRow"), flag("bandRow"), flag("firstCol"));
        let (last_row, last_col, band_cols) = (flag("lastRow"), flag("lastCol"), flag("bandCol"));
        let style_id = pr
            .and_then(|p| p.child("a:tableStyleId"))
            .map(|n| n.text.trim());
        let deck = self.deck;
        let style = deck.tables.get(style_id.filter(|s| !s.is_empty()));

        let cols: Vec<f64> = tbl
            .child("a:tblGrid")?
            .children_named("a:gridCol")
            .map(|c| self.px(c.attr_f("w").unwrap_or(0.0)))
            .collect();
        let trs: Vec<&XmlNode> = tbl.children_named("a:tr").collect();
        if cols.is_empty() || trs.is_empty() {
            return None;
        }
        let rows: Vec<f64> = trs
            .iter()
            .map(|t| self.px(t.attr_f("h").unwrap_or(0.0)))
            .collect();
        let nrows = trs.len();
        let ncols = cols.len();
        // Every row is filled out to the grid's width, so a file with a huge
        // grid and empty rows could ask for billions of cells.
        if ncols > MAX_COLS || nrows > MAX_ROWS || ncols * nrows > MAX_CELLS {
            self.issue(
                "object-dropped",
                None,
                &format!("A table too big to show ({nrows} rows by {ncols} columns) was left out."),
            );
            return None;
        }

        let mut cells: Vec<Value> = Vec::with_capacity(nrows);
        for (ri, tr) in trs.iter().enumerate() {
            let mut row: Vec<Value> = Vec::with_capacity(ncols);
            let tcs: Vec<&XmlNode> = tr.children_named("a:tc").collect();
            for ci in 0..ncols {
                let Some(tc) = tcs.get(ci) else {
                    row.push(Value::Null);
                    continue;
                };
                if tc.attr_bool("hMerge").unwrap_or(false)
                    || tc.attr_bool("vMerge").unwrap_or(false)
                {
                    row.push(Value::Null);
                    continue;
                }
                let mut parts: Vec<Part> = Vec::new();
                if let Some(s) = style {
                    fn add<'s>(parts: &mut Vec<Part<'s>>, s: &'s XmlNode, n: &str) {
                        if let Some(node) = s.child(n) {
                            parts.push(Part { node });
                        }
                    }
                    add(&mut parts, s, "a:wholeTbl");
                    if band_rows {
                        let idx = ri.saturating_sub(usize::from(first_row));
                        if !(first_row && ri == 0) {
                            add(
                                &mut parts,
                                s,
                                if idx % 2 == 0 { "a:band1H" } else { "a:band2H" },
                            );
                        }
                    }
                    if band_cols {
                        let idx = ci.saturating_sub(usize::from(first_col));
                        if !(first_col && ci == 0) {
                            add(
                                &mut parts,
                                s,
                                if idx % 2 == 0 { "a:band1V" } else { "a:band2V" },
                            );
                        }
                    }
                    if first_col && ci == 0 {
                        add(&mut parts, s, "a:firstCol");
                    }
                    if last_col && ci == ncols - 1 {
                        add(&mut parts, s, "a:lastCol");
                    }
                    if first_row && ri == 0 {
                        add(&mut parts, s, "a:firstRow");
                    }
                    if last_row && ri == nrows - 1 {
                        add(&mut parts, s, "a:lastRow");
                    }
                }

                let tcpr = tc.child("a:tcPr");
                let mut base = Lvl::default();
                for p in parts.iter().rev() {
                    if let Some(t) = p.node.child("a:tcTxStyle") {
                        if base.b.is_none() {
                            base.b = t.attr("b").map(|v| v == "on");
                        }
                        if base.color.is_none() {
                            base.color = color_child(t)
                                .and_then(|c| self.color.resolve(c, None))
                                .map(Rgba::hex);
                        }
                    }
                }
                let mut bp = XmlNode {
                    name: "a:bodyPr".into(),
                    ..XmlNode::default()
                };
                for (key, from) in [
                    ("lIns", "marL"),
                    ("rIns", "marR"),
                    ("tIns", "marT"),
                    ("bIns", "marB"),
                ] {
                    if let Some(v) = tcpr.and_then(|t| t.attr(from)) {
                        bp.attrs.push((key.into(), v.into()));
                    }
                }
                if let Some(a) = tcpr.and_then(|t| t.attr("anchor")) {
                    bp.attrs.push(("anchor".into(), a.into()));
                }
                let out = build_body(
                    self,
                    &BodySpec {
                        kind: PhKind::None,
                        lists: Vec::new(),
                        body_prs: vec![&bp],
                        base,
                        tx_body: tc.child("a:txBody"),
                    },
                );

                let mut cell = Obj::new();
                put(&mut cell, "text", Value::Object(out.body));
                let explicit = tcpr.and_then(|t| {
                    t.children.iter().find(|c| {
                        matches!(
                            c.name.as_str(),
                            "a:solidFill" | "a:noFill" | "a:gradFill" | "a:blipFill" | "a:pattFill"
                        )
                    })
                });
                let fill = match explicit {
                    Some(f) => match self.paint_from(f, None) {
                        crate::fill::Paint::Solid(c) => Some(c.hex()),
                        crate::fill::Paint::Grad { first, .. } => Some(first.hex()),
                        _ => None,
                    },
                    None => self.style_fill(&parts).filter(|s| !s.is_empty()),
                };
                if let Some(f) = fill {
                    put(&mut cell, "fill", f);
                }
                let mut borders = Obj::new();
                for (side, tag) in [
                    ('l', "a:lnL"),
                    ('r', "a:lnR"),
                    ('t', "a:lnT"),
                    ('b', "a:lnB"),
                ] {
                    let edge = match side {
                        'l' => ci == 0,
                        'r' => ci == ncols - 1,
                        't' => ri == 0,
                        _ => ri == nrows - 1,
                    };
                    let line = match tcpr.and_then(|t| t.child(tag)) {
                        Some(l) => self.line_json(Some(l)),
                        None => self.style_line(&parts, side_name(side, edge)),
                    };
                    if let Some(l) = line {
                        put(&mut borders, &side.to_string(), l);
                    }
                }
                if !borders.is_empty() {
                    put(&mut cell, "borders", Value::Object(borders));
                }
                let cs = tc.attr_f("gridSpan").map_or(1, |v| v.max(1.0) as usize);
                let rs = tc.attr_f("rowSpan").map_or(1, |v| v.max(1.0) as usize);
                if cs > 1 || rs > 1 {
                    let mut sp = Obj::new();
                    if cs > 1 {
                        put(&mut sp, "cols", cs);
                    }
                    if rs > 1 {
                        put(&mut sp, "rows", rs);
                    }
                    put(&mut cell, "span", Value::Object(sp));
                }
                row.push(Value::Object(cell));
            }
            cells.push(Value::Array(row));
        }

        let mut o = Obj::new();
        put(
            &mut o,
            "cols",
            Value::Array(cols.iter().map(|c| n1(*c)).collect()),
        );
        put(
            &mut o,
            "rows",
            Value::Array(rows.iter().map(|c| n1(*c)).collect()),
        );
        put(&mut o, "cells", Value::Array(cells));
        put(
            &mut o,
            "style",
            json!({"firstRow": first_row, "bandRows": band_rows, "firstCol": first_col}),
        );
        let (tw, th) = (cols.iter().sum(), rows.iter().sum());
        Some((o, tw, th))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::tests::with_walker;

    fn table_xml(extra_pr: &str, rows: &str) -> XmlNode {
        parse_xml(
            format!(
                r#"<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tblPr {extra_pr}><a:tableStyleId>{DEFAULT_STYLE}</a:tableStyleId></a:tblPr>
                <a:tblGrid><a:gridCol w="6350000"/><a:gridCol w="6350000"/></a:tblGrid>{rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#
            )
            .as_bytes(),
        )
        .unwrap()
    }

    fn row(a: &str, b: &str) -> String {
        format!(
            r#"<a:tr h="635000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>{a}</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>{b}</a:t></a:r></a:p></a:txBody></a:tc></a:tr>"#
        )
    }

    #[test]
    fn medium_style_2_bands_and_header() {
        let rows = format!("{}{}{}", row("H1", "H2"), row("a", "b"), row("c", "d"));
        let gf = table_xml(r#"firstRow="1" bandRow="1""#, &rows);
        with_walker(|w| {
            let (t, tw, th) = w.table(&gf).unwrap();
            assert_eq!(tw, 2000.0);
            assert_eq!(th, 300.0);
            let cell = |r: usize, c: usize| &t["cells"][r][c];
            assert_eq!(cell(0, 0)["fill"], "#4472c4");
            assert_eq!(cell(0, 0)["text"]["color"], "#ffffff");
            assert_eq!(cell(0, 0)["text"]["fontWeight"], 700);
            // Band 1 is the tint 40% row, band 2 the tint 20% row.
            assert_eq!(cell(1, 0)["fill"], "#cfd5ea");
            assert_ne!(cell(2, 0)["fill"], cell(1, 0)["fill"]);
            assert_eq!(cell(1, 0)["borders"]["l"]["color"], "#ffffff");
            assert_eq!(t["style"]["firstRow"], true);
        });
    }

    #[test]
    fn spans_leave_null_cells() {
        let rows = r#"<a:tr h="635000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>wide</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc></a:tr>"#;
        let gf = table_xml("", rows);
        with_walker(|w| {
            let (t, _, _) = w.table(&gf).unwrap();
            assert_eq!(t["cells"][0][0]["span"]["cols"], 2);
            assert!(t["cells"][0][1].is_null());
            assert_eq!(t["cells"][0][0]["text"]["inset"]["l"], 14.4);
        });
    }

    #[test]
    fn explicit_cell_fill_and_border_win() {
        let rows = r#"<a:tr h="635000"><a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody><a:tcPr><a:lnB w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:tcPr></a:tc><a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody><a:tcPr><a:noFill/></a:tcPr></a:tc></a:tr>"#;
        let gf = table_xml("", rows);
        with_walker(|w| {
            let (t, _, _) = w.table(&gf).unwrap();
            assert_eq!(t["cells"][0][0]["fill"], "#00ff00");
            assert_eq!(t["cells"][0][0]["borders"]["b"]["color"], "#ff0000");
            assert!(t["cells"][0][1].get("fill").is_none());
        });
    }
}
