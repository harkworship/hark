//! Chart parts as Hark's `ChartElement` fields, from the values cached in the
//! file. Hark draws the chart itself, so nothing here needs the embedded
//! workbook.

use serde_json::{json, Map, Value};

use crate::color::color_child;
use crate::xml::{parse_xml, XmlNode};

const PALETTE: [&str; 6] = [
    "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47",
];
const DEFAULT_FONT: &str = "Calibri";
const DEFAULT_SIZE: f64 = 18.0;
const DEFAULT_COLOR: &str = "#595959";
/// The most points a chart may have, all its series together. Far more than a screen
/// can show.
const MAX_POINTS: usize = 20_000;

/// Why a chart was left out.
pub(crate) const NOT_DRAWN: &str = "Hark can't draw this chart yet, so it was left out.";
const TOO_BIG: &str = "A chart too big to show was left out.";

struct Kind {
    name: &'static str,
    /// The nearest kind was a guess, so the report should say so.
    approximate: bool,
}

fn kind_of(node: &XmlNode) -> Option<Kind> {
    let exact = |name| Kind {
        name,
        approximate: false,
    };
    let near = |name| Kind {
        name,
        approximate: true,
    };
    Some(match node.name.as_str() {
        "c:barChart" | "c:bar3DChart" => {
            let bar = node
                .child("c:barDir")
                .and_then(|d| d.attr("val"))
                .is_some_and(|v| v == "bar");
            exact(if bar { "bar" } else { "column" })
        }
        "c:lineChart" | "c:line3DChart" => exact("line"),
        "c:areaChart" | "c:area3DChart" => exact("area"),
        "c:pieChart" | "c:pie3DChart" => exact("pie"),
        "c:doughnutChart" => exact("doughnut"),
        "c:scatterChart" => exact("scatter"),
        "c:ofPieChart" => near("pie"),
        "c:radarChart" | "c:stockChart" => near("line"),
        "c:surfaceChart" | "c:surface3DChart" => near("area"),
        "c:bubbleChart" => near("scatter"),
        _ => return None,
    })
}

/// The colour of a `solidFill` child of `node`, resolved by `color`, which is
/// given the colour element itself (`a:srgbClr`, `a:schemeClr`...).
fn solid(node: &XmlNode, color: &dyn Fn(&XmlNode) -> Option<String>) -> Option<String> {
    color(color_child(node.child("a:solidFill")?)?)
}

fn flag(node: &XmlNode, name: &str) -> Option<bool> {
    let n = node.child(name)?;
    Some(!matches!(n.attr("val"), Some("0" | "false")))
}

fn collect_text(node: &XmlNode, out: &mut String) {
    if node.name == "a:t" {
        out.push_str(&node.text);
    }
    for c in &node.children {
        collect_text(c, out);
    }
}

/// The points of a cache that the file gives, with the place of each.
fn placed(cache: &XmlNode) -> impl Iterator<Item = (usize, &XmlNode)> {
    cache
        .children_named("c:pt")
        .filter_map(|pt| Some((pt.attr("idx")?.parse().ok()?, pt)))
}

/// How many points a cache has: as many as it says, or more when one sits further along.
fn cache_len(cache: &XmlNode) -> usize {
    let said = cache
        .child("c:ptCount")
        .and_then(|c| c.attr("val"))
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    placed(cache).fold(said, |len, (at, _)| len.max(at.saturating_add(1)))
}

/// Points of a `strCache` or `numCache`, by index. `points_in` has checked how many.
fn cache_points(cache: &XmlNode) -> Vec<Option<String>> {
    let mut out = vec![None; cache_len(cache)];
    for (at, pt) in placed(cache) {
        out[at] = pt.child("c:v").map(|v| v.text.clone());
    }
    out
}

/// The cache under a `c:cat`, `c:val`, `c:xVal` or `c:yVal`, whatever kind of
/// reference it sits in. Multi-level categories use their first level.
fn cache_in(node: &XmlNode) -> Option<&XmlNode> {
    node.children.iter().find_map(|r| {
        r.child("c:strCache")
            .or_else(|| r.child("c:numCache"))
            .or_else(|| r.child("c:multiLvlStrCache")?.child("c:lvl"))
            .or_else(|| matches!(r.name.as_str(), "c:strLit" | "c:numLit").then_some(r))
    })
}

