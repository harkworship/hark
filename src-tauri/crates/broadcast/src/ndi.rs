use std::ffi::{c_void, CString};
use std::path::{Path, PathBuf};

use libloading::{Library, Symbol};
use serde::{Deserialize, Serialize};
use thiserror::Error;

type NdiSendInstance = *mut c_void;
type NdiInitializeFn = unsafe extern "C" fn() -> bool;
type NdiDestroyFn = unsafe extern "C" fn();
type NdiSendCreateFn = unsafe extern "C" fn(*const NdiSendCreate) -> NdiSendInstance;
type NdiSendDestroyFn = unsafe extern "C" fn(NdiSendInstance);
type NdiSendVideoV2Fn = unsafe extern "C" fn(NdiSendInstance, *const NdiVideoFrameV2);

#[repr(C)]
struct NdiSendCreate {
    p_ndi_name: *const i8,
    p_groups: *const i8,
    clock_video: bool,
    clock_audio: bool,
}

#[repr(C)]
struct NdiVideoFrameV2 {
    xres: i32,
    yres: i32,
    fourcc: u32,
    frame_rate_n: i32,
    frame_rate_d: i32,
    picture_aspect_ratio: f32,
    frame_format_type: i32,
    timecode: i64,
    p_data: *mut u8,
    line_stride_in_bytes: i32,
    p_metadata: *const i8,
    timestamp: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NdiStartRequest {
    pub source_name: String,
    pub resolution: NdiResolution,
    pub frame_rate: NdiFrameRate,
    pub alpha_mode: NdiAlphaMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NdiResolution {
    R720p,
    R1080p,
    R4k,
}

impl NdiResolution {
    pub fn dimensions(&self) -> (u32, u32) {
        match self {
            Self::R720p => (1280, 720),
            Self::R1080p => (1920, 1080),
            Self::R4k => (3840, 2160),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NdiFrameRate {
    Fps24,
    Fps30,
    Fps60,
}

impl NdiFrameRate {
    pub fn fps(&self) -> u32 {
        match self {
            Self::Fps24 => 24,
            Self::Fps30 => 30,
            Self::Fps60 => 60,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NdiAlphaMode {
    NoneOpaque,
    StraightAlpha,
    PremultipliedAlpha,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NdiSessionInfo {
    pub source_name: String,
    pub resolution: NdiResolution,
    pub frame_rate: NdiFrameRate,
    pub alpha_mode: NdiAlphaMode,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[non_exhaustive]
#[derive(Debug, Clone, Error)]
pub enum NdiError {
    #[error("NDI source name must not be empty")]
    EmptySourceName,
    #[error("unable to locate NDI library at {0}")]
    LibraryNotFound(String),
    #[error("failed to load NDI library: {0}")]
    LibraryLoad(String),
    #[error("failed to load symbol {symbol}: {message}")]
    SymbolLoad {
        symbol: &'static str,
        message: String,
    },
    #[error("NDI initialization failed")]
    InitializeFailed,
    #[error("failed to create NDI sender instance")]
    SenderCreateFailed,
    #[error("NDI session is not active")]
    SessionNotActive,
    #[error("frame dimensions do not match active NDI settings ({expected_width}x{expected_height})")]
    FrameDimensionsMismatch {
        expected_width: u32,
        expected_height: u32,
    },
    #[error("frame buffer size is invalid for dimensions {width}x{height}")]
    InvalidFrameBufferSize { width: u32, height: u32 },
}

#[derive(Default)]
pub struct NdiRuntime {
    sessions: std::collections::HashMap<String, ActiveNdiSession>,
}

impl std::fmt::Debug for NdiRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NdiRuntime")
            .field("active_sessions", &self.sessions.len())
            .finish()
    }
}

impl NdiRuntime {
    /// Check if a specific session is active.
    pub fn is_active(&self, session_id: &str) -> bool {
        self.sessions.contains_key(session_id)
    }

    /// Check if any session is active.
    pub fn any_active(&self) -> bool {
        !self.sessions.is_empty()
    }

    pub fn start(
        &mut self,
        session_id: String,
        request: NdiStartRequest,
    ) -> Result<NdiSessionInfo, NdiError> {
        // Stop existing session with this ID if running
        if let Some(existing) = self.sessions.remove(&session_id) {
            log::info!("NDI[{session_id}]: shutting down existing session before restart");
            drop(existing);
        }

        log::info!("NDI[{session_id}]: starting session '{}'", request.source_name);
        let session = ActiveNdiSession::create(request)?;
        let info = session.info.clone();
        log::info!(
            "NDI[{session_id}]: session active at {}x{} @ {}fps",
            info.width, info.height, info.fps
        );
        self.sessions.insert(session_id, session);
        Ok(info)
    }

    pub fn stop(&mut self, session_id: &str) {
        if let Some(existing) = self.sessions.remove(session_id) {
            log::info!("NDI[{session_id}]: stopping session");
            drop(existing);
        }
    }

    pub fn stop_all(&mut self) {
        for (id, _session) in self.sessions.drain() {
            log::info!("NDI[{id}]: stopping session");
        }
    }

    pub fn current_info(&self, session_id: &str) -> Option<NdiSessionInfo> {
        self.sessions.get(session_id).map(|s| s.info.clone())
    }

    pub fn send_frame_rgba(
        &mut self,
        session_id: &str,
        width: u32,
        height: u32,
        rgba_data: &[u8],
    ) -> Result<(), NdiError> {
        let session = self
            .sessions
            .get_mut(session_id)
            .ok_or(NdiError::SessionNotActive)?;
        session.send_frame_rgba(width, height, rgba_data)
    }
}

struct ActiveNdiSession {
    _library: Library,
    _sender_name: CString,
    sender: NdiSendInstance,
    send_destroy: NdiSendDestroyFn,
    send_video: NdiSendVideoV2Fn,
    ndi_destroy: NdiDestroyFn,
    info: NdiSessionInfo,
    frame_count: u64,
    frame_buffer: Vec<u8>,
}

// SAFETY: ActiveNdiSession is only accessed behind a Mutex in app state.
// It contains opaque NDI pointers/function pointers and owned buffers.
unsafe impl Send for ActiveNdiSession {}
unsafe impl Sync for ActiveNdiSession {}

// SAFETY: NdiRuntime is stored behind Mutex and only mutated under lock.
unsafe impl Send for NdiRuntime {}
unsafe impl Sync for NdiRuntime {}

impl ActiveNdiSession {
    #[expect(clippy::needless_pass_by_value, reason = "request fields are destructured and moved into the session")]
    fn create(request: NdiStartRequest) -> Result<Self, NdiError> {
        let source_name = request.source_name.trim().to_string();
        if source_name.is_empty() {
            return Err(NdiError::EmptySourceName);
        }

        let library_path = resolve_library_path()?;
        // SAFETY: library_path was validated to exist by resolve_library_path()
        let library = unsafe { Library::new(&library_path) }
            .map_err(|e| NdiError::LibraryLoad(e.to_string()))?;

        let initialize_fn = *load_symbol::<NdiInitializeFn>(&library, b"NDIlib_initialize\0", "NDIlib_initialize")?;
        let ndi_destroy_fn = *load_symbol::<NdiDestroyFn>(&library, b"NDIlib_destroy\0", "NDIlib_destroy")?;
        let send_create_fn = *load_symbol::<NdiSendCreateFn>(&library, b"NDIlib_send_create\0", "NDIlib_send_create")?;
        let send_destroy_fn = *load_symbol::<NdiSendDestroyFn>(&library, b"NDIlib_send_destroy\0", "NDIlib_send_destroy")?;
        let send_video_fn =
            *load_symbol::<NdiSendVideoV2Fn>(&library, b"NDIlib_send_send_video_v2\0", "NDIlib_send_send_video_v2")?;

        // SAFETY: initialize_fn is a valid function pointer loaded from the NDI library
        if !unsafe { initialize_fn() } {
            return Err(NdiError::InitializeFailed);
        }

        let name = CString::new(source_name.clone()).map_err(|_| NdiError::EmptySourceName)?;
        let create = NdiSendCreate {
            p_ndi_name: name.as_ptr(),
            p_groups: std::ptr::null(),
            clock_video: false,
            clock_audio: false,
        };

        // SAFETY: send_create_fn is a valid function pointer. The NdiSendCreate struct has valid
        // pointers (name is a CString kept alive by _sender_name field). p_groups is null which
        // NDI accepts.
        let create_ptr = std::ptr::from_ref(&create);
        let sender = unsafe { send_create_fn(create_ptr) };
        if sender.is_null() {
            // SAFETY: NDI was initialized successfully above, so ndi_destroy is safe to call
            unsafe { ndi_destroy_fn() };
            return Err(NdiError::SenderCreateFailed);
        }

        let (width, height) = request.resolution.dimensions();
        let fps = request.frame_rate.fps();

        Ok(Self {
            _library: library,
            _sender_name: name,
            sender,
            send_destroy: send_destroy_fn,
            send_video: send_video_fn,
            ndi_destroy: ndi_destroy_fn,
            info: NdiSessionInfo {
                source_name,
                resolution: request.resolution,
                frame_rate: request.frame_rate,
                alpha_mode: request.alpha_mode,
                width,
                height,
                fps,
            },
            frame_buffer: vec![0; (width * height * 4) as usize],
            frame_count: 0,
        })
    }

    fn send_frame_rgba(
        &mut self,
        width: u32,
        height: u32,
        rgba_data: &[u8],
    ) -> Result<(), NdiError> {
        if width != self.info.width || height != self.info.height {
            return Err(NdiError::FrameDimensionsMismatch {
                expected_width: self.info.width,
                expected_height: self.info.height,
            });
        }

        let expected = (width * height * 4) as usize;
        if rgba_data.len() != expected {
            return Err(NdiError::InvalidFrameBufferSize { width, height });
        }

        if self.frame_buffer.len() != expected {
            self.frame_buffer.resize(expected, 0);
        }

        // Convert RGBA -> BGRA for NDIlib_FourCC_type_BGRA.
        for (idx, px) in rgba_data.chunks_exact(4).enumerate() {
            let offset = idx * 4;
            self.frame_buffer[offset] = px[2];
            self.frame_buffer[offset + 1] = px[1];
            self.frame_buffer[offset + 2] = px[0];
            self.frame_buffer[offset + 3] = match self.info.alpha_mode {
                NdiAlphaMode::NoneOpaque => 255,
                NdiAlphaMode::StraightAlpha | NdiAlphaMode::PremultipliedAlpha => px[3],
            };
        }

        #[expect(
            clippy::cast_possible_wrap,
            reason = "NDI FFI requires i32 for dimensions/rates that are always positive and small"
        )]
        #[expect(
            clippy::cast_precision_loss,
            reason = "NDI FFI requires f32 aspect ratio; u32 dimensions fit in f32 without loss"
        )]
        let frame = NdiVideoFrameV2 {
            xres: width as i32,
            yres: height as i32,
            fourcc: u32::from_le_bytes(*b"BGRA"),
            frame_rate_n: (self.info.fps * 1000) as i32,
            frame_rate_d: 1001,
            picture_aspect_ratio: (width as f32) / (height as f32),
            frame_format_type: 1, // NDIlib_frame_format_type_progressive
            timecode: i64::MAX, // NDIlib_send_timecode_synthesize
            p_data: self.frame_buffer.as_mut_ptr(),
            line_stride_in_bytes: (width * 4) as i32,
            p_metadata: std::ptr::null(),
            timestamp: 0,
        };

        // SAFETY: sender is a valid NDI send instance. frame points to self.frame_buffer which
        // is correctly sized and will outlive this call.
        let sender = self.sender;
        let frame_ptr = std::ptr::from_ref(&frame);
        unsafe {
            (self.send_video)(sender, frame_ptr);
        }
        self.frame_count += 1;
        if self.frame_count == 1 {
            log::info!("NDI: first frame sent ({width}x{height}, {} bytes)", self.frame_buffer.len());
        } else if self.frame_count.is_multiple_of(300) {
            log::info!("NDI: {} frames sent", self.frame_count);
        }
        Ok(())
    }
}

impl Drop for ActiveNdiSession {
    fn drop(&mut self) {
        // SAFETY: sender was created by NDIlib_send_create and is non-null (validated in create()).
        // send_destroy and ndi_destroy are valid function pointers loaded from the NDI library.
        // The library (_library field) is kept alive by this struct and will be dropped after this.
        let sender = self.sender;
        unsafe {
            (self.send_destroy)(sender);
            (self.ndi_destroy)();
        }
    }
}

/// File names the NDI runtime ships under on this platform, in preference order.
fn library_file_names() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["libndi.dylib"]
    } else if cfg!(target_os = "windows") {
        &["Processing.NDI.Lib.x64.dll"]
    } else {
        &["libndi.so.6", "libndi.so"]
    }
}

/// Full paths of the standard NDI install locations.
fn standard_install_paths() -> Vec<PathBuf> {
    if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/usr/local/lib/libndi.dylib"),
            PathBuf::from("/Library/NDI SDK for Apple/lib/macOS/libndi.dylib"),
        ]
    } else if cfg!(target_os = "windows") {
        vec![PathBuf::from(
            r"C:\Program Files\NDI\NDI 6 Runtime\v6\Processing.NDI.Lib.x64.dll",
        )]
    } else {
        [
            "/usr/lib",
            "/usr/local/lib",
            "/usr/lib/x86_64-linux-gnu",
            "/usr/lib/aarch64-linux-gnu",
            "/opt/ndi/lib",
        ]
        .iter()
        .flat_map(|dir| {
            library_file_names()
                .iter()
                .map(move |name| Path::new(dir).join(name))
        })
        .collect()
    }
}

