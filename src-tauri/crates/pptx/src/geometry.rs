//! Preset shapes and custom geometry as SVG path data.
//!
//! The 187 preset definitions are ECMA-376 Part 1 (Annex D)
//! `presetShapeDefinitions.xml`, compacted by `tools/compact_presets.py` into
//! `presets.xml`. Each one is a small program in the `DrawingML` shape guide
//! language: adjust defaults, a list of formulas, then paths made of move,
//! line, arc, Bezier and close commands. This module evaluates them for a
//! given size and adjust values and writes SVG path data in a w by h box
//! (design px, y down).

use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::sync::OnceLock;

use crate::xml::{parse_xml, XmlNode};

/// One `a:path` of a shape. A part with `fill: false` is an outline only, and
/// one with `stroke: false` is a fill only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathPart {
    pub d: String,
    pub fill: bool,
    pub stroke: bool,
}

#[derive(Debug, Clone)]
enum Arg {
    Num(f64),
    Name(String),
}

#[derive(Debug, Clone, Copy)]
enum Op {
    MulDiv,
    AddSub,
    AddDiv,
    Cond,
    Abs,
    At2,
    Cat2,
    Cos,
    Max,
    Min,
    Mod,
    Pin,
    Sat2,
    Sin,
    Sqrt,
    Tan,
    Val,
}

#[derive(Debug)]
struct Guide {
    name: String,
    op: Op,
    args: [Arg; 3],
}

#[derive(Debug)]
struct Pt {
    x: Arg,
    y: Arg,
}

#[derive(Debug)]
enum Cmd {
    Move(Pt),
    Line(Pt),
    Arc { wr: Arg, hr: Arg, st: Arg, sw: Arg },
    Quad(Pt, Pt),
    Cubic(Pt, Pt, Pt),
    Close,
}

#[derive(Debug)]
struct PathDef {
    w: f64,
    h: f64,
    fill: bool,
    stroke: bool,
    cmds: Vec<Cmd>,
}

#[derive(Debug)]
struct Shape {
    adjusts: Vec<(String, f64)>,
    guides: Vec<Guide>,
    paths: Vec<PathDef>,
    /// Where the shape's words go, as left, top, right and bottom.
    text_rect: Option<[Arg; 4]>,
}

fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn kids<'a>(node: &'a XmlNode, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
    node.children.iter().filter(move |c| local(&c.name) == name)
}

fn kid<'a>(node: &'a XmlNode, name: &str) -> Option<&'a XmlNode> {
    node.children.iter().find(|c| local(&c.name) == name)
}

fn arg(text: &str) -> Arg {
    text.parse::<f64>()
        .map_or_else(|_| Arg::Name(text.to_string()), Arg::Num)
}

fn attr_arg(node: &XmlNode, name: &str) -> Arg {
    node.attr(name).map_or(Arg::Num(0.0), arg)
}

fn parse_op(name: &str) -> Option<Op> {
    Some(match name {
        "*/" => Op::MulDiv,
        "+-" => Op::AddSub,
        "+/" => Op::AddDiv,
        "?:" => Op::Cond,
        "abs" => Op::Abs,
        "at2" => Op::At2,
        "cat2" => Op::Cat2,
        "cos" => Op::Cos,
        "max" => Op::Max,
        "min" => Op::Min,
        "mod" => Op::Mod,
        "pin" => Op::Pin,
        "sat2" => Op::Sat2,
        "sin" => Op::Sin,
        "sqrt" => Op::Sqrt,
        "tan" => Op::Tan,
        "val" => Op::Val,
        _ => return None,
    })
}

fn parse_guide(node: &XmlNode) -> Option<Guide> {
    let name = node.attr("name")?.to_string();
    let mut parts = node.attr("fmla")?.split_whitespace();
    let op = parse_op(parts.next()?)?;
    let mut args = [Arg::Num(0.0), Arg::Num(0.0), Arg::Num(0.0)];
    for slot in &mut args {
        if let Some(p) = parts.next() {
            *slot = arg(p);
        }
    }
    Some(Guide { name, op, args })
}

fn parse_pt(node: &XmlNode) -> Option<Pt> {
    let pt = kid(node, "pt")?;
    Some(Pt {
        x: attr_arg(pt, "x"),
        y: attr_arg(pt, "y"),
    })
}

fn parse_pts(node: &XmlNode) -> Vec<Pt> {
    kids(node, "pt")
        .map(|pt| Pt {
            x: attr_arg(pt, "x"),
            y: attr_arg(pt, "y"),
        })
        .collect()
}

