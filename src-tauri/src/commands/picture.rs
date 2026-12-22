//! The live picture for operator phones.
//!
//! While at least one operator phone is connected, this takes a small JPEG of
//! the main screen about once a second and hands it to the phone server's hub.
//! With nobody watching it does nothing at all. A still verse costs one send,
//! because a frame that matches the last one is not new.
//!
//! Phones must never show a picture from the wrong side of a change, so
//! nothing is taken while the screen is blanked, a change gets time to draw
//! before it is taken, a frame taken while the screen changed is thrown away,
//! and the first frame after a change is always sent, even if it looks the
//! same. Each frame carries the `screen_rev` it was taken at, and a phone
//! shows it only while its status has that `screen_rev` too.

// Nothing here takes a picture on the Mac yet, so the parts for it are unused there.
#![cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]

use std::collections::hash_map::DefaultHasher;
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use hark_api::{Hub, PictureUpdate};
use tauri::AppHandle;
use tokio::sync::watch;
use tokio::time::{interval, timeout, MissedTickBehavior};

/// How often a picture is taken while someone watches.
pub const EVERY: Duration = Duration::from_secs(1);
/// A capture that has not come back by then counts as failed, so one stuck
/// webview can't hold the loop forever.
const GIVE_UP: Duration = Duration::from_secs(5);
/// Width of the picture sent to phones. The screen's aspect is kept.
pub const WIDTH: u32 = 720;
/// JPEG quality, 0 to 100. Words stay readable on a phone at 60.
pub const QUALITY: u8 = 60;
/// Time for the screen window to start drawing a change before it is taken.
/// A frame caught in a fade after that still shows the right item.
const SETTLE: Duration = Duration::from_millis(300);
/// The window shown on the room's screen.
const SCREEN: &str = crate::commands::live_output::LIVE_LABEL;

/// What one capture found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Capture {
    /// The main screen window is not open.
    Closed,
    /// A JPEG of what it shows.
    Frame(Vec<u8>),
}

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("the screen window gave no picture: {0}")]
    Window(String),
    #[error("could not scale or save the picture: {0}")]
    Encode(String),
    #[error("taking a picture of the screen is not supported on this system")]
    #[allow(dead_code)]
    Unsupported,
}

pub type CaptureFuture<'a> = Pin<Box<dyn Future<Output = Result<Capture, CaptureError>> + Send + 'a>>;

/// Takes a picture of the main screen. A trait so the loop can be tested with
/// a fake one.
pub trait Capturer: Send + Sync + 'static {
    fn capture(&self) -> CaptureFuture<'_>;
}

/// Where the loop puts what it finds. The hub in the app, a recorder in tests.
pub trait Stage: Send + Sync + 'static {
    /// `None` drops the picture, because nobody is watching any more.
    fn publish(&self, update: Option<PictureUpdate>);
    /// The phone server has stopped for good.
    fn stopped(&self) -> bool;
    /// Whether the screen is blanked, and its `screen_rev`, which changes on
    /// every change, Blank included.
    fn screen(&self) -> (bool, u64);
}

impl Stage for Hub {
    fn publish(&self, update: Option<PictureUpdate>) {
        match update {
            Some(update) => {
                self.set_picture(update);
            }
            None => self.clear_picture(),
        }
    }

    fn stopped(&self) -> bool {
        self.is_stopped()
    }

    fn screen(&self) -> (bool, u64) {
        self.screen_state()
    }
}

/// The capturer for this system's webview.
pub fn screen_capturer(app: AppHandle) -> Arc<dyn Capturer> {
    Arc::new(platform::Screen::new(app))
}

/// What was last handed to the stage, so the same thing is not sent twice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sent {
    Nothing,
    Frame(u64),
    Closed,
    Failed,
}

