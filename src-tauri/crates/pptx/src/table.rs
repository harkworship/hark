//! Tables: style resolution, spans, banding and borders baked into each cell.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::color::{color_child, Rgba};
use crate::ctx::{n1, put, Obj, Walker};
use crate::fill::Paint;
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

/// The same line on all four sides and between the cells.
fn every_side(line: &str) -> String {
    ["left", "right", "top", "bottom", "insideH", "insideV"]
        .map(|side| format!("<a:{side}>{line}</a:{side}>"))
        .concat()
}

fn medium_2(id: &str, accent: &str) -> String {
    let line = |w: u32| {
        format!(r#"<a:ln w="{w}"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln>"#)
    };
    let all = every_side(&line(12700));
    let head = |side: &str| {
        format!(
            r#"<a:tcBdr><a:{side}>{}</a:{side}></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="{accent}"/></a:solidFill></a:fill>"#,
            line(38100)
        )
    };
    let solid =
        format!(r#"<a:fill><a:solidFill><a:schemeClr val="{accent}"/></a:solidFill></a:fill>"#);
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
        tinted(20000),
        tinted(40000),
        tinted(40000),
        head("top"),
        head("bottom"),
    )
}

fn plain(id: &str, grid: bool) -> String {
    let ln = r#"<a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#;
    let bdr = if grid { every_side(ln) } else { String::new() };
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

/// Which special rows and columns the table turns on, and its size.
#[expect(
    clippy::struct_excessive_bools,
    reason = "one switch per box in PowerPoint's Table Style Options"
)]
struct Grid {
    first_row: bool,
    band_rows: bool,
    first_col: bool,
    last_row: bool,
    last_col: bool,
    band_cols: bool,
    rows: usize,
    cols: usize,
}

/// Where a cell sits.
#[derive(Clone, Copy)]
struct Spot {
    row: usize,
    col: usize,
}

/// The band a row or column belongs to, counting from after the heading.
fn band(at: usize, heading: bool) -> Option<usize> {
    if heading {
        at.checked_sub(1).map(|i| i % 2)
    } else {
        Some(at % 2)
    }
}

impl Grid {
    fn of(pr: Option<&XmlNode>, rows: usize, cols: usize) -> Self {
        let flag = |n: &str| pr.and_then(|p| p.attr_bool(n)).unwrap_or(false);
        Self {
            first_row: flag("firstRow"),
            band_rows: flag("bandRow"),
            first_col: flag("firstCol"),
            last_row: flag("lastRow"),
            last_col: flag("lastCol"),
            band_cols: flag("bandCol"),
            rows,
            cols,
        }
    }

    /// Every row is filled out to the grid's width, so a file with a huge
    /// grid and empty rows could ask for billions of cells.
    fn is_too_big(&self) -> bool {
        self.cols > MAX_COLS || self.rows > MAX_ROWS || self.cols * self.rows > MAX_CELLS
    }

    /// The parts of a table style that reach a cell, weakest first.
    fn style_parts<'s>(&self, style: Option<&'s XmlNode>, at: Spot) -> Vec<&'s XmlNode> {
        let Some(style) = style else {
            return Vec::new();
        };
        let row_band = band(at.row, self.first_row).filter(|_| self.band_rows);
        let col_band = band(at.col, self.first_col).filter(|_| self.band_cols);
        [
            (true, "a:wholeTbl"),
            (row_band == Some(0), "a:band1H"),
            (row_band == Some(1), "a:band2H"),
            (col_band == Some(0), "a:band1V"),
            (col_band == Some(1), "a:band2V"),
            (self.first_col && at.col == 0, "a:firstCol"),
            (self.last_col && at.col == self.cols - 1, "a:lastCol"),
            (self.first_row && at.row == 0, "a:firstRow"),
            (self.last_row && at.row == self.rows - 1, "a:lastRow"),
        ]
        .into_iter()
        .filter(|(on, _)| *on)
        .filter_map(|(_, name)| style.child(name))
        .collect()
    }

    /// Each side of a cell: Hark's key, the cell's own line and the style's
    /// line, which depends on whether that side is the table's edge.
    fn sides(&self, at: Spot) -> [(&'static str, &'static str, &'static str); 4] {
        let pick = |edge: bool, outer, inner| if edge { outer } else { inner };
        [
            ("l", "a:lnL", pick(at.col == 0, "a:left", "a:insideV")),
            (
                "r",
                "a:lnR",
                pick(at.col == self.cols - 1, "a:right", "a:insideV"),
            ),
            ("t", "a:lnT", pick(at.row == 0, "a:top", "a:insideH")),
            (
                "b",
                "a:lnB",
                pick(at.row == self.rows - 1, "a:bottom", "a:insideH"),
            ),
        ]
    }
}