fn parse_path(node: &XmlNode) -> PathDef {
    let num = |n: &str| {
        node.attr(n)
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0)
    };
    let fill = node.attr("fill") != Some("none");
    let stroke = !matches!(node.attr("stroke"), Some("0" | "false"));
    let mut cmds = Vec::new();
    for c in &node.children {
        match local(&c.name) {
            "moveTo" => cmds.extend(parse_pt(c).map(Cmd::Move)),
            "lnTo" => cmds.extend(parse_pt(c).map(Cmd::Line)),
            "arcTo" => cmds.push(Cmd::Arc {
                wr: attr_arg(c, "wR"),
                hr: attr_arg(c, "hR"),
                st: attr_arg(c, "stAng"),
                sw: attr_arg(c, "swAng"),
            }),
            "quadBezTo" => {
                let mut p = parse_pts(c).into_iter();
                if let (Some(a), Some(b)) = (p.next(), p.next()) {
                    cmds.push(Cmd::Quad(a, b));
                }
            }
            "cubicBezTo" => {
                let mut p = parse_pts(c).into_iter();
                if let (Some(a), Some(b), Some(d)) = (p.next(), p.next(), p.next()) {
                    cmds.push(Cmd::Cubic(a, b, d));
                }
            }
            "close" => cmds.push(Cmd::Close),
            _ => {}
        }
    }
    PathDef {
        w: num("w"),
        h: num("h"),
        fill,
        stroke,
        cmds,
    }
}

fn compile(node: &XmlNode) -> Shape {
    let adjusts = kid(node, "avLst")
        .map(|av| {
            kids(av, "gd")
                .filter_map(|gd| {
                    let name = gd.attr("name")?.to_string();
                    let value = gd.attr("fmla")?.strip_prefix("val ")?.trim().parse().ok()?;
                    Some((name, value))
                })
                .collect()
        })
        .unwrap_or_default();
    let guides = kid(node, "gdLst")
        .map(|gl| kids(gl, "gd").filter_map(parse_guide).collect())
        .unwrap_or_default();
    let paths = kid(node, "pathLst")
        .map(|pl| kids(pl, "path").map(parse_path).collect())
        .unwrap_or_default();
    let text_rect = kid(node, "rect").map(|r| {
        [
            attr_arg(r, "l"),
            attr_arg(r, "t"),
            attr_arg(r, "r"),
            attr_arg(r, "b"),
        ]
    });
    Shape {
        adjusts,
        guides,
        paths,
        text_rect,
    }
}

fn presets() -> &'static HashMap<String, Shape> {
    static PRESETS: OnceLock<HashMap<String, Shape>> = OnceLock::new();
    PRESETS.get_or_init(|| {
        let Ok(root) = parse_xml(include_bytes!("presets.xml")) else {
            return HashMap::new();
        };
        root.children
            .iter()
            .map(|s| (s.name.clone(), compile(s)))
            .collect()
    })
}

fn angle(v: f64) -> f64 {
    (v / 60_000.0).to_radians()
}

fn div(a: f64, b: f64) -> f64 {
    if b == 0.0 {
        0.0
    } else {
        a / b
    }
}

fn lookup(env: &HashMap<String, f64>, a: &Arg) -> f64 {
    match a {
        Arg::Num(n) => *n,
        Arg::Name(n) => env.get(n).copied().unwrap_or(0.0),
    }
}

