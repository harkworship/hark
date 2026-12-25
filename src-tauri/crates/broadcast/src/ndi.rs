use std::ffi::{c_void, CString};
use std::path::{Path, PathBuf};
use std::sync::Arc;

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

/// NDI frame rates. The NTSC rates (29.97, 59.94) are separate choices so a
/// whole-number rate goes out as exactly that rate and matches what receivers
/// such as OBS, vMix and Studio Monitor expect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum NdiFrameRate {
    #[serde(rename = "fps24")]
    Fps24,
    #[serde(rename = "fps25")]
    Fps25,
    #[serde(rename = "fps2997")]
    Fps29_97,
    #[serde(rename = "fps30")]
    Fps30,
    #[serde(rename = "fps50")]
    Fps50,
    #[serde(rename = "fps5994")]
    Fps59_94,
    #[serde(rename = "fps60")]
    Fps60,
}

impl NdiFrameRate {
    /// The rate as the numerator and denominator NDI puts in each frame.
    pub fn ratio(&self) -> (u32, u32) {
        match self {
            Self::Fps24 => (24, 1),
            Self::Fps25 => (25, 1),
            Self::Fps29_97 => (30_000, 1001),
            Self::Fps30 => (30, 1),
            Self::Fps50 => (50, 1),
            Self::Fps59_94 => (60_000, 1001),
            Self::Fps60 => (60, 1),
        }
    }

    pub fn fps(&self) -> f64 {
        let (n, d) = self.ratio();
        f64::from(n) / f64::from(d)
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
    pub fps: f64,
}

/// Why a start failed is shown to the operator as it stands, except the missing library's
/// two, which `ndiErrorText` in the window rewords. The log gets the `Debug` text.
#[non_exhaustive]
#[derive(Debug, Clone, Error)]
pub enum NdiError {
    #[error("The feed needs a name. Type one under Source name.")]
    EmptySourceName,
    #[error("unable to locate NDI library at {0}")]
    LibraryNotFound(String),
    #[error("failed to load NDI library: {0}")]
    LibraryLoad(String),
    #[error("NDI on this computer is damaged or too old. Install Hark again, then try again.")]
    SymbolLoad {
        symbol: &'static str,
        message: String,
    },
    #[error("NDI can't run on this computer. Its processor may be too old for it.")]
    InitializeFailed,
    #[error("NDI couldn't make this feed. Give it another name, or restart Hark, then try again.")]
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
    #[error("no NDI frame has been sent yet to send again")]
    NoFrameYet,
}

#[derive(Default)]
pub struct NdiRuntime {
    sessions: std::collections::HashMap<String, ActiveNdiSession>,
    /// libndi, loaded and initialized once and shared by every output. It stays
    /// loaded while any sender holds it, so stopping one output never tears
    /// NDI down under another.
    library: Option<Arc<NdiLibrary>>,
    /// `<resource dir>/ndi`, where the installer puts the bundled libndi.
    resource_ndi_dir: Option<PathBuf>,
}

impl std::fmt::Debug for NdiRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NdiRuntime")
            .field("active_sessions", &self.sessions.len())
            .field("library_loaded", &self.library.is_some())
            .field("resource_ndi_dir", &self.resource_ndi_dir)
            .finish()
    }
}

impl NdiRuntime {
    /// Look for the bundled libndi in `dir` (the app's `<resource dir>/ndi`).
    pub fn set_resource_ndi_dir(&mut self, dir: PathBuf) {
        self.resource_ndi_dir = Some(dir);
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
        let library = self.library()?;
        let session = ActiveNdiSession::create(library, request)?;
        let info = session.info.clone();
        log::info!(
            "NDI[{session_id}]: session active at {}x{} @ {:.2}fps",
            info.width, info.height, info.fps
        );
        self.sessions.insert(session_id, session);
        Ok(info)
    }

    /// The shared libndi, loaded on first use. A failed load is not kept, so
    /// installing the NDI runtime and starting again works without a restart.
    fn library(&mut self) -> Result<Arc<NdiLibrary>, NdiError> {
        if let Some(lib) = &self.library {
            return Ok(Arc::clone(lib));
        }
        let lib = Arc::new(NdiLibrary::load(self.resource_ndi_dir.as_deref())?);
        self.library = Some(Arc::clone(&lib));
        Ok(lib)
    }

