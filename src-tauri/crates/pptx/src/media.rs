//! Media: collect what slides use, re-encode it once, write it by content hash.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::io::Cursor;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::imageops::FilterType;
use image::{AnimationDecoder, DynamicImage, ExtendedColorType, ImageEncoder, ImageReader};
use rayon::prelude::*;
use sha2::{Digest, Sha256};

use crate::emf::{emf_to_svg, wmf_to_svg};
use crate::pkg::{Package, MAX_PIXELS};
use crate::svg_clean::clean_svg;

const PLACEHOLDER: &str = "@m:";

pub(crate) struct Req {
    pub path: String,
    /// Visible part as fractions x, y, w, h. Baked into the file when set.
    pub crop: Option<[f64; 4]>,
    /// Two colours the picture is recoloured between, dark to light. Baked in when set.
    pub duotone: Option<[[u8; 3]; 2]>,
    pub raw: bool,
    pub max_w: f64,
    pub max_h: f64,
}

#[derive(Default)]
pub(crate) struct MediaTable {
    reqs: Mutex<HashMap<String, Req>>,
}

impl MediaTable {
    pub(crate) fn image(&self, path: &str, crop: Option<[f64; 4]>, w: f64, h: f64) -> String {
        self.image_duotone(path, crop, None, w, h)
    }

    /// Like `image`, recoloured between two colours the way a `a:duotone` asks.
    pub(crate) fn image_duotone(
        &self,
        path: &str,
        crop: Option<[f64; 4]>,
        duotone: Option<[[u8; 3]; 2]>,
        w: f64,
        h: f64,
    ) -> String {
        let mut key = match crop {
            Some(c) => format!(
                "{PLACEHOLDER}img:{path}#{:.4},{:.4},{:.4},{:.4}",
                c[0], c[1], c[2], c[3]
            ),
            None => format!("{PLACEHOLDER}img:{path}"),
        };
        if let Some(d) = duotone {
            key.push('~');
            for v in d.as_flattened() {
                let _ = write!(key, "{v:02x}");
            }
        }
        let req = Req {
            path: path.to_string(),
            crop,
            duotone,
            raw: false,
            max_w: w,
            max_h: h,
        };
        self.want(key, req)
    }

    pub(crate) fn raw(&self, path: &str) -> String {
        let req = Req {
            path: path.to_string(),
            crop: None,
            duotone: None,
            raw: true,
            max_w: 0.0,
            max_h: 0.0,
        };
        self.want(format!("{PLACEHOLDER}raw:{path}"), req)
    }

    /// Notes one use of a file, and keeps the largest size it's used at.
    fn want(&self, key: String, req: Req) -> String {
        if let Ok(mut m) = self.reqs.lock() {
            let (w, h) = (req.max_w, req.max_h);
            let e = m.entry(key.clone()).or_insert(req);
            e.max_w = e.max_w.max(w);
            e.max_h = e.max_h.max(h);
        }
        key
    }

    pub(crate) fn take(self) -> HashMap<String, Req> {
        self.reqs.into_inner().unwrap_or_default()
    }
}

pub(crate) struct Resolved {
    pub rel: String,
    pub natural: Option<(u32, u32)>,
    /// A drawing Hark couldn't draw every part of.
    pub partial: bool,
}

static TMP: AtomicU64 = AtomicU64::new(0);

pub(crate) fn hash16(bytes: &[u8]) -> String {
    hex16(&Sha256::digest(bytes))
}

/// The first 8 bytes of a digest as 16 hex digits.
pub(crate) fn hex16(d: &[u8]) -> String {
    d.iter().take(8).fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// A name to write `name` under until it is whole. No two are the same, since two decks can
/// bring in the same picture at once.
fn tmp_name(name: &str) -> String {
    format!("{name}.tmp{}-{}", std::process::id(), TMP.fetch_add(1, Ordering::Relaxed))
}

/// Write `bytes` into `dir` under their content hash unless that file exists. Returns the file name.
pub(crate) fn write_hashed(dir: &Path, bytes: &[u8], ext: &str) -> std::io::Result<String> {
    let name = format!("{}.{ext}", hash16(bytes));
    let target = dir.join(&name);
    // One cut short, by a full disk or a power cut, is written again.
    if std::fs::metadata(&target).is_ok_and(|m| m.len() == bytes.len() as u64) {
        return Ok(name);
    }
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(tmp_name(&name));
    let stored = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, &target));
    if stored.is_err() {
        // Half a picture would only take up more of a full disk.
        let _ = std::fs::remove_file(&tmp);
    }
    stored.map(|()| name)
}