/// A cell's margins and anchor, written as the body settings they stand for.
fn cell_body_pr(tc_pr: Option<&XmlNode>) -> XmlNode {
    let mut bp = XmlNode::new("a:bodyPr", &[], Vec::new());
    for (key, from) in [
        ("lIns", "marL"),
        ("rIns", "marR"),
        ("tIns", "marT"),
        ("bIns", "marB"),
        ("anchor", "anchor"),
    ] {
        if let Some(v) = tc_pr.and_then(|t| t.attr(from)) {
            bp.attrs.push((key.into(), v.into()));
        }
    }
    bp
}

/// How many columns and rows a merged cell covers, if more than its own. Never past
/// the edge of the table, whatever the file says.
fn cell_span(tc: &XmlNode, grid: &Grid, at: Spot) -> Option<Value> {
    let mut span = Obj::new();
    for (key, name, left) in [
        ("cols", "gridSpan", grid.cols - at.col),
        ("rows", "rowSpan", grid.rows - at.row),
    ] {
        let n = tc.attr_f(name).map_or(1, |v| v as usize).min(left);
        if n > 1 {
            put(&mut span, key, n);
        }
    }
    (!span.is_empty()).then_some(Value::Object(span))
}

/// A cell another one was merged over.
fn is_covered(tc: &XmlNode) -> bool {
    ["hMerge", "vMerge"]
        .iter()
        .any(|n| tc.attr_bool(n).unwrap_or(false))
}

