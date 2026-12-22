//! The records of an EMF file, by the numbers MS-EMF gives them.

use super::draw::{ArcKind, Renderer};
use super::read::{
    face_name, i32_at, i32f, points16, points32, rect_at, u32_at, u8_at, utf16, xform_at,
    MAX_POINTS,
};
use super::state::{colorref, make_brush, make_font, stock, Object, Pen};

const HEADER: u32 = 1;
const POLY_BEZIER: u32 = 2;
const POLYGON: u32 = 3;
const POLYLINE: u32 = 4;
const POLY_BEZIER_TO: u32 = 5;
const POLYLINE_TO: u32 = 6;
const POLY_POLYLINE: u32 = 7;
const POLY_POLYGON: u32 = 8;
const SET_WINDOW_EXT: u32 = 9;
const SET_WINDOW_ORG: u32 = 10;
const SET_VIEWPORT_EXT: u32 = 11;
const SET_VIEWPORT_ORG: u32 = 12;
const SET_BRUSH_ORG: u32 = 13;
pub(super) const EOF: u32 = 14;
const SET_MAPPER_FLAGS: u32 = 16;
const SET_MAP_MODE: u32 = 17;
const SET_BK_MODE: u32 = 18;
const SET_POLY_FILL_MODE: u32 = 19;
const SET_ROP2: u32 = 20;
const SET_STRETCH_BLT_MODE: u32 = 21;
const SET_TEXT_ALIGN: u32 = 22;
const SET_TEXT_COLOR: u32 = 24;
const SET_BK_COLOR: u32 = 25;
const OFFSET_CLIP_RGN: u32 = 26;
const MOVE_TO: u32 = 27;
const SAVE_DC: u32 = 33;
const RESTORE_DC: u32 = 34;
const SET_WORLD_TRANSFORM: u32 = 35;
const MODIFY_WORLD_TRANSFORM: u32 = 36;
const SELECT_OBJECT: u32 = 37;
const CREATE_PEN: u32 = 38;
const CREATE_BRUSH: u32 = 39;
const DELETE_OBJECT: u32 = 40;
const ELLIPSE: u32 = 42;
const RECTANGLE: u32 = 43;
const ROUND_RECT: u32 = 44;
const ARC: u32 = 45;
const CHORD: u32 = 46;
const PIE: u32 = 47;
const SELECT_PALETTE: u32 = 48;
const CREATE_PALETTE: u32 = 49;
const REALIZE_PALETTE: u32 = 52;
const LINE_TO: u32 = 54;
const ARC_TO: u32 = 55;
const SET_ARC_DIRECTION: u32 = 57;
const SET_MITER_LIMIT: u32 = 58;
const BEGIN_PATH: u32 = 59;
const END_PATH: u32 = 60;
const CLOSE_FIGURE: u32 = 61;
const FILL_PATH: u32 = 62;
const STROKE_AND_FILL_PATH: u32 = 63;
const STROKE_PATH: u32 = 64;
const COMMENT: u32 = 70;
const BIT_BLT: u32 = 76;
const STRETCH_DIBITS: u32 = 81;
const CREATE_FONT: u32 = 82;
const TEXT_OUT: u32 = 84;
const POLY_BEZIER_16: u32 = 85;
const POLYGON_16: u32 = 86;
const POLYLINE_16: u32 = 87;
const POLY_BEZIER_TO_16: u32 = 88;
const POLYLINE_TO_16: u32 = 89;
const POLY_POLYLINE_16: u32 = 90;
const POLY_POLYGON_16: u32 = 91;
const EXT_CREATE_PEN: u32 = 95;
const SET_ICM_MODE: u32 = 98;
const SET_LAYOUT: u32 = 115;

/// Fill the box with the current brush: the one raster operation a `BIT_BLT`
/// without a picture is drawn for.
const PATTERN_COPY: u32 = 0x00f0_0021;

/// `n` bytes of the record from `off`, where both numbers are read from it.
fn part(rec: &[u8], off_at: usize, len_at: usize) -> Option<&[u8]> {
    let from = rec.get(u32_at(rec, off_at)? as usize..)?;
    from.get(..u32_at(rec, len_at)? as usize)
}