/// Sound and video extensions kept as they are. Anything else is stored as
/// `.bin`, so a sound part that is really an SVG or a web page can't land in
/// deck-media under a name the webview would open as one.
const RAW_EXTS: [&str; 19] = [
    "mp4", "webm", "mov", "m4v", "mkv", "ogv", "wmv", "avi", "mpg", "mpeg", "mp3", "wav", "m4a",
    "aac", "ogg", "oga", "opus", "flac", "wma",
];

/// The extension a sound or video file is stored under.
fn store_ext(path: &str) -> String {
    let ext = ext_of(path);
    if RAW_EXTS.contains(&ext.as_str()) {
        ext
    } else {
        "bin".into()
    }
}

pub(crate) fn ext_of(path: &str) -> String {
    path.rsplit_once('.')
        .map_or(String::new(), |(_, e)| e.to_ascii_lowercase())
}

/// Where each request ended up, or why it didn't.
pub(crate) type Stored = HashMap<String, Result<Resolved, String>>;

pub(crate) struct Media {
    pub files: Stored,
    /// The size of all the files together, each counted once.
    pub bytes: u64,
}

/// Gets every requested file ready and writes it to `media_dir`. A file that can't be
/// read is noted and left out.
///
/// # Errors
/// When a file can't be written: the disk is full, or the folder is read-only.
pub(crate) fn process(
    pkg: &Package,
    reqs: HashMap<String, Req>,
    media_dir: &Path,
    prefix: &str,
) -> std::io::Result<Media> {
    std::fs::create_dir_all(media_dir)?;
    // The outer error stops the import. The inner one only loses that one file.
    let store = |req: &Req| -> std::io::Result<Result<(Resolved, u64), String>> {
        let ready = match prepare(pkg, req) {
            Ok(ready) => ready,
            Err(why) => return Ok(Err(why)),
        };
        let name = write_hashed(media_dir, &ready.bytes, &ready.ext)?;
        let file = Resolved {
            rel: format!("{prefix}/{name}"),
            natural: ready.natural,
            partial: ready.partial,
        };
        Ok(Ok((file, ready.bytes.len() as u64)))
    };
    let results: Vec<_> = reqs
        .into_par_iter()
        .map(|(key, req)| (key, store(&req)))
        .collect();

    let mut media = Media {
        files: HashMap::new(),
        bytes: 0,
    };
    let mut counted = HashSet::new();
    for (key, result) in results {
        let file = result?.map(|(file, size)| {
            if counted.insert(file.rel.clone()) {
                media.bytes += size;
            }
            file
        });
        media.files.insert(key, file);
    }
    Ok(media)
}

/// One file as it will be stored.
fn prepare(pkg: &Package, req: &Req) -> Result<Prepared, String> {
    let bytes = pkg.read(&req.path).ok_or("missing from the file")?;
    if req.raw {
        return Ok(Prepared {
            bytes,
            ext: store_ext(&req.path),
            natural: None,
            partial: false,
        });
    }
    // A decoder bug on one odd picture loses that picture, not the deck.
    catch_unwind(AssertUnwindSafe(|| prepare_image(&bytes, &req.path, req)))
        .unwrap_or_else(|_| Err("couldn't be decoded".to_string()))
}

struct Prepared {
    bytes: Vec<u8>,
    ext: String,
    natural: Option<(u32, u32)>,
    partial: bool,
}

fn dims(bytes: &[u8]) -> Option<(u32, u32)> {
    ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()
}

fn is_animated_gif(bytes: &[u8]) -> bool {
    image::codecs::gif::GifDecoder::new(Cursor::new(bytes))
        .is_ok_and(|d| d.into_frames().take(2).count() > 1)
}

/// The name a picture keeps when its own bytes are stored. `None` for a kind Hark always converts.
fn kept_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "webp" => Some("webp"),
        "gif" => Some("gif"),
        _ => None,
    }
}

/// A picture ready to store: a drawing as clean SVG, anything else no bigger than its
/// largest use needs.
fn prepare_image(bytes: &[u8], path: &str, req: &Req) -> Result<Prepared, String> {
    let ext = ext_of(path);
    let (svg, complete) = match ext.as_str() {
        // A compressed SVG can't be checked, and is rare enough to skip.
        "svgz" => return Err("compressed SVG isn't supported".into()),
        "svg" => (clean_svg(bytes)?, true),
        "emf" | "wmf" => metafile_svg(bytes, ext == "wmf").ok_or("metafile can't be drawn")?,
        _ => return prepare_bitmap(bytes, &ext, req),
    };
    Ok(Prepared {
        bytes: svg,
        ext: "svg".into(),
        natural: None,
        partial: !complete,
    })
}