/// Dev-tree locations, relative to the repo root.
fn dev_sdk_paths() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["sdk/ndi/macos/libndi.dylib"]
    } else if cfg!(target_os = "windows") {
        &["sdk/ndi/windows/Processing.NDI.Lib.x64.dll"]
    } else {
        &[
            "sdk/ndi/linux/libndi.so",
            "sdk/ndi/linux/x86_64/libndi.so.6",
            "sdk/ndi/linux/libndi.so.6",
        ]
    }
}

/// Every place to look for the NDI library, most preferred first. Pure so tests
/// can check the order without touching the filesystem or process env.
fn library_candidates(
    env_dir: Option<PathBuf>,
    exe_dir: Option<PathBuf>,
    dev_base: &Path,
) -> Vec<PathBuf> {
    let names = library_file_names();
    let mut out = Vec::new();

    if let Some(dir) = env_dir {
        out.extend(names.iter().map(|n| dir.join(n)));
    }

    out.extend(standard_install_paths());

    if let Some(dir) = exe_dir {
        out.extend(names.iter().map(|n| dir.join(n)));
        // A Tauri Linux install puts resources in ../lib/<ProductName>.
        if cfg!(target_os = "linux") {
            let res = dir.join("../lib/Hark");
            out.extend(names.iter().map(|n| res.join(n)));
        }
    }

    out.extend(dev_sdk_paths().iter().map(|p| dev_base.join(p)));
    out
}