impl Renderer {
    /// Returns Some(true) when the record was drawn or applied, Some(false)
    /// when it is a kind this converter doesn't replay, and None when it is
    /// too short to read.
    pub(super) fn emf_record(&mut self, ty: u32, rec: &[u8]) -> Option<bool> {
        match ty {
            // Harmless to a picture: header, EOF, modes that only affect
            // raster operations or text spacing, palettes, comments, miter.
            HEADER | EOF | SET_BRUSH_ORG | SET_MAPPER_FLAGS | SET_BK_MODE | SET_ROP2
            | SET_STRETCH_BLT_MODE | SET_BK_COLOR | OFFSET_CLIP_RGN | SELECT_PALETTE
            | CREATE_PALETTE | REALIZE_PALETTE | SET_ARC_DIRECTION | SET_MITER_LIMIT | COMMENT
            | SET_ICM_MODE | SET_LAYOUT => {}
            POLY_BEZIER | POLYGON | POLYLINE | POLY_BEZIER_TO | POLYLINE_TO | POLY_BEZIER_16
            | POLYGON_16 | POLYLINE_16 | POLY_BEZIER_TO_16 | POLYLINE_TO_16 => {
                self.emf_points(ty, rec)?;
            }
            POLY_POLYLINE | POLY_POLYGON | POLY_POLYLINE_16 | POLY_POLYGON_16 => {
                self.emf_polys(ty, rec)?;
            }
            MOVE_TO => self.move_to(i32f(rec, 8)?, i32f(rec, 12)?),
            LINE_TO => self.line_to(i32f(rec, 8)?, i32f(rec, 12)?),
            ELLIPSE | RECTANGLE | ROUND_RECT | ARC | CHORD | PIE | ARC_TO => {
                self.emf_shape(ty, rec)?;
            }
            BEGIN_PATH | END_PATH | CLOSE_FIGURE | FILL_PATH | STROKE_AND_FILL_PATH
            | STROKE_PATH => self.emf_path(ty),
            SELECT_OBJECT | DELETE_OBJECT | CREATE_PEN | EXT_CREATE_PEN | CREATE_BRUSH
            | CREATE_FONT => self.emf_object(ty, rec)?,
            TEXT_OUT => {
                let text = utf16(rec, u32_at(rec, 48)? as usize, u32_at(rec, 44)? as usize)?;
                self.text(i32f(rec, 36)?, i32f(rec, 40)?, &text);
            }
            STRETCH_DIBITS => self.emf_stretch_dibits(rec)?,
            BIT_BLT => return self.emf_bit_blt(rec),
            _ => return self.emf_state(ty, rec),
        }
        Some(true)
    }

    /// Where drawing goes on the page, how it's filled, and saving or going
    /// back to an earlier state.
    fn emf_state(&mut self, ty: u32, rec: &[u8]) -> Option<bool> {
        let pair = || Some((i32f(rec, 8)?, i32f(rec, 12)?));
        match ty {
            SET_WINDOW_EXT => self.dc.win_ext = pair()?,
            SET_WINDOW_ORG => self.dc.win_org = pair()?,
            SET_VIEWPORT_EXT => self.dc.vp_ext = pair()?,
            SET_VIEWPORT_ORG => self.dc.vp_org = pair()?,
            SET_MAP_MODE => {
                let mode = u32_at(rec, 8)?;
                self.dc.map_mode = mode;
                return Some(matches!(mode, 1 | 7 | 8));
            }
            SET_WORLD_TRANSFORM => self.dc.world = xform_at(rec, 8)?,
            MODIFY_WORLD_TRANSFORM => {
                let x = xform_at(rec, 8)?;
                return Some(self.modify_world(x, u32_at(rec, 32)?));
            }
            SET_POLY_FILL_MODE => self.dc.even_odd = u32_at(rec, 8)? != 2,
            SET_TEXT_ALIGN => self.dc.text_align = u32_at(rec, 8)?,
            SET_TEXT_COLOR => self.dc.text_color = colorref(u32_at(rec, 8)?),
            SAVE_DC => self.save(),
            RESTORE_DC => self.restore(i32_at(rec, 8)?),
            _ => return Some(false),
        }
        Some(true)
    }

    /// One run of points: straight lines or curves, from the first point or
    /// from where the pen is.
    fn emf_points(&mut self, ty: u32, rec: &[u8]) -> Option<()> {
        let n = u32_at(rec, 24)? as usize;
        let points = if ty < POLY_BEZIER_16 {
            points32(rec, 28, n)?
        } else {
            points16(rec, 28, n)?
        };
        match ty {
            POLY_BEZIER | POLY_BEZIER_16 => self.bezier(&points, false),
            POLY_BEZIER_TO | POLY_BEZIER_TO_16 => self.bezier(&points, true),
            POLYGON | POLYGON_16 => self.poly(&points, true, false),
            POLYLINE_TO | POLYLINE_TO_16 => self.poly(&points, false, true),
            _ => self.poly(&points, false, false),
        }
        Some(())
    }

