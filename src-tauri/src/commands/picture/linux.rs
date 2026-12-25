use std::time::Instant;

use tauri::{AppHandle, Manager, Runtime};
use webkit2gtk::gio::Cancellable;
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

use super::{Capture, CaptureError, CaptureFuture, Capturer, QUALITY, SCREEN, WIDTH};

pub struct Screen<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> Screen<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

/// A snapshot as cairo made it: 32 bits a pixel, blue first, alpha last
/// in memory order on little-endian machines.
pub struct Raw {
    pub width: i32,
    pub height: i32,
    pub stride: i32,
    pub data: Vec<u8>,
}

impl<R: Runtime> Capturer for Screen<R> {
    fn capture(&self) -> CaptureFuture<'_> {
        Box::pin(async move {
            if !crate::commands::live_output::live_output_is_open(self.app.clone()) {
                return Ok(Capture::Closed);
            }
            let Some(window) = self.app.get_webview_window(SCREEN) else {
                return Ok(Capture::Closed);
            };
            let started = Instant::now();
            let (tx, rx) = tokio::sync::oneshot::channel();
            // The webview may only be touched from the GTK thread. The
            // snapshot is asked for there and comes back there, and only
            // the cheap copy of its pixels happens on that thread.
            window
                .with_webview(move |webview| {
                    webview.inner().snapshot(
                        SnapshotRegion::Visible,
                        SnapshotOptions::NONE,
                        None::<&Cancellable>,
                        move |result| {
                            let raw = result.map_err(|e| e.to_string()).and_then(copy_pixels);
                            // The loop may have given up on this one already.
                            let _ = tx.send(raw);
                        },
                    );
                })
                .map_err(|e| CaptureError::Window(e.to_string()))?;
            let raw = rx
                .await
                .map_err(|_| CaptureError::Window("the window closed first".into()))?
                .map_err(CaptureError::Window)?;
            let snapped = started.elapsed();
            let jpeg = tokio::task::spawn_blocking(move || encode(&raw, WIDTH, QUALITY))
                .await
                .map_err(|e| CaptureError::Encode(e.to_string()))?
                .map_err(CaptureError::Encode)?;
            log::debug!(
                "picture: snapshot {} ms, scale and encode {} ms, {} bytes",
                snapped.as_millis(),
                started.elapsed().saturating_sub(snapped).as_millis(),
                jpeg.len()
            );
            Ok(Capture::Frame(jpeg))
        })
    }
}

fn copy_pixels(surface: cairo::Surface) -> Result<Raw, String> {
    let mut image = cairo::ImageSurface::try_from(surface).map_err(|_| "the snapshot is not an image".to_string())?;
    if !matches!(image.format(), cairo::Format::ARgb32 | cairo::Format::Rgb24) {
        return Err(format!("the snapshot has an unexpected format ({:?})", image.format()));
    }
    let (width, height, stride) = (image.width(), image.height(), image.stride());
    let data = image.data().map_err(|e| e.to_string())?.to_vec();
    Ok(Raw { width, height, stride, data })
}

/// Scale to `width` across (never up) and save as JPEG. Off the GTK
/// thread. The alpha channel is dropped, which over a premultiplied pixel
/// is the same as laying it on black. The screen window is opaque anyway.
pub fn encode(raw: &Raw, width: u32, quality: u8) -> Result<Vec<u8>, String> {
    use gdk_pixbuf::{Colorspace, InterpType, Pixbuf};

    let (Ok(w), Ok(h), Ok(stride)) =
        (usize::try_from(raw.width), usize::try_from(raw.height), usize::try_from(raw.stride))
    else {
        return Err("the snapshot has a negative size".into());
    };
    if w == 0 || h == 0 || stride < w * 4 || raw.data.len() < stride * (h - 1) + w * 4 {
        return Err("the snapshot has no pixels".into());
    }
    let mut rgb = Vec::with_capacity(w * h * 3);
    for row in raw.data.chunks(stride).take(h) {
        for px in row[..w * 4].as_chunks::<4>().0 {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
    }
    let rowstride = i32::try_from(w * 3).map_err(|_| "the snapshot is too wide")?;
    let full = Pixbuf::from_mut_slice(rgb, Colorspace::Rgb, false, 8, raw.width, raw.height, rowstride);
    let across = (width as usize).min(w);
    let down = (h * across / w).max(1);
    let (Ok(across), Ok(down)) = (i32::try_from(across), i32::try_from(down)) else {
        return Err("the snapshot is too big".into());
    };
    let small = full
        .scale_simple(across, down, InterpType::Bilinear)
        .ok_or("could not scale the snapshot")?;
    small
        .save_to_bufferv("jpeg", &[("quality", &quality.to_string())])
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 1280 x 720 snapshot with a coloured left half, as cairo makes one.
    fn raw_screen(width: i32, height: i32) -> Raw {
        let mut surface = cairo::ImageSurface::create(cairo::Format::ARgb32, width, height).unwrap();
        {
            let ctx = cairo::Context::new(&surface).unwrap();
            ctx.set_source_rgb(0.0, 0.0, 0.0);
            ctx.paint().unwrap();
            ctx.set_source_rgb(1.0, 0.0, 0.0);
            ctx.rectangle(0.0, 0.0, f64::from(width) / 2.0, f64::from(height));
            ctx.fill().unwrap();
        }
        let stride = surface.stride();
        let data = surface.data().unwrap().to_vec();
        Raw { width, height, stride, data }
    }

    /// The width, height and first pixel of a JPEG, read back by gdk-pixbuf.
    fn read_back(jpeg: &[u8]) -> (i32, i32, [u8; 3]) {
        let stream = gdk_pixbuf::gio::MemoryInputStream::from_bytes(&gdk_pixbuf::glib::Bytes::from(jpeg));
        let pixbuf = gdk_pixbuf::Pixbuf::from_stream(&stream, None::<&gdk_pixbuf::gio::Cancellable>).unwrap();
        let px = pixbuf.read_pixel_bytes();
        (pixbuf.width(), pixbuf.height(), [px[0], px[1], px[2]])
    }

    #[test]
    fn a_screen_is_scaled_to_the_phone_width_and_kept_as_a_jpeg() {
        let jpeg = encode(&raw_screen(1280, 720), 720, 60).unwrap();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "starts like a JPEG");
        assert_eq!(&jpeg[jpeg.len() - 2..], &[0xFF, 0xD9], "ends like a JPEG");
        let (width, height, left) = read_back(&jpeg);
        assert_eq!((width, height), (720, 405), "16:9 stays 16:9");
        assert!(left[0] > 200 && left[1] < 60 && left[2] < 60, "the left half is red, not blue: {left:?}");
        assert!(jpeg.len() < 20_000, "a flat picture is small ({} bytes)", jpeg.len());
    }

    #[test]
    fn a_small_screen_is_not_blown_up() {
        let (width, height, _) = read_back(&encode(&raw_screen(640, 360), 720, 60).unwrap());
        assert_eq!((width, height), (640, 360));
    }

    #[test]
    fn a_snapshot_with_no_pixels_is_an_error_not_a_panic() {
        let empty = Raw { width: 0, height: 0, stride: 0, data: Vec::new() };
        assert!(encode(&empty, 720, 60).is_err());
        let short = Raw { width: 100, height: 100, stride: 400, data: vec![0; 10] };
        assert!(encode(&short, 720, 60).is_err());
    }
}
