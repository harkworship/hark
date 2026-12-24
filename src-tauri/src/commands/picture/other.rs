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