impl Walker<'_> {
    fn style_fill(&self, parts: &[&XmlNode]) -> Option<String> {
        for p in parts.iter().rev() {
            if let Some(f) = p.path(&["a:tcStyle", "a:fill"]) {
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

    fn style_line(&self, parts: &[&XmlNode], name: &str) -> Option<Value> {
        for p in parts.iter().rev() {
            let Some(b) = p.path(&["a:tcStyle", "a:tcBdr", name]) else {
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

    /// The bold and colour a cell's words take from the table style.
    fn style_text(&self, parts: &[&XmlNode]) -> Lvl {
        let mut base = Lvl::default();
        for t in parts.iter().rev().filter_map(|p| p.child("a:tcTxStyle")) {
            if base.b.is_none() {
                base.b = t.attr("b").map(|v| v == "on");
            }
            if base.color.is_none() {
                base.color = color_child(t)
                    .and_then(|c| self.color.resolve(c, None))
                    .map(Rgba::hex);
            }
        }
        base
    }

    /// The cell's own fill, or the table style's.
    fn cell_fill(&self, tc_pr: Option<&XmlNode>, parts: &[&XmlNode]) -> Option<String> {
        let own = tc_pr.and_then(|t| {
            t.children.iter().find(|c| {
                matches!(
                    c.name.as_str(),
                    "a:solidFill" | "a:noFill" | "a:gradFill" | "a:blipFill" | "a:pattFill"
                )
            })
        });
        match own {
            Some(f) => match self.paint_from(f, None, self.rels()) {
                Paint::Solid(c) => Some(c.hex()),
                Paint::Grad { first, .. } => Some(first.hex()),
                Paint::Blip { .. } | Paint::None => None,
            },
            None => self.style_fill(parts).filter(|s| !s.is_empty()),
        }
    }

    fn cell_borders(
        &self,
        tc_pr: Option<&XmlNode>,
        parts: &[&XmlNode],
        sides: [(&str, &str, &str); 4],
    ) -> Obj {
        let mut borders = Obj::new();
        for (side, own, from_style) in sides {
            let line = match tc_pr.and_then(|t| t.child(own)) {
                Some(l) => self.line_json(Some(l)),
                None => self.style_line(parts, from_style),
            };
            if let Some(l) = line {
                put(&mut borders, side, l);
            }
        }
        borders
    }

    fn cell(&mut self, tc: &XmlNode, grid: &Grid, style: Option<&XmlNode>, at: Spot) -> Value {
        let parts = grid.style_parts(style, at);
        let tc_pr = tc.child("a:tcPr");
        let base = self.style_text(&parts);
        let out = build_body(
            self,
            &BodySpec {
                kind: PhKind::None,
                lists: Vec::new(),
                body_prs: vec![&cell_body_pr(tc_pr)],
                base,
                tx_body: tc.child("a:txBody"),
            },
        );
        let mut cell = Obj::new();
        put(&mut cell, "text", Value::Object(out.body));
        if let Some(f) = self.cell_fill(tc_pr, &parts) {
            put(&mut cell, "fill", f);
        }
        let borders = self.cell_borders(tc_pr, &parts, grid.sides(at));
        if !borders.is_empty() {
            put(&mut cell, "borders", Value::Object(borders));
        }
        if let Some(span) = cell_span(tc, grid, at) {
            put(&mut cell, "span", span);
        }
        Value::Object(cell)
    }

    /// The table in a graphic frame, with its width and height in design px.
    pub(crate) fn table(&mut self, gf: &XmlNode) -> Option<(Obj, f64, f64)> {
        let Some(tbl) = gf.descendant("a:tbl") else {
            self.leave_out("A table that isn't in the file was left out.");
            return None;
        };
        let pr = tbl.child("a:tblPr");
        let sizes = |nodes: &[&XmlNode], name: &str| -> Vec<f64> {
            nodes
                .iter()
                .map(|n| self.px(n.attr_f(name).unwrap_or(0.0)))
                .collect()
        };
        let trs: Vec<&XmlNode> = tbl.children_named("a:tr").collect();
        let grid_cols: Vec<&XmlNode> = tbl
            .child("a:tblGrid")
            .into_iter()
            .flat_map(|g| g.children_named("a:gridCol"))
            .collect();
        if grid_cols.is_empty() || trs.is_empty() {
            self.leave_out("A table with no rows or columns was left out.");
            return None;
        }
        let (cols, rows) = (sizes(&grid_cols, "w"), sizes(&trs, "h"));
        let grid = Grid::of(pr, trs.len(), cols.len());
        if grid.is_too_big() {
            self.leave_out(&format!(
                "A table too big to show ({} rows by {} columns) was left out.",
                grid.rows, grid.cols
            ));
            return None;
        }

        let style_id = pr
            .and_then(|p| p.child("a:tableStyleId"))
            .map(|n| n.text.trim())
            .filter(|s| !s.is_empty());
        let style = self.deck.tables.get(style_id);
        // Said once for the table, however many of its cells have one.
        let pictured = |n: Option<&XmlNode>| n.is_some_and(|n| n.child("a:blipFill").is_some());
        if pictured(pr)
            || trs
                .iter()
                .flat_map(|tr| tr.children_named("a:tc").take(grid.cols))
                .any(|tc| !is_covered(tc) && pictured(tc.child("a:tcPr")))
        {
            self.leave_out("Hark can't show a picture behind a table, so it was left out.");
        }
        let cells: Vec<Value> = trs
            .iter()
            .enumerate()
            .map(|(row, tr)| {
                let mut tcs = tr.children_named("a:tc");
                (0..grid.cols)
                    .map(|col| match tcs.next() {
                        Some(tc) if !is_covered(tc) => {
                            self.cell(tc, &grid, style, Spot { row, col })
                        }
                        _ => Value::Null,
                    })
                    .collect()
            })
            .collect();

        let px_list = |v: &[f64]| Value::Array(v.iter().map(|c| n1(*c)).collect());
        let mut o = Obj::new();
        put(&mut o, "cols", px_list(&cols));
        put(&mut o, "rows", px_list(&rows));
        put(&mut o, "cells", Value::Array(cells));
        put(
            &mut o,
            "style",
            json!({
                "firstRow": grid.first_row,
                "bandRows": grid.band_rows,
                "firstCol": grid.first_col,
            }),
        );
        Some((o, cols.iter().sum(), rows.iter().sum()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::ColorCx;
    use crate::text::tests::{with_colours, with_walker};
    use crate::theme::Theme;

    fn table_xml(extra_pr: &str, rows: &str) -> XmlNode {
        table_styled(DEFAULT_STYLE, extra_pr, rows)
    }

    fn table_styled(style: &str, extra_pr: &str, rows: &str) -> XmlNode {
        parse_xml(
            format!(
                r#"<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tblPr {extra_pr}><a:tableStyleId>{style}</a:tableStyleId></a:tblPr>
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
    fn each_of_powerpoints_own_styles_brings_its_colour_and_its_lines() {
        let theme = Theme::for_tests(&[
            ("accent1", "111111"),
            ("accent2", "222222"),
            ("accent3", "333333"),
            ("accent4", "444444"),
            ("accent5", "555555"),
            ("accent6", "666666"),
            ("dk1", "777777"),
            ("lt1", "FFFFFF"),
        ]);
        let color = ColorCx {
            theme: std::sync::Arc::new(theme),
            map: HashMap::from([("tx1".to_string(), "dk1".to_string())]),
        };
        let first_cell = |style: &str| {
            let gf = table_styled(style, r#"firstRow="1""#, &row("a", "b"));
            with_colours(&color, |w| w.table(&gf).unwrap().0["cells"][0][0].clone())
        };
        for (style, fill) in [
            ("{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}", "#111111"),
            ("{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}", "#222222"),
            ("{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}", "#333333"),
            ("{00A15C55-8517-42AA-B614-E9B94910E393}", "#444444"),
            ("{7DF18680-E054-41AD-8BC1-D1AEF772440D}", "#555555"),
            ("{93296810-A885-4BE3-A3E7-6D5BEEA58F35}", "#666666"),
            ("{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}", "#777777"),
            // One Hark doesn't know looks like the style PowerPoint starts with.
            ("{00000000-0000-0000-0000-000000000000}", "#111111"),
        ] {
            assert_eq!(first_cell(style)["fill"], fill, "{style}");
        }
        let grid = first_cell("{5940675A-B579-460E-94D1-54222C63F5DA}");
        let bare = first_cell("{2D5ABB26-0587-4C30-8999-92F81FD0307C}");
        for side in ["l", "r", "t", "b"] {
            assert_eq!(grid["borders"][side]["color"], "#777777", "{side}");
        }
        assert!(bare.get("borders").is_none());
        assert!(grid.get("fill").is_none() && bare.get("fill").is_none());
    }

    #[test]
    fn a_cell_takes_the_outer_line_only_at_the_edge_of_the_table() {
        let grid = Grid::of(None, 3, 3);
        let lines = |row, col| grid.sides(Spot { row, col }).map(|(side, _, from)| (side, from));
        let mid = [("l", "a:insideV"), ("r", "a:insideV"), ("t", "a:insideH"), ("b", "a:insideH")];
        assert_eq!(lines(1, 1), mid);
        assert_eq!(lines(0, 0), [("l", "a:left"), mid[1], ("t", "a:top"), mid[3]]);
        assert_eq!(lines(2, 2), [mid[0], ("r", "a:right"), mid[2], ("b", "a:bottom")]);
    }

    #[test]
    fn a_line_in_a_table_keeps_its_dashes_and_none_is_none() {
        with_walker(|w| {
            let line = |inside: &str| {
                let xml = format!(r#"<a:lnL w="12700">{inside}</a:lnL>"#);
                w.line_json(Some(&parse_xml(xml.as_bytes()).unwrap()))
            };
            let red = r#"<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>"#;
            for (names, dash) in [
                ("dash sysDash", json!("dash")),
                ("dot sysDot", json!("dot")),
                ("dashDot sysDashDot", json!("dashDot")),
                ("lgDash", json!("longDash")),
            ] {
                for name in names.split(' ') {
                    let got = line(&format!(r#"{red}<a:prstDash val="{name}"/>"#)).unwrap();
                    assert_eq!(got, json!({"color": "#ff0000", "width": 2, "dash": dash}), "{name}");
                }
            }
            let plain = json!({"color": "#ff0000", "width": 2});
            assert_eq!(line(&format!(r#"{red}<a:prstDash val="solid"/>"#)), Some(plain));
            assert!(line("<a:noFill/>").is_none());
            assert!(line("").is_none());
        });
    }

    #[test]
    fn a_cells_words_keep_their_margins_and_their_place() {
        let cell = |settings: &str| {
            format!("<a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody><a:tcPr {settings}/></a:tc>")
        };
        let set = cell(r#"marL="6350" marR="12700" marT="19050" marB="25400" anchor="b""#);
        let rows = format!(r#"<a:tr h="635000">{set}{}</a:tr>"#, cell(r#"anchor="ctr""#));
        with_walker(|w| {
            let (t, _, _) = w.table(&table_xml("", &rows)).unwrap();
            let words = |col: usize| &t["cells"][0][col]["text"];
            assert_eq!(words(0)["inset"], json!({"l": 1, "r": 2, "t": 3, "b": 4}));
            assert_eq!(words(0)["vAlign"], "bottom");
            assert_eq!(words(1)["vAlign"], "middle");
        });
    }

    #[test]
    fn a_cell_another_was_merged_over_downwards_is_left_empty() {
        let cell = |merged: &str| format!("<a:tc {merged}><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>");
        let rows = format!(
            r#"<a:tr h="635000">{}{}</a:tr><a:tr h="635000">{}{}</a:tr>"#,
            cell(r#"rowSpan="2""#),
            cell(""),
            cell(r#"vMerge="1""#),
            cell("")
        );
        with_walker(|w| {
            let (t, _, _) = w.table(&table_xml("", &rows)).unwrap();
            assert_eq!(t["cells"][0][0]["span"], json!({"rows": 2}));
            assert!(t["cells"][1][0].is_null());
            assert!(t["cells"][1][1].is_object());
        });
    }

    #[test]
    fn banded_columns_start_after_the_first_column() {
        let rows = |n: usize| {
            let cell = "<a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>";
            format!(r#"<a:tr h="635000">{}</a:tr>"#, cell.repeat(3)).repeat(n)
        };
        let fills = |extra: &str| -> Vec<Vec<String>> {
            let mut gf = table_xml(extra, &rows(3));
            let third = XmlNode::new("a:gridCol", &[("w", "6350000")], Vec::new());
            let table = gf.children[0].children[0].children.first_mut().unwrap();
            table.children[1].children.push(third);
            with_walker(|w| {
                let (t, _, _) = w.table(&gf).unwrap();
                let fill = |c: &Value| c["fill"].as_str().unwrap().to_string();
                let row = |r: &Value| r.as_array().unwrap().iter().map(fill).collect();
                t["cells"].as_array().unwrap().iter().map(row).collect()
            })
        };
        let (solid, light, dark) = ("#4472c4", "#e9ebf5", "#cfd5ea");

        assert_eq!(fills(r#"bandCol="1""#), [[dark, light, dark]; 3]);
        assert_eq!(
            fills(r#"bandCol="1" firstCol="1""#),
            [[solid, dark, light]; 3]
        );
        assert_eq!(
            fills(r#"lastCol="1" lastRow="1""#),
            [
                [light, light, solid],
                [light, light, solid],
                [solid, solid, solid]
            ]
        );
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
    fn a_merged_cell_never_covers_more_than_the_table_has() {
        let cell = r#"<a:tc gridSpan="900000000" rowSpan="900000000"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>"#;
        let rows = format!(r#"<a:tr h="635000">{cell}{cell}</a:tr><a:tr h="635000">{cell}{cell}</a:tr>"#);
        with_walker(|w| {
            let (t, _, _) = w.table(&table_xml("", &rows)).unwrap();
            assert_eq!(t["cells"][0][0]["span"], json!({"cols": 2, "rows": 2}));
            assert_eq!(t["cells"][0][1]["span"], json!({"rows": 2}));
            assert_eq!(t["cells"][1][0]["span"], json!({"cols": 2}));
            assert!(t["cells"][1][1].get("span").is_none());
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

    #[test]
    fn a_file_can_style_every_second_column() {
        let part = |name: &str, color: &str| {
            format!(
                r#"<a:{name}><a:tcStyle><a:fill><a:solidFill><a:srgbClr val="{color}"/></a:solidFill></a:fill></a:tcStyle></a:{name}>"#
            )
        };
        let own = parse_xml(
            format!(
                r#"<a:tblStyleLst><a:tblStyle styleId="{{OWN}}">{}{}{}</a:tblStyle></a:tblStyleLst>"#,
                part("wholeTbl", "111111"),
                part("band1V", "222222"),
                part("band2V", "333333")
            )
            .as_bytes(),
        )
        .unwrap();
        let styles = TableStyles::with_part(Some(&own));
        let fills = |cols: usize, flags: &str| -> Vec<String> {
            let pr = parse_xml(format!("<a:tblPr {flags}/>").as_bytes()).unwrap();
            let grid = Grid::of(Some(&pr), 1, cols);
            let top = |col| {
                let parts = grid.style_parts(styles.get(Some("{OWN}")), Spot { row: 0, col });
                parts.last().unwrap().name.clone()
            };
            (0..cols).map(top).collect()
        };
        assert_eq!(fills(2, ""), ["a:wholeTbl", "a:wholeTbl"]);
        assert_eq!(
            fills(4, r#"bandCol="1""#),
            ["a:band1V", "a:band2V", "a:band1V", "a:band2V"]
        );
        assert_eq!(
            fills(4, r#"bandCol="1" firstCol="1""#),
            ["a:wholeTbl", "a:band1V", "a:band2V", "a:band1V"]
        );
    }
}
