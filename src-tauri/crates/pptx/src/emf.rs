#![allow(
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::struct_excessive_bools,
    clippy::cast_possible_wrap,
    clippy::manual_midpoint,
    clippy::chunks_exact_to_as_chunks,
    reason = "GDI records use l/t/r/b and x/y names, and the casts are bounds-checked reads"
)]

//! EMF and WMF pictures as self-contained SVG.
//!
//! Both formats are lists of GDI calls. This replays the common ones into SVG
//! elements and reports `complete: false` when a record was skipped, so the
//! caller can flag the picture or rasterise it another way. EMF+ records ride
//! inside comment records and are ignored, since files that carry them also
//! carry the plain EMF drawing.

use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write as _;

use base64::Engine;

const MAX_RECORDS: usize = 200_000;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const MAX_POINTS: usize = 500_000;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
const KAPPA: f64 = 0.552_284_749_8;

#[derive(Debug, Clone, PartialEq)]
pub struct SvgResult {
    pub svg: String,
    pub complete: bool,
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

// ── Bounds-checked reads ────────────────────────────────────────────────────

fn u8_at(b: &[u8], o: usize) -> Option<u8> {
    b.get(o).copied()
}
fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        b.get(o..o.checked_add(2)?)?.try_into().ok()?,
    ))
}
fn i16_at(b: &[u8], o: usize) -> Option<i16> {
    Some(i16::from_le_bytes(
        b.get(o..o.checked_add(2)?)?.try_into().ok()?,
    ))
}
fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    ))
}
fn i32_at(b: &[u8], o: usize) -> Option<i32> {
    Some(i32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    ))
}
fn f32_at(b: &[u8], o: usize) -> Option<f64> {
    Some(f64::from(f32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    )))
}
fn i32f(b: &[u8], o: usize) -> Option<f64> {
    i32_at(b, o).map(f64::from)
}

fn utf16(b: &[u8], offset: usize, chars: usize) -> Option<String> {
    let bytes = b.get(offset..offset.checked_add(chars.checked_mul(2)?)?)?;
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    Some(String::from_utf16_lossy(&units))
}

fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if (c as u32) < 0x20 || c == '\u{fffe}' || c == '\u{ffff}' => {}
            c => out.push(c),
        }
    }
    out
}

// ── Transforms ──────────────────────────────────────────────────────────────

/// x' = a x + c y + e, y' = b x + d y + f
#[derive(Debug, Clone, Copy)]
struct Affine {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
}

impl Affine {
    const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    /// Apply `self` first, then `then`.
    fn then(self, t: Self) -> Self {
        Self {
            a: self.a * t.a + self.b * t.c,
            b: self.a * t.b + self.b * t.d,
            c: self.c * t.a + self.d * t.c,
            d: self.c * t.b + self.d * t.d,
            e: self.e * t.a + self.f * t.c + t.e,
            f: self.e * t.b + self.f * t.d + t.f,
        }
    }

    fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }

    fn det(&self) -> f64 {
        self.a * self.d - self.b * self.c
    }

    fn scale(&self) -> f64 {
        self.det().abs().sqrt()
    }
}

// ── Drawing state ───────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
struct Pen {
    style: u32,
    width: f64,
    color: String,
}

#[derive(Debug, Clone)]
enum Brush {
    Solid(String),
    Null,
    /// A hatch or pattern brush, drawn as its colour.
    Other(String),
}

#[derive(Debug, Clone)]
struct Font {
    family: String,
    height: f64,
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    angle: f64,
}

#[derive(Debug, Clone)]
enum Object {
    Pen(Pen),
    Brush(Brush),
    Font(Font),
}

#[derive(Debug, Clone)]
struct Dc {
    world: Affine,
    win_org: (f64, f64),
    win_ext: (f64, f64),
    vp_org: (f64, f64),
    vp_ext: (f64, f64),
    map_mode: u32,
    pen: Pen,
    brush: Brush,
    font: Option<Font>,
    text_color: String,
    text_align: u32,
    even_odd: bool,
}

