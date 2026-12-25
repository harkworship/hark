//! 2D transforms for groups, and the frame of one element in design pixels.

use crate::xml::XmlNode;

/// `[a c e; b d f]`: x' = a*x + c*y + e, y' = b*x + d*y + f. Works in EMU until `Frame::px`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Affine {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

impl Affine {
    pub(crate) const IDENTITY: Affine = Affine {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    pub(crate) fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }

    /// `self` after `inner`.
    pub(crate) fn then(&self, inner: &Affine) -> Affine {
        Affine {
            a: self.a * inner.a + self.c * inner.b,
            b: self.b * inner.a + self.d * inner.b,
            c: self.a * inner.c + self.c * inner.d,
            d: self.b * inner.c + self.d * inner.d,
            e: self.a * inner.e + self.c * inner.f + self.e,
            f: self.b * inner.e + self.d * inner.f + self.f,
        }
    }

    pub(crate) fn translate(x: f64, y: f64) -> Affine {
        Affine {
            e: x,
            f: y,
            ..Affine::IDENTITY
        }
    }

    pub(crate) fn scale(x: f64, y: f64) -> Affine {
        Affine {
            a: x,
            d: y,
            ..Affine::IDENTITY
        }
    }

    pub(crate) fn rotate(deg: f64) -> Affine {
        let (s, c) = deg.to_radians().sin_cos();
        Affine {
            a: c,
            b: s,
            c: -s,
            d: c,
            e: 0.0,
            f: 0.0,
        }
    }
}

/// An `a:xfrm` in EMU.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Xfrm {
    pub x: f64,
    pub y: f64,
    pub cx: f64,
    pub cy: f64,
    pub rot: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

pub(crate) fn read_xfrm(n: &XmlNode) -> Option<Xfrm> {
    let off = n.child("a:off")?;
    let ext = n.child("a:ext")?;
    Some(Xfrm {
        x: off.attr_f("x").unwrap_or(0.0),
        y: off.attr_f("y").unwrap_or(0.0),
        cx: ext.attr_f("cx").unwrap_or(0.0),
        cy: ext.attr_f("cy").unwrap_or(0.0),
        rot: n.attr_f("rot").unwrap_or(0.0) / 60_000.0,
        flip_h: n.attr_bool("flipH").unwrap_or(false),
        flip_v: n.attr_bool("flipV").unwrap_or(false),
    })
}

/// The transform a group applies to its children's EMU coordinates.
pub(crate) fn group_transform(xfrm: &XmlNode) -> Option<Affine> {
    let g = read_xfrm(xfrm)?;
    let co = xfrm.child("a:chOff");
    let ce = xfrm.child("a:chExt");
    let cox = co.and_then(|n| n.attr_f("x")).unwrap_or(0.0);
    let coy = co.and_then(|n| n.attr_f("y")).unwrap_or(0.0);
    let cex = ce
        .and_then(|n| n.attr_f("cx"))
        .filter(|v| *v > 0.0)
        .unwrap_or(g.cx.max(1.0));
    let cey = ce
        .and_then(|n| n.attr_f("cy"))
        .filter(|v| *v > 0.0)
        .unwrap_or(g.cy.max(1.0));
    let sx = g.cx / cex;
    let sy = g.cy / cey;
    let flip = Affine::scale(
        if g.flip_h { -1.0 } else { 1.0 },
        if g.flip_v { -1.0 } else { 1.0 },
    );
    // child space -> group box centred at origin -> flip -> rotate -> place.
    let m = Affine::translate(g.x + g.cx / 2.0, g.y + g.cy / 2.0)
        .then(&Affine::rotate(g.rot))
        .then(&flip)
        .then(&Affine::translate(-g.cx / 2.0, -g.cy / 2.0))
        .then(&Affine::scale(sx, sy))
        .then(&Affine::translate(-cox, -coy));
    Some(m)
}

/// Where an element sits on the slide, in design px.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}