fn fingerprint(bytes: &[u8]) -> u64 {
    // The std hasher with its fixed keys. It only has to tell frames apart.
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Run until the sender of `operators` is gone. Idle (no timer, no capture)
/// while the count is 0.
pub async fn run(
    mut operators: watch::Receiver<u32>,
    stage: Arc<dyn Stage>,
    capturer: Arc<dyn Capturer>,
    every: Duration,
) {
    loop {
        if operators.wait_for(|n| *n > 0).await.is_err() || stage.stopped() {
            return;
        }
        let alive = watch_screen(&mut operators, &*stage, &*capturer, every).await;
        stage.publish(None);
        if !alive {
            return;
        }
    }
}

/// Take pictures while an operator is there. Returns false when the count's
/// sender is gone, true when the last operator left.
async fn watch_screen(
    operators: &mut watch::Receiver<u32>,
    stage: &dyn Stage,
    capturer: &dyn Capturer,
    every: Duration,
) -> bool {
    let mut tick = interval(every);
    // A slow capture never queues ticks up behind it.
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut sent = Sent::Nothing;
    let mut rev = None;
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
        }
        let (blanked, now) = stage.screen();
        if blanked {
            // The room sees black and phones show the words. The first frame
            // after Blank is sent whatever it looks like.
            sent = Sent::Nothing;
            rev = Some(now);
            continue;
        }
        if rev != Some(now) {
            let first = rev.is_none();
            rev = Some(now);
            sent = Sent::Nothing;
            if !first {
                tokio::select! {
                    () = tokio::time::sleep(SETTLE) => {}
                    gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
                }
                if stage.screen() != (false, now) {
                    continue;
                }
            }
        }
        // The capture is awaited here, so two can never overlap. The last
        // operator leaving drops one that is still running.
        let started = Instant::now();
        let result = tokio::select! {
            result = timeout(GIVE_UP, capturer.capture()) => result,
            gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
        };
        // A frame taken while the screen changed may show either side of it.
        // The next tick sees the new screen_rev and takes it again.
        if stage.screen() != (false, now) {
            continue;
        }
        let result = match result {
            Ok(result) => result,
            Err(_) => Err(CaptureError::Window("it took too long".into())),
        };
        match result {
            Ok(Capture::Frame(jpeg)) => {
                let print = Sent::Frame(fingerprint(&jpeg));
                log::debug!("picture: {} bytes, {} ms in all", jpeg.len(), started.elapsed().as_millis());
                if sent != print {
                    sent = print;
                    // Tagged with the screen it was taken at, checked just above.
                    stage.publish(Some(PictureUpdate::Frame(jpeg, now)));
                }
            }
            Ok(Capture::Closed) => {
                if sent != Sent::Closed {
                    sent = Sent::Closed;
                    stage.publish(Some(PictureUpdate::Closed));
                }
            }
            Err(e) => {
                // Said once, not every second.
                if sent != Sent::Failed {
                    log::warn!("The picture for phones failed: {e}");
                    sent = Sent::Failed;
                    stage.publish(Some(PictureUpdate::Failed));
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::time::Instant;

    use tauri::{AppHandle, Manager};
    use webkit2gtk::gio::Cancellable;
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    use super::{Capture, CaptureError, CaptureFuture, Capturer, QUALITY, SCREEN, WIDTH};

    pub struct Screen {
        app: AppHandle,
    }

    impl Screen {
        pub fn new(app: AppHandle) -> Self {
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

    impl Capturer for Screen {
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
}

#[cfg(windows)]
mod platform {
    use std::cell::Cell;
    use std::rc::Rc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Instant;

    use tauri::{AppHandle, Manager};
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
    };
    use windows::core::{w, Error, PWSTR};
    use windows::Win32::Foundation::{E_FAIL, HGLOBAL};
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, IWICImagingFactory,
        WICBitmapEncoderNoCache, WICBitmapInterpolationModeFant, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, PROPBAG2};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IStream, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
        STREAM_SEEK_END, STREAM_SEEK_SET,
    };
    use windows::Win32::System::Variant::VARIANT;

    use super::{Capture, CaptureError, CaptureFuture, Capturer, QUALITY, SCREEN, WIDTH};

    type Reply = tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>;

    /// What the `WebView2` callback answers: where the bytes go, and the claim on
    /// the screen that is let go once it has answered.
    type Pending = (Reply, InFlight);

    pub struct Screen {
        app: AppHandle,
        /// Set from asking `WebView2` until its callback has run. The loop's
        /// timeout drops only the wait, not the native capture, so a slow one
        /// must finish before the next is asked for.
        busy: Arc<AtomicBool>,
    }

    impl Screen {
        pub fn new(app: AppHandle) -> Self {
            Self { app, busy: Arc::new(AtomicBool::new(false)) }
        }
    }

    /// One capture under way. Dropping it frees the screen for the next.
    struct InFlight(Arc<AtomicBool>);

    impl InFlight {
        fn claim(busy: &Arc<AtomicBool>) -> Option<Self> {
            busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
                .then(|| Self(busy.clone()))
        }
    }

    impl Drop for InFlight {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    impl Capturer for Screen {
        fn capture(&self) -> CaptureFuture<'_> {
            Box::pin(async move {
                if !crate::commands::live_output::live_output_is_open(self.app.clone()) {
                    return Ok(Capture::Closed);
                }
                let Some(window) = self.app.get_webview_window(SCREEN) else {
                    return Ok(Capture::Closed);
                };
                // The loop has said this failed already when it gave up on
                // the last one, so phones hear nothing new.
                let claim = InFlight::claim(&self.busy)
                    .ok_or_else(|| CaptureError::Window("the last picture is still being taken".into()))?;
                let started = Instant::now();
                let (tx, rx) = tokio::sync::oneshot::channel();
                // WebView2 is asked on the UI thread and answers there. Only
                // the copy of its JPEG out of the stream happens on that thread;
                // scaling waits for a worker thread.
                window
                    .with_webview(move |webview| {
                        let reply = Rc::new(Cell::new(Some((tx, claim))));
                        if let Err(e) = unsafe { ask(&webview.controller(), reply.clone()) } {
                            send(&reply, || Err(e.to_string()));
                        }
                    })
                    .map_err(|e| CaptureError::Window(e.to_string()))?;
                let full = rx
                    .await
                    .map_err(|_| CaptureError::Window("the window closed first".into()))?
                    .map_err(CaptureError::Window)?;
                let snapped = started.elapsed();
                let jpeg = tokio::task::spawn_blocking(move || shrink(&full, WIDTH, QUALITY))
                    .await
                    .map_err(|e| CaptureError::Encode(e.to_string()))?
                    .map_err(|e| CaptureError::Encode(e.to_string()))?;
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

    /// Answer once and free the screen. A failed ask and a late callback
    /// can't both reply. When the loop has given up on this one already, the
    /// bytes are never copied.
    fn send(reply: &Cell<Option<Pending>>, result: impl FnOnce() -> Result<Vec<u8>, String>) {
        if let Some((tx, _claim)) = reply.take() {
            if !tx.is_closed() {
                let _ = tx.send(result());
            }
        }
    }

    unsafe fn ask(controller: &ICoreWebView2Controller, reply: Rc<Cell<Option<Pending>>>) -> windows::core::Result<()> {
        let webview = controller.CoreWebView2()?;
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
        let filled = stream.clone();
        let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
            send(&reply, || result.and_then(|()| unsafe { read_all(&filled) }).map_err(|e| e.to_string()));
            Ok(())
        }));
        webview.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG, &stream, &handler)
    }

    unsafe fn read_all(stream: &IStream) -> windows::core::Result<Vec<u8>> {
        let mut size = 0u64;
        stream.Seek(0, STREAM_SEEK_END, Some(&raw mut size))?;
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let len = u32::try_from(size).map_err(|_| Error::from(E_FAIL))?;
        let mut bytes = vec![0u8; len as usize];
        let mut read = 0u32;
        stream.Read(bytes.as_mut_ptr().cast(), len, Some(&raw mut read)).ok()?;
        bytes.truncate(read as usize);
        Ok(bytes)
    }

    /// Balances a `CoInitializeEx` that worked on this worker thread.
    struct Com;

    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    /// Scale the full-size JPEG from `WebView2` to `width` across (never up)
    /// and save it again at `quality`, with WIC, which every Windows has.
    fn shrink(jpeg: &[u8], width: u32, quality: u8) -> windows::core::Result<Vec<u8>> {
        unsafe {
            let _com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok().then_some(Com);
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let input = factory.CreateStream()?;
            input.InitializeFromMemory(jpeg)?;
            let decoder = factory.CreateDecoderFromStream(&input, std::ptr::null(), WICDecodeMetadataCacheOnDemand)?;
            let frame = decoder.GetFrame(0)?;
            let (mut w, mut h) = (0u32, 0u32);
            frame.GetSize(&raw mut w, &raw mut h)?;
            if w == 0 || h == 0 {
                return Err(Error::from(E_FAIL));
            }
            let across = width.min(w);
            let down = u32::try_from(u64::from(h) * u64::from(across) / u64::from(w))
                .map_err(|_| Error::from(E_FAIL))?
                .max(1);
            let scaler = factory.CreateBitmapScaler()?;
            scaler.Initialize(&frame, across, down, WICBitmapInterpolationModeFant)?;

            let output = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let encoder = factory.CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
            encoder.Initialize(&output, WICBitmapEncoderNoCache)?;
            let (mut target, mut options) = (None, None);
            encoder.CreateNewFrame(&raw mut target, &raw mut options)?;
            let target = target.ok_or_else(|| Error::from(E_FAIL))?;
            let options = options.ok_or_else(|| Error::from(E_FAIL))?;
            let name = PROPBAG2 { pstrName: PWSTR(w!("ImageQuality").as_ptr().cast_mut()), ..Default::default() };
            let value = VARIANT::from(f32::from(quality) / 100.0);
            options.Write(1, &raw const name, &raw const value)?;
            target.Initialize(&options)?;
            target.SetSize(across, down)?;
            let mut format = GUID_WICPixelFormat24bppBGR;
            target.SetPixelFormat(&raw mut format)?;
            target.WriteSource(&scaler, std::ptr::null())?;
            target.Commit()?;
            encoder.Commit()?;
            read_all(&output)
        }
    }
}

// macOS: not built yet. The phone says the picture didn't load.
#[cfg(not(any(target_os = "linux", windows)))]
mod platform {
    use tauri::AppHandle;

    use super::{CaptureError, CaptureFuture, Capturer};

    pub struct Screen {
        _app: AppHandle,
    }

    impl Screen {
        pub fn new(app: AppHandle) -> Self {
            Self { _app: app }
        }
    }

    impl Capturer for Screen {
        fn capture(&self) -> CaptureFuture<'_> {
            Box::pin(async { Err(CaptureError::Unsupported) })
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use super::*;

    /// Hands out scripted results and notes how many captures ran at once.
    struct Fake {
        script: Mutex<VecDeque<Result<Capture, String>>>,
        takes: AtomicUsize,
        running: AtomicUsize,
        most_running: AtomicUsize,
        /// How long each capture takes.
        slow: Duration,
    }

    impl Fake {
        fn new(script: Vec<Result<Capture, String>>) -> Arc<Self> {
            Self::slow(script, Duration::ZERO)
        }

        fn slow(script: Vec<Result<Capture, String>>, slow: Duration) -> Arc<Self> {
            Arc::new(Self {
                script: Mutex::new(script.into()),
                takes: AtomicUsize::new(0),
                running: AtomicUsize::new(0),
                most_running: AtomicUsize::new(0),
                slow,
            })
        }

        fn takes(&self) -> usize {
            self.takes.load(Ordering::SeqCst)
        }
    }

    struct Out<'a>(&'a AtomicUsize);

    impl Drop for Out<'_> {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl Capturer for Fake {
        fn capture(&self) -> CaptureFuture<'_> {
            Box::pin(async move {
                self.takes.fetch_add(1, Ordering::SeqCst);
                let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
                self.most_running.fetch_max(now, Ordering::SeqCst);
                // Counted out again even when the loop drops this capture.
                let _out = Out(&self.running);
                tokio::time::sleep(self.slow).await;
                // The last result repeats, like a verse that stays on screen.
                let mut script = self.script.lock().unwrap();
                let next = if script.len() > 1 { script.pop_front().unwrap() } else { script[0].clone() };
                next.map_err(CaptureError::Window)
            })
        }
    }

    #[derive(Default)]
    struct Recorder {
        seen: Mutex<Vec<Option<PictureUpdate>>>,
        screen: Mutex<(bool, u64)>,
    }

    impl Recorder {
        fn seen(&self) -> Vec<Option<PictureUpdate>> {
            self.seen.lock().unwrap().clone()
        }

        fn set_screen(&self, blanked: bool, rev: u64) {
            *self.screen.lock().unwrap() = (blanked, rev);
        }
    }

    impl Stage for Recorder {
        fn publish(&self, update: Option<PictureUpdate>) {
            self.seen.lock().unwrap().push(update);
        }

        fn stopped(&self) -> bool {
            false
        }

        fn screen(&self) -> (bool, u64) {
            *self.screen.lock().unwrap()
        }
    }

    #[allow(clippy::unnecessary_wraps)]
    fn frame(byte: u8) -> Result<Capture, String> {
        Ok(Capture::Frame(vec![byte; 4]))
    }

    #[allow(clippy::unnecessary_wraps)]
    fn frame_update(byte: u8) -> Option<PictureUpdate> {
        frame_at(byte, 0)
    }

    #[allow(clippy::unnecessary_wraps)]
    fn frame_at(byte: u8, rev: u64) -> Option<PictureUpdate> {
        Some(PictureUpdate::Frame(vec![byte; 4], rev))
    }

    /// Let the spawned loop run until it waits again.
    async fn settle() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    }

    /// Advance the paused clock one tick at a time, letting the loop work.
    async fn seconds(n: u64) {
        for _ in 0..n {
            tokio::time::advance(EVERY).await;
            settle().await;
        }
    }

    fn start(
        fake: &Arc<Fake>,
    ) -> (watch::Sender<u32>, Arc<Recorder>, tokio::task::JoinHandle<()>) {
        let (tx, rx) = watch::channel(0u32);
        let stage = Arc::new(Recorder::default());
        let task = tokio::spawn(run(rx, stage.clone(), fake.clone(), EVERY));
        (tx, stage, task)
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_captured_while_no_operator_is_connected() {
        let fake = Fake::new(vec![frame(1)]);
        let (_tx, stage, _task) = start(&fake);
        seconds(30).await;
        assert_eq!(fake.takes(), 0);
        assert_eq!(stage.seen().len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_picture_comes_at_once_and_then_about_once_a_second() {
        let fake = Fake::new(vec![frame(1), frame(2), frame(3)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(fake.takes(), 1, "no wait for the first tick");
        seconds(2).await;
        assert_eq!(fake.takes(), 3);
        assert_eq!(stage.seen(), vec![frame_update(1), frame_update(2), frame_update(3)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_that_matches_the_last_is_not_sent_again() {
        let fake = Fake::new(vec![frame(7)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(10).await;
        assert!(fake.takes() >= 10, "it keeps looking");
        assert_eq!(stage.seen(), vec![frame_update(7)], "a still verse is one send");
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_that_changes_back_is_sent_again() {
        let fake = Fake::new(vec![frame(1), frame(2), frame(1)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(4).await;
        assert_eq!(stage.seen(), vec![frame_update(1), frame_update(2), frame_update(1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_operator_leaving_stops_the_captures_and_drops_the_picture() {
        let fake = Fake::new(vec![frame(1), frame(2)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(2).unwrap();
        settle().await;
        seconds(1).await;
        tx.send(1).unwrap();
        seconds(2).await;
        let busy = fake.takes();
        tx.send(0).unwrap();
        settle().await;
        assert_eq!(stage.seen().last(), Some(&None), "the picture is dropped");
        seconds(30).await;
        assert_eq!(fake.takes(), busy, "nothing is taken once nobody watches");
    }

    #[tokio::test(start_paused = true)]
    async fn it_stops_within_a_second_even_in_the_middle_of_a_capture() {
        let fake = Fake::slow(vec![frame(1)], Duration::from_secs(3));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(fake.running.load(Ordering::SeqCst), 1, "a capture is under way");
        tx.send(0).unwrap();
        settle().await;
        assert_eq!(fake.running.load(Ordering::SeqCst), 0, "dropped, not waited for");
        assert_eq!(stage.seen(), vec![None], "and no half-finished picture is sent");
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_operator_gets_a_fresh_picture_after_everyone_left() {
        let fake = Fake::new(vec![frame(5)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        tx.send(0).unwrap();
        settle().await;
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(stage.seen(), vec![frame_update(5), None, frame_update(5)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_capture_never_overlaps_the_next_and_ticks_do_not_pile_up() {
        let fake = Fake::slow(vec![frame(1), frame(2), frame(3), frame(4)], Duration::from_millis(2500));
        let (tx, _stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(10).await;
        assert_eq!(fake.most_running.load(Ordering::SeqCst), 1);
        // 10 s at 2.5 s a capture, plus the one in flight. Not one a second.
        assert!(fake.takes() <= 5, "ticks were skipped, not queued: {}", fake.takes());
        assert!(fake.takes() >= 3);
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_taken_while_blanked_and_the_first_frame_after_is_sent_even_if_the_same() {
        let fake = Fake::new(vec![frame(7)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        stage.set_screen(true, 1);
        seconds(1).await;
        let before = fake.takes();
        seconds(5).await;
        assert_eq!(fake.takes(), before, "nothing is taken behind Blank");
        stage.set_screen(false, 2);
        seconds(1).await;
        assert_eq!(fake.takes(), before, "the change gets time to draw first");
        tokio::time::advance(SETTLE).await;
        settle().await;
        assert_eq!(stage.seen(), vec![frame_update(7), frame_at(7, 2)], "sent again after Blank, as the new screen");
    }

    #[tokio::test(start_paused = true)]
    async fn a_frame_taken_while_the_screen_changed_is_thrown_away() {
        let fake = Fake::slow(vec![frame(1), frame(2)], Duration::from_millis(500));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        stage.set_screen(false, 1);
        tokio::time::advance(Duration::from_millis(500)).await;
        settle().await;
        assert_eq!(stage.seen(), vec![], "the frame from across the change is dropped");
        // The next tick sees the change, waits for it to draw, then takes it.
        seconds(3).await;
        assert_eq!(stage.seen(), vec![frame_at(2, 1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_closed_window_is_said_once() {
        let fake = Fake::new(vec![Ok(Capture::Closed)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(5).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Closed)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_said_once_and_a_picture_after_it_is_sent() {
        let fake = Fake::new(vec![Err("no".into()), Err("no".into()), Err("no".into()), frame(9)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(4).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Failed), frame_update(9)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_capture_that_never_comes_back_counts_as_failed() {
        let fake = Fake::slow(vec![frame(1)], Duration::from_secs(3600));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(7).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Failed)]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_loop_ends_when_the_server_is_gone() {
        let fake = Fake::new(vec![frame(1)]);
        let (tx, _stage, task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        drop(tx);
        settle().await;
        assert!(task.is_finished());
    }

    #[test]
    fn the_same_bytes_have_the_same_fingerprint_and_other_bytes_do_not() {
        assert_eq!(fingerprint(b"abc"), fingerprint(b"abc"));
        assert_ne!(fingerprint(b"abc"), fingerprint(b"abd"));
    }
}