impl Dc {
    fn new() -> Self {
        Self {
            world: Affine::IDENTITY,
            win_org: (0.0, 0.0),
            win_ext: (1.0, 1.0),
            vp_org: (0.0, 0.0),
            vp_ext: (1.0, 1.0),
            map_mode: 1,
            pen: Pen {
                style: 0,
                width: 1.0,
                color: "#000000".into(),
            },
            brush: Brush::Solid("#ffffff".into()),
            font: None,
            text_color: "#000000".into(),
            text_align: 0,
            even_odd: true,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ArcKind {
    Arc,
    ArcTo,
    Chord,
    Pie,
}

struct Renderer {
    body: String,
    complete: bool,
    dc: Dc,
    stack: Vec<Dc>,
    objects: HashMap<u32, Object>,
    path: Option<String>,
    cur: (f64, f64),
    /// EMF maps through window and viewport. WMF output is shown through its
    /// window directly, so the mapping stays off.
    map_window: bool,
    stopped: bool,
}

fn colorref(v: u32) -> String {
    format!(
        "#{:02x}{:02x}{:02x}",
        v & 0xff,
        (v >> 8) & 0xff,
        (v >> 16) & 0xff
    )
}

fn stock(index: u32) -> Option<Object> {
    let brush = |c: &str| Some(Object::Brush(Brush::Solid(c.into())));
    let pen = |style, c: &str| {
        Some(Object::Pen(Pen {
            style,
            width: 1.0,
            color: c.into(),
        }))
    };
    match index & 0x7fff_ffff {
        0 => brush("#ffffff"),
        1 => brush("#c0c0c0"),
        2 => brush("#808080"),
        3 => brush("#404040"),
        4 => brush("#000000"),
        5 => Some(Object::Brush(Brush::Null)),
        6 => pen(0, "#ffffff"),
        7 => pen(0, "#000000"),
        8 => pen(5, "#000000"),
        _ => None,
    }
}

impl Renderer {
    fn new(map_window: bool) -> Self {
        Self {
            body: String::new(),
            complete: true,
            dc: Dc::new(),
            stack: Vec::new(),
            objects: HashMap::new(),
            path: None,
            cur: (0.0, 0.0),
            map_window,
            stopped: false,
        }
    }

    fn total(&self) -> Affine {
        if !self.map_window {
            return self.dc.world;
        }
        let d = &self.dc;
        let ratio = |v: f64, w: f64| {
            if matches!(d.map_mode, 7 | 8) && w != 0.0 && v != 0.0 {
                v / w
            } else {
                1.0
            }
        };
        let sx = ratio(d.vp_ext.0, d.win_ext.0);
        let sy = ratio(d.vp_ext.1, d.win_ext.1);
        let map = Affine {
            a: sx,
            b: 0.0,
            c: 0.0,
            d: sy,
            e: d.vp_org.0 - d.win_org.0 * sx,
            f: d.vp_org.1 - d.win_org.1 * sy,
        };
        d.world.then(map)
    }

    fn check_size(&mut self) {
        if self.body.len() > MAX_OUTPUT {
            self.stopped = true;
            self.complete = false;
        }
    }

    fn stroke_attrs(&self, t: &Affine) -> String {
        let p = &self.dc.pen;
        if p.style & 0xf == 5 {
            return " stroke=\"none\"".into();
        }
        let w = (p.width * t.scale()).max(1.0);
        let mut s = format!(" stroke=\"{}\" stroke-width=\"{}\"", p.color, fmt(w));
        let dash = match p.style & 0xf {
            1 => Some([3.0, 1.0, 0.0, 0.0]),
            2 => Some([1.0, 1.0, 0.0, 0.0]),
            3 | 4 => Some([3.0, 1.0, 1.0, 1.0]),
            _ => None,
        };
        if let Some(d) = dash {
            let n = if d[2] > 0.0 { 4 } else { 2 };
            let list: Vec<String> = d[..n].iter().map(|v| fmt(v * w)).collect();
            let _ = write!(s, " stroke-dasharray=\"{}\"", list.join(" "));
        }
        s
    }

    fn fill_attr(&mut self) -> String {
        match &self.dc.brush {
            Brush::Solid(c) => format!(" fill=\"{c}\""),
            Brush::Null => " fill=\"none\"".into(),
            Brush::Other(c) => {
                let c = c.clone();
                self.complete = false;
                format!(" fill=\"{c}\"")
            }
        }
    }

    fn emit(&mut self, d: &str, fill: bool, stroke: bool) {
        if self.stopped {
            return;
        }
        let t = self.total();
        let mut s = String::from("<path d=\"");
        s.push_str(d);
        s.push('"');
        if fill {
            let f = self.fill_attr();
            s.push_str(&f);
            if self.dc.even_odd {
                s.push_str(" fill-rule=\"evenodd\"");
            }
        } else {
            s.push_str(" fill=\"none\"");
        }
        if stroke {
            s.push_str(&self.stroke_attrs(&t));
        }
        s.push_str("/>");
        self.body.push_str(&s);
        self.check_size();
    }

    /// Draw `d`, or add it to the path being built.
    fn paint(&mut self, d: &str, fill: bool, stroke: bool) {
        if let Some(p) = &mut self.path {
            p.push_str(d);
        } else {
            self.emit(d, fill, stroke);
        }
    }

    fn start_of_current(&mut self) -> String {
        let t = self.total();
        let (x, y) = t.apply(self.cur.0, self.cur.1);
        format!("M{} {}", fmt(x), fmt(y))
    }

    fn pts(&self, pts: &[(f64, f64)]) -> Vec<(f64, f64)> {
        let t = self.total();
        pts.iter().map(|p| t.apply(p.0, p.1)).collect()
    }

    fn move_to(&mut self, x: f64, y: f64) {
        self.cur = (x, y);
        if self.path.is_some() {
            let d = self.start_of_current();
            self.paint(&d, false, false);
        }
    }

    fn line_to(&mut self, x: f64, y: f64) {
        let t = self.total();
        let (dx, dy) = t.apply(x, y);
        let mut d = String::new();
        if self.path.as_ref().is_some_and(String::is_empty) || self.path.is_none() {
            d = self.start_of_current();
        }
        let _ = write!(d, "L{} {}", fmt(dx), fmt(dy));
        self.cur = (x, y);
        self.paint(&d, false, true);
    }

    fn poly(&mut self, pts: &[(f64, f64)], close: bool, from_current: bool) {
        if pts.is_empty() {
            return;
        }
        let dev = self.pts(pts);
        let mut d = String::new();
        let mut first = true;
        if from_current {
            if self.path.as_ref().is_none_or(String::is_empty) {
                d = self.start_of_current();
            }
            first = false;
        }
        for (x, y) in &dev {
            let cmd = if first { "M" } else { "L" };
            first = false;
            let _ = write!(d, "{cmd}{} {}", fmt(*x), fmt(*y));
        }
        if close {
            d.push('Z');
        }
        self.cur = *pts.last().unwrap_or(&self.cur);
        self.paint(&d, close, true);
    }

    fn bezier(&mut self, pts: &[(f64, f64)], from_current: bool) {
        let dev = self.pts(pts);
        let mut d = String::new();
        let mut rest = &dev[..];
        if from_current {
            if self.path.as_ref().is_none_or(String::is_empty) {
                d = self.start_of_current();
            }
        } else if let Some((first, tail)) = dev.split_first() {
            let _ = write!(d, "M{} {}", fmt(first.0), fmt(first.1));
            rest = tail;
        }
        let mut count = 0;
        for c in rest.chunks_exact(3) {
            let _ = write!(
                d,
                "C{} {} {} {} {} {}",
                fmt(c[0].0),
                fmt(c[0].1),
                fmt(c[1].0),
                fmt(c[1].1),
                fmt(c[2].0),
                fmt(c[2].1)
            );
            count += 1;
        }
        if count == 0 {
            return;
        }
        let used = usize::from(!from_current) + count * 3;
        if let Some(p) = pts.get(used - 1) {
            self.cur = *p;
        }
        self.paint(&d, false, true);
    }

    fn rect(&mut self, l: f64, t: f64, r: f64, b: f64) {
        self.poly(&[(l, t), (r, t), (r, b), (l, b)], true, false);
    }

    fn ellipse_points(l: f64, t: f64, r: f64, b: f64) -> Vec<(f64, f64)> {
        let (cx, cy) = ((l + r) / 2.0, (t + b) / 2.0);
        let (rx, ry) = ((r - l) / 2.0, (b - t) / 2.0);
        let (kx, ky) = (rx * KAPPA, ry * KAPPA);
        vec![
            (r, cy),
            (r, cy + ky),
            (cx + kx, b),
            (cx, b),
            (cx - kx, b),
            (l, cy + ky),
            (l, cy),
            (l, cy - ky),
            (cx - kx, t),
            (cx, t),
            (cx + kx, t),
            (r, cy - ky),
            (r, cy),
        ]
    }

    fn ellipse(&mut self, l: f64, t: f64, r: f64, b: f64) {
        let pts = Self::ellipse_points(l, t, r, b);
        let dev = self.pts(&pts);
        let mut d = format!("M{} {}", fmt(dev[0].0), fmt(dev[0].1));
        for c in dev[1..].chunks_exact(3) {
            let _ = write!(
                d,
                "C{} {} {} {} {} {}",
                fmt(c[0].0),
                fmt(c[0].1),
                fmt(c[1].0),
                fmt(c[1].1),
                fmt(c[2].0),
                fmt(c[2].1)
            );
        }
        d.push('Z');
        self.paint(&d, true, true);
    }

    fn round_rect(&mut self, l: f64, t: f64, r: f64, b: f64, cw: f64, ch: f64) {
        let rx = (cw.abs() / 2.0).min((r - l).abs() / 2.0);
        let ry = (ch.abs() / 2.0).min((b - t).abs() / 2.0);
        if rx <= 0.0 || ry <= 0.0 {
            self.rect(l, t, r, b);
            return;
        }
        let (kx, ky) = (rx * KAPPA, ry * KAPPA);
        let p = |x: f64, y: f64| (x, y);
        let pts = [
            p(l + rx, t),
            p(r - rx, t),
            p(r - rx + kx, t),
            p(r, t + ry - ky),
            p(r, t + ry),
            p(r, b - ry),
            p(r, b - ry + ky),
            p(r - rx + kx, b),
            p(r - rx, b),
            p(l + rx, b),
            p(l + rx - kx, b),
            p(l, b - ry + ky),
            p(l, b - ry),
            p(l, t + ry),
            p(l, t + ry - ky),
            p(l + rx - kx, t),
            p(l + rx, t),
        ];
        let dev = self.pts(&pts);
        let f = |i: usize| format!("{} {}", fmt(dev[i].0), fmt(dev[i].1));
        let d = format!(
            "M{}L{}C{} {} {}L{}C{} {} {}L{}C{} {} {}L{}C{} {} {}Z",
            f(0),
            f(1),
            f(2),
            f(3),
            f(4),
            f(5),
            f(6),
            f(7),
            f(8),
            f(9),
            f(10),
            f(11),
            f(12),
            f(13),
            f(14),
            f(15),
            f(16)
        );
        self.paint(&d, true, true);
    }

    fn arc(
        &mut self,
        (l, t, r, b): (f64, f64, f64, f64),
        start: (f64, f64),
        end: (f64, f64),
        kind: ArcKind,
    ) {
        let (cx, cy) = ((l + r) / 2.0, (t + b) / 2.0);
        let (rx, ry) = (((r - l) / 2.0).abs(), ((b - t) / 2.0).abs());
        if rx == 0.0 || ry == 0.0 {
            return;
        }
        let param = |p: (f64, f64)| ((p.1 - cy) / ry).atan2((p.0 - cx) / rx);
        let (t1, t2) = (param(start), param(end));
        let mut sweep = (t1 - t2).rem_euclid(TAU);
        if sweep < 1e-9 {
            sweep = TAU;
        }
        let on = |a: f64| (cx + rx * a.cos(), cy + ry * a.sin());
        let (p1, p2) = (on(t1), on(t2));
        let tr = self.total();
        let (d1, d2) = (tr.apply(p1.0, p1.1), tr.apply(p2.0, p2.1));
        let sx = tr.a.hypot(tr.b);
        let sy = tr.c.hypot(tr.d);
        let rot = tr.b.atan2(tr.a).to_degrees();
        let flag = u8::from(tr.det() < 0.0);
        let arc_to = |to: (f64, f64), large: u8| {
            format!(
                "A{} {} {} {} {} {} {}",
                fmt(rx * sx),
                fmt(ry * sy),
                fmt(rot),
                large,
                flag,
                fmt(to.0),
                fmt(to.1)
            )
        };
        let mut d = String::new();
        let mut closed_fill = false;
        match kind {
            ArcKind::ArcTo => {
                let _ = write!(d, "{}L{} {}", self.start_of_current(), fmt(d1.0), fmt(d1.1));
            }
            ArcKind::Pie => {
                let c = tr.apply(cx, cy);
                let _ = write!(d, "M{} {}L{} {}", fmt(c.0), fmt(c.1), fmt(d1.0), fmt(d1.1));
                closed_fill = true;
            }
            ArcKind::Arc | ArcKind::Chord => {
                let _ = write!(d, "M{} {}", fmt(d1.0), fmt(d1.1));
                closed_fill = kind == ArcKind::Chord;
            }
        }
        if sweep >= TAU - 1e-9 {
            let mid = on(t1 - PI);
            let dm = tr.apply(mid.0, mid.1);
            d.push_str(&arc_to(dm, 0));
            d.push_str(&arc_to(d2, 0));
        } else {
            d.push_str(&arc_to(d2, u8::from(sweep > PI)));
        }
        if kind == ArcKind::Pie {
            let c = tr.apply(cx, cy);
            let _ = write!(d, "L{} {}", fmt(c.0), fmt(c.1));
        }
        if closed_fill {
            d.push('Z');
        }
        if kind == ArcKind::ArcTo {
            self.cur = p2;
        }
        self.paint(&d, closed_fill, true);
    }

    fn text(&mut self, x: f64, y: f64, text: &str) {
        if text.trim().is_empty() || self.stopped {
            return;
        }
        let tr = self.total();
        let (x, y) = if self.dc.text_align & 1 == 1 {
            self.cur
        } else {
            (x, y)
        };
        let (dx, dy) = tr.apply(x, y);
        let font = self.dc.font.clone().unwrap_or(Font {
            family: "sans-serif".into(),
            height: 16.0,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            angle: 0.0,
        });
        let size = (font.height.abs() * tr.scale()).max(1.0);
        let align = self.dc.text_align;
        let anchor = match align & 6 {
            6 => "middle",
            2 => "end",
            _ => "start",
        };
        let baseline = match align & 0x18 {
            0x18 => "",
            0x08 => " dominant-baseline=\"text-after-edge\"",
            _ => " dominant-baseline=\"text-before-edge\"",
        };
        let mut s = format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"{}\" font-size=\"{}\" fill=\"{}\" text-anchor=\"{anchor}\"{baseline} xml:space=\"preserve\"",
            fmt(dx),
            fmt(dy),
            escape(&font.family),
            fmt(size),
            self.dc.text_color
        );
        if font.bold {
            s.push_str(" font-weight=\"bold\"");
        }
        if font.italic {
            s.push_str(" font-style=\"italic\"");
        }
        let mut deco = Vec::new();
        if font.underline {
            deco.push("underline");
        }
        if font.strike {
            deco.push("line-through");
        }
        if !deco.is_empty() {
            let _ = write!(s, " text-decoration=\"{}\"", deco.join(" "));
        }
        let rot = -font.angle + tr.b.atan2(tr.a).to_degrees();
        if rot.abs() > 0.01 {
            let _ = write!(
                s,
                " transform=\"rotate({} {} {})\"",
                fmt(rot),
                fmt(dx),
                fmt(dy)
            );
        }
        let _ = write!(s, ">{}</text>", escape(text));
        self.body.push_str(&s);
        self.check_size();
    }

    /// Draw a DIB into the logical rectangle, taking the source rectangle
    /// from the bitmap.
    fn dib(
        &mut self,
        dest: (f64, f64, f64, f64),
        src: Option<(f64, f64, f64, f64)>,
        bmi: &[u8],
        bits: &[u8],
    ) {
        let Some(img) = decode_dib(bmi, bits) else {
            self.complete = false;
            return;
        };
        let (dx, dy, mut dw, mut dh) = dest;
        let (mut x, mut y) = (dx, dy);
        if dw < 0.0 {
            x += dw;
            dw = -dw;
        }
        if dh < 0.0 {
            y += dh;
            dh = -dh;
        }
        if dw == 0.0 || dh == 0.0 || self.stopped {
            return;
        }
        let t = self.total();
        let (iw, ih) = (f64::from(img.w), f64::from(img.h));
        let (sx, sy, sw, sh) = src
            .filter(|s| s.2 > 0.0 && s.3 > 0.0)
            .unwrap_or((0.0, 0.0, iw, ih));
        let s = format!(
            "<g transform=\"matrix({} {} {} {} {} {})\"><svg x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" viewBox=\"{} {} {} {}\" preserveAspectRatio=\"none\" overflow=\"hidden\"><image width=\"{}\" height=\"{}\" href=\"{}\"/></svg></g>",
            fmt(t.a),
            fmt(t.b),
            fmt(t.c),
            fmt(t.d),
            fmt(t.e),
            fmt(t.f),
            fmt(x),
            fmt(y),
            fmt(dw),
            fmt(dh),
            fmt(sx),
            fmt(sy),
            fmt(sw),
            fmt(sh),
            img.w,
            img.h,
            img.uri
        );
        self.body.push_str(&s);
        self.check_size();
    }

    fn select(&mut self, obj: Object) {
        match obj {
            Object::Pen(p) => self.dc.pen = p,
            Object::Brush(b) => self.dc.brush = b,
            Object::Font(f) => self.dc.font = Some(f),
        }
    }

    fn save(&mut self) {
        if self.stack.len() < 256 {
            self.stack.push(self.dc.clone());
        }
    }

    fn restore(&mut self, n: i32) {
        let pops = if n < 0 {
            n.unsigned_abs() as usize
        } else {
            self.stack.len().saturating_sub(n as usize) + 1
        };
        for _ in 0..pops.max(1) {
            match self.stack.pop() {
                Some(dc) => self.dc = dc,
                None => break,
            }
        }
    }

    fn modify_world(&mut self, x: Affine, mode: u32) -> bool {
        let w = self.dc.world;
        self.dc.world = match mode {
            1 => Affine::IDENTITY,
            2 => x.then(w),
            3 => w.then(x),
            4 => x,
            _ => return false,
        };
        true
    }

    fn finish(mut self, view: (f64, f64, f64, f64)) -> Option<SvgResult> {
        let (x, y, w, h) = view;
        if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) || w > 1e7 || h > 1e7 {
            return None;
        }
        let mut svg = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{} {} {} {}\" width=\"{}\" height=\"{}\">",
            fmt(x),
            fmt(y),
            fmt(w),
            fmt(h),
            fmt(w),
            fmt(h)
        );
        svg.push_str(&std::mem::take(&mut self.body));
        svg.push_str("</svg>");
        Some(SvgResult {
            svg,
            complete: self.complete,
        })
    }
}

