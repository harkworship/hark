//! Bounds-checked reads: every one gives `None` past the end of the record.

use super::state::Affine;

pub(super) const MAX_POINTS: usize = 500_000;

pub(super) fn u8_at(b: &[u8], o: usize) -> Option<u8> {
    b.get(o).copied()
}
pub(super) fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        b.get(o..o.checked_add(2)?)?.try_into().ok()?,
    ))
}
pub(super) fn i16_at(b: &[u8], o: usize) -> Option<i16> {
    Some(i16::from_le_bytes(
        b.get(o..o.checked_add(2)?)?.try_into().ok()?,
    ))
}
pub(super) fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    ))
}
pub(super) fn i32_at(b: &[u8], o: usize) -> Option<i32> {
    Some(i32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    ))
}
pub(super) fn f32_at(b: &[u8], o: usize) -> Option<f64> {
    Some(f64::from(f32::from_le_bytes(
        b.get(o..o.checked_add(4)?)?.try_into().ok()?,
    )))
}
pub(super) fn i32f(b: &[u8], o: usize) -> Option<f64> {
    i32_at(b, o).map(f64::from)
}

pub(super) fn i16f(b: &[u8], o: usize) -> Option<f64> {
    i16_at(b, o).map(f64::from)
}

pub(super) fn utf16(b: &[u8], offset: usize, chars: usize) -> Option<String> {
    let bytes = b.get(offset..offset.checked_add(chars.checked_mul(2)?)?)?;
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    Some(String::from_utf16_lossy(&units))
}

pub(super) fn points32(rec: &[u8], off: usize, n: usize) -> Option<Vec<(f64, f64)>> {
    if n > MAX_POINTS || off.checked_add(n.checked_mul(8)?)? > rec.len() {
        return None;
    }
    (0..n)
        .map(|i| Some((i32f(rec, off + i * 8)?, i32f(rec, off + i * 8 + 4)?)))
        .collect()
}

pub(super) fn rect_at(rec: &[u8], off: usize) -> Option<(f64, f64, f64, f64)> {
    Some((
        i32f(rec, off)?,
        i32f(rec, off + 4)?,
        i32f(rec, off + 8)?,
        i32f(rec, off + 12)?,
    ))
}

pub(super) fn xform_at(rec: &[u8], off: usize) -> Option<Affine> {
    Some(Affine {
        a: f32_at(rec, off)?,
        b: f32_at(rec, off + 4)?,
        c: f32_at(rec, off + 8)?,
        d: f32_at(rec, off + 12)?,
        e: f32_at(rec, off + 16)?,
        f: f32_at(rec, off + 20)?,
    })
}

pub(super) fn face_name(rec: &[u8], off: usize) -> String {
    let units: Vec<u16> = (0..32)
        .map_while(|i| u16_at(rec, off + i * 2))
        .take_while(|u| *u != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

pub(super) fn xy(rec: &[u8], off: usize) -> Option<(f64, f64)> {
    Some((i16f(rec, off)?, i16f(rec, off + 2)?))
}

/// A point with its y first, as most WMF records have it.
pub(super) fn yx(rec: &[u8], off: usize) -> Option<(f64, f64)> {
    Some((i16f(rec, off + 2)?, i16f(rec, off)?))
}

pub(super) fn points16(rec: &[u8], off: usize, n: usize) -> Option<Vec<(f64, f64)>> {
    if n > MAX_POINTS || off.checked_add(n.checked_mul(4)?)? > rec.len() {
        return None;
    }
    (0..n).map(|i| xy(rec, off + i * 4)).collect()
}

/// A box with its sides in reverse, as WMF has it: bottom, right, top, left.
/// Comes back as left, top, right, bottom.
pub(super) fn brtl(rec: &[u8], off: usize) -> Option<(f64, f64, f64, f64)> {
    let (r, b) = yx(rec, off)?;
    let (l, t) = yx(rec, off + 4)?;
    Some((l, t, r, b))
}