/// Bake the group transform `m` into an element's own frame. `k` is px per EMU.
pub(crate) fn place(m: &Affine, x: &Xfrm, k: f64) -> Frame {
    let (cxe, cye) = (x.x + x.cx / 2.0, x.y + x.cy / 2.0);
    let (wx, wy) = m.apply(cxe, cye);
    // The group's scale along each axis.
    let (gx, gy) = (m.a.hypot(m.b), m.c.hypot(m.d));
    // The element's own turn and flips, then the group's. A stretched group never slants
    // what's in it, so its scale stays out of this.
    let own = Affine::rotate(x.rot).then(&Affine::scale(
        if x.flip_h { -1.0 } else { 1.0 },
        if x.flip_v { -1.0 } else { 1.0 },
    ));
    let lin = Affine {
        a: m.a / gx.max(1e-9),
        b: m.b / gx.max(1e-9),
        c: m.c / gy.max(1e-9),
        d: m.d / gy.max(1e-9),
        e: 0.0,
        f: 0.0,
    }
    .then(&own);
    let theta = lin.b.atan2(lin.a).to_degrees();
    let mirrored = lin.a * lin.d < lin.c * lin.b;
    // Lying more on its side than not, its width runs along the group's height.
    let on_its_side = (45.0..135.0).contains(&x.rot.rem_euclid(180.0));
    let (across, down) = if on_its_side { (gy, gx) } else { (gx, gy) };
    let (w, h) = (x.cx * across * k, x.cy * down * k);
    let mut rotation = theta;
    let (mut flip_x, mut flip_y) = (false, false);
    if mirrored {
        if theta.abs() > 90.0 {
            flip_x = true;
            rotation = theta - 180.0_f64.copysign(theta);
        } else {
            flip_y = true;
        }
    }
    let rotation = normalise_deg(rotation);
    Frame {
        x: wx * k - w / 2.0,
        y: wy * k - h / 2.0,
        w,
        h,
        rotation,
        flip_x,
        flip_y,
    }
}

fn normalise_deg(d: f64) -> f64 {
    let mut r = d.rem_euclid(360.0);
    if r > 180.0 {
        r -= 360.0;
    }
    if r.abs() < 1e-6 {
        0.0
    } else {
        r
    }
}

