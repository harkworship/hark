//! How many pixels a picture holds, from its header alone.

use std::fs::File;
use std::io::{Cursor, Read};
use std::path::Path;

use image::ImageReader;

/// The most pixels a picture that comes with a deck may hold. Up to three windows draw it,
/// at four bytes a pixel each. `MAX_PIXELS` in `hark-pptx` is the same number.
const MAX_PIXELS: u64 = 64_000_000;
/// How far in the size can be. A JPEG may carry a preview and colour data before it.
const MAX_HEAD: u64 = 16 * 1024 * 1024;

/// True for a picture with more pixels than Hark draws. One whose size can't be read, such as
/// a TIFF or an SVG, isn't.
pub(crate) fn too_many_pixels(path: &Path) -> bool {
    let mut head = Vec::new();
    let read = File::open(path).and_then(|file| file.take(MAX_HEAD).read_to_end(&mut head));
    read.is_ok() && size(&head).is_some_and(|(w, h)| u64::from(w) * u64::from(h) > MAX_PIXELS)
}

fn size(head: &[u8]) -> Option<(u32, u32)> {
    if head.get(4..8) == Some(b"ftyp") {
        return avif_size(head);
    }
    // Any other reader of this kind goes on to the parts after the picture, which may not be in
    // the head.
    if head.starts_with(b"RIFF") && head.get(8..16) == Some(b"WEBPVP8X") {
        let sizes = head.get(24..30)?;
        let less_one = |at: usize| u32::from_le_bytes([sizes[at], sizes[at + 1], sizes[at + 2], 0]);
        return Some((less_one(0) + 1, less_one(3) + 1));
    }
    let reader = ImageReader::new(Cursor::new(head)).with_guessed_format().ok()?;
    reader.into_dimensions().ok()
}

/// The largest size an AVIF's `ispe` boxes give. One made of tiles has a box for a tile and
/// one for the whole. They are near the start, and pixels further in could look like one.
fn avif_size(head: &[u8]) -> Option<(u32, u32)> {
    let boxes = &head[..head.len().min(64 * 1024)];
    let number = |at: usize| Some(u32::from_be_bytes(boxes.get(at..at + 4)?.try_into().ok()?));
    (0..boxes.len())
        .filter(|at| boxes[*at..].starts_with(b"ispe"))
        // The name, then four bytes of version and flags.
        .filter_map(|at| Some((number(at + 8)?, number(at + 12)?)))
        .max_by_key(|(w, h)| u64::from(*w) * u64::from(*h))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The start of a file of each kind, 8,001 by 8,000 pixels, up to where its size is known.
    fn heads() -> Vec<(&'static str, Vec<u8>)> {
        let join = |parts: &[&[u8]]| parts.concat();
        // A preview and colour data fill a megabyte before the size.
        let filler = join(&[&[0xFF, 0xE2, 0xFF, 0xFF], &vec![0; 0xFFFD]]).repeat(16);
        let frame = [0xFF, 0xC0, 0, 11, 8, 0x1F, 0x40, 0x1F, 0x41, 1, 1, 0x11, 0];
        let scan = [0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0];
        let tile = b"\0\0\0\x14ispe\0\0\0\0\0\0\x02\0\0\0\x02\0";
        vec![
            (
                "png",
                join(&[
                    b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x1F\x41\0\0\x1F\x40\x01\0\0\0\0\xC1H\xFBg",
                    b"\0\0\0\0IDAT",
                ]),
            ),
            ("jpg", join(&[&[0xFF, 0xD8], &filler, &frame, &scan])),
            ("gif", b"GIF89a\x41\x1F\x40\x1F\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02".to_vec()),
            ("bmp", {
                let sizes = join(&[&8_001_i32.to_le_bytes(), &8_000_i32.to_le_bytes()]);
                join(&[b"BM\0\0\0\0\0\0\0\0\x36\0\0\0\x28\0\0\0", &sizes, &[1, 0, 24, 0], &[0; 24]])
            }),
            ("webp", {
                let sizes = (8_000_u32 + (7_999 << 14)).to_le_bytes();
                join(&[b"RIFF\x14\0\0\0WEBPVP8L\x08\0\0\0\x2F", &sizes, &[0; 3]])
            }),
            ("webp with more in it", {
                let sizes = [0x40, 0x1F, 0, 0x3F, 0x1F, 0];
                // The picture after it runs on past the head.
                join(&[b"RIFF\0\0\0\x02WEBPVP8X\x0A\0\0\0\x08\0\0\0", &sizes, b"VP8 \0\0\0\x01", &[0; 40]])
            }),
            (
                "avif",
                join(&[
                    b"\0\0\0\x10ftypavif\0\0\0\0",
                    tile,
                    b"\0\0\0\x14ispe\0\0\0\0\0\0\x1F\x41\0\0\x1F\x40",
                    tile,
                ]),
            ),
        ]
    }

    #[test]
    fn the_size_of_every_kind_of_picture_is_read_from_its_head() {
        for (kind, head) in heads() {
            assert_eq!(size(&head), Some((8_001, 8_000)), "{kind}");
        }
    }

    #[test]
    fn a_picture_whose_size_cannot_be_read_is_not_too_big() {
        let dir = tempfile::tempdir().unwrap();
        for bytes in [&b""[..], b"\0\0\0\x10ftypavif", b"\0\0\0\x14ftypispe\0\0", b"<svg width='99999'/>"] {
            let path = dir.path().join("a");
            std::fs::write(&path, bytes).unwrap();
            assert!(!too_many_pixels(&path), "{bytes:?}");
        }
    }
}
