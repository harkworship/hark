//! Pictures for a request: read from the media folder, shrunk to a thumbnail
//! and encoded as JPEG. A 384 px picture costs about 110 input tokens, which
//! is enough for the model to tell a crowd from a landscape.

use std::path::{Path, PathBuf};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, RgbImage};
use serde::Deserialize;

/// The long side of a thumbnail, px.
pub const THUMB: u32 = 384;
pub const JPEG_QUALITY: u8 = 70;
/// Pictures past this go as text only, so a 120-photo deck doesn't cost 120 images.
pub const MAX_PICTURES: usize = 40;

/// A picture the webview wants the model to see. `src` is a media ref like
/// `deck-media/<hash>.<ext>`.
#[derive(Debug, Clone, Deserialize)]
pub struct PictureRef {
    pub id: String,
    pub src: String,
}

/// What goes into the request for one picture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Picture {
    /// A JPEG thumbnail.
    Image { id: String, jpeg: Vec<u8> },
    /// No image: the id, the size when known, and why.
    Text { id: String, note: String },
}

/// Resolve a media ref inside the data folder. Refs with a different shape
/// are refused, so a crafted ref can't read files outside `deck-media/`.
fn resolve(data_dir: &Path, src: &str) -> Option<PathBuf> {
    let name = src.strip_prefix("deck-media/")?;
    let ok = !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.contains("..");
    ok.then(|| data_dir.join("deck-media").join(name))
}

/// Alpha goes onto white, since JPEG has none and black would hide dark logos.
fn flatten(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let mut out = RgbImage::new(rgba.width(), rgba.height());
    for (x, y, p) in rgba.enumerate_pixels() {
        let a = u32::from(p[3]);
        let mix = |c: u8| u8::try_from((u32::from(c) * a + 255 * (255 - a)) / 255).unwrap_or(255);
        out.put_pixel(x, y, image::Rgb([mix(p[0]), mix(p[1]), mix(p[2])]));
    }
    out
}

/// Scale to fit `THUMB` on the long side, never up, and encode.
fn thumbnail(img: &DynamicImage) -> Option<Vec<u8>> {
    let (w, h) = (img.width(), img.height());
    let long = w.max(h);
    let small = if long > THUMB {
        let fit = |side: u32| {
            let n = (u64::from(side) * u64::from(THUMB) + u64::from(long) / 2) / u64::from(long);
            u32::try_from(n).unwrap_or(THUMB).max(1)
        };
        let (nw, nh) = (fit(w), fit(h));
        img.resize_exact(nw, nh, FilterType::Triangle)
    } else {
        img.clone()
    };
    let mut buf = Vec::with_capacity(16 * 1024);
    JpegEncoder::new_with_quality(&mut buf, JPEG_QUALITY)
        .encode_image(&flatten(&small))
        .ok()?;
    Some(buf)
}

fn size_note(path: &Path) -> String {
    match image::image_dimensions(path) {
        Ok((w, h)) => format!("{w}x{h}"),
        Err(_) => "size unknown".to_string(),
    }
}

fn one(data_dir: &Path, r: &PictureRef, show: bool) -> Picture {
    let text = |note: String| Picture::Text {
        id: r.id.clone(),
        note,
    };
    let Some(path) = resolve(data_dir, &r.src) else {
        return text("not available".into());
    };
    if !show {
        return text(format!("not shown, {}", size_note(&path)));
    }
    let decoded = ImageReader::open(&path)
        .and_then(ImageReader::with_guessed_format)
        .ok()
        .and_then(|rd| rd.decode().ok());
    match decoded {
        Some(img) => match thumbnail(&img) {
            Some(jpeg) => Picture::Image {
                id: r.id.clone(),
                jpeg,
            },
            None => text("not available".into()),
        },
        // A video, or a file that isn't a picture.
        None => text("no preview available".into()),
    }
}

/// Read the pictures. Blocking work: call it from a blocking thread.
pub fn prepare(data_dir: &Path, refs: &[PictureRef]) -> Vec<Picture> {
    refs.iter()
        .enumerate()
        .map(|(i, r)| one(data_dir, r, i < MAX_PICTURES))
        .collect()
}