// ── Bitmaps ─────────────────────────────────────────────────────────────────

struct Image {
    w: u32,
    h: u32,
    uri: String,
}

fn scale_mask(v: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max = mask >> shift;
    let val = (v & mask) >> shift;
    ((u64::from(val) * 255) / u64::from(max.max(1))) as u8
}

/// Where the pixels start in a packed DIB (WMF), after the header, bit masks
/// and palette.
fn packed_bits_offset(dib: &[u8]) -> Option<usize> {
    let hdr = u32_at(dib, 0)? as usize;
    let bpp = u32::from(u16_at(dib, 14)?);
    let comp = u32_at(dib, 16)?;
    let used = u32_at(dib, 32)? as usize;
    let masks = if comp == 3 && hdr == 40 { 12 } else { 0 };
    let palette = if bpp <= 8 {
        (if used == 0 { 1usize << bpp } else { used }) * 4
    } else {
        used * 4
    };
    hdr.checked_add(masks)?.checked_add(palette)
}

fn decode_dib(bmi: &[u8], bits: &[u8]) -> Option<Image> {
    let hdr = u32_at(bmi, 0)? as usize;
    if hdr < 40 {
        return None;
    }
    let w = i32_at(bmi, 4)?;
    let h = i32_at(bmi, 8)?;
    let bpp = u32::from(u16_at(bmi, 14)?);
    let comp = u32_at(bmi, 16)?;
    let used = u32_at(bmi, 32)? as usize;
    if w <= 0 || h == 0 {
        return None;
    }
    let (w, top_down, ah) = (w as u32, h < 0, h.unsigned_abs());
    if u64::from(w) * u64::from(ah) > MAX_PIXELS {
        return None;
    }
    if comp == 4 || comp == 5 {
        let mime = if comp == 4 { "image/jpeg" } else { "image/png" };
        let b64 = base64::engine::general_purpose::STANDARD.encode(bits);
        return Some(Image {
            w,
            h: ah,
            uri: format!("data:{mime};base64,{b64}"),
        });
    }
    if comp != 0 && comp != 3 {
        return None;
    }
    let (mut rm, mut gm, mut bm) = if bpp == 16 {
        (0x7c00, 0x03e0, 0x001f)
    } else {
        (0x00ff_0000, 0x0000_ff00, 0x0000_00ff)
    };
    let mut pal_off = hdr;
    if comp == 3 {
        if hdr == 40 {
            pal_off += 12;
        }
        rm = u32_at(bmi, 40)?;
        gm = u32_at(bmi, 44)?;
        bm = u32_at(bmi, 48)?;
    }
    let palette: Vec<[u8; 3]> = if bpp <= 8 {
        let n = if used == 0 {
            1usize << bpp
        } else {
            used.min(256)
        };
        (0..n)
            .map(|i| {
                let o = pal_off + i * 4;
                Some([*bmi.get(o + 2)?, *bmi.get(o + 1)?, *bmi.get(o)?])
            })
            .collect::<Option<_>>()?
    } else {
        Vec::new()
    };
    let stride = (u64::from(w) * u64::from(bpp)).div_ceil(32) as usize * 4;
    if bits.len() < stride.checked_mul(ah as usize)? {
        return None;
    }
    let mut rgb = Vec::with_capacity(w as usize * ah as usize * 3);
    for row in 0..ah as usize {
        let src_row = if top_down { row } else { ah as usize - 1 - row };
        let line = &bits[src_row * stride..src_row * stride + stride];
        for x in 0..w as usize {
            let px = match bpp {
                1 => palette
                    .get(usize::from((line[x / 8] >> (7 - x % 8)) & 1))
                    .copied(),
                4 => {
                    let b = line[x / 2];
                    let i = if x % 2 == 0 { b >> 4 } else { b & 15 };
                    palette.get(usize::from(i)).copied()
                }
                8 => palette.get(usize::from(line[x])).copied(),
                16 => {
                    let v = u32::from(u16::from_le_bytes([line[x * 2], line[x * 2 + 1]]));
                    Some([scale_mask(v, rm), scale_mask(v, gm), scale_mask(v, bm)])
                }
                24 => Some([line[x * 3 + 2], line[x * 3 + 1], line[x * 3]]),
                32 => {
                    let v = u32::from_le_bytes([
                        line[x * 4],
                        line[x * 4 + 1],
                        line[x * 4 + 2],
                        line[x * 4 + 3],
                    ]);
                    Some([scale_mask(v, rm), scale_mask(v, gm), scale_mask(v, bm)])
                }
                _ => return None,
            };
            rgb.extend_from_slice(&px.unwrap_or([0, 0, 0]));
        }
    }
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, w, ah);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header().ok()?;
        writer.write_image_data(&rgb).ok()?;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Some(Image {
        w,
        h: ah,
        uri: format!("data:image/png;base64,{b64}"),
    })
}

