use std::cell::Cell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use tauri::{AppHandle, Manager, Runtime};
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

pub struct Screen<R: Runtime> {
    app: AppHandle<R>,
    /// Set from asking `WebView2` until its callback has run. The loop's
    /// timeout drops only the wait, not the native capture, so a slow one
    /// must finish before the next is asked for.
    busy: Arc<AtomicBool>,
}

impl<R: Runtime> Screen<R> {
    pub fn new(app: AppHandle<R>) -> Self {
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

impl<R: Runtime> Capturer for Screen<R> {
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