/// The JPEG's own size, for tests.
#[cfg(test)]
pub(crate) fn jpeg_size(bytes: &[u8]) -> (u32, u32) {
    ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .unwrap()
        .into_dimensions()
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn scratch(name: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "hark-claude-{name}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(dir.join("deck-media")).unwrap();
        dir
    }

    fn write_png(dir: &Path, name: &str, w: u32, h: u32, alpha: u8) {
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba([200, 30, 30, alpha]));
        img.save(dir.join("deck-media").join(name)).unwrap();
    }

    #[test]
    fn refs_stay_inside_deck_media() {
        let d = Path::new("/data");
        assert_eq!(
            resolve(d, "deck-media/ab12.jpg"),
            Some(PathBuf::from("/data/deck-media/ab12.jpg"))
        );
        assert_eq!(resolve(d, "deck-media/../secret"), None);
        assert_eq!(resolve(d, "deck-media/a/b.jpg"), None);
        assert_eq!(resolve(d, "deck-media/..\\x"), None);
        assert_eq!(resolve(d, "/etc/passwd"), None);
        assert_eq!(resolve(d, "data:image/png;base64,AAAA"), None);
        assert_eq!(resolve(d, "deck-media/"), None);
        assert_eq!(resolve(d, "media/ab12.jpg"), None);
    }

    #[test]
    fn a_big_picture_shrinks_to_384_on_its_long_side() {
        let dir = scratch("big");
        write_png(&dir, "a.png", 1600, 900, 255);
        let out = prepare(
            &dir,
            &[PictureRef {
                id: "I1".into(),
                src: "deck-media/a.png".into(),
            }],
        );
        let Picture::Image { jpeg, .. } = &out[0] else {
            panic!("{out:?}")
        };
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        assert_eq!(jpeg_size(jpeg), (384, 216));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_small_picture_is_not_scaled_up() {
        let dir = scratch("small");
        write_png(&dir, "a.png", 100, 300, 255);
        let out = prepare(
            &dir,
            &[PictureRef {
                id: "I1".into(),
                src: "deck-media/a.png".into(),
            }],
        );
        let Picture::Image { jpeg, .. } = &out[0] else {
            panic!("{out:?}")
        };
        assert_eq!(jpeg_size(jpeg), (100, 300));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn transparent_pixels_land_on_white() {
        let dir = scratch("alpha");
        write_png(&dir, "a.png", 8, 8, 0);
        let out = prepare(
            &dir,
            &[PictureRef {
                id: "I1".into(),
                src: "deck-media/a.png".into(),
            }],
        );
        let Picture::Image { jpeg, .. } = &out[0] else {
            panic!("{out:?}")
        };
        let img = image::load_from_memory(jpeg).unwrap().to_rgb8();
        let p = img.get_pixel(4, 4);
        assert!(p.0.iter().all(|c| *c > 240), "{p:?}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn past_forty_pictures_go_as_text_with_their_size() {
        let dir = scratch("cap");
        write_png(&dir, "a.png", 64, 48, 255);
        let refs: Vec<PictureRef> = (1..=45)
            .map(|i| PictureRef {
                id: format!("I{i}"),
                src: "deck-media/a.png".into(),
            })
            .collect();
        let out = prepare(&dir, &refs);
        assert_eq!(
            out.iter()
                .filter(|p| matches!(p, Picture::Image { .. }))
                .count(),
            MAX_PICTURES
        );
        assert_eq!(
            out[40],
            Picture::Text {
                id: "I41".into(),
                note: "not shown, 64x48".into()
            }
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_missing_file_or_a_video_is_text_only() {
        let dir = scratch("missing");
        std::fs::write(dir.join("deck-media").join("v.mp4"), b"not a picture").unwrap();
        let out = prepare(
            &dir,
            &[
                PictureRef {
                    id: "I1".into(),
                    src: "deck-media/none.png".into(),
                },
                PictureRef {
                    id: "I2".into(),
                    src: "deck-media/v.mp4".into(),
                },
                PictureRef {
                    id: "I3".into(),
                    src: "../x.png".into(),
                },
            ],
        );
        assert!(
            out.iter().all(|p| matches!(p, Picture::Text { .. })),
            "{out:?}"
        );
        std::fs::remove_dir_all(dir).ok();
    }
}
