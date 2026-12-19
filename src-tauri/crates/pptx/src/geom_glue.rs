//! Call sites for the geometry, chart and EMF code in `geometry.rs`, `chart.rs`
//! and `emf.rs`. When one returns `None` the converter falls back to a plain
//! shape, the fallback picture, or a dropped image with an issue.

use std::collections::HashMap;

use crate::xml::XmlNode;

/// SVG path data for a preset shape in a `w` by `h` box, or `None` when unknown.
pub(crate) fn preset_path(
    name: &str,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
) -> Option<String> {
    crate::geometry::preset_path(name, adjust, w, h)
}

/// SVG path data for a `a:custGeom` node in a `w` by `h` box.
pub(crate) fn cust_geom_path(node: &XmlNode, w: f64, h: f64) -> Option<String> {
    crate::geometry::cust_geom_path(node, w, h)
}

/// The box an `a:custGeom` actually draws in, as [left, top, right, bottom].
pub(crate) fn cust_geom_bounds(node: &XmlNode, w: f64, h: f64) -> Option<[f64; 4]> {
    crate::geometry::cust_geom_bounds(node, w, h)
}

/// The chart fields (`kind`, `categories`, `series`, ...) for a chart part, as a JSON object.
pub(crate) fn chart_element(
    chart_xml: &[u8],
    color: &dyn Fn(&XmlNode) -> Option<String>,
) -> Option<serde_json::Value> {
    crate::chart::chart_element(chart_xml, color)
}

/// An SVG document drawn from an EMF or WMF file, or `None` if it can't be drawn.
/// Records the drawer skips are left out of the picture.
pub(crate) fn emf_to_svg(bytes: &[u8], is_wmf: bool) -> Option<Vec<u8>> {
    let r = if is_wmf {
        crate::emf::wmf_to_svg(bytes)
    } else {
        crate::emf::emf_to_svg(bytes)
    }?;
    Some(r.svg.into_bytes())
}

/// The box a shape's words go in, from its preset or custom geometry, as [left, top, right, bottom].
pub(crate) fn text_rect(
    geom: Option<&XmlNode>,
    prst: &str,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
) -> Option<[f64; 4]> {
    match geom {
        Some(g) if g.name == "a:custGeom" => crate::geometry::cust_geom_text_rect(g, w, h),
        _ => crate::geometry::preset_text_rect(prst, adjust, w, h),
    }
}