/// An SVG drawn from an EMF or WMF file, and whether every part of it was drawn.
fn metafile_svg(bytes: &[u8], is_wmf: bool) -> Option<(Vec<u8>, bool)> {
    let drawn = if is_wmf {
        wmf_to_svg(bytes)
    } else {
        emf_to_svg(bytes)
    }?;
    Some((drawn.svg.into_bytes(), drawn.complete))
}

fn prepare_bitmap(bytes: &[u8], ext: &str, req: &Req) -> Result<Prepared, String> {
    let (w, h) = dims(bytes).ok_or("unreadable picture")?;
    if u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err("picture is over 64 megapixels".into());
    }
    let as_it_is = |ext: &str| {
        Ok(Prepared {
            bytes: bytes.to_vec(),
            ext: ext.into(),
            natural: Some((w, h)),
            partial: false,
        })
    };
    if ext == "gif" && is_animated_gif(bytes) {
        return as_it_is("gif");
    }
    let scale = scale_for(req, w, h);
    let resize = scale < 0.95;
    // The file's own bytes will do when nothing about the picture changes.
    let changed = resize || req.crop.is_some() || req.duotone.is_some();
    let own = kept_ext(ext).filter(|_| !changed);
    if let Some(ext) = own {
        let small = if ext == "jpg" { 64 * 1024 } else { 16 * 1024 };
        if bytes.len() < small {
            return as_it_is(ext);
        }
    }

    let mut img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    if let Some(part) = req.crop {
        img = cropped(&img, part);
    }
    if resize {
        let side = |px: u32| ((f64::from(px) * scale).round() as u32).max(1);
        img = img.resize_exact(
            side(img.width()),
            side(img.height()),
            FilterType::CatmullRom,
        );
    }
    if let Some(colours) = req.duotone {
        img = DynamicImage::ImageRgba8(duotone(img.to_rgba8(), colours));
    }
    let (encoded, new_ext) = encode(&img, kept_ext(ext) == Some("jpg"))?;
    match own {
        Some(ext) if encoded.len() >= bytes.len() => as_it_is(ext),
        _ => Ok(Prepared {
            bytes: encoded,
            ext: new_ext.into(),
            natural: Some((img.width(), img.height())),
            partial: false,
        }),
    }
}

/// How much to shrink a `w` by `h` picture: enough pixels for twice its largest size on the
/// slide, and at most 3840 along its longer visible side. Never above 1.
fn scale_for(req: &Req, w: u32, h: u32) -> f64 {
    let (w, h) = (f64::from(w), f64::from(h));
    let (vis_w, vis_h) = req.crop.map_or((w, h), |c| (w * c[2], h * c[3]));
    let want = (2.0 * req.max_w.max(1.0) / vis_w).max(2.0 * req.max_h.max(1.0) / vis_h);
    let long_cap = 3840.0 / vis_w.max(vis_h);
    want.min(long_cap).min(1.0)
}

/// The part of a picture that shows, given as shares of it: x, y, width and height.
fn cropped(img: &DynamicImage, part: [f64; 4]) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    let px = |share: f64, side: u32| (share * f64::from(side)).round() as u32;
    let (x, y) = (px(part[0], w), px(part[1], h));
    let cut_w = px(part[2], w).clamp(1, w.saturating_sub(x).max(1));
    let cut_h = px(part[3], h).clamp(1, h.saturating_sub(y).max(1));
    img.crop_imm(x.min(w - 1), y.min(h - 1), cut_w, cut_h)
}

/// Recolours a picture by its brightness: black becomes `lo`, white `hi`, alpha stays.
fn duotone(mut img: image::RgbaImage, [lo, hi]: [[u8; 3]; 2]) -> image::RgbaImage {
    for p in img.pixels_mut() {
        let [r, g, b, _] = p.0;
        let l = (0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)) / 255.0;
        for i in 0..3 {
            let (a, z) = (f64::from(lo[i]), f64::from(hi[i]));
            p.0[i] = (a + (z - a) * l).round().clamp(0.0, 255.0) as u8;
        }
    }
    img
}