fn cache_of(node: &XmlNode) -> Option<Vec<Option<String>>> {
    cache_in(node).map(cache_points)
}

/// How many points these series ask for, before any is read. A file can claim any
/// number of them in a few letters.
fn points_in(sers: &[&XmlNode]) -> usize {
    let names = sers
        .iter()
        .filter_map(|s| s.child("c:tx"))
        .flat_map(|tx| tx.children.iter().filter_map(|r| r.child("c:strCache")));
    let values = sers.iter().flat_map(|s| {
        ["c:val", "c:xVal", "c:yVal"]
            .into_iter()
            .filter_map(|name| cache_in(s.child(name)?))
    });
    names
        .chain(values)
        .chain(category_cache(sers))
        .fold(0, |sum, cache| sum.saturating_add(cache_len(cache)))
}

fn numbers(points: Vec<Option<String>>) -> Vec<Value> {
    points
        .into_iter()
        .map(|p| {
            p.and_then(|t| t.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .map_or(Value::Null, |v| json!(v))
        })
        .collect()
}

fn series_name(ser: &XmlNode, index: usize) -> String {
    ser.child("c:tx")
        .map(|tx| {
            let mut text = String::new();
            for r in &tx.children {
                if let Some(c) = r.child("c:strCache") {
                    text = cache_points(c).into_iter().flatten().collect();
                } else if r.name == "c:v" {
                    text.clone_from(&r.text);
                }
            }
            text
        })
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| format!("Series {}", index + 1))
}

/// The plain colour a series, or one point of it, is given. A line or a dot may take
/// it from its outline. On a filled mark that is only the border.
fn own_colour(
    node: &XmlNode,
    filled: bool,
    color: &dyn Fn(&XmlNode) -> Option<String>,
) -> Option<String> {
    let sp = node.child("c:spPr")?;
    let outline = || solid(sp.child("a:ln").filter(|_| !filled)?, color);
    solid(sp, color).or_else(outline)
}

/// The colour each value has of its own, where it has one. A file can name any place,
/// so one past the last value is passed over.
fn point_colours(
    ser: &XmlNode,
    values: usize,
    filled: bool,
    color: &dyn Fn(&XmlNode) -> Option<String>,
) -> Vec<Option<String>> {
    let mut out = vec![None; values];
    for point in ser.children_named("c:dPt") {
        let at = point.child("c:idx").and_then(|i| i.attr("val")?.parse::<usize>().ok());
        if let Some(own) = at.and_then(|at| out.get_mut(at)) {
            *own = own_colour(point, filled, color);
        }
    }
    out
}

/// Whether a series or a point is painted with something other than a plain colour.
fn has_odd_fill(node: &XmlNode) -> bool {
    node.child("c:spPr").is_some_and(|sp| {
        ["a:gradFill", "a:pattFill", "a:blipFill", "a:noFill"]
            .iter()
            .any(|fill| sp.child(fill).is_some())
    })
}

fn legend(chart: &XmlNode) -> &'static str {
    let Some(l) = chart.child("c:legend") else {
        return "none";
    };
    match l.child("c:legendPos").and_then(|p| p.attr("val")) {
        Some("t") => "top",
        Some("b") => "bottom",
        Some("l") => "left",
        _ => "right",
    }
}

