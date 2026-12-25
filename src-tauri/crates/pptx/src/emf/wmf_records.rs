//! The records of a WMF file, by the numbers MS-WMF gives them.

use super::bitmap::packed_bits_offset;
use super::draw::{ArcKind, Renderer};
use super::read::{brtl, i16_at, i16f, points16, u16_at, u32_at, u8_at, yx};
use super::state::{colorref, make_brush, make_font, Font, Object, Pen};

pub(super) const EOF: u16 = 0x0000;
const SAVE_DC: u16 = 0x001e;
const REALIZE_PALETTE: u16 = 0x0035;
const CREATE_PALETTE: u16 = 0x00f7;
const SET_BK_MODE: u16 = 0x0102;
const SET_MAP_MODE: u16 = 0x0103;
const SET_ROP2: u16 = 0x0104;
const SET_POLY_FILL_MODE: u16 = 0x0106;
const SET_STRETCH_BLT_MODE: u16 = 0x0107;
const RESTORE_DC: u16 = 0x0127;
const SELECT_OBJECT: u16 = 0x012d;
const SET_TEXT_ALIGN: u16 = 0x012e;
const DELETE_OBJECT: u16 = 0x01f0;
const SET_BK_COLOR: u16 = 0x0201;
const SET_TEXT_COLOR: u16 = 0x0209;
const SET_WINDOW_ORG: u16 = 0x020b;
const SET_WINDOW_EXT: u16 = 0x020c;
const SET_VIEWPORT_ORG: u16 = 0x020d;
const SET_VIEWPORT_EXT: u16 = 0x020e;
const LINE_TO: u16 = 0x0213;
const MOVE_TO: u16 = 0x0214;
const SELECT_PALETTE: u16 = 0x0234;
const CREATE_PEN: u16 = 0x02fa;
const CREATE_FONT: u16 = 0x02fb;
const CREATE_BRUSH: u16 = 0x02fc;
const POLYGON: u16 = 0x0324;
const POLYLINE: u16 = 0x0325;
const ELLIPSE: u16 = 0x0418;
const RECTANGLE: u16 = 0x041b;
const TEXT_OUT: u16 = 0x0521;
const POLY_POLYGON: u16 = 0x0538;
const ROUND_RECT: u16 = 0x061c;
const ESCAPE: u16 = 0x0626;
const ARC: u16 = 0x0817;
const PIE: u16 = 0x081a;
const CHORD: u16 = 0x0830;
const EXT_TEXT_OUT: u16 = 0x0a32;
const DIB_STRETCH_BLT: u16 = 0x0b41;
const STRETCH_DIB: u16 = 0x0f43;

/// Parameters start here, after the record's size and number.
const P: usize = 6;

pub(super) struct WmfState {
    pub(super) r: Renderer,
    /// Which object numbers are taken. A new object gets the first free one.
    taken: Vec<bool>,
    pub(super) org: Option<(f64, f64)>,
    pub(super) ext: Option<(f64, f64)>,
}

impl WmfState {
    pub(super) fn new() -> Self {
        Self {
            r: Renderer::new(false),
            taken: Vec::new(),
            org: None,
            ext: None,
        }
    }

    fn add_object(&mut self, obj: Object) {
        let free = self.taken.iter().position(|t| !t);
        let i = free.unwrap_or_else(|| {
            self.taken.push(false);
            self.taken.len() - 1
        });
        self.taken[i] = true;
        self.r.objects.insert(i as u32, obj);
    }

    /// Answers as `Renderer::emf_record` does.
    pub(super) fn record(&mut self, func: u16, rec: &[u8]) -> Option<bool> {
        match func {
            EOF | REALIZE_PALETTE | CREATE_PALETTE | SELECT_PALETTE | SET_VIEWPORT_ORG
            | SET_VIEWPORT_EXT | SET_BK_MODE | SET_ROP2 | SET_STRETCH_BLT_MODE | SET_BK_COLOR
            | ESCAPE => {}
            SET_MAP_MODE => return Some(matches!(u16_at(rec, P)?, 7 | 8)),
            SET_WINDOW_ORG => self.org = Some(yx(rec, P)?),
            SET_WINDOW_EXT => self.ext = Some(yx(rec, P)?),
            SET_POLY_FILL_MODE => self.r.dc.even_odd = u16_at(rec, P)? != 2,
            SET_TEXT_COLOR => self.r.dc.text_color = colorref(u32_at(rec, P)?),
            SET_TEXT_ALIGN => self.r.dc.text_align = u32::from(u16_at(rec, P)?),
            SAVE_DC => self.r.save(),
            RESTORE_DC => self.r.restore(i32::from(i16_at(rec, P)?)),
            CREATE_PEN => self.add_object(Object::Pen(Pen {
                style: u32::from(u16_at(rec, P)?),
                width: i16f(rec, P + 2)?,
                color: colorref(u32_at(rec, P + 6)?),
            })),
            CREATE_BRUSH => {
                let color = colorref(u32_at(rec, P + 2)?);
                let style = u32::from(u16_at(rec, P)?);
                self.add_object(Object::Brush(make_brush(style, color)));
            }
            CREATE_FONT => self.add_object(Object::Font(font(rec)?)),
            SELECT_OBJECT => {
                let i = u32::from(u16_at(rec, P)?);
                if let Some(o) = self.r.objects.get(&i).cloned() {
                    self.r.select(o);
                }
            }
            DELETE_OBJECT => {
                let i = u16_at(rec, P)?;
                self.r.objects.remove(&u32::from(i));
                if let Some(taken) = self.taken.get_mut(usize::from(i)) {
                    *taken = false;
                }
            }
            _ => return self.r.wmf_drawing(func, rec),
        }
        Some(true)
    }
}

