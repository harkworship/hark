//! The device-independent bitmaps (DIBs) inside a drawing, as pictures an SVG
//! can carry.

use base64::Engine;

use super::read::{i32_at, u16_at, u32_at};

const MAX_PIXELS: u64 = 16 * 1024 * 1024;

pub(super) struct Image {
    pub(super) w: u32,
    pub(super) h: u32,
    pub(super) uri: String,
}

impl Image {
    fn new(w: u32, h: u32, mime: &str, bytes: &[u8]) -> Self {
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        Self {
            w,
            h,
            uri: format!("data:{mime};base64,{b64}"),
        }
    }
}

/// How a DIB's pixels are packed: `biCompression` in its header.
const PLAIN: u32 = 0;
const MASKED: u32 = 3;
const JPEG: u32 = 4;
const PNG: u32 = 5;

/// The header sizes that matter here. The plain one is followed by its colour
/// masks; longer ones hold them.
const PLAIN_HEADER: usize = 40;

struct Header {
    size: usize,
    w: u32,
    h: u32,
    top_down: bool,
    bits_per_pixel: u32,
    packing: u32,
    colors_used: usize,
}

impl Header {
    fn read(bmi: &[u8]) -> Option<Self> {
        let size = u32_at(bmi, 0)? as usize;
        if size < PLAIN_HEADER {
            return None;
        }
        let w = i32_at(bmi, 4)?;
        let h = i32_at(bmi, 8)?;
        let header = Self {
            size,
            w: w.unsigned_abs(),
            h: h.unsigned_abs(),
            top_down: h < 0,
            bits_per_pixel: u32::from(u16_at(bmi, 14)?),
            packing: u32_at(bmi, 16)?,
            colors_used: u32_at(bmi, 32)? as usize,
        };
        let pixels = u64::from(header.w) * u64::from(header.h);
        (w > 0 && h != 0 && pixels <= MAX_PIXELS).then_some(header)
    }

    /// Which bits of a 16 or 32-bit pixel are red, green and blue.
    fn masks(&self, bmi: &[u8]) -> Option<[u32; 3]> {
        if self.packing == MASKED {
            return Some([u32_at(bmi, 40)?, u32_at(bmi, 44)?, u32_at(bmi, 48)?]);
        }
        Some(if self.bits_per_pixel == 16 {
            [0x7c00, 0x03e0, 0x001f]
        } else {
            [0x00ff_0000, 0x0000_ff00, 0x0000_00ff]
        })
    }

    /// The colours a pixel of 8 bits or fewer picks from. Empty for the rest.
    fn palette(&self, bmi: &[u8]) -> Option<Vec<[u8; 3]>> {
        if self.bits_per_pixel > 8 {
            return Some(Vec::new());
        }
        let masks = if self.packing == MASKED && self.size == PLAIN_HEADER {
            12
        } else {
            0
        };
        let n = if self.colors_used == 0 {
            1usize << self.bits_per_pixel
        } else {
            self.colors_used.min(256)
        };
        (0..n)
            .map(|i| {
                let o = self.size + masks + i * 4;
                Some([*bmi.get(o + 2)?, *bmi.get(o + 1)?, *bmi.get(o)?])
            })
            .collect()
    }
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
pub(super) fn packed_bits_offset(dib: &[u8]) -> Option<usize> {
    let hdr = u32_at(dib, 0)? as usize;
    let bpp = u32::from(u16_at(dib, 14)?);
    let comp = u32_at(dib, 16)?;
    let used = u32_at(dib, 32)? as usize;
    let masks = if comp == MASKED && hdr == PLAIN_HEADER {
        12
    } else {
        0
    };
    let palette = if bpp <= 8 {
        (if used == 0 { 1usize << bpp } else { used }) * 4
    } else {
        used * 4
    };
    hdr.checked_add(masks)?.checked_add(palette)
}

/// Pixel `x` of a row. A colour the palette doesn't have is black.
fn pixel(line: &[u8], x: usize, bpp: u32, masks: [u32; 3], palette: &[[u8; 3]]) -> [u8; 3] {
    let picked = |i: u8| palette.get(usize::from(i)).copied().unwrap_or([0, 0, 0]);
    let masked = |v: u32| masks.map(|m| scale_mask(v, m));
    match bpp {
        1 => picked((line[x / 8] >> (7 - x % 8)) & 1),
        4 if x.is_multiple_of(2) => picked(line[x / 2] >> 4),
        4 => picked(line[x / 2] & 15),
        8 => picked(line[x]),
        16 => masked(u32::from(u16::from_le_bytes([
            line[x * 2],
            line[x * 2 + 1],
        ]))),
        24 => [line[x * 3 + 2], line[x * 3 + 1], line[x * 3]],
        _ => masked(u32::from_le_bytes([
            line[x * 4],
            line[x * 4 + 1],
            line[x * 4 + 2],
            line[x * 4 + 3],
        ])),
    }
}

fn encode_png(w: u32, h: u32, rgb: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, w, h);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    let mut writer = enc.write_header().ok()?;
    writer.write_image_data(rgb).ok()?;
    drop(writer);
    Some(out)
}

/// `bmi` is the header with its masks and palette, `bits` the pixels.
pub(super) fn decode_dib(bmi: &[u8], bits: &[u8]) -> Option<Image> {
    let header = Header::read(bmi)?;
    let (w, h, bpp) = (header.w, header.h, header.bits_per_pixel);
    match header.packing {
        JPEG => return Some(Image::new(w, h, "image/jpeg", bits)),
        PNG => return Some(Image::new(w, h, "image/png", bits)),
        PLAIN | MASKED if matches!(bpp, 1 | 4 | 8 | 16 | 24 | 32) => {}
        _ => return None,
    }
    let masks = header.masks(bmi)?;
    let palette = header.palette(bmi)?;
    // Rows are padded to four bytes, and run from the bottom up unless the
    // height is negative.
    let stride = (u64::from(w) * u64::from(bpp)).div_ceil(32) as usize * 4;
    let (cols, rows) = (w as usize, h as usize);
    if bits.len() < stride.checked_mul(rows)? {
        return None;
    }
    let mut rgb = Vec::with_capacity(cols * rows * 3);
    for row in 0..rows {
        let at = if header.top_down { row } else { rows - 1 - row };
        let line = &bits[at * stride..][..stride];
        for x in 0..cols {
            rgb.extend_from_slice(&pixel(line, x, bpp, masks, &palette));
        }
    }
    let png = encode_png(w, h, &rgb)?;
    Some(Image::new(w, h, "image/png", &png))
}