fn axes(plot: &XmlNode) -> Option<Value> {
    let vals: Vec<&XmlNode> = plot.children_named("c:valAx").collect();
    let ax = vals
        .iter()
        .find(|a| {
            matches!(
                a.child("c:axPos").and_then(|p| p.attr("val")),
                Some("l" | "r")
            )
        })
        .or_else(|| vals.last())?;
    let mut out = Map::new();
    let scaling = ax.child("c:scaling");
    let bound = |name: &str| {
        scaling
            .and_then(|s| s.child(name))
            .and_then(|n| n.attr("val"))
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
    };
    if let Some(v) = bound("c:min") {
        out.insert("valueMin".into(), json!(v));
    }
    if let Some(v) = bound("c:max") {
        out.insert("valueMax".into(), json!(v));
    }
    out.insert(
        "gridlines".into(),
        json!(ax.child("c:majorGridlines").is_some()),
    );
    if let Some(code) = ax
        .child("c:numFmt")
        .and_then(|n| n.attr("formatCode"))
        .filter(|c| !c.is_empty() && *c != "General")
    {
        out.insert("format".into(), json!(code));
    }
    Some(Value::Object(out))
}

fn font(root: &XmlNode, color: &dyn Fn(&XmlNode) -> Option<String>) -> Value {
    let def = root.child("c:txPr").and_then(|t| t.descendant("a:defRPr"));
    let size = def
        .and_then(|d| d.attr("sz"))
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v > 0.0)
        .map_or(DEFAULT_SIZE, |hundredths| hundredths / 100.0 * 2.0);
    let family = def
        .and_then(|d| d.child("a:latin"))
        .and_then(|l| l.attr("typeface"))
        .filter(|f| !f.is_empty() && !f.starts_with('+'))
        .unwrap_or(DEFAULT_FONT);
    let text_colour = def
        .and_then(|d| solid(d, color))
        .unwrap_or_else(|| DEFAULT_COLOR.to_string());
    json!({ "family": family, "size": size, "color": text_colour })
}

/// The first series that names its categories names them for all.
fn category_cache<'x>(sers: &[&'x XmlNode]) -> Option<&'x XmlNode> {
    sers.iter().find_map(|s| cache_in(s.child("c:cat")?))
}

/// What each point of a series is called along the bottom.
fn categories(sers: &[&XmlNode]) -> Vec<String> {
    category_cache(sers)
        .map(cache_points)
        .unwrap_or_default()
        .into_iter()
        .map(Option::unwrap_or_default)
        .collect()
}

/// Where a scatter chart's points sit across. Text plots at its position, as Excel does.
fn across(points: Vec<Option<String>>) -> Vec<Value> {
    points
        .into_iter()
        .enumerate()
        .map(|(n, p)| {
            p.and_then(|t| t.trim().parse::<f64>().ok())
                .map_or_else(|| json!(n + 1), |v| json!(v))
        })
        .collect()
}

/// Whether the values are written on the chart. `None` when the node doesn't say.
fn shows_values(node: &XmlNode) -> Option<bool> {
    flag(node.child("c:dLbls")?, "c:showVal")
}