fn font(rec: &[u8]) -> Option<Font> {
    let name: Vec<u8> = rec
        .get(P + 18..)?
        .iter()
        .copied()
        .take(32)
        .take_while(|b| *b != 0)
        .collect();
    Some(make_font(
        &String::from_utf8_lossy(&name),
        i32::from(i16_at(rec, P)?),
        i32::from(i16_at(rec, P + 4)?),
        i32::from(i16_at(rec, P + 8)?),
        (
            u8_at(rec, P + 10)?,
            u8_at(rec, P + 11)?,
            u8_at(rec, P + 12)?,
        ),
    ))
}

impl Renderer {
    fn wmf_drawing(&mut self, func: u16, rec: &[u8]) -> Option<bool> {
        match func {
            MOVE_TO => {
                let (x, y) = yx(rec, P)?;
                self.move_to(x, y);
            }
            LINE_TO => {
                let (x, y) = yx(rec, P)?;
                self.line_to(x, y);
            }
            POLYGON | POLYLINE => {
                let n = u16_at(rec, P)? as usize;
                self.poly(&points16(rec, P + 2, n)?, func == POLYGON, false);
            }
            POLY_POLYGON => {
                let polys = u16_at(rec, P)? as usize;
                let counts = (0..polys)
                    .map(|i| u16_at(rec, P + 2 + i * 2).map(usize::from))
                    .collect::<Option<Vec<_>>>()?;
                let points = points16(rec, P + 2 + polys * 2, counts.iter().sum())?;
                self.polys(&counts, &points, true)?;
            }
            RECTANGLE => {
                let (l, t, r, b) = brtl(rec, P)?;
                self.rect(l, t, r, b);
            }
            ELLIPSE => {
                let (l, t, r, b) = brtl(rec, P)?;
                self.ellipse(l, t, r, b);
            }
            ROUND_RECT => {
                let (cw, ch) = yx(rec, P)?;
                let (l, t, r, b) = brtl(rec, P + 4)?;
                self.round_rect(l, t, r, b, cw, ch);
            }
            ARC | PIE | CHORD => {
                let kind = match func {
                    ARC => ArcKind::Arc,
                    PIE => ArcKind::Pie,
                    _ => ArcKind::Chord,
                };
                let (end, start) = (yx(rec, P)?, yx(rec, P + 4)?);
                self.arc(brtl(rec, P + 8)?, start, end, kind);
            }
            TEXT_OUT => {
                let n = u16_at(rec, P)? as usize;
                let text = rec.get(P + 2..P + 2 + n)?;
                // The letters are padded to an even length.
                let (x, y) = yx(rec, P + 2 + n + n % 2)?;
                self.text(x, y, &String::from_utf8_lossy(text));
            }
            EXT_TEXT_OUT => {
                let (x, y) = yx(rec, P)?;
                let n = u16_at(rec, P + 4)? as usize;
                // A clipping or background box comes before the letters.
                let has_box = u16_at(rec, P + 6)? & 6 != 0;
                let at = P + 8 + if has_box { 8 } else { 0 };
                let text = rec.get(at..at + n)?;
                self.text(x, y, &String::from_utf8_lossy(text));
            }
            STRETCH_DIB => self.wmf_dib(rec, P + 6)?,
            DIB_STRETCH_BLT => self.wmf_dib(rec, P + 4)?,
            _ => return Some(false),
        }
        Some(true)
    }

    /// From `at`: the source's height, width, y and x, the same for where it
    /// goes, then the DIB.
    fn wmf_dib(&mut self, rec: &[u8], at: usize) -> Option<()> {
        let (sw, sh) = yx(rec, at)?;
        let (sx, sy) = yx(rec, at + 4)?;
        let (dw, dh) = yx(rec, at + 8)?;
        let (dx, dy) = yx(rec, at + 12)?;
        let dib = rec.get(at + 16..)?;
        let bits = dib.get(packed_bits_offset(dib)?..)?;
        self.dib((dx, dy, dw, dh), Some((sx, sy, sw, sh)), dib, bits);
        Some(())
    }
}