    fn emf_polys(&mut self, ty: u32, rec: &[u8]) -> Option<()> {
        let polys = u32_at(rec, 24)? as usize;
        let total = u32_at(rec, 28)? as usize;
        if polys > MAX_POINTS || total > MAX_POINTS {
            return None;
        }
        let counts = (0..polys)
            .map(|i| u32_at(rec, 32 + i * 4).map(|v| v as usize))
            .collect::<Option<Vec<_>>>()?;
        let off = 32 + polys * 4;
        let points = if ty < POLY_BEZIER_16 {
            points32(rec, off, total)?
        } else {
            points16(rec, off, total)?
        };
        let close = matches!(ty, POLY_POLYGON | POLY_POLYGON_16);
        self.polys(&counts, &points, close)
    }

    fn emf_shape(&mut self, ty: u32, rec: &[u8]) -> Option<()> {
        let (l, t, r, b) = rect_at(rec, 8)?;
        let kind = match ty {
            ELLIPSE => {
                self.ellipse(l, t, r, b);
                return Some(());
            }
            RECTANGLE => {
                self.rect(l, t, r, b);
                return Some(());
            }
            ROUND_RECT => {
                self.round_rect(l, t, r, b, i32f(rec, 24)?, i32f(rec, 28)?);
                return Some(());
            }
            ARC => ArcKind::Arc,
            CHORD => ArcKind::Chord,
            PIE => ArcKind::Pie,
            _ => ArcKind::ArcTo,
        };
        let start = (i32f(rec, 24)?, i32f(rec, 28)?);
        let end = (i32f(rec, 32)?, i32f(rec, 36)?);
        self.arc((l, t, r, b), start, end, kind);
        Some(())
    }

    /// Between `BEGIN_PATH` and one of the last three, drawing calls add to
    /// the path instead of the page.
    fn emf_path(&mut self, ty: u32) {
        match ty {
            BEGIN_PATH => self.path = Some(String::new()),
            CLOSE_FIGURE => {
                if let Some(p) = &mut self.path {
                    p.push('Z');
                }
            }
            FILL_PATH | STROKE_AND_FILL_PATH | STROKE_PATH => {
                if let Some(d) = self.path.take().filter(|d| !d.is_empty()) {
                    self.emit(&d, ty != STROKE_PATH, ty != FILL_PATH);
                }
            }
            _ => {}
        }
    }

    /// Pens, brushes and fonts: made under a number, picked up by it.
    fn emf_object(&mut self, ty: u32, rec: &[u8]) -> Option<()> {
        let i = u32_at(rec, 8)?;
        let made = match ty {
            SELECT_OBJECT => {
                let picked = if i & 0x8000_0000 == 0 {
                    self.objects.get(&i).cloned()
                } else {
                    stock(i)
                };
                if let Some(o) = picked {
                    self.select(o);
                }
                return Some(());
            }
            DELETE_OBJECT => {
                self.objects.remove(&i);
                return Some(());
            }
            CREATE_PEN => Object::Pen(Pen {
                style: u32_at(rec, 12)?,
                width: i32f(rec, 16)?,
                color: colorref(u32_at(rec, 24)?),
            }),
            EXT_CREATE_PEN => Object::Pen(Pen {
                style: u32_at(rec, 28)?,
                width: f64::from(u32_at(rec, 32)?),
                color: colorref(u32_at(rec, 40)?),
            }),
            CREATE_BRUSH => {
                let color = colorref(u32_at(rec, 16)?);
                Object::Brush(make_brush(u32_at(rec, 12)?, color))
            }
            _ => Object::Font(make_font(
                &face_name(rec, 40),
                i32_at(rec, 12)?,
                i32_at(rec, 20)?,
                i32_at(rec, 28)?,
                (u8_at(rec, 32)?, u8_at(rec, 33)?, u8_at(rec, 34)?),
            )),
        };
        self.objects.insert(i, made);
        Some(())
    }

    fn emf_stretch_dibits(&mut self, rec: &[u8]) -> Option<()> {
        let (dw, dh) = (i32f(rec, 72)?, i32f(rec, 76)?);
        let dest = (i32f(rec, 24)?, i32f(rec, 28)?, dw, dh);
        let src = rect_at(rec, 32)?;
        self.dib(dest, Some(src), part(rec, 48, 52)?, part(rec, 56, 60)?);
        Some(())
    }

    fn emf_bit_blt(&mut self, rec: &[u8]) -> Option<bool> {
        let dest = rect_at(rec, 24)?;
        let (x, y, w, h) = dest;
        let rop = u32_at(rec, 40)?;
        if u32_at(rec, 88)? == 0 {
            // No source bitmap: a solid fill with the current brush.
            if rop == PATTERN_COPY {
                self.rect(x, y, x + w, y + h);
            }
            return Some(rop == PATTERN_COPY);
        }
        let src = (i32f(rec, 44)?, i32f(rec, 48)?, w, h);
        self.dib(dest, Some(src), part(rec, 84, 88)?, part(rec, 92, 96)?);
        Some(true)
    }
}