// ── EMF ─────────────────────────────────────────────────────────────────────

fn points32(rec: &[u8], off: usize, n: usize) -> Option<Vec<(f64, f64)>> {
    if n > MAX_POINTS || off.checked_add(n.checked_mul(8)?)? > rec.len() {
        return None;
    }
    (0..n)
        .map(|i| Some((i32f(rec, off + i * 8)?, i32f(rec, off + i * 8 + 4)?)))
        .collect()
}

fn points16(rec: &[u8], off: usize, n: usize) -> Option<Vec<(f64, f64)>> {
    if n > MAX_POINTS || off.checked_add(n.checked_mul(4)?)? > rec.len() {
        return None;
    }
    (0..n)
        .map(|i| {
            Some((
                f64::from(i16_at(rec, off + i * 4)?),
                f64::from(i16_at(rec, off + i * 4 + 2)?),
            ))
        })
        .collect()
}

fn rect_at(rec: &[u8], off: usize) -> Option<(f64, f64, f64, f64)> {
    Some((
        i32f(rec, off)?,
        i32f(rec, off + 4)?,
        i32f(rec, off + 8)?,
        i32f(rec, off + 12)?,
    ))
}

fn xform_at(rec: &[u8], off: usize) -> Option<Affine> {
    Some(Affine {
        a: f32_at(rec, off)?,
        b: f32_at(rec, off + 4)?,
        c: f32_at(rec, off + 8)?,
        d: f32_at(rec, off + 12)?,
        e: f32_at(rec, off + 16)?,
        f: f32_at(rec, off + 20)?,
    })
}