fn run(op: Op, a: f64, b: f64, c: f64) -> f64 {
    let v = match op {
        Op::MulDiv => div(a * b, c),
        Op::AddSub => a + b - c,
        Op::AddDiv => div(a + b, c),
        Op::Cond => {
            if a > 0.0 {
                b
            } else {
                c
            }
        }
        Op::Abs => a.abs(),
        Op::At2 => (b.atan2(a)).to_degrees() * 60_000.0,
        Op::Cat2 => a * c.atan2(b).cos(),
        Op::Cos => a * angle(b).cos(),
        Op::Max => a.max(b),
        Op::Min => a.min(b),
        Op::Mod => (a * a + b * b + c * c).sqrt(),
        Op::Pin => a.max(b.min(c)),
        Op::Sat2 => a * c.atan2(b).sin(),
        Op::Sin => a * angle(b).sin(),
        Op::Sqrt => a.max(0.0).sqrt(),
        Op::Tan => a * angle(b).tan(),
        Op::Val => a,
    };
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

fn builtins(env: &mut HashMap<String, f64>, w: f64, h: f64) {
    let ss = w.min(h);
    let ls = w.max(h);
    let mut put = |k: &str, v: f64| {
        env.insert(k.to_string(), v);
    };
    put("w", w);
    put("h", h);
    put("l", 0.0);
    put("t", 0.0);
    put("r", w);
    put("b", h);
    put("hc", w / 2.0);
    put("vc", h / 2.0);
    put("ss", ss);
    put("ls", ls);
    for d in [2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 12.0, 16.0, 32.0] {
        put(&format!("wd{d}"), w / d);
        put(&format!("hd{d}"), h / d);
        put(&format!("ssd{d}"), ss / d);
        put(&format!("lsd{d}"), ls / d);
    }
    put("cd2", 10_800_000.0);
    put("cd4", 5_400_000.0);
    put("cd8", 2_700_000.0);
    put("3cd4", 16_200_000.0);
    put("3cd8", 8_100_000.0);
    put("5cd8", 13_500_000.0);
    put("7cd8", 18_900_000.0);
}

fn fmt(v: f64) -> String {
    let v = if v.is_finite() { v } else { 0.0 };
    let s = format!("{v:.2}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".to_string()
    } else {
        s.to_string()
    }
}

/// Position on the ellipse for a "visual" angle, as a parameter that increases
/// continuously with the angle.
fn lift(theta: f64, wr: f64, hr: f64) -> f64 {
    let t = (wr * theta.sin()).atan2(hr * theta.cos());
    t + TAU * ((theta - t) / TAU).round()
}

struct Pen {
    sx: f64,
    sy: f64,
    cur: Option<(f64, f64)>,
    start: (f64, f64),
    out: Vec<String>,
    /// Smallest box holding everything drawn, as [left, top, right, bottom] in the output box.
    bounds: Option<[f64; 4]>,
}

impl Pen {
    /// Grows the drawn box to take in a point given in path units.
    fn see(&mut self, x: f64, y: f64) {
        let (x, y) = (x * self.sx, y * self.sy);
        if !x.is_finite() || !y.is_finite() {
            return;
        }
        let b = self.bounds.get_or_insert([x, y, x, y]);
        *b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
    }

    fn point(&mut self, cmd: &str, x: f64, y: f64) {
        self.see(x, y);
        self.out
            .push(format!("{cmd}{} {}", fmt(x * self.sx), fmt(y * self.sy)));
    }

    /// Takes in a Bezier curve from the current point. Sampled, since the
    /// control points can sit well outside the curve itself.
    fn see_curve(&mut self, pts: &[(f64, f64)]) {
        let Some(p0) = self.cur else { return };
        for i in 1..=12 {
            let t = f64::from(i) / 12.0;
            let u = 1.0 - t;
            let (x, y) = match pts {
                [a, b] => (
                    u * u * p0.0 + 2.0 * u * t * a.0 + t * t * b.0,
                    u * u * p0.1 + 2.0 * u * t * a.1 + t * t * b.1,
                ),
                [a, b, c] => (
                    u * u * u * p0.0 + 3.0 * u * u * t * a.0 + 3.0 * u * t * t * b.0 + t * t * t * c.0,
                    u * u * u * p0.1 + 3.0 * u * u * t * a.1 + 3.0 * u * t * t * b.1 + t * t * t * c.1,
                ),
                _ => return,
            };
            self.see(x, y);
        }
    }

    fn ensure_start(&mut self) -> (f64, f64) {
        if let Some(p) = self.cur {
            return p;
        }
        self.point("M", 0.0, 0.0);
        self.cur = Some((0.0, 0.0));
        self.start = (0.0, 0.0);
        (0.0, 0.0)
    }

    fn arc(&mut self, wr: f64, hr: f64, st: f64, sw: f64) {
        let (cx0, cy0) = self.ensure_start();
        if wr <= 0.0 || hr <= 0.0 || !wr.is_finite() || !hr.is_finite() {
            return;
        }
        let st = angle(st);
        let sw = angle(sw).clamp(-TAU, TAU);
        let ts = lift(st, wr, hr);
        let dt = lift(st + sw, wr, hr) - ts;
        let cx = cx0 - wr * ts.cos();
        let cy = cy0 - hr * ts.sin();
        let steps = (dt.abs() / (PI / 2.0)).ceil().clamp(1.0, 4.0) as u32;
        let sweep = u8::from(dt > 0.0);
        let rx = fmt(wr * self.sx.abs());
        let ry = fmt(hr * self.sy.abs());
        let mut end = (cx0, cy0);
        for i in 1..=24 {
            let t = ts + dt * f64::from(i) / 24.0;
            self.see(cx + wr * t.cos(), cy + hr * t.sin());
        }
        for i in 1..=steps {
            let t = ts + dt * f64::from(i) / f64::from(steps);
            end = (cx + wr * t.cos(), cy + hr * t.sin());
            self.out.push(format!(
                "A{rx} {ry} 0 0 {sweep} {} {}",
                fmt(end.0 * self.sx),
                fmt(end.1 * self.sy)
            ));
        }
        self.cur = Some(end);
    }
}

type Drawn = (String, Option<[f64; 4]>);

fn draw(def: &PathDef, env: &HashMap<String, f64>, w: f64, h: f64, unit: f64) -> Option<Drawn> {
    let pw = if def.w > 0.0 { def.w } else { w * unit };
    let ph = if def.h > 0.0 { def.h } else { h * unit };
    let mut pen = Pen {
        sx: if pw > 0.0 { w / pw } else { 0.0 },
        sy: if ph > 0.0 { h / ph } else { 0.0 },
        cur: None,
        start: (0.0, 0.0),
        out: Vec::new(),
        bounds: None,
    };
    let xy = |p: &Pt| (lookup(env, &p.x), lookup(env, &p.y));
    for cmd in &def.cmds {
        match cmd {
            Cmd::Move(p) => {
                let (x, y) = xy(p);
                pen.point("M", x, y);
                pen.cur = Some((x, y));
                pen.start = (x, y);
            }
            Cmd::Line(p) => {
                pen.ensure_start();
                let (x, y) = xy(p);
                pen.point("L", x, y);
                pen.cur = Some((x, y));
            }
            Cmd::Arc { wr, hr, st, sw } => pen.arc(
                lookup(env, wr),
                lookup(env, hr),
                lookup(env, st),
                lookup(env, sw),
            ),
            Cmd::Quad(a, b) => {
                pen.ensure_start();
                let (ax, ay) = xy(a);
                let (x, y) = xy(b);
                pen.see_curve(&[(ax, ay), (x, y)]);
                pen.out.push(format!(
                    "Q{} {} {} {}",
                    fmt(ax * pen.sx),
                    fmt(ay * pen.sy),
                    fmt(x * pen.sx),
                    fmt(y * pen.sy)
                ));
                pen.cur = Some((x, y));
            }
            Cmd::Cubic(a, b, c) => {
                pen.ensure_start();
                let (ax, ay) = xy(a);
                let (bx, by) = xy(b);
                let (x, y) = xy(c);
                pen.see_curve(&[(ax, ay), (bx, by), (x, y)]);
                pen.out.push(format!(
                    "C{} {} {} {} {} {}",
                    fmt(ax * pen.sx),
                    fmt(ay * pen.sy),
                    fmt(bx * pen.sx),
                    fmt(by * pen.sy),
                    fmt(x * pen.sx),
                    fmt(y * pen.sy)
                ));
                pen.cur = Some((x, y));
            }
            Cmd::Close => {
                if pen.cur.is_some() {
                    pen.out.push("Z".to_string());
                    pen.cur = Some(pen.start);
                }
            }
        }
    }
    if pen.out.is_empty() {
        None
    } else {
        Some((pen.out.join(" "), pen.bounds))
    }
}

/// The guide values of a shape for the given size and adjust values.
fn guide_env(
    shape: &Shape,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
    unit: f64,
) -> HashMap<String, f64> {
    let mut env = HashMap::new();
    builtins(&mut env, w * unit, h * unit);
    for (name, default) in &shape.adjusts {
        let v = adjust
            .get(name)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(*default);
        env.insert(name.clone(), v);
    }
    for g in &shape.guides {
        let v = run(
            g.op,
            lookup(&env, &g.args[0]),
            lookup(&env, &g.args[1]),
            lookup(&env, &g.args[2]),
        );
        env.insert(g.name.clone(), v);
    }
    env
}

/// Every part of a shape, with the smallest box holding all of them.
fn evaluate(
    shape: &Shape,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
    unit: f64,
) -> (Vec<PathPart>, Option<[f64; 4]>) {
    let (w, h) = (w.max(0.0), h.max(0.0));
    let env = guide_env(shape, adjust, w, h, unit);
    let mut bounds: Option<[f64; 4]> = None;
    let parts = shape
        .paths
        .iter()
        .filter_map(|p| {
            let (d, b) = draw(p, &env, w, h, unit)?;
            if let Some(b) = b {
                let all = bounds.get_or_insert(b);
                *all = [all[0].min(b[0]), all[1].min(b[1]), all[2].max(b[2]), all[3].max(b[3])];
            }
            Some(PathPart {
                d,
                fill: p.fill,
                stroke: p.stroke,
            })
        })
        .collect();
    (parts, bounds)
}

/// The parts of a preset shape for the given adjust values and size, or
/// `None` for a name that isn't one of the presets. `adjust` holds the shape's
/// `a:gd` values by name (`adj`, `adj1`...) in the file's own units.
pub fn preset_paths(
    name: &str,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
) -> Option<Vec<PathPart>> {
    let shape = presets().get(name)?;
    Some(evaluate(shape, adjust, w, h, 1.0).0)
}

/// The box a shape's words go in, as [left, top, right, bottom] in a w by h box.
fn text_rect(
    shape: &Shape,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
    unit: f64,
) -> Option<[f64; 4]> {
    let r = shape.text_rect.as_ref()?;
    let (w, h) = (w.max(0.0), h.max(0.0));
    let env = guide_env(shape, adjust, w, h, unit);
    let v = |a: &Arg| lookup(&env, a) / unit;
    let (l, rr) = (v(&r[0]).clamp(0.0, w), v(&r[2]).clamp(0.0, w));
    let (t, b) = (v(&r[1]).clamp(0.0, h), v(&r[3]).clamp(0.0, h));
    (rr > l && b > t).then_some([l, t, rr, b])
}

/// The box a preset's words go in, like the middle of a star, as
/// [left, top, right, bottom] in a w by h box.
pub fn preset_text_rect(
    name: &str,
    adjust: &HashMap<String, f64>,
    w: f64,
    h: f64,
) -> Option<[f64; 4]> {
    text_rect(presets().get(name)?, adjust, w, h, 1.0)
}

/// The box an `a:custGeom`'s words go in, from its `a:rect`.
pub fn cust_geom_text_rect(cust_geom: &XmlNode, w: f64, h: f64) -> Option<[f64; 4]> {
    text_rect(&compile(cust_geom), &HashMap::new(), w, h, 6350.0)
}

/// All parts of a preset joined into one path string. Outline-only parts are
/// included, so fill and stroke are the same for every part. Use
/// [`preset_paths`] when fill and stroke need telling apart.
pub fn preset_path(name: &str, adjust: &HashMap<String, f64>, w: f64, h: f64) -> Option<String> {
    let parts = preset_paths(name, adjust, w, h)?;
    Some(join(&parts))
}

/// The parts of an `a:custGeom` element in a w by h box. Path coordinates
/// without their own `w` and `h` are taken to be EMU, 6,350 to a design px.
pub fn cust_geom_paths(cust_geom: &XmlNode, w: f64, h: f64) -> Option<Vec<PathPart>> {
    let shape = compile(cust_geom);
    let parts = evaluate(&shape, &HashMap::new(), w, h, 6350.0).0;
    if parts.is_empty() {
        None
    } else {
        Some(parts)
    }
}

/// The smallest box holding everything an `a:custGeom` draws in a w by h
/// box, as [left, top, right, bottom].
pub fn cust_geom_bounds(cust_geom: &XmlNode, w: f64, h: f64) -> Option<[f64; 4]> {
    evaluate(&compile(cust_geom), &HashMap::new(), w, h, 6350.0).1
}

pub fn cust_geom_path(cust_geom: &XmlNode, w: f64, h: f64) -> Option<String> {
    Some(join(&cust_geom_paths(cust_geom, w, h)?))
}

fn join(parts: &[PathPart]) -> String {
    parts
        .iter()
        .map(|p| p.d.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none() -> HashMap<String, f64> {
        HashMap::new()
    }

    /// Names of every preset the table knows.
    fn preset_names() -> Vec<&'static str> {
        presets().keys().map(String::as_str).collect()
    }

    fn adj(pairs: &[(&str, f64)]) -> HashMap<String, f64> {
        pairs.iter().map(|(k, v)| ((*k).to_string(), *v)).collect()
    }

    fn path(name: &str, a: &HashMap<String, f64>, w: f64, h: f64) -> String {
        preset_path(name, a, w, h).unwrap_or_else(|| panic!("{name} missing"))
    }

    /// Every number in a path string, commands skipped.
    fn numbers(d: &str) -> Vec<f64> {
        d.split(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
            .filter(|s| !s.is_empty() && *s != "-")
            .map(|s| s.parse().unwrap())
            .collect()
    }

    #[test]
    fn knows_every_preset() {
        assert_eq!(preset_names().len(), 187);
        assert!(preset_path("noSuchShape", &none(), 10.0, 10.0).is_none());
    }

    #[test]
    fn rect_fills_the_box() {
        assert_eq!(
            path("rect", &none(), 200.0, 100.0),
            "M0 0 L200 0 L200 100 L0 100 Z"
        );
    }

    #[test]
    fn round_rect_default_and_half() {
        let d = path("roundRect", &none(), 200.0, 100.0);
        // 16667/100000 of the short side
        assert!(d.starts_with("M0 16.67 A16.67 16.67 0 0 1 16.67 0"), "{d}");
        assert!(d.contains("L183.33 0"), "{d}");

        let d = path("roundRect", &adj(&[("adj", 50000.0)]), 200.0, 100.0);
        assert!(d.starts_with("M0 50 A50 50 0 0 1 50 0"), "{d}");
        assert!(d.contains("L150 0"), "{d}");
    }

    #[test]
    fn ellipse_is_four_quarter_arcs() {
        let d = path("ellipse", &none(), 200.0, 100.0);
        assert_eq!(
            d,
            "M0 50 A100 50 0 0 1 100 0 A100 50 0 0 1 200 50 A100 50 0 0 1 100 100 A100 50 0 0 1 0 50 Z"
        );
    }

    #[test]
    fn triangle_apex_follows_adjust() {
        assert_eq!(
            path("triangle", &none(), 100.0, 80.0),
            "M0 80 L50 0 L100 80 Z"
        );
        assert_eq!(
            path("triangle", &adj(&[("adj", 0.0)]), 100.0, 80.0),
            "M0 80 L0 0 L100 80 Z"
        );
    }

    #[test]
    fn right_arrow_default_adjusts() {
        // adj1 50000, adj2 50000, ss 100: head 50 long, shaft half the height
        assert_eq!(
            path("rightArrow", &none(), 200.0, 100.0),
            "M0 25 L150 25 L150 0 L200 50 L150 100 L150 75 L0 75 Z"
        );
    }

    #[test]
    fn left_right_arrow_is_symmetric() {
        let d = numbers(&path("leftRightArrow", &none(), 200.0, 100.0));
        assert_eq!(d.len(), 20);
        assert!(d.contains(&0.0) && d.contains(&200.0));
        assert!(d.contains(&50.0) && d.contains(&150.0));
    }

    #[test]
    fn chevron_default() {
        assert_eq!(
            path("chevron", &none(), 200.0, 100.0),
            "M0 0 L150 0 L200 50 L150 100 L0 100 L50 50 Z"
        );
    }

    #[test]
    fn callout_tail_points_where_the_adjusts_say() {
        let d = path("wedgeRoundRectCallout", &none(), 200.0, 100.0);
        // default tail tip at (-20833, 62500) from the centre
        assert!(d.contains("L58.33 112.5"), "{d}");
        let d = path(
            "wedgeRoundRectCallout",
            &adj(&[("adj1", 0.0), ("adj2", 100_000.0)]),
            200.0,
            100.0,
        );
        assert!(d.contains("L100 150"), "{d}");
    }

    #[test]
    fn star5_has_ten_vertices_and_tip_on_top() {
        let d = path("star5", &none(), 100.0, 100.0);
        assert_eq!(d.matches('L').count(), 9);
        assert!(d.starts_with("M0 38.2"), "{d}");
        assert!(d.contains("50 0"), "{d}");
    }

    #[test]
    fn cloud_stays_in_its_box() {
        let d = path("cloud", &none(), 200.0, 100.0);
        assert!(d.contains('A'));
        let xs: Vec<f64> = numbers(&d);
        assert!(xs.iter().all(|v| (-1.0..=201.0).contains(v)), "{d}");
    }

    #[test]
    fn arc_preset_has_an_outline_and_a_fill() {
        let parts = preset_paths("arc", &none(), 100.0, 100.0).unwrap();
        assert_eq!(parts.len(), 2);
        assert!(parts[0].fill && !parts[0].stroke);
        assert!(!parts[1].fill && parts[1].stroke);
        // default arc runs from 270 to 0 degrees: top centre to the right side
        assert!(
            parts[1].d.starts_with("M50 0 A50 50 0 0 1 100 50"),
            "{}",
            parts[1].d
        );
    }

    #[test]
    fn block_arc_is_a_ring_segment() {
        let d = path("blockArc", &none(), 100.0, 100.0);
        assert!(d.matches('A').count() >= 2);
        assert!(d.ends_with('Z'));
    }

    #[test]
    fn flowchart_decision_is_a_diamond() {
        assert_eq!(
            path("flowChartDecision", &none(), 100.0, 60.0),
            "M0 30 L50 0 L100 30 L50 60 Z"
        );
    }

    #[test]
    fn path_space_is_scaled_to_the_box() {
        // flowChartDecision paths are declared in a 2 by 2 space
        let parts = preset_paths("flowChartDecision", &none(), 300.0, 40.0).unwrap();
        assert!(parts[0].d.contains("300"), "{}", parts[0].d);
    }

    #[test]
    fn cust_geom_scales_from_its_own_path_space() {
        let xml = br#"<a:custGeom xmlns:a="x"><a:avLst/><a:gdLst/><a:pathLst>
            <a:path w="100" h="50"><a:moveTo><a:pt x="0" y="0"/></a:moveTo>
            <a:lnTo><a:pt x="100" y="0"/></a:lnTo><a:lnTo><a:pt x="50" y="50"/></a:lnTo>
            <a:close/></a:path></a:pathLst></a:custGeom>"#;
        let node = parse_xml(xml).unwrap();
        assert_eq!(
            cust_geom_path(&node, 200.0, 100.0).unwrap(),
            "M0 0 L200 0 L100 100 Z"
        );
    }

    #[test]
    fn cust_geom_guides_and_beziers() {
        let xml = br#"<a:custGeom xmlns:a="x"><a:gdLst><a:gd name="mid" fmla="*/ w 1 2"/></a:gdLst>
            <a:pathLst><a:path w="1000" h="1000" fill="none">
            <a:moveTo><a:pt x="0" y="0"/></a:moveTo>
            <a:cubicBezTo><a:pt x="mid" y="0"/><a:pt x="1000" y="500"/><a:pt x="1000" y="1000"/></a:cubicBezTo>
            <a:quadBezTo><a:pt x="0" y="1000"/><a:pt x="0" y="0"/></a:quadBezTo>
            </a:path></a:pathLst></a:custGeom>"#;
        let node = parse_xml(xml).unwrap();
        let parts = cust_geom_paths(&node, 100.0, 100.0).unwrap();
        assert!(!parts[0].fill);
        // mid is w/2 in EMU of the 6350 scale, far off the 1000 path box
        assert!(parts[0].d.starts_with("M0 0 C"));
        assert!(parts[0].d.contains("Q0 100 0 0"));
    }

    #[test]
    fn cust_geom_bounds_follow_the_curve_not_its_handles() {
        // A bulge whose control points reach y=0 but whose curve only reaches y=25,
        // then a half-circle arc of radius 10 that dips to y=110.
        let xml = br#"<a:custGeom xmlns:a="x"><a:pathLst><a:path w="100" h="100">
            <a:moveTo><a:pt x="10" y="100"/></a:moveTo>
            <a:cubicBezTo><a:pt x="10" y="0"/><a:pt x="90" y="0"/><a:pt x="90" y="100"/></a:cubicBezTo>
            <a:arcTo wR="10" hR="10" stAng="0" swAng="10800000"/>
            </a:path></a:pathLst></a:custGeom>"#;
        let node = parse_xml(xml).unwrap();
        let b = cust_geom_bounds(&node, 100.0, 100.0).unwrap();
        let near = |a: f64, e: f64| (a - e).abs() < 0.5;
        assert!(near(b[0], 10.0) && near(b[2], 90.0), "{b:?}");
        assert!(near(b[1], 25.0), "top is the curve's peak, not its handles: {b:?}");
        assert!(near(b[3], 110.0), "the arc dips below its ends: {b:?}");
    }

    #[test]
    fn cust_geom_bounds_follow_a_curve_pulled_by_one_handle() {
        // Only the second handle leaves the line, so the curve peaks two thirds along,
        // at 3 * (1/3) * (2/3)^2 of the handle's height.
        let xml = br#"<a:custGeom xmlns:a="x"><a:pathLst><a:path w="100" h="100">
            <a:moveTo><a:pt x="0" y="0"/></a:moveTo>
            <a:cubicBezTo><a:pt x="30" y="0"/><a:pt x="70" y="100"/><a:pt x="100" y="0"/></a:cubicBezTo>
            </a:path></a:pathLst></a:custGeom>"#;
        let b = cust_geom_bounds(&parse_xml(xml).unwrap(), 100.0, 100.0).unwrap();
        for (got, wanted) in b.into_iter().zip([0.0, 0.0, 100.0, 44.4]) {
            assert!((got - wanted).abs() < 0.5, "{b:?}");
        }
    }

    #[test]
    fn cust_geom_without_paths_is_none() {
        let node = parse_xml(b"<a:custGeom xmlns:a=\"x\"><a:pathLst/></a:custGeom>").unwrap();
        assert!(cust_geom_path(&node, 10.0, 10.0).is_none());
    }

    #[test]
    fn formulas() {
        assert_eq!(run(Op::MulDiv, 6.0, 4.0, 3.0), 8.0);
        assert_eq!(run(Op::MulDiv, 6.0, 4.0, 0.0), 0.0);
        assert_eq!(run(Op::AddSub, 6.0, 4.0, 3.0), 7.0);
        assert_eq!(run(Op::AddDiv, 6.0, 4.0, 5.0), 2.0);
        assert_eq!(run(Op::Cond, 1.0, 7.0, 9.0), 7.0);
        assert_eq!(run(Op::Cond, 0.0, 7.0, 9.0), 9.0);
        assert_eq!(run(Op::Pin, 0.0, 12.0, 10.0), 10.0);
        assert_eq!(run(Op::Pin, 0.0, -2.0, 10.0), 0.0);
        assert_eq!(run(Op::Mod, 3.0, 4.0, 0.0), 5.0);
        assert!((run(Op::Cos, 10.0, 5_400_000.0, 0.0)).abs() < 1e-9);
        assert!((run(Op::Sin, 10.0, 5_400_000.0, 0.0) - 10.0).abs() < 1e-9);
        assert!((run(Op::At2, 1.0, 1.0, 0.0) - 2_700_000.0).abs() < 1e-6);
        assert!((run(Op::Sat2, 10.0, 1.0, 1.0) - 7.071_067_8).abs() < 1e-6);
        assert!((run(Op::Cat2, 10.0, 1.0, 1.0) - 7.071_067_8).abs() < 1e-6);
        assert_eq!(run(Op::Sqrt, -4.0, 0.0, 0.0), 0.0);
        assert_eq!(run(Op::Sqrt, 9.0, 0.0, 0.0), 3.0);
        assert_eq!(run(Op::Abs, -4.0, 0.0, 0.0), 4.0);
        assert_eq!(run(Op::Max, 2.0, 5.0, 0.0), 5.0);
        assert_eq!(run(Op::Min, 2.0, 5.0, 0.0), 2.0);
        assert!((run(Op::Tan, 10.0, 2_700_000.0, 0.0) - 10.0).abs() < 1e-9);
        assert_eq!(run(Op::Val, 7.0, 5.0, 3.0), 7.0);
    }

    #[test]
    fn every_preset_evaluates_at_awkward_sizes() {
        let names = preset_names();
        for name in names {
            for (w, h) in [
                (100.0, 50.0),
                (50.0, 100.0),
                (0.0, 0.0),
                (1.0, 1.0),
                (1920.0, 1080.0),
            ] {
                let parts = preset_paths(name, &none(), w, h).unwrap();
                for p in &parts {
                    assert!(
                        !p.d.contains("NaN") && !p.d.contains("inf"),
                        "{name} {w}x{h}"
                    );
                }
                if w > 1.0 {
                    assert!(!parts.is_empty(), "{name} drew nothing at {w}x{h}");
                }
            }
            // Wild adjusts must not panic either.
            let wild: HashMap<String, f64> = (1..=8)
                .map(|i| (format!("adj{i}"), -1e12))
                .chain([("adj".to_string(), 1e12)])
                .collect();
            let _ = preset_paths(name, &wild, 100.0, 50.0);
        }
    }

    #[test]
    fn presets_use_only_names_they_define() {
        for (name, shape) in presets() {
            let mut env = HashMap::new();
            builtins(&mut env, 1.0, 1.0);
            for (a, _) in &shape.adjusts {
                env.insert(a.clone(), 0.0);
            }
            let known = |a: &Arg, env: &HashMap<String, f64>| match a {
                Arg::Num(_) => true,
                Arg::Name(n) => env.contains_key(n),
            };
            for g in &shape.guides {
                for a in &g.args {
                    assert!(known(a, &env), "{name}: {} uses {a:?}", g.name);
                }
                env.insert(g.name.clone(), 0.0);
            }
            for p in &shape.paths {
                for c in &p.cmds {
                    let pts: Vec<&Arg> = match c {
                        Cmd::Move(a) | Cmd::Line(a) => vec![&a.x, &a.y],
                        Cmd::Arc { wr, hr, st, sw } => vec![wr, hr, st, sw],
                        Cmd::Quad(a, b) => vec![&a.x, &a.y, &b.x, &b.y],
                        Cmd::Cubic(a, b, c) => vec![&a.x, &a.y, &b.x, &b.y, &c.x, &c.y],
                        Cmd::Close => vec![],
                    };
                    for a in pts {
                        assert!(known(a, &env), "{name}: path uses {a:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn presets_stay_near_their_box() {
        // Almost every preset sits inside its box, apart from callout tails
        // and a few shapes that bulge. A loose check catches unit mistakes.
        for name in preset_names() {
            let d = path(name, &none(), 100.0, 100.0);
            let worst = numbers(&d).into_iter().fold(0.0f64, |m, v| m.max(v.abs()));
            assert!(worst < 400.0, "{name} reaches {worst}");
        }
    }
}