/// The two end points of a line in design px, after the group transform.
pub(crate) fn line_ends(m: &Affine, x: &Xfrm, k: f64) -> ((f64, f64), (f64, f64)) {
    let (x0, x1) = if x.flip_h { (x.cx, 0.0) } else { (0.0, x.cx) };
    let (y0, y1) = if x.flip_v { (x.cy, 0.0) } else { (0.0, x.cy) };
    let (cx, cy) = (x.cx / 2.0, x.cy / 2.0);
    let rot = Affine::translate(x.x + cx, x.y + cy)
        .then(&Affine::rotate(x.rot))
        .then(&Affine::translate(-cx, -cy));
    let full = m.then(&rot);
    let p0 = full.apply(x0, y0);
    let p1 = full.apply(x1, y1);
    ((p0.0 * k, p0.1 * k), (p1.0 * k, p1.1 * k))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse_xml;

    fn group(xml: &str) -> Affine {
        group_transform(&parse_xml(xml.as_bytes()).unwrap()).unwrap()
    }

    const K: f64 = 1.0 / 6350.0;

    #[test]
    fn group_scales_and_offsets_children() {
        let m = group(
            r#"<a:xfrm><a:off x="6350000" y="0"/><a:ext cx="12700000" cy="6350000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="6350000" cy="6350000"/></a:xfrm>"#,
        );
        let child = Xfrm {
            x: 0.0,
            y: 0.0,
            cx: 3_175_000.0,
            cy: 3_175_000.0,
            ..Xfrm::default()
        };
        let f = place(&m, &child, K);
        assert!((f.x - 1000.0).abs() < 0.01);
        assert!((f.w - 1000.0).abs() < 0.01);
        assert!((f.h - 500.0).abs() < 0.01);
        assert_eq!(f.rotation, 0.0);
    }

    #[test]
    fn flipped_group_mirrors_child_position() {
        let m = group(
            r#"<a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="6350000" cy="6350000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="6350000" cy="6350000"/></a:xfrm>"#,
        );
        let child = Xfrm {
            x: 0.0,
            y: 0.0,
            cx: 1_270_000.0,
            cy: 1_270_000.0,
            ..Xfrm::default()
        };
        let f = place(&m, &child, K);
        assert!((f.x - 800.0).abs() < 0.01, "{f:?}");
        assert!(f.flip_x && f.rotation == 0.0, "{f:?}");
    }

    #[test]
    fn rotated_group_rotates_children_about_its_centre() {
        let m = group(
            r#"<a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="6350000" cy="6350000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="6350000" cy="6350000"/></a:xfrm>"#,
        );
        let child = Xfrm {
            x: 0.0,
            y: 0.0,
            cx: 1_270_000.0,
            cy: 1_270_000.0,
            ..Xfrm::default()
        };
        let f = place(&m, &child, K);
        assert!((f.rotation - 90.0).abs() < 0.01);
        // Top-left child centre (100, 100) goes to the top-right corner after a quarter turn.
        assert!((f.x + f.w / 2.0 - 900.0).abs() < 0.01, "{f:?}");
        assert!((f.y + f.h / 2.0 - 100.0).abs() < 0.01, "{f:?}");
    }

    #[test]
    fn a_turned_child_of_a_stretched_group_keeps_its_turn() {
        // Twice as wide as its children were drawn, and as tall.
        let m = group(
            r#"<a:xfrm><a:off x="0" y="0"/><a:ext cx="12700000" cy="6350000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="6350000" cy="6350000"/></a:xfrm>"#,
        );
        for (rot, w, h) in [
            (0.0, 200.0, 20.0),
            (30.0, 200.0, 20.0),
            // On its side, its height lies along the group's width.
            (90.0, 100.0, 40.0),
            (120.0, 100.0, 40.0),
            (180.0, 200.0, 20.0),
            (-90.0, 100.0, 40.0),
        ] {
            let child = Xfrm {
                cx: 635_000.0,
                cy: 127_000.0,
                rot,
                ..Xfrm::default()
            };
            let f = place(&m, &child, K);
            assert!((f.w - w).abs() < 0.01 && (f.h - h).abs() < 0.01, "{rot}: {f:?}");
            assert!((f.rotation - rot).abs() < 0.01, "{rot}: {f:?}");
        }
    }

    #[test]
    fn element_flip_alone_becomes_flip_x() {
        let x = Xfrm {
            cx: 635_000.0,
            cy: 635_000.0,
            flip_h: true,
            ..Xfrm::default()
        };
        let f = place(&Affine::IDENTITY, &x, K);
        assert!(f.flip_x && !f.flip_y && f.rotation == 0.0, "{f:?}");
    }

    #[test]
    fn diagonal_line_ends_follow_flips() {
        let x = Xfrm {
            cx: 6350.0 * 100.0,
            cy: 6350.0 * 50.0,
            flip_v: true,
            ..Xfrm::default()
        };
        let (a, b) = line_ends(&Affine::IDENTITY, &x, K);
        assert!((a.1 - 50.0).abs() < 0.01 && b.1.abs() < 0.01);
    }

    #[test]
    fn a_turned_line_turns_about_its_middle() {
        let x = Xfrm {
            cx: 6350.0 * 100.0,
            rot: 90.0,
            ..Xfrm::default()
        };
        let (a, b) = line_ends(&Affine::IDENTITY, &x, K);
        let near = |p: (f64, f64), q: (f64, f64)| {
            (p.0 - q.0).abs() < 0.01 && (p.1 - q.1).abs() < 0.01
        };
        assert!(near(a, (50.0, -50.0)), "{a:?}");
        assert!(near(b, (50.0, 50.0)), "{b:?}");
    }

    #[test]
    fn a_group_made_only_taller_makes_its_shapes_only_taller() {
        let m = Affine::scale(1.0, 2.0);
        let child = Xfrm {
            x: 635_000.0,
            y: 635_000.0,
            cx: 635_000.0,
            cy: 127_000.0,
            ..Xfrm::default()
        };
        let f = place(&m, &child, K);
        for (got, wanted) in [(f.x, 100.0), (f.y, 200.0), (f.w, 100.0), (f.h, 40.0)] {
            assert!((got - wanted).abs() < 0.01, "{f:?}");
        }
    }
}