    pub fn stop(&mut self, session_id: &str) {
        if let Some(existing) = self.sessions.remove(session_id) {
            log::info!("NDI[{session_id}]: stopping session");
            drop(existing);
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

    /// Send the last frame again. A still picture costs only the NDI encode,
    /// with no readback, transfer or conversion.
    pub fn repeat_frame(&mut self, session_id: &str) -> Result<(), NdiError> {
        let session = self
            .sessions
            .get_mut(session_id)
            .ok_or(NdiError::SessionNotActive)?;
        if session.frame_count == 0 {
            return Err(NdiError::NoFrameYet);
        }
        session.send_buffer();
        Ok(())
    }
}

/// libndi with its entry points. Initialized once on load and destroyed on
/// drop, after the last sender that holds it is gone.
struct NdiLibrary {
    send_create: NdiSendCreateFn,
    send_destroy: NdiSendDestroyFn,
    send_video: NdiSendVideoV2Fn,
    destroy: NdiDestroyFn,
    // Declared last so the function pointers above are never used after unload.
    _library: Library,
}

impl NdiLibrary {
    fn load(resource_ndi_dir: Option<&Path>) -> Result<Self, NdiError> {
        let library_path = resolve_library_path(resource_ndi_dir)?;
        // SAFETY: library_path was validated to exist by resolve_library_path()
        let library = unsafe { Library::new(&library_path) }
            .map_err(|e| NdiError::LibraryLoad(e.to_string()))?;

        let initialize = *load_symbol::<NdiInitializeFn>(&library, b"NDIlib_initialize\0", "NDIlib_initialize")?;
        let destroy = *load_symbol::<NdiDestroyFn>(&library, b"NDIlib_destroy\0", "NDIlib_destroy")?;
        let send_create = *load_symbol::<NdiSendCreateFn>(&library, b"NDIlib_send_create\0", "NDIlib_send_create")?;
        let send_destroy = *load_symbol::<NdiSendDestroyFn>(&library, b"NDIlib_send_destroy\0", "NDIlib_send_destroy")?;
        let send_video =
            *load_symbol::<NdiSendVideoV2Fn>(&library, b"NDIlib_send_send_video_v2\0", "NDIlib_send_send_video_v2")?;

        // SAFETY: initialize is a valid function pointer loaded from the NDI library.
        // It returns false when the CPU lacks the SSE4.2 support NDI needs.
        if !unsafe { initialize() } {
            return Err(NdiError::InitializeFailed);
        }
        log::info!("NDI: loaded {}", library_path.display());

        Ok(Self {
            send_create,
            send_destroy,
            send_video,
            destroy,
            _library: library,
        })
    }
}

impl Drop for NdiLibrary {
    fn drop(&mut self) {
        // SAFETY: NDI was initialized in load(). Every sender holds an Arc to this
        // library, so none is left when this runs.
        unsafe { (self.destroy)() };
    }
}

struct ActiveNdiSession {
    /// Drop for this struct destroys the sender, then this Arc lets go of libndi.
    library: Arc<NdiLibrary>,
    _sender_name: CString,
    sender: NdiSendInstance,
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
    fn create(library: Arc<NdiLibrary>, request: NdiStartRequest) -> Result<Self, NdiError> {
        let source_name = request.source_name.trim().to_string();
        if source_name.is_empty() {
            return Err(NdiError::EmptySourceName);
        }

        let name = CString::new(source_name.clone()).map_err(|_| NdiError::EmptySourceName)?;
        let create = NdiSendCreate {
            p_ndi_name: name.as_ptr(),
            p_groups: std::ptr::null(),
            clock_video: false,
            clock_audio: false,
        };

        // SAFETY: send_create is a valid function pointer. The NdiSendCreate struct has valid
        // pointers (name is a CString kept alive by _sender_name field). p_groups is null which
        // NDI accepts.
        let create_ptr = std::ptr::from_ref(&create);
        let sender = unsafe { (library.send_create)(create_ptr) };
        if sender.is_null() {
            return Err(NdiError::SenderCreateFailed);
        }

        let (width, height) = request.resolution.dimensions();
        let fps = request.frame_rate.fps();

        Ok(Self {
            library,
            _sender_name: name,
            sender,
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

        rgba_to_ndi(rgba_data, &mut self.frame_buffer, self.info.alpha_mode);
        self.send_buffer();
        Ok(())
    }

    /// Hand `frame_buffer`, already in NDI's layout, to the sender.
    fn send_buffer(&mut self) {
        let (width, height) = (self.info.width, self.info.height);
        let (rate_n, rate_d) = self.info.frame_rate.ratio();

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
            fourcc: fourcc_for(self.info.alpha_mode),
            frame_rate_n: rate_n as i32,
            frame_rate_d: rate_d as i32,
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
            (self.library.send_video)(sender, frame_ptr);
        }
        self.frame_count += 1;
        if self.frame_count == 1 {
            log::info!("NDI: first frame sent ({width}x{height}, {} bytes)", self.frame_buffer.len());
        } else if self.frame_count.is_multiple_of(300) {
            log::debug!("NDI: {} frames sent", self.frame_count);
        }
    }
}

impl Drop for ActiveNdiSession {
    fn drop(&mut self) {
        // SAFETY: sender was created by NDIlib_send_create and is non-null (checked in
        // create()). The library Arc in this struct keeps libndi loaded until after this.
        let sender = self.sender;
        unsafe { (self.library.send_destroy)(sender) };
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

/// Folders that hold the copy of libndi Hark ships with: the `ndi` folder in
/// the app's resource dir, macOS `Contents/Frameworks`, and the folder next to
/// the executable for a portable copy.
fn bundled_dirs(resource_ndi_dir: Option<&Path>, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = resource_ndi_dir.map(Path::to_path_buf).into_iter().collect();
    if let Some(dir) = exe_dir {
        if cfg!(target_os = "macos") {
            out.push(dir.join("../Frameworks"));
        }
        out.push(dir.to_path_buf());
    }
    out
}

/// Every place to look for the NDI library, most preferred first. Pure so tests
/// can check the order without touching the filesystem or process env.
///
/// `NDI_RUNTIME_DIR_V6` wins so someone can point Hark at a newer runtime. The
/// copy Hark ships with comes next, ahead of system folders, so an older or
/// stray libndi there never replaces the version Hark was built against.
fn library_candidates(env_dir: Option<&Path>, bundled: &[PathBuf], dev_base: &Path) -> Vec<PathBuf> {
    let names = library_file_names();
    let mut out = Vec::new();
    for dir in env_dir.into_iter().chain(bundled.iter().map(PathBuf::as_path)) {
        out.extend(names.iter().map(|n| dir.join(n)));
    }
    out.extend(standard_install_paths());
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

/// BGRX for an opaque feed, so receivers don't treat it as a key source and
/// NDI can skip the alpha plane. BGRA when the background is see-through.
fn fourcc_for(alpha_mode: NdiAlphaMode) -> u32 {
    match alpha_mode {
        NdiAlphaMode::NoneOpaque => u32::from_le_bytes(*b"BGRX"),
        NdiAlphaMode::StraightAlpha | NdiAlphaMode::PremultipliedAlpha => u32::from_le_bytes(*b"BGRA"),
    }
}

/// Copy canvas RGBA pixels into NDI's BGRA/BGRX order. The SDK wants 255 in
/// the X byte of BGRX, so an opaque feed gets 255 there.
/// Canvas pixels come in straight RGBA. Premultiplied mode scales the colour
/// by alpha so soft edges key at the right brightness.
fn rgba_to_ndi(rgba: &[u8], out: &mut [u8], alpha_mode: NdiAlphaMode) {
    let pairs = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks_mut::<4>().0);
    if alpha_mode == NdiAlphaMode::PremultipliedAlpha {
        let mul = |c: u8, a: u8| {
            u8::try_from((u16::from(c) * u16::from(a) + 127) / 255).unwrap_or(u8::MAX)
        };
        for (src, dst) in pairs {
            let a = src[3];
            *dst = [mul(src[2], a), mul(src[1], a), mul(src[0], a), a];
        }
    } else {
        let opaque = alpha_mode == NdiAlphaMode::NoneOpaque;
        for (src, dst) in pairs {
            *dst = [src[2], src[1], src[0], if opaque { 255 } else { src[3] }];
        }
    }
}

fn resolve_library_path(resource_ndi_dir: Option<&Path>) -> Result<PathBuf, NdiError> {
    let env_dir = std::env::var_os("NDI_RUNTIME_DIR_V6")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let bundled = bundled_dirs(resource_ndi_dir, exe_dir.as_deref());
    let dev_base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    first_existing(&library_candidates(env_dir.as_deref(), &bundled, &dev_base))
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
            Some(Path::new("/env/ndi")),
            &bundled_dirs(Some(Path::new("/app/res/ndi")), Some(Path::new("/app/bin"))),
            Path::new("/repo"),
        )
    }

    fn index_of(c: &[PathBuf], p: &Path) -> usize {
        c.iter().position(|x| *x == p).unwrap_or_else(|| panic!("{} missing", p.display()))
    }

    #[test]
    fn env_dir_comes_first() {
        let c = sample();
        assert_eq!(c[0], Path::new("/env/ndi").join(library_file_names()[0]));
    }

    #[test]
    fn bundled_copy_beats_system_installs() {
        let c = sample();
        let name = library_file_names()[0];
        let bundled = index_of(&c, &Path::new("/app/res/ndi").join(name));
        assert!(bundled < index_of(&c, &Path::new("/app/bin").join(name)));
        let first_system = index_of(&c, &standard_install_paths()[0]);
        assert!(bundled < first_system);
        assert!(index_of(&c, &Path::new("/app/bin").join(name)) < first_system);
        if cfg!(target_os = "macos") {
            assert!(index_of(&c, &Path::new("/app/bin/../Frameworks").join(name)) < first_system);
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

    /// Installers ship the lib from the folder scripts/stage-ndi-bundle.ts
    /// fills, under a name the resolver looks for, plus the files NDI's
    /// license asks to go out with it. The SDK itself isn't in git.
    #[test]
    fn bundle_config_matches_lookup() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let read = |f: &str| std::fs::read_to_string(root.join(f)).unwrap();
        let config = read("src-tauri/tauri.bundle.conf.json");
        assert!(
            config.contains("\"../sdk/ndi/bundle/\": \"ndi/\""),
            "{config}"
        );
        assert!(
            config.contains("\"../sdk/ndi/macos/libndi.dylib\""),
            "{config}"
        );
        assert!(config.contains("stage-ndi-bundle.ts"), "{config}");
        let stage = read("scripts/stage-ndi-bundle.ts");
        for shipped in [
            "\"libndi.so.6\"",
            "\"Processing.NDI.Lib.x64.dll\"",
            "\"NDI SDK License Agreement.txt\"",
            "\"libndi_licenses.txt\"",
            "\"EULA-NDI.txt\"",
        ] {
            assert!(stage.contains(shipped), "stage script lacks {shipped}");
        }
        let name = library_file_names()[0];
        assert!(
            stage.contains(&format!("\"{name}\"")) || config.contains(name),
            "{name} never shipped"
        );
        assert!(root.join("src-tauri/EULA-NDI.txt").exists());
    }

    #[test]
    fn resolver_picks_file_in_env_dir() {
        let dir = std::env::temp_dir().join(format!("hark-ndi-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let lib = dir.join(library_file_names()[0]);
        std::fs::write(&lib, b"").unwrap();

        let found = first_existing(&library_candidates(Some(&dir), &[], Path::new("/nope")));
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

    #[test]
    fn a_feed_that_cannot_start_says_so_in_plain_words() {
        let symbol = NdiError::SymbolLoad { symbol: "NDIlib_destroy", message: "undefined symbol".into() };
        for err in [NdiError::EmptySourceName, symbol, NdiError::InitializeFailed, NdiError::SenderCreateFailed] {
            let said = err.to_string();
            for term in ["symbol", "initialization", "instance", "NDIlib"] {
                assert!(!said.contains(term), "{said}");
            }
            assert!(said.ends_with('.'), "{said}");
        }
    }
}

#[cfg(test)]
mod frame_tests {
    use super::*;

    #[test]
    fn whole_rates_go_out_exact() {
        assert_eq!(NdiFrameRate::Fps24.ratio(), (24, 1));
        assert_eq!(NdiFrameRate::Fps25.ratio(), (25, 1));
        assert_eq!(NdiFrameRate::Fps30.ratio(), (30, 1));
        assert_eq!(NdiFrameRate::Fps50.ratio(), (50, 1));
        assert_eq!(NdiFrameRate::Fps60.ratio(), (60, 1));
    }

    #[test]
    fn ntsc_rates_use_1001() {
        assert_eq!(NdiFrameRate::Fps29_97.ratio(), (30_000, 1001));
        assert_eq!(NdiFrameRate::Fps59_94.ratio(), (60_000, 1001));
        assert!((NdiFrameRate::Fps29_97.fps() - 29.97).abs() < 0.001);
    }

    #[test]
    fn rate_names_match_the_frontend() {
        let names: Vec<String> = [
            NdiFrameRate::Fps24,
            NdiFrameRate::Fps25,
            NdiFrameRate::Fps29_97,
            NdiFrameRate::Fps30,
            NdiFrameRate::Fps50,
            NdiFrameRate::Fps59_94,
            NdiFrameRate::Fps60,
        ]
        .iter()
        .map(|r| serde_json::to_string(r).unwrap())
        .collect();
        assert_eq!(
            names,
            ["\"fps24\"", "\"fps25\"", "\"fps2997\"", "\"fps30\"", "\"fps50\"", "\"fps5994\"", "\"fps60\""]
        );
    }

    #[test]
    fn every_size_and_background_has_the_name_and_pixels_the_window_uses() {
        for (size, name, pixels) in [
            (NdiResolution::R720p, "r720p", (1280, 720)),
            (NdiResolution::R1080p, "r1080p", (1920, 1080)),
            (NdiResolution::R4k, "r4k", (3840, 2160)),
        ] {
            assert_eq!(serde_json::json!(size), name);
            assert_eq!(size.dimensions(), pixels, "{name}");
        }
        for (mode, name) in [
            (NdiAlphaMode::NoneOpaque, "noneOpaque"),
            (NdiAlphaMode::StraightAlpha, "straightAlpha"),
            (NdiAlphaMode::PremultipliedAlpha, "premultipliedAlpha"),
        ] {
            assert_eq!(serde_json::json!(mode), name);
        }
    }

    #[test]
    fn opaque_feed_is_bgrx_with_full_x() {
        assert_eq!(fourcc_for(NdiAlphaMode::NoneOpaque), u32::from_le_bytes(*b"BGRX"));
        let mut out = [0u8; 4];
        rgba_to_ndi(&[10, 20, 30, 0], &mut out, NdiAlphaMode::NoneOpaque);
        assert_eq!(out, [30, 20, 10, 255]);
    }

    #[test]
    fn keyed_feed_is_bgra_and_keeps_alpha() {
        assert_eq!(fourcc_for(NdiAlphaMode::StraightAlpha), u32::from_le_bytes(*b"BGRA"));
        let mut out = [0u8; 4];
        rgba_to_ndi(&[10, 20, 30, 77], &mut out, NdiAlphaMode::StraightAlpha);
        assert_eq!(out, [30, 20, 10, 77]);
    }

    #[test]
    fn premultiplied_feed_scales_colour_by_alpha() {
        assert_eq!(fourcc_for(NdiAlphaMode::PremultipliedAlpha), u32::from_le_bytes(*b"BGRA"));
        let mut out = [0u8; 8];
        rgba_to_ndi(
            &[255, 200, 100, 128, 9, 9, 9, 0],
            &mut out,
            NdiAlphaMode::PremultipliedAlpha,
        );
        assert_eq!(out, [50, 100, 128, 128, 0, 0, 0, 0]);
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;

    /// Loads the real libndi from a fake install's `ndi` folder, starts two
    /// senders and pushes frames through both. Skips when sdk/ndi hasn't been
    /// fetched.
    #[test]
    fn real_library_sends_from_bundled_dir() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../").join(dev_sdk_paths()[0]);
        if !src.exists() {
            eprintln!("skipped: {} missing", src.display());
            return;
        }
        let ndi_dir = std::env::temp_dir().join(format!("hark-ndi-live-{}", std::process::id()));
        std::fs::create_dir_all(&ndi_dir).unwrap();
        std::fs::copy(&src, ndi_dir.join(library_file_names()[0])).unwrap();

        let mut rt = NdiRuntime::default();
        rt.set_resource_ndi_dir(ndi_dir.clone());
        let req = |name: &str, alpha_mode| NdiStartRequest {
            source_name: name.into(),
            resolution: NdiResolution::R720p,
            frame_rate: NdiFrameRate::Fps29_97,
            alpha_mode,
        };
        rt.start("audience".into(), req("Hark test main", NdiAlphaMode::NoneOpaque)).unwrap();
        rt.start("stage".into(), req("Hark test stage", NdiAlphaMode::StraightAlpha)).unwrap();
        // A still picture is sent again only once there is one.
        assert!(matches!(rt.repeat_frame("audience"), Err(NdiError::NoFrameYet)));
        assert!(matches!(rt.repeat_frame("missing"), Err(NdiError::SessionNotActive)));
        let frame = vec![128u8; 1280 * 720 * 4];
        rt.send_frame_rgba("audience", 1280, 720, &frame).unwrap();
        rt.repeat_frame("audience").unwrap();
        for _ in 0..3 {
            rt.send_frame_rgba("audience", 1280, 720, &frame).unwrap();
            rt.send_frame_rgba("stage", 1280, 720, &frame).unwrap();
        }
        // Stopping one output leaves the other sending.
        rt.stop("stage");
        rt.send_frame_rgba("audience", 1280, 720, &frame).unwrap();
        drop(rt);
        std::fs::remove_dir_all(&ndi_dir).unwrap();
    }
}