fn first_existing(candidates: &[PathBuf]) -> Result<PathBuf, NdiError> {
    if let Some(found) = candidates.iter().find(|p| p.exists()) {
        return Ok(found.clone());
    }
    let list: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    Err(NdiError::LibraryNotFound(list.join(", ")))
}

fn resolve_library_path() -> Result<PathBuf, NdiError> {
    let env_dir = std::env::var_os("NDI_RUNTIME_DIR_V6")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let dev_base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    first_existing(&library_candidates(env_dir, exe_dir, &dev_base))
}

fn load_symbol<'a, T>(
    library: &'a Library,
    symbol: &'static [u8],
    name: &'static str,
) -> Result<Symbol<'a, T>, NdiError> {
    // SAFETY: symbol name is a null-terminated byte string matching the NDI SDK's exported symbols
    unsafe { library.get::<T>(symbol) }.map_err(|e| NdiError::SymbolLoad {
        symbol: name,
        message: e.to_string(),
    })
}

#[cfg(test)]
mod lookup_tests {
    use super::*;

    fn sample() -> Vec<PathBuf> {
        library_candidates(
            Some(PathBuf::from("/env/ndi")),
            Some(PathBuf::from("/app/bin")),
            Path::new("/repo"),
        )
    }

    #[test]
    fn env_dir_comes_first() {
        let c = sample();
        assert_eq!(c[0], Path::new("/env/ndi").join(library_file_names()[0]));
    }

