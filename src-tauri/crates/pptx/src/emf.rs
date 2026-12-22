//! EMF and WMF pictures as self-contained SVG.
//!
//! Both formats are lists of GDI calls. This replays the common ones into SVG
//! elements and reports `complete: false` when a record was skipped, so the
//! caller can flag the picture or rasterise it another way. EMF+ records ride
//! inside comment records and are ignored, since files that carry them also
//! carry the plain EMF drawing.

#![allow(
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::struct_excessive_bools,
    clippy::cast_possible_wrap,
    clippy::manual_midpoint,
    clippy::chunks_exact_to_as_chunks,
    reason = "GDI records use l/t/r/b and x/y names, and the casts are bounds-checked reads"
)]

mod bitmap;
mod draw;
mod emf_records;
mod read;
mod state;
mod wmf_records;

use draw::{fmt, Renderer};
use read::{i16f, i32f, rect_at, u16_at, u32_at};
use wmf_records::WmfState;

const MAX_RECORDS: usize = 200_000;

#[derive(Debug, Clone, PartialEq)]
pub struct SvgResult {
    pub svg: String,
    pub complete: bool,
}

/// The part of the page to show, as x, y, width and height.
type View = (f64, f64, f64, f64);

fn emf_view(bytes: &[u8]) -> Option<View> {
    let (l, t, r, b) = rect_at(bytes, 8)?;
    if r - l > 0.0 && b - t > 0.0 {
        return Some((l, t, r - l, b - t));
    }
    // Empty bounds: use the frame in 0.01 mm and the device's pixels per mm.
    let (l, t, r, b) = rect_at(bytes, 24)?;
    let dev = (i32f(bytes, 72)?, i32f(bytes, 76)?);
    let mm = (i32f(bytes, 80)?, i32f(bytes, 84)?);
    if mm.0 <= 0.0 || mm.1 <= 0.0 {
        return None;
    }
    Some((
        0.0,
        0.0,
        (r - l) / 100.0 * dev.0 / mm.0,
        (b - t) / 100.0 * dev.1 / mm.1,
    ))
}

/// Convert an EMF file to SVG. `None` when the bytes aren't an EMF with a
/// usable size.
pub fn emf_to_svg(bytes: &[u8]) -> Option<SvgResult> {
    if u32_at(bytes, 0)? != 1 || u32_at(bytes, 40)? != 0x464d_4520 {
        return None;
    }
    let view = emf_view(bytes)?;
    let mut r = Renderer::new(true);
    let mut off = (u32_at(bytes, 4)? as usize).max(8);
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
        if r.emf_record(ty, &bytes[off..off + size]) != Some(true) {
            r.complete = false;
        }
        if ty == emf_records::EOF {
            break;
        }
        off += size;
    }
    r.finish(view)
}

/// The size a placeable header gives, when the file has one.
fn placeable_view(bytes: &[u8]) -> Option<View> {
    let (l, t) = (i16f(bytes, 6)?, i16f(bytes, 8)?);
    let (r, b) = (i16f(bytes, 10)?, i16f(bytes, 12)?);
    Some((l.min(r), t.min(b), (r - l).abs(), (b - t).abs()))
}

/// Convert a WMF file, with or without the placeable header, to SVG.
pub fn wmf_to_svg(bytes: &[u8]) -> Option<SvgResult> {
    let mut off = 0;
    let mut placeable = None;
    if u32_at(bytes, 0)? == 0x9ac6_cdd7 {
        placeable = Some(placeable_view(bytes)?);
        off = 22;
    }
    let header_words = u16_at(bytes, off + 2)?;
    if header_words != 9 {
        return None;
    }
    off += usize::from(header_words) * 2;
    let mut st = WmfState::new();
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
        if func == wmf_records::EOF {
            break;
        }
        if st.record(func, &bytes[off..off + size]) != Some(true) {
            st.r.complete = false;
        }
        off += size;
    }
    let org = st.org.unwrap_or((0.0, 0.0));
    let view = match (st.ext, placeable) {
        (Some((w, h)), _) if w != 0.0 && h != 0.0 => {
            let (x, y) = (org.0.min(org.0 + w), org.1.min(org.1 + h));
            (x, y, w.abs(), h.abs())
        }
        (_, Some(p)) => p,
        _ => return None,
    };
    if let Some(ext) = st.ext {
        flip_back(&mut st.r, org, ext);
    }
    st.r.finish(view)
}

/// A negative extent flips that axis.
fn flip_back(r: &mut Renderer, org: (f64, f64), ext: (f64, f64)) {
    if ext.0 >= 0.0 && ext.1 >= 0.0 {
        return;
    }
    // The scale and shift that mirror one axis inside its window.
    let axis = |org: f64, ext: f64| {
        if ext < 0.0 {
            (-1.0, 2.0 * org + ext)
        } else {
            (1.0, 0.0)
        }
    };
    let ((a, tx), (d, ty)) = (axis(org.0, ext.0), axis(org.1, ext.1));
    let inner = std::mem::take(&mut r.body);
    r.body = format!(
        "<g transform=\"matrix({a} 0 0 {d} {} {})\">{inner}</g>",
        fmt(tx),
        fmt(ty)
    );
}

#[cfg(test)]
mod tests;