/// Opaque pictures with many colours become JPEG, the rest lossless WebP. A `photo`
/// (one that came as a JPEG) stays JPEG while it's opaque: a recoloured photo can
/// come down to 256 colours and would grow several times over as WebP.
fn encode(img: &DynamicImage, photo: bool) -> Result<(Vec<u8>, &'static str), String> {
    let rgba = img.to_rgba8();
    let mut transparent = false;
    let mut colours = HashSet::new();
    let mut many = false;
    for p in rgba.pixels() {
        if p.0[3] < 255 {
            transparent = true;
            break;
        }
        if !many {
            colours.insert(u32::from_le_bytes(p.0));
            if colours.len() > 256 {
                many = true;
            }
        }
    }
    let mut out = Vec::new();
    if transparent || (!many && !photo) {
        WebPEncoder::new_lossless(&mut out)
            .write_image(
                rgba.as_raw(),
                rgba.width(),
                rgba.height(),
                ExtendedColorType::Rgba8,
            )
            .map_err(|e| e.to_string())?;
        Ok((out, "webp"))
    } else {
        let rgb = img.to_rgb8();
        JpegEncoder::new_with_quality(&mut out, 82)
            .write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                ExtendedColorType::Rgb8,
            )
            .map_err(|e| e.to_string())?;
        Ok((out, "jpg"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb, Rgba};

    fn photo(w: u32, h: u32) -> DynamicImage {
        DynamicImage::ImageRgb8(ImageBuffer::from_fn(w, h, |x, y| {
            Rgb([
                (x * 7 % 256) as u8,
                (y * 5 % 256) as u8,
                ((x + y) * 3 % 256) as u8,
            ])
        }))
    }

    #[test]
    fn two_decks_never_write_a_picture_under_the_same_unfinished_name() {
        assert_ne!(tmp_name("a.png"), tmp_name("a.png"));
    }

    #[test]
    fn photo_becomes_jpeg_and_flat_art_becomes_webp() {
        let (_, ext) = encode(&photo(200, 200), false).unwrap();
        assert_eq!(ext, "jpg");
        let flat = DynamicImage::ImageRgb8(ImageBuffer::from_pixel(64, 64, Rgb([10, 20, 30])));
        assert_eq!(encode(&flat, false).unwrap().1, "webp");
        // A recoloured JPEG has few colours but is still a photo.
        assert_eq!(encode(&flat, true).unwrap().1, "jpg");
        let alpha = DynamicImage::ImageRgba8(ImageBuffer::from_pixel(8, 8, Rgba([1, 2, 3, 100])));
        assert_eq!(encode(&alpha, true).unwrap().1, "webp");
    }

    fn png_of(img: &DynamicImage) -> Vec<u8> {
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .unwrap();
        out
    }

    #[test]
    fn big_photo_is_resized_and_smaller() {
        let png = png_of(&photo(1200, 800));
        let req = Req {
            path: "a.png".into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 300.0,
            max_h: 200.0,
        };
        let p = prepare_image(&png, "a.png", &req).unwrap();
        assert_eq!(p.ext, "jpg");
        let (w, _) = p.natural.unwrap();
        assert_eq!(w, 600);
        assert!(p.bytes.len() < png.len());
    }

    #[test]
    fn a_very_thin_picture_keeps_at_least_one_row() {
        let req = Req {
            path: "a.png".into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 9000.0,
            max_h: 1.0,
        };
        let p = prepare_image(&png_of(&photo(12_000, 1)), "a.png", &req).unwrap();
        assert_eq!(p.natural, Some((3840, 1)));
    }

    #[test]
    fn crop_is_baked_in() {
        let png = png_of(&photo(400, 400));
        let req = Req {
            path: "a.png".into(),
            crop: Some([0.0, 0.0, 0.5, 0.5]),
            duotone: None,
            raw: false,
            max_w: 400.0,
            max_h: 400.0,
        };
        let p = prepare_image(&png, "a.png", &req).unwrap();
        assert_eq!(p.natural, Some((200, 200)));
    }

    #[test]
    fn duotone_is_baked_in() {
        let mut img = image::RgbaImage::new(2, 1);
        img.put_pixel(0, 0, image::Rgba([0, 0, 0, 255]));
        img.put_pixel(1, 0, image::Rgba([255, 255, 255, 128]));
        let png = png_of(&DynamicImage::ImageRgba8(img));
        let req = Req {
            path: "a.png".into(),
            crop: None,
            duotone: Some([[10, 20, 60], [100, 150, 250]]),
            raw: false,
            max_w: 2.0,
            max_h: 1.0,
        };
        let p = prepare_image(&png, "a.png", &req).unwrap();
        let out = image::load_from_memory(&p.bytes).unwrap().to_rgba8();
        assert_eq!(out.get_pixel(0, 0).0, [10, 20, 60, 255]);
        assert_eq!(out.get_pixel(1, 0).0, [100, 150, 250, 128]);
    }

    #[test]
    fn same_bytes_are_written_once() {
        let dir = std::env::temp_dir().join(format!("hark-media-test-{}", std::process::id()));
        let a = write_hashed(&dir, b"hello", "bin").unwrap();
        let b = write_hashed(&dir, b"hello", "bin").unwrap();
        assert_eq!(a, b);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        assert_eq!(a.len(), 16 + 4);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn svg_is_copied() {
        let req = Req {
            path: "a.svg".into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 10.0,
            max_h: 10.0,
        };
        let p = prepare_image(b"<svg/>", "a.svg", &req).unwrap();
        assert_eq!(p.ext, "svg");
        assert_eq!(p.bytes, b"<svg/>");
    }

    fn as_named(bytes: &[u8], path: &str) -> Result<Prepared, String> {
        let req = Req {
            path: path.into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 100.0,
            max_h: 100.0,
        };
        prepare_image(bytes, path, &req)
    }

    #[test]
    fn a_small_picture_nothing_changes_keeps_its_own_file() {
        let as_file = |format| {
            let mut out = Vec::new();
            photo(8, 8).write_to(&mut Cursor::new(&mut out), format).unwrap();
            out
        };
        let png = as_file(image::ImageFormat::Png);
        let jpg = as_file(image::ImageFormat::Jpeg);
        for (path, bytes, ext) in [
            ("a.png", &png, "png"),
            ("a.PNG", &png, "png"),
            ("a.jpg", &jpg, "jpg"),
            ("a.jpeg", &jpg, "jpg"),
        ] {
            let kept = as_named(bytes, path).unwrap();
            assert_eq!((kept.ext.as_str(), &kept.bytes), (ext, bytes), "{path}");
        }
        // The window can't show every kind, so the others are stored as one it can.
        let bmp = as_file(image::ImageFormat::Bmp);
        assert_eq!(as_named(&bmp, "a.bmp").unwrap().ext, "webp");
        assert!(as_named(b"<svg/>", "a.svgz").is_err());
        assert!(as_named(b"not a picture", "a.png").is_err());
    }

    #[test]
    fn a_moving_gif_keeps_moving() {
        let gif = |frames: usize| {
            let mut out = Vec::new();
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut out);
            for shade in 0..frames {
                let picture = image::RgbaImage::from_pixel(400, 400, Rgba([shade as u8 * 90, 0, 0, 255]));
                encoder.encode_frame(image::Frame::new(picture)).unwrap();
            }
            drop(encoder);
            out
        };
        let moving = as_named(&gif(3), "a.gif").unwrap();
        assert_eq!((moving.ext.as_str(), moving.bytes), ("gif", gif(3)));
        // A still one is made smaller like any other picture.
        assert_eq!(as_named(&gif(1), "a.gif").unwrap().natural, Some((200, 200)));
    }

    #[test]
    fn only_sound_and_video_keep_the_name_the_file_gave_them() {
        for ext in [
            "mp4", "webm", "mov", "m4v", "mkv", "ogv", "wmv", "avi", "mpg", "mpeg", "mp3", "wav", "m4a", "aac",
            "ogg", "oga", "opus", "flac", "wma",
        ] {
            assert_eq!(store_ext(&format!("ppt/media/m1.{}", ext.to_uppercase())), ext);
        }
        for path in ["m1.html", "m1.svg", "m1.js", "m1.mp4.exe", "m1"] {
            assert_eq!(store_ext(path), "bin", "{path}");
        }
    }

    #[test]
    fn pictures_over_64_megapixels_are_refused_before_they_are_opened() {
        let req = Req {
            path: "a.bmp".into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 10.0,
            max_h: 10.0,
        };
        // Only the start of a bitmap, so opening it would fail with another reason.
        let refused = |w: u32| {
            let mut bmp = b"BM\0\0\0\0\0\0\0\0\x36\0\0\0\x28\0\0\0".to_vec();
            bmp.extend([w, 8_000].into_iter().flat_map(u32::to_le_bytes));
            bmp.extend([1, 0, 24, 0]);
            bmp.resize(54, 0);
            prepare_image(&bmp, "a.bmp", &req).err().is_some_and(|why| why.contains("64 megapixels"))
        };
        assert!(refused(8_001));
        assert!(!refused(8_000));
    }
}