    #[test]
    fn exe_dir_candidates_are_included() {
        let c = sample();
        assert!(c.contains(&Path::new("/app/bin").join(library_file_names()[0])));
        if cfg!(target_os = "linux") {
            assert!(c.contains(&Path::new("/app/bin/../lib/Hark").join("libndi.so.6")));
        }
    }

    #[test]
    fn dev_sdk_paths_come_last() {
        let c = sample();
        let dev = dev_sdk_paths().len();
        let tail = &c[c.len() - dev..];
        for (got, want) in tail.iter().zip(dev_sdk_paths()) {
            assert_eq!(got, &Path::new("/repo").join(want));
        }
        assert!(c[..c.len() - dev].iter().all(|p| !p.starts_with("/repo")));
    }

    #[test]
    fn resolver_picks_file_in_env_dir() {
        let dir = std::env::temp_dir().join(format!("hark-ndi-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let lib = dir.join(library_file_names()[0]);
        std::fs::write(&lib, b"").unwrap();

        let found = first_existing(&library_candidates(
            Some(dir.clone()),
            None,
            Path::new("/nope"),
        ));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found.unwrap(), lib);
    }

    #[test]
    fn missing_library_error_keeps_message_format() {
        let err = first_existing(&[PathBuf::from("/nope/a"), PathBuf::from("/nope/b")])
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("unable to locate NDI library at /nope/a, /nope/b"),
            "{err}"
        );
    }
}