fn title(chart: &XmlNode) -> Option<String> {
    let deleted = chart
        .child("c:autoTitleDeleted")
        .and_then(|d| d.attr("val"))
        .is_some_and(|v| v == "1" || v == "true");
    if deleted {
        return None;
    }
    let mut text = String::new();
    collect_text(chart.child("c:title")?, &mut text);
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// The `ChartElement` fields other than its frame, or what to tell the operator when
/// Hark can't show the chart. `color` resolves a colour element such as
/// `a:schemeClr` to a CSS colour. A chart that won't look the way PowerPoint draws it
/// carries `"flag": "chart-partial"`.
pub(crate) fn chart_element(
    chart_xml: &[u8],
    color: &dyn Fn(&XmlNode) -> Option<String>,
) -> Result<Map<String, Value>, &'static str> {
    let root = parse_xml(chart_xml).map_err(|_| NOT_DRAWN)?;
    let chart = root.child("c:chart").ok_or(NOT_DRAWN)?;
    let plot = chart.child("c:plotArea").ok_or(NOT_DRAWN)?;
    let types: Vec<&XmlNode> = plot
        .children
        .iter()
        .filter(|c| c.name.starts_with("c:") && c.name.ends_with("Chart"))
        .collect();
    let first = *types.first().ok_or(NOT_DRAWN)?;
    let kind = kind_of(first).ok_or(NOT_DRAWN)?;
    let combo = types.len() > 1;
    let scatter = kind.name == "scatter";
    let filled = !matches!(kind.name, "line" | "scatter");
    let by_point = matches!(kind.name, "pie" | "doughnut" | "bar" | "column");

    let stacked = match first.child("c:grouping").and_then(|g| g.attr("val")) {
        Some("stacked") => "stacked",
        Some("percentStacked") => "percent",
        _ => "none",
    };
    let sers: Vec<&XmlNode> = first.children_named("c:ser").collect();
    if points_in(&sers) > MAX_POINTS {
        return Err(TOO_BIG);
    }
    let labels = shows_values(first).unwrap_or(false);
    // Hark draws the first ring of a doughnut, and fills everything with plain colours.
    let odd = |s: &XmlNode| has_odd_fill(s) || s.children_named("c:dPt").any(has_odd_fill);
    let mut partial = combo
        || kind.approximate
        || (kind.name == "doughnut" && sers.len() > 1)
        || (filled && sers.iter().any(|s| odd(s)));
    let series: Vec<Value> = sers
        .iter()
        .enumerate()
        .map(|(i, ser)| {
            let points = |name: &str| ser.child(name).and_then(cache_of);
            let values = points(if scatter { "c:yVal" } else { "c:val" })
                .map_or_else(Vec::new, numbers);
            let whole = own_colour(ser, filled, color)
                .unwrap_or_else(|| PALETTE[i % PALETTE.len()].to_string());
            let own = point_colours(ser, values.len(), filled, color);
            let mut s = Map::new();
            s.insert("name".into(), json!(series_name(ser, i)));
            s.insert("values".into(), json!(values));
            if !by_point {
                partial |= own.iter().flatten().any(|c| *c != whole);
            } else if own.iter().any(Option::is_some) {
                s.insert("pointColors".into(), json!(own));
            }
            s.insert("color".into(), json!(whole));
            if let Some(xs) = points("c:xVal").filter(|_| scatter) {
                s.insert("x".into(), json!(across(xs)));
            }
            if shows_values(ser).unwrap_or(labels) {
                s.insert("labels".into(), json!(true));
            }
            Value::Object(s)
        })
        .collect();

    let mut out = Map::new();
    out.insert("type".into(), json!("chart"));
    out.insert("kind".into(), json!(kind.name));
    out.insert("stacked".into(), json!(stacked));
    out.insert(
        "categories".into(),
        json!(if scatter {
            Vec::new()
        } else {
            categories(&sers)
        }),
    );
    out.insert("series".into(), Value::Array(series));
    if let Some(title) = title(chart) {
        out.insert("title".into(), json!(title));
    }
    out.insert("legend".into(), json!(legend(chart)));
    if !matches!(kind.name, "pie" | "doughnut") {
        if let Some(a) = axes(plot) {
            out.insert("axes".into(), a);
        }
    }
    out.insert("font".into(), font(&root, color));
    if partial {
        out.insert("flag".into(), json!("chart-partial"));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn colour(n: &XmlNode) -> Option<String> {
        match n.name.as_str() {
            "a:srgbClr" => Some(format!("#{}", n.attr("val")?.to_lowercase())),
            "a:schemeClr" => Some("#123456".to_string()),
            _ => None,
        }
    }

    fn chart(plot: &str, extra: &str) -> Value {
        let xml = format!(
            r#"<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart>{extra}<c:plotArea>{plot}</c:plotArea></c:chart></c:chartSpace>"#
        );
        Value::Object(chart_element(xml.as_bytes(), &colour).expect("a chart"))
    }

    const CATS: &str = r#"<c:cat><c:strRef><c:strCache><c:ptCount val="3"/>
        <c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt>
        </c:strCache></c:strRef></c:cat>"#;

    fn ser(name: &str, vals: &str, extra: &str) -> String {
        format!(
            r#"<c:ser>{extra}<c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>{name}</c:v></c:pt></c:strCache></c:strRef></c:tx>{CATS}
            <c:val><c:numRef><c:numCache><c:ptCount val="3"/>{vals}</c:numCache></c:numRef></c:val></c:ser>"#
        )
    }

    const VALS: &str = r#"<c:pt idx="0"><c:v>1.5</c:v></c:pt><c:pt idx="2"><c:v>4</c:v></c:pt>"#;

    #[test]
    fn column_chart_with_a_gap_and_two_series() {
        let plot = format!(
            r#"<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>{}{}</c:barChart>
            <c:valAx><c:scaling><c:min val="0"/><c:max val="10"/></c:scaling><c:axPos val="l"/>
            <c:majorGridlines/><c:numFmt formatCode="0.0" sourceLinked="0"/></c:valAx>"#,
            ser(
                "Sales",
                VALS,
                r#"<c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr>"#
            ),
            ser("Costs", VALS, "")
        );
        let v = chart(&plot, r#"<c:legend><c:legendPos val="b"/></c:legend>"#);
        assert_eq!(v["type"], "chart");
        assert_eq!(v["kind"], "column");
        assert_eq!(v["stacked"], "none");
        assert_eq!(v["categories"], json!(["Q1", "Q2", "Q3"]));
        assert_eq!(v["series"][0]["name"], "Sales");
        assert_eq!(v["series"][0]["values"], json!([1.5, null, 4.0]));
        assert_eq!(v["series"][0]["color"], "#ff0000");
        assert_eq!(v["series"][1]["color"], "#ed7d31");
        assert_eq!(v["legend"], "bottom");
        assert_eq!(
            v["axes"],
            json!({"valueMin": 0.0, "valueMax": 10.0, "gridlines": true, "format": "0.0"})
        );
        assert_eq!(
            v["font"],
            json!({"family": "Calibri", "size": 18.0, "color": "#595959"})
        );
        assert!(v.get("flag").is_none());
    }

    #[test]
    fn bar_direction_and_stacking() {
        let plot = format!(
            r#"<c:barChart><c:barDir val="bar"/><c:grouping val="percentStacked"/>{}</c:barChart>"#,
            ser("A", VALS, "")
        );
        let v = chart(&plot, "");
        assert_eq!(v["kind"], "bar");
        assert_eq!(v["stacked"], "percent");
        assert_eq!(v["legend"], "none");
        let plot = plot.replace("percentStacked", "stacked");
        assert_eq!(chart(&plot, "")["stacked"], "stacked");
    }

    #[test]
    fn line_and_area() {
        let line = format!(
            r#"<c:lineChart><c:grouping val="standard"/>{}</c:lineChart>"#,
            ser(
                "A",
                VALS,
                r#"<c:spPr><a:ln><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:ln></c:spPr>"#
            )
        );
        let v = chart(&line, "");
        assert_eq!(v["kind"], "line");
        assert_eq!(v["series"][0]["color"], "#123456");
        let area = format!(
            r#"<c:areaChart><c:grouping val="stacked"/>{}</c:areaChart>"#,
            ser("A", VALS, "")
        );
        let v = chart(&area, "");
        assert_eq!(v["kind"], "area");
        assert_eq!(v["stacked"], "stacked");
    }

    #[test]
    fn pie_and_doughnut_have_no_axes() {
        let pie = format!("<c:pieChart>{}</c:pieChart>", ser("Share", VALS, ""));
        let v = chart(&pie, "");
        assert_eq!(v["kind"], "pie");
        assert!(v.get("axes").is_none());
        let d = format!(
            "<c:doughnutChart>{}</c:doughnutChart>",
            ser("Share", VALS, "")
        );
        assert_eq!(chart(&d, "")["kind"], "doughnut");
    }

    fn point(at: usize, fill: &str) -> String {
        format!(r#"<c:dPt><c:idx val="{at}"/><c:bubble3D val="0"/><c:spPr>{fill}</c:spPr></c:dPt>"#)
    }

    fn filled(hex: &str) -> String {
        format!(r#"<a:solidFill><a:srgbClr val="{hex}"/></a:solidFill>"#)
    }

    #[test]
    fn slices_and_bars_keep_a_colour_of_their_own() {
        let points = [
            point(0, &filled("FF0000")),
            point(2, &filled("00FF00")),
            // Past the last value, and not a place at all.
            point(4_000_000_000, &filled("0000FF")),
            r#"<c:dPt><c:idx val="-1"/></c:dPt>"#.into(),
        ]
        .concat();
        let sideways = r#"<c:barDir val="bar"/>"#;
        for (tag, way) in [("pieChart", ""), ("doughnutChart", ""), ("barChart", ""), ("barChart", sideways)] {
            let v = chart(
                &format!("<c:{tag}>{way}{}</c:{tag}>", ser("Share", VALS, &points)),
                "",
            );
            assert_eq!(
                v["series"][0]["pointColors"],
                json!(["#ff0000", null, "#00ff00"]),
                "{tag} {way}"
            );
            assert!(v.get("flag").is_none(), "{tag} {way}");
        }
        let border = format!("<a:ln>{}</a:ln>", filled("FFFFFF"));
        let look = format!("<c:spPr>{border}</c:spPr>{}", point(0, &border));
        let v = chart(&format!("<c:pieChart>{}</c:pieChart>", ser("Share", VALS, &look)), "");
        assert_eq!(v["series"][0]["color"], "#4472c4", "a border isn't the slice's colour");
        assert!(v["series"][0].get("pointColors").is_none());
    }

    #[test]
    fn a_look_hark_cannot_draw_is_flagged() {
        let odd = |plot: String| chart(&plot, "").get("flag").is_some();
        let sp = |fill: &str| format!("<c:spPr>{fill}</c:spPr>");
        for fill in ["<a:gradFill/>", "<a:pattFill/>", "<a:blipFill/>", "<a:noFill/>"] {
            for look in [point(0, fill), sp(fill)] {
                let ser = ser("Share", VALS, &look);
                assert!(odd(format!("<c:pieChart>{ser}</c:pieChart>")), "{look}");
                assert!(odd(format!("<c:barChart>{ser}</c:barChart>")), "{look}");
            }
        }
        // A line and its dots are one colour. Its own fill is never seen.
        let red = sp(&format!("<a:ln>{}</a:ln>", filled("FF0000")));
        let line = |look: &str| {
            let ser = ser("A", VALS, &format!("{red}{look}"));
            odd(format!("<c:lineChart>{ser}</c:lineChart>"))
        };
        assert!(line(&point(1, &format!("<a:ln>{}</a:ln>", filled("00FF00")))));
        assert!(!line(&point(1, &format!("<a:ln>{}</a:ln>", filled("FF0000")))));
        assert!(!line(r#"<c:dPt><c:idx val="1"/><c:bubble3D val="0"/></c:dPt>"#));
        // Hark draws the first ring.
        let two = format!("{}{}", ser("A", VALS, ""), ser("B", VALS, ""));
        assert!(odd(format!("<c:doughnutChart>{two}</c:doughnutChart>")));
        assert!(!odd(format!("<c:pieChart>{two}</c:pieChart>")));
    }

    #[test]
    fn scatter_has_x_values_and_uses_the_y_axis() {
        let plot = r#"<c:scatterChart><c:ser><c:tx><c:v>Dots</c:v></c:tx>
            <c:xVal><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2.5</c:v></c:pt></c:numCache></c:numRef></c:xVal>
            <c:yVal><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:yVal>
            </c:ser></c:scatterChart>
            <c:valAx><c:scaling><c:max val="99"/></c:scaling><c:axPos val="b"/></c:valAx>
            <c:valAx><c:scaling><c:max val="30"/></c:scaling><c:axPos val="l"/></c:valAx>"#;
        let v = chart(plot, "");
        assert_eq!(v["kind"], "scatter");
        assert_eq!(v["categories"], json!([]));
        assert_eq!(v["series"][0]["name"], "Dots");
        assert_eq!(v["series"][0]["x"], json!([1.0, 2.5]));
        assert_eq!(v["series"][0]["values"], json!([10.0, 20.0]));
        assert_eq!(v["axes"]["valueMax"], 30.0);
        assert_eq!(v["axes"]["gridlines"], false);
    }

    #[test]
    fn title_labels_and_font() {
        let plot = format!(
            r#"<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>{}<c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart>"#,
            ser("A", VALS, "")
        );
        let xml = format!(
            r#"<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart>
            <c:title><c:tx><c:rich><a:p><a:r><a:t>Giving </a:t></a:r><a:r><a:t>by quarter</a:t></a:r></a:p></c:rich></c:tx></c:title>
            <c:plotArea>{plot}</c:plotArea></c:chart>
            <c:txPr><a:p><a:pPr><a:defRPr sz="1400"><a:solidFill><a:srgbClr val="222222"/></a:solidFill><a:latin typeface="Georgia"/></a:defRPr></a:pPr></a:p></c:txPr>
            </c:chartSpace>"#
        );
        let v = chart_element(xml.as_bytes(), &colour).unwrap();
        assert_eq!(v["title"], "Giving by quarter");
        assert_eq!(v["series"][0]["labels"], true);
        assert_eq!(
            v["font"],
            json!({"family": "Georgia", "size": 28.0, "color": "#222222"})
        );
        // A size of nothing would leave a chart with no words.
        let v = chart_element(xml.replace("1400", "0").as_bytes(), &colour).unwrap();
        assert_eq!(v["font"]["size"], DEFAULT_SIZE);
    }

    #[test]
    fn a_series_with_its_numbers_off_shows_none() {
        let numbers = |on: u8| format!(r#"<c:dLbls><c:showVal val="{on}"/></c:dLbls>"#);
        let (a, b) = (ser("A", VALS, ""), ser("B", VALS, &numbers(0)));
        let v = chart(&format!("<c:barChart>{a}{b}{}</c:barChart>", numbers(1)), "");
        assert_eq!(v["series"][0]["labels"], true);
        assert!(v["series"][1].get("labels").is_none());
    }

    #[test]
    fn deleted_auto_title_is_dropped() {
        let plot = format!("<c:pieChart>{}</c:pieChart>", ser("A", VALS, ""));
        let v = chart(
            &plot,
            r#"<c:title><c:overlay val="0"/></c:title><c:autoTitleDeleted val="1"/>"#,
        );
        assert!(v.get("title").is_none());
    }

    #[test]
    fn nearest_kinds_are_flagged() {
        for (tag, kind) in [
            ("radarChart", "line"),
            ("stockChart", "line"),
            ("surfaceChart", "area"),
            ("surface3DChart", "area"),
            ("bubbleChart", "scatter"),
            ("ofPieChart", "pie"),
        ] {
            let plot = format!("<c:{tag}>{}</c:{tag}>", ser("A", VALS, ""));
            let v = chart(&plot, "");
            assert_eq!(v["kind"], kind, "{tag}");
            assert_eq!(v["flag"], "chart-partial", "{tag}");
        }
    }

    #[test]
    fn a_chart_drawn_in_3d_is_shown_flat() {
        for (tag, kind) in [
            ("bar3DChart", "column"),
            ("line3DChart", "line"),
            ("area3DChart", "area"),
            ("pie3DChart", "pie"),
        ] {
            let v = chart(&format!("<c:{tag}>{}</c:{tag}>", ser("A", VALS, "")), "");
            assert_eq!(v["kind"], kind, "{tag}");
            assert!(v.get("flag").is_none(), "{tag}");
        }
    }

    #[test]
    fn the_legend_sits_on_the_side_the_file_says() {
        let plot = format!("<c:pieChart>{}</c:pieChart>", ser("A", VALS, ""));
        for (name, side) in [("t", "top"), ("b", "bottom"), ("l", "left"), ("r", "right"), ("tr", "right")] {
            let legend = format!(r#"<c:legend><c:legendPos val="{name}"/></c:legend>"#);
            assert_eq!(chart(&plot, &legend)["legend"], side, "{name}");
        }
        assert_eq!(chart(&plot, "<c:legend/>")["legend"], "right");
    }

    #[test]
    fn the_value_axis_is_the_upright_one_on_either_side() {
        let axis = |side: &str, top: u8| {
            format!(r#"<c:valAx><c:scaling><c:max val="{top}"/></c:scaling><c:axPos val="{side}"/><c:numFmt formatCode="General"/></c:valAx>"#)
        };
        let drawn = |axes: String| {
            let plot = format!("<c:barChart>{}</c:barChart>{axes}", ser("A", VALS, ""));
            chart(&plot, "")["axes"].clone()
        };
        // "General" is no format at all.
        let of = |top: f64| json!({"valueMax": top, "gridlines": false});
        assert_eq!(drawn(axis("b", 1) + &axis("r", 2) + &axis("t", 3)), of(2.0));
        assert_eq!(drawn(axis("b", 1)), of(1.0));
    }

    #[test]
    fn values_and_names_written_in_the_chart_itself_are_read() {
        let points = |a: &str, b: &str| {
            format!(r#"<c:ptCount val="2"/><c:pt idx="0"><c:v>{a}</c:v></c:pt><c:pt idx="1"><c:v>{b}</c:v></c:pt>"#)
        };
        let of = |cats: String| {
            let vals = points("3", "4");
            chart(&format!("<c:barChart><c:ser><c:cat>{cats}</c:cat><c:val><c:numLit>{vals}</c:numLit></c:val></c:ser></c:barChart>"), "")
        };
        let typed = of(format!("<c:strLit>{}</c:strLit>", points("Jan", "Feb")));
        assert_eq!(typed["categories"], json!(["Jan", "Feb"]));
        assert_eq!(typed["series"][0]["values"], json!([3.0, 4.0]));
        // The names nearest the bars come first in the file.
        let nested = of(format!(
            "<c:multiLvlStrRef><c:multiLvlStrCache><c:lvl>{}</c:lvl><c:lvl>{}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>",
            points("Jan", "Feb"),
            points("2025", "2026")
        ));
        assert_eq!(nested["categories"], json!(["Jan", "Feb"]));
    }

    #[test]
    fn combo_uses_the_first_type_and_is_flagged() {
        let plot = format!(
            r#"<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>{}</c:barChart><c:lineChart>{}</c:lineChart>"#,
            ser("A", VALS, ""),
            ser("B", VALS, "")
        );
        let v = chart(&plot, "");
        assert_eq!(v["kind"], "column");
        assert_eq!(v["series"].as_array().unwrap().len(), 1);
        assert_eq!(v["flag"], "chart-partial");
    }

    #[test]
    fn numeric_categories_and_junk() {
        let plot = r#"<c:lineChart><c:ser><c:cat><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>2020</c:v></c:pt><c:pt idx="1"><c:v>2021</c:v></c:pt></c:numCache></c:numRef></c:cat>
            <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>abc</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:lineChart>"#;
        let v = chart(plot, "");
        assert_eq!(v["categories"], json!(["2020", "2021"]));
        assert_eq!(v["series"][0]["values"], json!([null]));
        assert_eq!(v["series"][0]["name"], "Series 1");
        assert!(chart_element(b"not xml", &colour).is_err());
        assert!(chart_element(b"<c:chartSpace/>", &colour).is_err());
    }

    #[test]
    fn a_title_shows_unless_the_chart_turns_it_off() {
        let plot = format!("<c:barChart>{}</c:barChart>", ser("Sales", VALS, ""));
        let titled = |off: &str| {
            let title = "<c:title><c:tx><c:rich><a:p><a:r><a:t>Giving</a:t></a:r></a:p></c:rich></c:tx></c:title>";
            chart(&plot, &format!("{title}{off}")).get("title").cloned()
        };
        let shown = Some(json!("Giving"));
        assert_eq!(titled(""), shown);
        assert_eq!(titled(r#"<c:autoTitleDeleted val="0"/>"#), shown);
        assert_eq!(titled(r#"<c:autoTitleDeleted val="1"/>"#), None);
        assert_eq!(titled(r#"<c:autoTitleDeleted val="true"/>"#), None);
    }
}
