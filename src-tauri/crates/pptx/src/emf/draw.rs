//! Turns GDI drawing calls into SVG elements.

use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write as _;

use super::bitmap::decode_dib;
use super::state::{Affine, Brush, Dc, Font, Object};
use super::SvgResult;

const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const KAPPA: f64 = 0.552_284_749_8;

pub(super) fn fmt(v: f64) -> String {
    let v = if v.is_finite() { v } else { 0.0 };
    let s = format!("{v:.2}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".to_string()
    } else {
        s.to_string()
    }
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

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ArcKind {
    Arc,
    ArcTo,
    Chord,
    Pie,
}

pub(super) struct Renderer {
    pub(super) body: String,
    pub(super) complete: bool,
    pub(super) dc: Dc,
    pub(super) stack: Vec<Dc>,
    pub(super) objects: HashMap<u32, Object>,
    pub(super) path: Option<String>,
    pub(super) cur: (f64, f64),
    /// EMF maps through window and viewport. WMF output is shown through its
    /// window directly, so the mapping stays off.
    pub(super) map_window: bool,
    pub(super) stopped: bool,
}

/// Adds one curve per three points and says how many.
fn put_curves(d: &mut String, dev: &[(f64, f64)]) -> usize {
    let mut count = 0;
    for c in dev.as_chunks::<3>().0 {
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
    count
}

/// Bold, italic, underline and strike-through as SVG attributes.
fn letter_style(font: &Font) -> String {
    let mut s = String::new();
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
    s
}

impl Renderer {
    pub(super) fn new(map_window: bool) -> Self {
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

    pub(super) fn total(&self) -> Affine {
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

    pub(super) fn check_size(&mut self) {
        if self.body.len() > MAX_OUTPUT {
            self.stopped = true;
            self.complete = false;
        }
    }

    pub(super) fn stroke_attrs(&self, t: &Affine) -> String {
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

    pub(super) fn fill_attr(&mut self) -> String {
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

    pub(super) fn emit(&mut self, d: &str, fill: bool, stroke: bool) {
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
    pub(super) fn paint(&mut self, d: &str, fill: bool, stroke: bool) {
        if let Some(p) = &mut self.path {
            p.push_str(d);
        } else {
            self.emit(d, fill, stroke);
        }
    }

    pub(super) fn start_of_current(&mut self) -> String {
        let t = self.total();
        let (x, y) = t.apply(self.cur.0, self.cur.1);
        format!("M{} {}", fmt(x), fmt(y))
    }

    pub(super) fn pts(&self, pts: &[(f64, f64)]) -> Vec<(f64, f64)> {
        let t = self.total();
        pts.iter().map(|p| t.apply(p.0, p.1)).collect()
    }

    pub(super) fn move_to(&mut self, x: f64, y: f64) {
        self.cur = (x, y);
        if self.path.is_some() {
            let d = self.start_of_current();
            self.paint(&d, false, false);
        }
    }

    pub(super) fn line_to(&mut self, x: f64, y: f64) {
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

    pub(super) fn poly(&mut self, pts: &[(f64, f64)], close: bool, from_current: bool) {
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

    /// Several outlines as one shape: `counts` says how many of the points
    /// each one takes.
    pub(super) fn polys(
        &mut self,
        counts: &[usize],
        points: &[(f64, f64)],
        close: bool,
    ) -> Option<()> {
        let mut d = String::new();
        let mut start = 0usize;
        for &n in counts {
            let end = start.checked_add(n)?;
            let dev = self.pts(points.get(start..end)?);
            start = end;
            for (i, (x, y)) in dev.iter().enumerate() {
                let cmd = if i == 0 { "M" } else { "L" };
                let _ = write!(d, "{cmd}{} {}", fmt(*x), fmt(*y));
            }
            if close && !dev.is_empty() {
                d.push('Z');
            }
        }
        self.paint(&d, close, true);
        Some(())
    }

    pub(super) fn bezier(&mut self, pts: &[(f64, f64)], from_current: bool) {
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
        let count = put_curves(&mut d, rest);
        if count == 0 {
            return;
        }
        let used = usize::from(!from_current) + count * 3;
        if let Some(p) = pts.get(used - 1) {
            self.cur = *p;
        }
        self.paint(&d, false, true);
    }

    pub(super) fn rect(&mut self, l: f64, t: f64, r: f64, b: f64) {
        self.poly(&[(l, t), (r, t), (r, b), (l, b)], true, false);
    }

    pub(super) fn ellipse_points(l: f64, t: f64, r: f64, b: f64) -> Vec<(f64, f64)> {
        let (cx, cy) = (f64::midpoint(l, r), f64::midpoint(t, b));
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

    pub(super) fn ellipse(&mut self, l: f64, t: f64, r: f64, b: f64) {
        let pts = Self::ellipse_points(l, t, r, b);
        let dev = self.pts(&pts);
        let mut d = format!("M{} {}", fmt(dev[0].0), fmt(dev[0].1));
        put_curves(&mut d, &dev[1..]);
        d.push('Z');
        self.paint(&d, true, true);
    }

    pub(super) fn round_rect(&mut self, l: f64, t: f64, r: f64, b: f64, cw: f64, ch: f64) {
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

    pub(super) fn arc(
        &mut self,
        (l, t, r, b): (f64, f64, f64, f64),
        start: (f64, f64),
        end: (f64, f64),
        kind: ArcKind,
    ) {
        let (cx, cy) = (f64::midpoint(l, r), f64::midpoint(t, b));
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

    pub(super) fn text(&mut self, x: f64, y: f64, text: &str) {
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
        s.push_str(&letter_style(&font));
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
    pub(super) fn dib(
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

    pub(super) fn select(&mut self, obj: Object) {
        match obj {
            Object::Pen(p) => self.dc.pen = p,
            Object::Brush(b) => self.dc.brush = b,
            Object::Font(f) => self.dc.font = Some(f),
        }
    }

    pub(super) fn save(&mut self) {
        if self.stack.len() < 256 {
            self.stack.push(self.dc.clone());
        }
    }

    pub(super) fn restore(&mut self, n: i32) {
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

    pub(super) fn modify_world(&mut self, x: Affine, mode: u32) -> bool {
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

    pub(super) fn finish(mut self, view: (f64, f64, f64, f64)) -> Option<SvgResult> {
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