fn face_name(rec: &[u8], off: usize) -> String {
    let units: Vec<u16> = (0..32)
        .map_while(|i| u16_at(rec, off + i * 2))
        .take_while(|u| *u != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

fn make_font(family: &str, height: i32, escapement: i32, weight: i32, flags: (u8, u8, u8)) -> Font {
    Font {
        family: if family.is_empty() {
            "sans-serif".into()
        } else {
            format!("{family}, sans-serif")
        },
        height: f64::from(height),
        bold: weight >= 600,
        italic: flags.0 != 0,
        underline: flags.1 != 0,
        strike: flags.2 != 0,
        angle: f64::from(escapement) / 10.0,
    }
}

impl Renderer {
    /// Returns Some(true) when the record was drawn or applied, Some(false)
    /// when it is a kind this converter doesn't replay, and None when it is
    /// too short to read.
    fn emf_record(&mut self, ty: u32, rec: &[u8]) -> Option<bool> {
        match ty {
            // Harmless to a picture: header, EOF, modes that only affect
            // raster operations or text spacing, palettes, comments, miter.
            1 | 14 | 13 | 16 | 18 | 20 | 21 | 25 | 26 | 48 | 49 | 52 | 57 | 58 | 70 | 98 | 115 => {
                Some(true)
            }
            2 | 5 => {
                let n = u32_at(rec, 24)? as usize;
                self.bezier(&points32(rec, 28, n)?, ty == 5);
                Some(true)
            }
            85 | 88 => {
                let n = u32_at(rec, 24)? as usize;
                self.bezier(&points16(rec, 28, n)?, ty == 88);
                Some(true)
            }
            3 | 4 | 6 => {
                let n = u32_at(rec, 24)? as usize;
                self.poly(&points32(rec, 28, n)?, ty == 3, ty == 6);
                Some(true)
            }
            86 | 87 | 89 => {
                let n = u32_at(rec, 24)? as usize;
                self.poly(&points16(rec, 28, n)?, ty == 86, ty == 89);
                Some(true)
            }
            7 | 8 | 90 | 91 => {
                let polys = u32_at(rec, 24)? as usize;
                let total = u32_at(rec, 28)? as usize;
                if polys > MAX_POINTS || total > MAX_POINTS {
                    return None;
                }
                let counts: Vec<usize> = (0..polys)
                    .map(|i| u32_at(rec, 32 + i * 4).map(|v| v as usize))
                    .collect::<Option<_>>()?;
                let off = 32 + polys * 4;
                let all = if ty < 50 {
                    points32(rec, off, total)?
                } else {
                    points16(rec, off, total)?
                };
                let mut start = 0usize;
                let close = ty == 8 || ty == 91;
                let mut d = String::new();
                for c in counts {
                    let slice = all.get(start..start.checked_add(c)?)?;
                    start += c;
                    let dev = self.pts(slice);
                    for (i, (x, y)) in dev.iter().enumerate() {
                        let _ = write!(
                            d,
                            "{}{} {}",
                            if i == 0 { "M" } else { "L" },
                            fmt(*x),
                            fmt(*y)
                        );
                    }
                    if close && !dev.is_empty() {
                        d.push('Z');
                    }
                }
                self.paint(&d, close, true);
                Some(true)
            }
            9 => {
                self.dc.win_ext = (i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            10 => {
                self.dc.win_org = (i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            11 => {
                self.dc.vp_ext = (i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            12 => {
                self.dc.vp_org = (i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            17 => {
                let mode = u32_at(rec, 8)?;
                self.dc.map_mode = mode;
                Some(matches!(mode, 1 | 7 | 8))
            }
            19 => {
                self.dc.even_odd = u32_at(rec, 8)? != 2;
                Some(true)
            }
            22 => {
                self.dc.text_align = u32_at(rec, 8)?;
                Some(true)
            }
            24 => {
                self.dc.text_color = colorref(u32_at(rec, 8)?);
                Some(true)
            }
            27 => {
                self.move_to(i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            54 => {
                self.line_to(i32f(rec, 8)?, i32f(rec, 12)?);
                Some(true)
            }
            33 => {
                self.save();
                Some(true)
            }
            34 => {
                self.restore(i32_at(rec, 8)?);
                Some(true)
            }
            35 => {
                self.dc.world = xform_at(rec, 8)?;
                Some(true)
            }
            36 => {
                let x = xform_at(rec, 8)?;
                Some(self.modify_world(x, u32_at(rec, 32)?))
            }
            37 => {
                let i = u32_at(rec, 8)?;
                let obj = if i & 0x8000_0000 == 0 {
                    self.objects.get(&i).cloned()
                } else {
                    stock(i)
                };
                if let Some(o) = obj {
                    self.select(o);
                }
                Some(true)
            }
            38 => {
                let i = u32_at(rec, 8)?;
                let pen = Pen {
                    style: u32_at(rec, 12)?,
                    width: i32f(rec, 16)?,
                    color: colorref(u32_at(rec, 24)?),
                };
                self.objects.insert(i, Object::Pen(pen));
                Some(true)
            }
            95 => {
                let i = u32_at(rec, 8)?;
                let pen = Pen {
                    style: u32_at(rec, 28)?,
                    width: f64::from(u32_at(rec, 32)?),
                    color: colorref(u32_at(rec, 40)?),
                };
                self.objects.insert(i, Object::Pen(pen));
                Some(true)
            }
            39 => {
                let i = u32_at(rec, 8)?;
                let color = colorref(u32_at(rec, 16)?);
                let brush = match u32_at(rec, 12)? {
                    0 => Brush::Solid(color),
                    1 => Brush::Null,
                    _ => Brush::Other(color),
                };
                self.objects.insert(i, Object::Brush(brush));
                Some(true)
            }
            82 => {
                let i = u32_at(rec, 8)?;
                let font = make_font(
                    &face_name(rec, 40),
                    i32_at(rec, 12)?,
                    i32_at(rec, 20)?,
                    i32_at(rec, 28)?,
                    (u8_at(rec, 32)?, u8_at(rec, 33)?, u8_at(rec, 34)?),
                );
                self.objects.insert(i, Object::Font(font));
                Some(true)
            }
            40 => {
                self.objects.remove(&u32_at(rec, 8)?);
                Some(true)
            }
            42 | 43 => {
                let (l, t, r, b) = rect_at(rec, 8)?;
                if ty == 42 {
                    self.ellipse(l, t, r, b);
                } else {
                    self.rect(l, t, r, b);
                }
                Some(true)
            }
            44 => {
                let (l, t, r, b) = rect_at(rec, 8)?;
                self.round_rect(l, t, r, b, i32f(rec, 24)?, i32f(rec, 28)?);
                Some(true)
            }
            45 | 46 | 47 | 55 => {
                let kind = match ty {
                    45 => ArcKind::Arc,
                    46 => ArcKind::Chord,
                    47 => ArcKind::Pie,
                    _ => ArcKind::ArcTo,
                };
                let bx = rect_at(rec, 8)?;
                let start = (i32f(rec, 24)?, i32f(rec, 28)?);
                let end = (i32f(rec, 32)?, i32f(rec, 36)?);
                self.arc(bx, start, end, kind);
                Some(true)
            }
            59 => {
                self.path = Some(String::new());
                Some(true)
            }
            60 => Some(true),
            61 => {
                if let Some(p) = &mut self.path {
                    p.push('Z');
                }
                Some(true)
            }
            62..=64 => {
                if let Some(d) = self.path.take() {
                    if !d.is_empty() {
                        let fill = ty != 64;
                        let stroke = ty != 62;
                        self.emit(&d, fill, stroke);
                    }
                }
                Some(true)
            }
            84 => {
                let ref_x = i32f(rec, 36)?;
                let ref_y = i32f(rec, 40)?;
                let n = u32_at(rec, 44)? as usize;
                let off = u32_at(rec, 48)? as usize;
                let text = utf16(rec, off, n)?;
                self.text(ref_x, ref_y, &text);
                Some(true)
            }
            81 => {
                let dest = (
                    i32f(rec, 24)?,
                    i32f(rec, 28)?,
                    i32f(rec, 72)?,
                    i32f(rec, 76)?,
                );
                let src = (
                    i32f(rec, 32)?,
                    i32f(rec, 36)?,
                    i32f(rec, 40)?,
                    i32f(rec, 44)?,
                );
                let bmi = rec.get(u32_at(rec, 48)? as usize..)?;
                let bmi = bmi.get(..u32_at(rec, 52)? as usize)?;
                let bits = rec.get(u32_at(rec, 56)? as usize..)?;
                let bits = bits.get(..u32_at(rec, 60)? as usize)?;
                self.dib(dest, Some(src), bmi, bits);
                Some(true)
            }
            76 => {
                let dest = (
                    i32f(rec, 24)?,
                    i32f(rec, 28)?,
                    i32f(rec, 32)?,
                    i32f(rec, 36)?,
                );
                let rop = u32_at(rec, 40)?;
                let bmi_len = u32_at(rec, 88)? as usize;
                if bmi_len == 0 {
                    // No source bitmap: a solid fill with the current brush.
                    if rop == 0x00f0_0021 {
                        self.rect(dest.0, dest.1, dest.0 + dest.2, dest.1 + dest.3);
                        return Some(true);
                    }
                    return Some(false);
                }
                let src = (i32f(rec, 44)?, i32f(rec, 48)?, dest.2, dest.3);
                let bmi = rec.get(u32_at(rec, 84)? as usize..)?.get(..bmi_len)?;
                let bits = rec.get(u32_at(rec, 92)? as usize..)?;
                let bits = bits.get(..u32_at(rec, 96)? as usize)?;
                self.dib(dest, Some(src), bmi, bits);
                Some(true)
            }
            _ => Some(false),
        }
    }
}

/// Convert an EMF file to SVG. `None` when the bytes aren't an EMF with a
/// usable size.
pub fn emf_to_svg(bytes: &[u8]) -> Option<SvgResult> {
    if u32_at(bytes, 0)? != 1 || u32_at(bytes, 40)? != 0x464d_4520 {
        return None;
    }
    let header_size = u32_at(bytes, 4)? as usize;
    let (bl, bt, br, bb) = rect_at(bytes, 8)?;
    let mut view = (bl, bt, br - bl, bb - bt);
    if !(view.2 > 0.0 && view.3 > 0.0) {
        // Empty bounds: use the frame in 0.01 mm and the device's pixels per mm.
        let (fl, ft, fr, fb) = rect_at(bytes, 24)?;
        let dev = (i32f(bytes, 72)?, i32f(bytes, 76)?);
        let mm = (i32f(bytes, 80)?, i32f(bytes, 84)?);
        if mm.0 <= 0.0 || mm.1 <= 0.0 {
            return None;
        }
        view = (
            0.0,
            0.0,
            (fr - fl) / 100.0 * dev.0 / mm.0,
            (fb - ft) / 100.0 * dev.1 / mm.1,
        );
    }
    let mut r = Renderer::new(true);
    let mut off = header_size.max(8);
    let mut count = 0usize;
    while off + 8 <= bytes.len() {
        let ty = u32_at(bytes, off)?;
        let size = u32_at(bytes, off + 4)? as usize;
        if size < 8 || !size.is_multiple_of(4) || off.checked_add(size)? > bytes.len() {
            r.complete = false;
            break;
        }
        count += 1;
        if count > MAX_RECORDS || r.stopped {
            r.complete = false;
            break;
        }
        let rec = &bytes[off..off + size];
        if !matches!(r.emf_record(ty, rec), Some(true)) {
            r.complete = false;
        }
        if ty == 14 {
            break;
        }
        off += size;
    }
    r.finish(view)
}

// ── WMF ─────────────────────────────────────────────────────────────────────

fn wpt(rec: &[u8], x_off: usize) -> Option<(f64, f64)> {
    Some((
        f64::from(i16_at(rec, x_off)?),
        f64::from(i16_at(rec, x_off + 2)?),
    ))
}

/// WMF puts the y before the x in most records.
fn yx(rec: &[u8], off: usize) -> Option<(f64, f64)> {
    Some((
        f64::from(i16_at(rec, off + 2)?),
        f64::from(i16_at(rec, off)?),
    ))
}

fn wmf_points(rec: &[u8], off: usize, n: usize) -> Option<Vec<(f64, f64)>> {
    if n > MAX_POINTS || off.checked_add(n.checked_mul(4)?)? > rec.len() {
        return None;
    }
    (0..n).map(|i| wpt(rec, off + i * 4)).collect()
}

struct WmfState {
    r: Renderer,
    next_free: Vec<Option<()>>,
    org: Option<(f64, f64)>,
    ext: Option<(f64, f64)>,
}

impl WmfState {
    fn add_object(&mut self, obj: Object) {
        let slot = self.next_free.iter().position(Option::is_none);
        let idx = slot.unwrap_or_else(|| {
            self.next_free.push(None);
            self.next_free.len() - 1
        });
        self.next_free[idx] = Some(());
        self.r.objects.insert(idx as u32, obj);
    }

    fn record(&mut self, func: u16, rec: &[u8]) -> Option<bool> {
        // Parameters start at offset 6.
        let p = 6;
        let r = &mut self.r;
        match func {
            0x0000 | 0x0035 | 0x00f7 | 0x0234 | 0x020d | 0x020e | 0x0102 | 0x0104 | 0x0107
            | 0x0201 | 0x0626 => Some(true),
            0x0103 => {
                let mode = u16_at(rec, p)?;
                Some(matches!(mode, 8 | 7))
            }
            0x0106 => {
                r.dc.even_odd = u16_at(rec, p)? != 2;
                Some(true)
            }
            0x020b => {
                self.org = Some(yx(rec, p)?);
                Some(true)
            }
            0x020c => {
                self.ext = Some(yx(rec, p)?);
                Some(true)
            }
            0x001e => {
                r.save();
                Some(true)
            }
            0x0127 => {
                r.restore(i32::from(i16_at(rec, p)?));
                Some(true)
            }
            0x0209 => {
                r.dc.text_color = colorref(u32_at(rec, p)?);
                Some(true)
            }
            0x012e => {
                r.dc.text_align = u32::from(u16_at(rec, p)?);
                Some(true)
            }
            0x02fa => {
                let pen = Pen {
                    style: u32::from(u16_at(rec, p)?),
                    width: f64::from(i16_at(rec, p + 2)?),
                    color: colorref(u32_at(rec, p + 6)?),
                };
                self.add_object(Object::Pen(pen));
                Some(true)
            }
            0x02fc => {
                let color = colorref(u32_at(rec, p + 2)?);
                let brush = match u16_at(rec, p)? {
                    0 => Brush::Solid(color),
                    1 => Brush::Null,
                    _ => Brush::Other(color),
                };
                self.add_object(Object::Brush(brush));
                Some(true)
            }
            0x02fb => {
                let height = i32::from(i16_at(rec, p)?);
                let escapement = i32::from(i16_at(rec, p + 4)?);
                let weight = i32::from(i16_at(rec, p + 8)?);
                let name: Vec<u8> = rec
                    .get(p + 18..)?
                    .iter()
                    .copied()
                    .take(32)
                    .take_while(|b| *b != 0)
                    .collect();
                let font = make_font(
                    &String::from_utf8_lossy(&name),
                    height,
                    escapement,
                    weight,
                    (
                        u8_at(rec, p + 10)?,
                        u8_at(rec, p + 11)?,
                        u8_at(rec, p + 12)?,
                    ),
                );
                self.add_object(Object::Font(font));
                Some(true)
            }
            0x012d => {
                let i = u32::from(u16_at(rec, p)?);
                if let Some(o) = r.objects.get(&i).cloned() {
                    r.select(o);
                }
                Some(true)
            }
            0x01f0 => {
                let i = u16_at(rec, p)? as usize;
                r.objects.remove(&(i as u32));
                if let Some(slot) = self.next_free.get_mut(i) {
                    *slot = None;
                }
                Some(true)
            }
            0x0214 => {
                let (x, y) = yx(rec, p)?;
                r.move_to(x, y);
                Some(true)
            }
            0x0213 => {
                let (x, y) = yx(rec, p)?;
                r.line_to(x, y);
                Some(true)
            }
            0x0324 | 0x0325 => {
                let n = u16_at(rec, p)? as usize;
                r.poly(&wmf_points(rec, p + 2, n)?, func == 0x0324, false);
                Some(true)
            }
            0x0538 => {
                let polys = u16_at(rec, p)? as usize;
                let counts: Vec<usize> = (0..polys)
                    .map(|i| u16_at(rec, p + 2 + i * 2).map(usize::from))
                    .collect::<Option<_>>()?;
                let total: usize = counts.iter().sum();
                let all = wmf_points(rec, p + 2 + polys * 2, total)?;
                let mut d = String::new();
                let mut start = 0usize;
                for c in counts {
                    let dev = r.pts(all.get(start..start + c)?);
                    start += c;
                    for (i, (x, y)) in dev.iter().enumerate() {
                        let _ = write!(
                            d,
                            "{}{} {}",
                            if i == 0 { "M" } else { "L" },
                            fmt(*x),
                            fmt(*y)
                        );
                    }
                    if !dev.is_empty() {
                        d.push('Z');
                    }
                }
                r.paint(&d, true, true);
                Some(true)
            }
            0x041b | 0x0418 => {
                // bottom, right, top, left
                let b = f64::from(i16_at(rec, p)?);
                let rt = f64::from(i16_at(rec, p + 2)?);
                let t = f64::from(i16_at(rec, p + 4)?);
                let l = f64::from(i16_at(rec, p + 6)?);
                if func == 0x041b {
                    r.rect(l, t, rt, b);
                } else {
                    r.ellipse(l, t, rt, b);
                }
                Some(true)
            }
            0x061c => {
                let ch = f64::from(i16_at(rec, p)?);
                let cw = f64::from(i16_at(rec, p + 2)?);
                let b = f64::from(i16_at(rec, p + 4)?);
                let rt = f64::from(i16_at(rec, p + 6)?);
                let t = f64::from(i16_at(rec, p + 8)?);
                let l = f64::from(i16_at(rec, p + 10)?);
                r.round_rect(l, t, rt, b, cw, ch);
                Some(true)
            }
            0x0817 | 0x081a | 0x0830 => {
                // yEnd xEnd yStart xStart bottom right top left
                let end = yx(rec, p)?;
                let start = yx(rec, p + 4)?;
                let b = f64::from(i16_at(rec, p + 8)?);
                let rt = f64::from(i16_at(rec, p + 10)?);
                let t = f64::from(i16_at(rec, p + 12)?);
                let l = f64::from(i16_at(rec, p + 14)?);
                let kind = match func {
                    0x0817 => ArcKind::Arc,
                    0x081a => ArcKind::Pie,
                    _ => ArcKind::Chord,
                };
                r.arc((l, t, rt, b), start, end, kind);
                Some(true)
            }
            0x0521 => {
                let n = u16_at(rec, p)? as usize;
                let s = rec.get(p + 2..p + 2 + n)?;
                let at = p + 2 + n + (n % 2);
                let (x, y) = yx(rec, at)?;
                r.text(x, y, &String::from_utf8_lossy(s));
                Some(true)
            }
            0x0a32 => {
                let (x, y) = yx(rec, p)?;
                let n = u16_at(rec, p + 4)? as usize;
                let options = u16_at(rec, p + 6)?;
                let at = p + 8 + if options & 6 != 0 { 8 } else { 0 };
                let s = rec.get(at..at + n)?;
                r.text(x, y, &String::from_utf8_lossy(s));
                Some(true)
            }
            0x0f43 => {
                // rop(4) usage(2) srcH srcW srcY srcX destH destW destY destX, then the DIB
                let sh = f64::from(i16_at(rec, p + 6)?);
                let sw = f64::from(i16_at(rec, p + 8)?);
                let sy = f64::from(i16_at(rec, p + 10)?);
                let sx = f64::from(i16_at(rec, p + 12)?);
                let dh = f64::from(i16_at(rec, p + 14)?);
                let dw = f64::from(i16_at(rec, p + 16)?);
                let dy = f64::from(i16_at(rec, p + 18)?);
                let dx = f64::from(i16_at(rec, p + 20)?);
                let dib = rec.get(p + 22..)?;
                let bits = dib.get(packed_bits_offset(dib)?..)?;
                r.dib((dx, dy, dw, dh), Some((sx, sy, sw, sh)), dib, bits);
                Some(true)
            }
            0x0b41 => {
                // rop(4) srcH srcW srcY srcX destH destW destY destX, then the DIB
                let sh = f64::from(i16_at(rec, p + 4)?);
                let sw = f64::from(i16_at(rec, p + 6)?);
                let sy = f64::from(i16_at(rec, p + 8)?);
                let sx = f64::from(i16_at(rec, p + 10)?);
                let dh = f64::from(i16_at(rec, p + 12)?);
                let dw = f64::from(i16_at(rec, p + 14)?);
                let dy = f64::from(i16_at(rec, p + 16)?);
                let dx = f64::from(i16_at(rec, p + 18)?);
                let dib = rec.get(p + 20..)?;
                let bits = dib.get(packed_bits_offset(dib)?..)?;
                r.dib((dx, dy, dw, dh), Some((sx, sy, sw, sh)), dib, bits);
                Some(true)
            }
            _ => Some(false),
        }
    }
}

/// Convert a WMF file, with or without the placeable header, to SVG.
pub fn wmf_to_svg(bytes: &[u8]) -> Option<SvgResult> {
    let mut off = 0;
    let mut placeable: Option<(f64, f64, f64, f64)> = None;
    if u32_at(bytes, 0)? == 0x9ac6_cdd7 {
        let l = f64::from(i16_at(bytes, 6)?);
        let t = f64::from(i16_at(bytes, 8)?);
        let r = f64::from(i16_at(bytes, 10)?);
        let b = f64::from(i16_at(bytes, 12)?);
        placeable = Some((l.min(r), t.min(b), (r - l).abs(), (b - t).abs()));
        off = 22;
    }
    if u16_at(bytes, off + 2)? != 9 {
        return None;
    }
    off += u16_at(bytes, off + 2)? as usize * 2;
    let mut st = WmfState {
        r: Renderer::new(false),
        next_free: Vec::new(),
        org: None,
        ext: None,
    };
    st.r.dc.pen.width = 1.0;
    let mut count = 0usize;
    while off + 6 <= bytes.len() {
        let words = u32_at(bytes, off)? as usize;
        let func = u16_at(bytes, off + 4)?;
        let size = words.checked_mul(2)?;
        if size < 6 || off.checked_add(size)? > bytes.len() {
            st.r.complete = false;
            break;
        }
        count += 1;
        if count > MAX_RECORDS || st.r.stopped {
            st.r.complete = false;
            break;
        }
        if func == 0 {
            break;
        }
        let rec = &bytes[off..off + size];
        if !matches!(st.record(func, rec), Some(true)) {
            st.r.complete = false;
        }
        off += size;
    }
    // A negative extent flips that axis.
    let (org, ext) = (st.org.unwrap_or((0.0, 0.0)), st.ext);
    let view = match (ext, placeable) {
        (Some(e), _) if e.0 != 0.0 && e.1 != 0.0 => {
            let (x0, y0) = (org.0.min(org.0 + e.0), org.1.min(org.1 + e.1));
            (x0, y0, e.0.abs(), e.1.abs())
        }
        (_, Some(p)) => p,
        _ => return None,
    };
    if let Some(e) = ext {
        let fx = e.0 < 0.0;
        let fy = e.1 < 0.0;
        if fx || fy {
            let a = if fx { -1.0 } else { 1.0 };
            let d = if fy { -1.0 } else { 1.0 };
            let tx = if fx { 2.0 * org.0 + e.0 } else { 0.0 };
            let ty = if fy { 2.0 * org.1 + e.1 } else { 0.0 };
            let inner = std::mem::take(&mut st.r.body);
            st.r.body = format!(
                "<g transform=\"matrix({a} 0 0 {d} {} {})\">{inner}</g>",
                fmt(tx),
                fmt(ty)
            );
        }
    }
    st.r.finish(view)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(ty: u32, body: &[u8]) -> Vec<u8> {
        let mut v = ty.to_le_bytes().to_vec();
        v.extend(((body.len() + 8) as u32).to_le_bytes());
        v.extend_from_slice(body);
        v
    }

    fn ints(vals: &[i32]) -> Vec<u8> {
        vals.iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    fn emf(records: &[Vec<u8>]) -> Vec<u8> {
        let mut h = ints(&[0, 0, 199, 99, 0, 0, 5000, 2500]);
        h.extend(0x464d_4520u32.to_le_bytes());
        h.extend(ints(&[0x10000, 0, 1, 0, 0]));
        h.extend(ints(&[200, 100, 100, 50]));
        let mut out = rec(1, &h);
        // pad the header record to 88 bytes
        out.resize(88, 0);
        out[4..8].copy_from_slice(&88u32.to_le_bytes());
        for r in records {
            out.extend_from_slice(r);
        }
        out.extend(rec(14, &ints(&[0, 16, 20])));
        out
    }

    fn brush(index: i32, rgb: u32) -> Vec<u8> {
        rec(39, &ints(&[index, 0, rgb as i32, 0]))
    }
    fn pen(index: i32, style: i32, width: i32, rgb: u32) -> Vec<u8> {
        rec(38, &ints(&[index, style, width, 0, rgb as i32]))
    }
    fn select(i: u32) -> Vec<u8> {
        rec(37, &i.to_le_bytes())
    }

    fn convert(records: &[Vec<u8>]) -> SvgResult {
        emf_to_svg(&emf(records)).expect("an svg")
    }

    #[test]
    fn rectangle_with_a_brush_and_pen() {
        let r = convert(&[
            brush(1, 0x0000_00ff),
            pen(2, 0, 3, 0x00ff_0000),
            select(1),
            select(2),
            rec(43, &ints(&[10, 20, 110, 70])),
        ]);
        assert!(r.complete);
        assert!(r.svg.starts_with("<svg"), "{}", r.svg);
        assert!(r.svg.contains("viewBox=\"0 0 199 99\""), "{}", r.svg);
        assert!(r.svg.contains("M10 20L110 20L110 70L10 70Z"), "{}", r.svg);
        assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
        assert!(
            r.svg.contains("stroke=\"#0000ff\" stroke-width=\"3\""),
            "{}",
            r.svg
        );
    }

    #[test]
    fn polygon16_and_polyline32() {
        let mut body = ints(&[0, 0, 100, 100, 3]);
        for (x, y) in [(0i16, 0i16), (50, 0), (25, 40)] {
            body.extend(x.to_le_bytes());
            body.extend(y.to_le_bytes());
        }
        let mut line = ints(&[0, 0, 100, 100, 2, 5, 5, 60, 60]);
        line.truncate(36);
        let r = convert(&[rec(86, &body), rec(4, &line)]);
        assert!(r.complete);
        assert!(r.svg.contains("M0 0L50 0L25 40Z"), "{}", r.svg);
        assert!(r.svg.contains("M5 5L60 60"), "{}", r.svg);
    }

    #[test]
    fn paths_fill_when_the_path_ends() {
        let r = convert(&[
            brush(1, 0x0000_ff00),
            select(1),
            rec(59, &[]),
            rec(27, &ints(&[0, 0])),
            rec(54, &ints(&[40, 0])),
            rec(54, &ints(&[40, 40])),
            rec(61, &[]),
            rec(60, &[]),
            rec(62, &ints(&[0, 0, 0, 0])),
        ]);
        assert!(r.complete);
        assert_eq!(r.svg.matches("<path").count(), 1, "{}", r.svg);
        assert!(r.svg.contains("d=\"M0 0L40 0L40 40Z\""), "{}", r.svg);
        assert!(r.svg.contains("fill=\"#00ff00\""), "{}", r.svg);
    }

    #[test]
    fn a_loose_line_is_stroked_only() {
        let r = convert(&[rec(27, &ints(&[1, 2])), rec(54, &ints(&[30, 40]))]);
        assert!(
            r.svg.contains("d=\"M1 2L30 40\" fill=\"none\""),
            "{}",
            r.svg
        );
    }

    #[test]
    fn ellipse_uses_beziers() {
        let r = convert(&[rec(42, &ints(&[0, 0, 100, 50]))]);
        assert!(r.svg.contains("M100 25C100 38.81"), "{}", r.svg);
        assert_eq!(r.svg.matches('C').count(), 4);
    }

    #[test]
    fn window_and_viewport_scale_the_drawing() {
        let r = convert(&[
            rec(17, &8u32.to_le_bytes()),
            rec(9, &ints(&[100, 100])),
            rec(11, &ints(&[200, 200])),
            rec(43, &ints(&[10, 10, 20, 20])),
        ]);
        assert!(r.complete);
        assert!(r.svg.contains("M20 20L40 20L40 40L20 40Z"), "{}", r.svg);
    }

    #[test]
    fn world_transform_translates_and_modify_multiplies() {
        let xf =
            |vals: [f32; 6]| -> Vec<u8> { vals.iter().flat_map(|v| v.to_le_bytes()).collect() };
        let mut set = xf([1.0, 0.0, 0.0, 1.0, 100.0, 50.0]);
        let r = convert(&[rec(35, &set), rec(43, &ints(&[0, 0, 10, 10]))]);
        assert!(r.svg.contains("M100 50L110 50L110 60L100 60Z"), "{}", r.svg);
        set = xf([2.0, 0.0, 0.0, 2.0, 0.0, 0.0]);
        set.extend(3u32.to_le_bytes());
        let r = convert(&[
            rec(35, &xf([1.0, 0.0, 0.0, 1.0, 10.0, 0.0])),
            rec(36, &set),
            rec(43, &ints(&[0, 0, 10, 10])),
        ]);
        // right-multiply: the old translation applies first, then the scale
        assert!(r.svg.contains("M20 0L40 0L40 20L20 20Z"), "{}", r.svg);
    }

    #[test]
    fn restore_dc_brings_back_the_old_brush() {
        let r = convert(&[
            brush(1, 0x0000_00ff),
            brush(2, 0x00ff_0000),
            select(1),
            rec(33, &[]),
            select(2),
            rec(34, &(-1i32).to_le_bytes()),
            rec(43, &ints(&[0, 0, 5, 5])),
        ]);
        assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
        assert!(!r.svg.contains("fill=\"#0000ff\""), "{}", r.svg);
    }

    #[test]
    fn text_becomes_an_svg_text_element() {
        let text: Vec<u8> = "Hi <you>"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let mut body = ints(&[0, 0, 100, 20, 1, 0, 0]);
        body.extend(ints(&[30, 40, 8, 76, 0, 0, 0, 0, 0, 0]));
        body.extend(&text);
        let mut font = ints(&[3, -20, 0, 0, 0, 700]);
        font.extend([1, 0, 0, 0, 0, 0, 0, 0]);
        let name: Vec<u8> = "Arial".encode_utf16().flat_map(u16::to_le_bytes).collect();
        font.extend(&name);
        font.resize(8 + 92, 0);
        let r = convert(&[
            rec(24, &0x00ff_0000u32.to_le_bytes()),
            rec(82, &font),
            select(3),
            rec(84, &body),
        ]);
        assert!(r.complete, "{}", r.svg);
        assert!(r.svg.contains(">Hi &lt;you&gt;</text>"), "{}", r.svg);
        assert!(r.svg.contains("x=\"30\" y=\"40\""), "{}", r.svg);
        assert!(
            r.svg.contains("font-family=\"Arial, sans-serif\""),
            "{}",
            r.svg
        );
        assert!(r.svg.contains("font-size=\"20\""), "{}", r.svg);
        assert!(r.svg.contains("fill=\"#0000ff\""), "{}", r.svg);
        assert!(r.svg.contains("font-weight=\"bold\""), "{}", r.svg);
    }

    fn dib_2x2() -> Vec<u8> {
        let mut bmi = ints(&[40, 2, 2]);
        bmi.extend(1u16.to_le_bytes());
        bmi.extend(24u16.to_le_bytes());
        bmi.extend(ints(&[0, 16, 0, 0, 0, 0]));
        bmi
    }

    #[test]
    fn dibs_become_png_data_uris() {
        let bmi = dib_2x2();
        // two rows of two BGR pixels, each row padded to 8 bytes
        let bits = vec![255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0];
        let fixed = 80;
        let mut body = ints(&[0, 0, 10, 10, 5, 6, 0, 0, 2, 2]);
        body.extend(ints(&[
            fixed as i32,
            bmi.len() as i32,
            (fixed + bmi.len()) as i32,
            bits.len() as i32,
            0,
            0x00cc_0020,
            20,
            10,
        ]));
        body.extend(&bmi);
        body.extend(&bits);
        let r = convert(&[rec(81, &body)]);
        assert!(r.complete, "{}", r.svg);
        assert!(r.svg.contains("href=\"data:image/png;base64,"), "{}", r.svg);
        assert!(
            r.svg.contains("x=\"5\" y=\"6\" width=\"20\" height=\"10\""),
            "{}",
            r.svg
        );
    }

    #[test]
    fn bottom_up_dib_decodes_to_the_right_pixels() {
        let bmi = dib_2x2();
        // bottom row first: blue then green; top row: red then white
        let bits = [255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0];
        let img = decode_dib(&bmi, &bits).unwrap();
        assert_eq!((img.w, img.h), (2, 2));
        let b64 = img.uri.strip_prefix("data:image/png;base64,").unwrap();
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap();
        let mut reader = png::Decoder::new(png_bytes.as_slice()).read_info().unwrap();
        let mut buf = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut buf).unwrap();
        assert_eq!(&buf[..6], &[255, 0, 0, 255, 255, 255]);
        assert_eq!(&buf[6..12], &[0, 0, 255, 0, 255, 0]);
    }

    #[test]
    fn unknown_records_make_the_result_incomplete() {
        let r = convert(&[rec(120, &[0; 8]), rec(43, &ints(&[0, 0, 5, 5]))]);
        assert!(!r.complete);
        assert!(r.svg.contains("<path"));
    }

    #[test]
    fn rejects_things_that_are_not_emf() {
        assert!(emf_to_svg(b"").is_none());
        assert!(emf_to_svg(&[0u8; 100]).is_none());
        assert!(
            emf_to_svg(b"GIF89a not an emf at all, just some text to pad it out......").is_none()
        );
    }

    #[test]
    fn truncated_and_corrupt_files_never_panic() {
        let full = emf(&[
            brush(1, 1),
            select(1),
            rec(43, &ints(&[0, 0, 5, 5])),
            rec(86, &{
                let mut b = ints(&[0, 0, 1, 1, 2]);
                b.extend([1, 0, 2, 0, 3, 0, 4, 0]);
                b
            }),
            rec(81, &ints(&[0; 20])),
        ]);
        for n in 0..full.len() {
            let _ = emf_to_svg(&full[..n]);
        }
        for i in 88..full.len() {
            let mut bad = full.clone();
            bad[i] = bad[i].wrapping_add(0x7f);
            let _ = emf_to_svg(&bad);
        }
        // huge counts
        let r = convert(&[rec(3, &ints(&[0, 0, 0, 0, i32::MAX]))]);
        assert!(!r.complete);
    }

    #[test]
    fn arcs_pies_and_round_rects_draw() {
        let r = convert(&[
            rec(45, &ints(&[0, 0, 100, 100, 100, 50, 50, 0])),
            rec(47, &ints(&[0, 0, 100, 100, 100, 50, 50, 0])),
            rec(44, &ints(&[0, 0, 100, 60, 20, 20])),
        ]);
        assert!(r.complete);
        // GDI arcs run counter-clockwise from the start point to the end point
        assert!(r.svg.contains("M100 50A50 50 0 0 0 50 0"), "{}", r.svg);
        assert!(
            r.svg.contains("M50 50L100 50A50 50 0 0 0 50 0L50 50Z"),
            "{}",
            r.svg
        );
        assert!(r.svg.contains("M10 0L90 0C"), "{}", r.svg);
    }

    // ── WMF ──

    fn wrec(func: u16, params: &[i16]) -> Vec<u8> {
        let mut v = (((params.len() * 2 + 6) / 2) as u32).to_le_bytes().to_vec();
        v.extend(func.to_le_bytes());
        for p in params {
            v.extend(p.to_le_bytes());
        }
        v
    }

    fn wmf(placeable: bool, records: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        if placeable {
            out.extend(0x9ac6_cdd7u32.to_le_bytes());
            out.extend(0u16.to_le_bytes());
            for v in [0i16, 0, 400, 200] {
                out.extend(v.to_le_bytes());
            }
            out.extend(1440u16.to_le_bytes());
            out.extend(0u32.to_le_bytes());
            out.extend(0u16.to_le_bytes());
        }
        out.extend([1, 0, 9, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        for r in records {
            out.extend_from_slice(r);
        }
        out.extend(wrec(0, &[]));
        out
    }

    #[test]
    fn wmf_with_window_and_shapes() {
        let brush = wrec(0x02fc, &[0, 0x00ff, 0, 0]);
        let r = wmf_to_svg(&wmf(
            true,
            &[
                wrec(0x020c, &[100, 200]),
                wrec(0x020b, &[0, 0]),
                brush,
                wrec(0x012d, &[0]),
                wrec(0x041b, &[40, 60, 10, 20]),
                wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8]),
            ],
        ))
        .unwrap();
        assert!(r.complete, "{}", r.svg);
        assert!(r.svg.contains("viewBox=\"0 0 200 100\""), "{}", r.svg);
        assert!(r.svg.contains("M20 10L60 10L60 40L20 40Z"), "{}", r.svg);
        assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
        assert!(r.svg.contains("M0 0L10 0L5 8Z"), "{}", r.svg);
    }

    #[test]
    fn wmf_text_and_placeable_fallback() {
        let r = wmf_to_svg(&wmf(
            true,
            &[wrec(0x0521, &[2, i16::from_le_bytes(*b"OK"), 30, 20])],
        ))
        .unwrap();
        assert!(r.svg.contains("viewBox=\"0 0 400 200\""), "{}", r.svg);
        assert!(r.svg.contains(">OK</text>"), "{}", r.svg);
        assert!(r.svg.contains("x=\"20\" y=\"30\""), "{}", r.svg);
    }

    #[test]
    fn wmf_unknown_record_is_incomplete_and_garbage_is_none() {
        let r = wmf_to_svg(&wmf(true, &[wrec(0x0aaa, &[1, 2])])).unwrap();
        assert!(!r.complete);
        assert!(wmf_to_svg(b"").is_none());
        assert!(wmf_to_svg(&[1; 64]).is_none());
        let full = wmf(true, &[wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8])]);
        for n in 0..full.len() {
            let _ = wmf_to_svg(&full[..n]);
        }
    }

    #[test]
    fn wmf_without_a_window_or_header_has_no_size() {
        assert!(wmf_to_svg(&wmf(false, &[wrec(0x041b, &[4, 4, 0, 0])])).is_none());
    }
}
