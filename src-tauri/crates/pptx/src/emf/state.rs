//! What GDI remembers between calls: the pen, the brush, the font and how
//! coordinates map to the page.

/// x' = a x + c y + e, y' = b x + d y + f
#[derive(Debug, Clone, Copy)]
pub(super) struct Affine {
    pub(super) a: f64,
    pub(super) b: f64,
    pub(super) c: f64,
    pub(super) d: f64,
    pub(super) e: f64,
    pub(super) f: f64,
}

impl Affine {
    pub(super) const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    /// Apply `self` first, then `then`.
    pub(super) fn then(self, t: Self) -> Self {
        Self {
            a: self.a * t.a + self.b * t.c,
            b: self.a * t.b + self.b * t.d,
            c: self.c * t.a + self.d * t.c,
            d: self.c * t.b + self.d * t.d,
            e: self.e * t.a + self.f * t.c + t.e,
            f: self.e * t.b + self.f * t.d + t.f,
        }
    }

    pub(super) fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }

    pub(super) fn det(&self) -> f64 {
        self.a * self.d - self.b * self.c
    }

    pub(super) fn scale(&self) -> f64 {
        self.det().abs().sqrt()
    }
}

#[derive(Debug, Clone)]
pub(super) struct Pen {
    pub(super) style: u32,
    pub(super) width: f64,
    pub(super) color: String,
}

#[derive(Debug, Clone)]
pub(super) enum Brush {
    Solid(String),
    Null,
    /// A hatch or pattern brush, drawn as its colour.
    Other(String),
}

#[derive(Debug, Clone)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "a GDI font record keeps each of these as its own flag"
)]
pub(super) struct Font {
    pub(super) family: String,
    pub(super) height: f64,
    pub(super) bold: bool,
    pub(super) italic: bool,
    pub(super) underline: bool,
    pub(super) strike: bool,
    pub(super) angle: f64,
}

#[derive(Debug, Clone)]
pub(super) enum Object {
    Pen(Pen),
    Brush(Brush),
    Font(Font),
}

#[derive(Debug, Clone)]
pub(super) struct Dc {
    pub(super) world: Affine,
    pub(super) win_org: (f64, f64),
    pub(super) win_ext: (f64, f64),
    pub(super) vp_org: (f64, f64),
    pub(super) vp_ext: (f64, f64),
    pub(super) map_mode: u32,
    pub(super) pen: Pen,
    pub(super) brush: Brush,
    pub(super) font: Option<Font>,
    pub(super) text_color: String,
    pub(super) text_align: u32,
    pub(super) even_odd: bool,
}

impl Dc {
    pub(super) fn new() -> Self {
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

pub(super) fn colorref(v: u32) -> String {
    format!(
        "#{:02x}{:02x}{:02x}",
        v & 0xff,
        (v >> 8) & 0xff,
        (v >> 16) & 0xff
    )
}

pub(super) fn stock(index: u32) -> Option<Object> {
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

pub(super) fn make_font(
    family: &str,
    height: i32,
    escapement: i32,
    weight: i32,
    flags: (u8, u8, u8),
) -> Font {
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

/// The brush a create-brush record asks for. Style 0 is solid and 1 is none.
pub(super) fn make_brush(style: u32, color: String) -> Brush {
    match style {
        0 => Brush::Solid(color),
        1 => Brush::Null,
        _ => Brush::Other(color),
    }
}
