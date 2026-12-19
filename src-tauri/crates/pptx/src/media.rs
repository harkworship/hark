//! Media: collect what slides use, re-encode it once, write it by content hash.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::imageops::FilterType;
use image::{AnimationDecoder, DynamicImage, ExtendedColorType, ImageEncoder, ImageReader};
use rayon::prelude::*;
use sha2::{Digest, Sha256};

use crate::geom_glue;
use crate::pkg::{Package, MAX_PIXELS};

pub(crate) const PLACEHOLDER: &str = "@m:";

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
                key += &format!("{v:02x}");
            }
        }
        if let Ok(mut m) = self.reqs.lock() {
            let e = m.entry(key.clone()).or_insert(Req {
                path: path.to_string(),
                crop,
                duotone,
                raw: false,
                max_w: 0.0,
                max_h: 0.0,
            });
            e.max_w = e.max_w.max(w);
            e.max_h = e.max_h.max(h);
        }
        key
    }

    pub(crate) fn raw(&self, path: &str) -> String {
        let key = format!("{PLACEHOLDER}raw:{path}");
        if let Ok(mut m) = self.reqs.lock() {
            m.entry(key.clone()).or_insert(Req {
                path: path.to_string(),
                crop: None,
                duotone: None,
                raw: true,
                max_w: 0.0,
                max_h: 0.0,
            });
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
}

#[derive(Default)]
pub(crate) struct MediaStats {
    pub output_bytes: u64,
    /// The first write that failed (disk full, read-only folder, a locked file).
    pub storage: Option<String>,
}

static TMP: AtomicU64 = AtomicU64::new(0);

pub(crate) fn hash16(bytes: &[u8]) -> String {
    hex16(&Sha256::digest(bytes))
}

/// The first 8 bytes of a digest as 16 hex digits.
pub(crate) fn hex16(d: &[u8]) -> String {
    d.iter().take(8).fold(String::new(), |mut s, b| {
        s.push_str(&format!("{b:02x}"));
        s
    })
}

/// Write `bytes` into `dir` under their content hash unless that file exists. Returns the file name.
pub(crate) fn write_hashed(dir: &Path, bytes: &[u8], ext: &str) -> Result<String, String> {
    let name = format!("{}.{ext}", hash16(bytes));
    let target = dir.join(&name);
    if target.exists() {
        return Ok(name);
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(
        "{name}.tmp{}-{}",
        std::process::id(),
        TMP.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(name)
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

pub(crate) fn process(
    pkg: &Package,
    reqs: HashMap<String, Req>,
    media_dir: &Path,
    prefix: &str,
) -> (HashMap<String, Result<Resolved, String>>, MediaStats) {
    let results: Vec<(String, Result<(Resolved, u64), Fail>)> = reqs
        .par_iter()
        .map(|(key, req)| {
            let out = pkg
                .read(&req.path)
                .ok_or_else(|| Fail::Bad("missing from the file".to_string()))
                .and_then(|bytes| {
                    let prepared = if req.raw {
                        Prepared {
                            bytes,
                            ext: store_ext(&req.path),
                            natural: None,
                        }
                    } else {
                        // A decoder bug on one odd picture loses that picture, not the deck.
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            prepare_image(&bytes, &req.path, req)
                        }))
                        .unwrap_or_else(|_| Err("couldn't be decoded".to_string()))
                        .map_err(Fail::Bad)?
                    };
                    let size = prepared.bytes.len() as u64;
                    let name = write_hashed(media_dir, &prepared.bytes, &prepared.ext)
                        .map_err(Fail::Storage)?;
                    Ok((
                        Resolved {
                            rel: format!("{prefix}/{name}"),
                            natural: prepared.natural,
                        },
                        size,
                    ))
                });
            (key.clone(), out)
        })
        .collect();

    let mut map = HashMap::new();
    let mut output_bytes = 0;
    let mut storage = None;
    let mut counted: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (key, res) in results {
        match res {
            Ok((r, size)) => {
                if counted.insert(r.rel.clone()) {
                    output_bytes += size;
                }
                map.insert(key, Ok(r));
            }
            Err(Fail::Bad(e)) => {
                map.insert(key, Err(e));
            }
            Err(Fail::Storage(e)) => {
                storage.get_or_insert(e.clone());
                map.insert(key, Err(e));
            }
        }
    }
    (map, MediaStats { output_bytes, storage })
}

/// Why a picture or sound didn't make it. A bad or missing part only loses
/// that one item; a failed write means the import itself failed.
enum Fail {
    Bad(String),
    Storage(String),
}

struct Prepared {
    bytes: Vec<u8>,
    ext: String,
    natural: Option<(u32, u32)>,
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
        .map(|d| d.into_frames().take(2).count() > 1)
        .unwrap_or(false)
}

fn prepare_image(bytes: &[u8], path: &str, req: &Req) -> Result<Prepared, String> {
    let ext = ext_of(path);
    match ext.as_str() {
        // A compressed SVG can't be checked, and is rare enough to skip.
        "svgz" => return Err("compressed SVG isn't supported".into()),
        "svg" => {
            return Ok(Prepared {
                bytes: crate::svg_clean::clean_svg(bytes)?,
                ext: "svg".into(),
                natural: None,
            })
        }
        "emf" | "wmf" => {
            let svg = geom_glue::emf_to_svg(bytes, ext == "wmf")
                .ok_or_else(|| "metafile can't be drawn".to_string())?;
            return Ok(Prepared {
                bytes: svg,
                ext: "svg".into(),
                natural: None,
            });
        }
        _ => {}
    }
    let (iw, ih) = dims(bytes).ok_or_else(|| "unreadable picture".to_string())?;
    if u64::from(iw) * u64::from(ih) > MAX_PIXELS {
        return Err("picture is over 64 megapixels".into());
    }
    if ext == "gif" && is_animated_gif(bytes) {
        return Ok(Prepared {
            bytes: bytes.to_vec(),
            ext: "gif".into(),
            natural: Some((iw, ih)),
        });
    }

    // What the largest use of this picture needs.
    let (disp_w, disp_h) = (req.max_w.max(1.0), req.max_h.max(1.0));
    let (full_w, full_h) = (f64::from(iw), f64::from(ih));
    let (vis_w, vis_h) = req
        .crop
        .map_or((full_w, full_h), |c| (full_w * c[2], full_h * c[3]));
    let want = (2.0 * disp_w / vis_w).max(2.0 * disp_h / vis_h);
    let long_cap = 3840.0 / vis_w.max(vis_h);
    let scale = want.min(long_cap).min(1.0);
    let resize = scale < 0.95;
    let bake = req.crop.is_some() || req.duotone.is_some();

    let kept_ext = match ext.as_str() {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "webp" => Some("webp"),
        "gif" => Some("gif"),
        _ => None,
    };
    if !resize && !bake {
        if let Some(k) = kept_ext {
            if bytes.len() < 16 * 1024 || (k == "jpg" && bytes.len() < 64 * 1024) {
                return Ok(Prepared {
                    bytes: bytes.to_vec(),
                    ext: k.into(),
                    natural: Some((iw, ih)),
                });
            }
        }
    }

    let mut img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    if let Some(c) = req.crop {
        let x = (c[0] * full_w).round() as u32;
        let y = (c[1] * full_h).round() as u32;
        let w = ((c[2] * full_w).round() as u32).clamp(1, iw.saturating_sub(x).max(1));
        let h = ((c[3] * full_h).round() as u32).clamp(1, ih.saturating_sub(y).max(1));
        img = img.crop_imm(x.min(iw - 1), y.min(ih - 1), w, h);
    }
    if resize {
        let nw = ((f64::from(img.width()) * scale).round() as u32).max(1);
        let nh = ((f64::from(img.height()) * scale).round() as u32).max(1);
        img = img.resize_exact(nw, nh, FilterType::CatmullRom);
    }
    if let Some(d) = req.duotone {
        img = DynamicImage::ImageRgba8(duotone(img.to_rgba8(), d));
    }
    let natural = Some((img.width(), img.height()));
    let (encoded, out_ext) = encode(&img, kept_ext == Some("jpg"))?;
    if !resize && !bake {
        if let Some(k) = kept_ext {
            if encoded.len() >= bytes.len() {
                return Ok(Prepared {
                    bytes: bytes.to_vec(),
                    ext: k.into(),
                    natural,
                });
            }
        }
    }
    Ok(Prepared {
        bytes: encoded,
        ext: out_ext.into(),
        natural,
    })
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
    let mut colours = std::collections::HashSet::new();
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

    #[test]
    fn oversized_pictures_are_refused() {
        // A PNG header claiming 10000 x 10000.
        let mut png = png_of(&photo(2, 2));
        png[16..20].copy_from_slice(&10_000u32.to_be_bytes());
        png[20..24].copy_from_slice(&10_000u32.to_be_bytes());
        let req = Req {
            path: "a.png".into(),
            crop: None,
            duotone: None,
            raw: false,
            max_w: 10.0,
            max_h: 10.0,
        };
        assert!(prepare_image(&png, "a.png", &req).is_err());
    }
}
