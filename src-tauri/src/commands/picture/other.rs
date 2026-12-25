use tauri::{AppHandle, Runtime};

use super::{CaptureError, CaptureFuture, Capturer};

pub struct Screen<R: Runtime> {
    _app: AppHandle<R>,
}

impl<R: Runtime> Screen<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { _app: app }
    }
}

impl<R: Runtime> Capturer for Screen<R> {
    fn capture(&self) -> CaptureFuture<'_> {
        Box::pin(async { Err(CaptureError::Unsupported) })
    }
}
