//! Speech on this computer: the Whisper model it needs and whether this
//! computer is quick enough to use it.
//!
//! Installers don't carry the 874 MB model. Setup or Settings downloads it on
//! request into the app's data folder. Before that, a few seconds of the same
//! maths Whisper does tell the operator how late the words would be, so a
//! computer that can't keep up is pointed at Deepgram instead.

#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use hark_decks::disk_reason;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::io::AsyncWriteExt;

use crate::events::EVENT_WHISPER_DOWNLOAD;
use crate::state::{lock_or_recover, AppState};

pub const MODEL_FILE: &str = "ggml-large-v3-turbo-q8_0.bin";
/// Pinned to one commit, so the file always matches `MODEL_SHA256`.
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q8_0.bin";
pub const MODEL_BYTES: u64 = 874_188_075;
const MODEL_SHA256: &str = "317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1";

/// Room left on the disk after the download, so the computer isn't left full.
const DISK_SPARE: u64 = 200 * 1024 * 1024;
/// Whisper's own memory while it listens, about 1.2 GB, with a little over.
const MEMORY_NEEDED: u64 = 1_500 * 1024 * 1024;
/// How often the download tells the window how far it has got.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// Words this quickly after each phrase feel live.
const GOOD_SECONDS: f64 = 2.0;
/// Past this, a phrase takes longer to turn into words than a preacher takes
/// to say one, so Whisper falls further behind as the sermon goes on.
const KEEPS_UP_SECONDS: f64 = 5.0;

/// The download and the speed check, one of each at a time.
#[derive(Default)]
pub struct ModelJobs {
    downloading: AtomicBool,
    cancel: AtomicBool,
    checking: AtomicBool,
}

/// The threads Whisper uses: half the computer's, so the screens keep the rest.
#[cfg(feature = "whisper")]
pub fn whisper_threads() -> i32 {
    let parallelism = std::thread::available_parallelism().map_or(4, usize::from);
    i32::try_from(parallelism / 2).unwrap_or(2).max(1)
}

/// Whether this processor has the instructions Hark's whisper.cpp is built
/// for. Without them Whisper crashes the whole app, so it must never start.
pub fn processor_supported() -> bool {
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    {
        std::arch::is_x86_feature_detected!("avx2")
            && std::arch::is_x86_feature_detected!("fma")
            && std::arch::is_x86_feature_detected!("f16c")
    }
    #[cfg(not(any(target_arch = "x86", target_arch = "x86_64")))]
    {
        true
    }
}

#[cfg(feature = "whisper")]
pub const OLD_PROCESSOR: &str =
    "This computer's processor is too old for speech on this computer. Use Deepgram instead.";
#[cfg(feature = "whisper")]
pub const NO_MODEL: &str =
    "Speech on this computer isn't downloaded yet. Download it in Settings > Speech to text, or use Deepgram.";

fn part_path(dir: &Path) -> PathBuf {
    dir.join(format!("{MODEL_FILE}.part"))
}

/// Where Hark keeps a downloaded model.
fn download_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|d| d.join("models").join("whisper"))
        .map_err(|e| format!("Hark couldn't find its data folder: {e}"))
}

/// A model a developer put in the repo, or one an installer carried.
fn shipped_model<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("models")
        .join("whisper")
        .join(MODEL_FILE);
    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("models").join("whisper").join(MODEL_FILE));
    [Some(dev), bundled]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

/// The model Whisper should load, if this computer has one.
pub fn find_model<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    shipped_model(app).or_else(|| {
        download_dir(app)
            .ok()
            .map(|d| d.join(MODEL_FILE))
            .filter(|p| is_whole(p))
    })
}

/// A downloaded model of another size was cut short or damaged since, so it's fetched again.
fn is_whole(model: &Path) -> bool {
    std::fs::metadata(model).is_ok_and(|m| m.is_file() && m.len() == MODEL_BYTES)
}

/// Bytes in Hark's model folder that no download finished with: one that stopped part
/// way, and a model that was damaged since.
fn unfinished_bytes(dir: &Path) -> u64 {
    let model = dir.join(MODEL_FILE);
    let damaged = (!is_whole(&model)).then_some(model);
    std::iter::once(part_path(dir))
        .chain(damaged)
        .filter_map(|file| std::fs::metadata(file).ok())
        .map(|m| m.len())
        .sum()
}

/// A damaged model is no use to the next download, and could leave it no room.
fn clear_damaged(dir: &Path) -> std::io::Result<()> {
    let model = dir.join(MODEL_FILE);
    if is_whole(&model) {
        return Ok(());
    }
    match std::fs::remove_file(model) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    /// The model is on this computer.
    pub ready: bool,
    /// It was downloaded, so Hark can remove it. A shipped one stays.
    pub removable: bool,
    pub downloading: bool,
    /// The download's size, for the button.
    pub bytes: u64,
    /// Bytes of a download that stopped part way, kept so it can pick up, or of a model
    /// that was damaged since. Remove clears both.
    pub partial: u64,
}

#[tauri::command]
pub fn whisper_model_status<R: Runtime>(app: AppHandle<R>, jobs: State<'_, ModelJobs>) -> ModelStatus {
    status(&app, &jobs)
}

fn status<R: Runtime>(app: &AppHandle<R>, jobs: &ModelJobs) -> ModelStatus {
    let shipped = shipped_model(app).is_some();
    let ready = find_model(app).is_some();
    let partial = download_dir(app).map_or(0, |d| unfinished_bytes(&d));
    ModelStatus {
        ready,
        removable: ready && !shipped,
        downloading: jobs.downloading.load(Ordering::SeqCst),
        bytes: MODEL_BYTES,
        partial,
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    received: u64,
    total: u64,
    /// "download", then "check" while the file is compared with the original.
    stage: &'static str,
}

/// Clears the download flag however the download ends.
struct Downloading<'a>(&'a ModelJobs);

impl Drop for Downloading<'_> {
    fn drop(&mut self) {
        self.0.downloading.store(false, Ordering::SeqCst);
    }
}

/// Downloads the model and replies once it is ready to use. A broken
/// connection keeps what arrived, so the next try picks up from there.
#[tauri::command]
pub async fn download_whisper_model<R: Runtime>(
    app: AppHandle<R>,
    jobs: State<'_, ModelJobs>,
) -> Result<ModelStatus, String> {
    if find_model(&app).is_some() {
        return Ok(status(&app, &jobs));
    }
    if jobs.downloading.swap(true, Ordering::SeqCst) {
        return Err("The speech model is already downloading.".into());
    }
    let flag = Downloading(&jobs);
    jobs.cancel.store(false, Ordering::SeqCst);

    let dir = download_dir(&app)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Hark couldn't make a folder for the speech model: {}", disk_reason(&e)))?;
    clear_damaged(&dir)
        .map_err(|e| format!("Hark couldn't replace the damaged speech model: {}", disk_reason(&e)))?;
    let part = part_path(&dir);
    let done = dir.join(MODEL_FILE);

    let result = fetch(&app, &jobs, &dir, &part).await;
    if jobs.cancel.load(Ordering::SeqCst) {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(CANCELLED.into());
    }
    result?;

    emit_progress(&app, MODEL_BYTES, "check");
    let check = part.clone();
    let matches = tokio::task::spawn_blocking(move || file_sha256(&check))
        .await
        .map_err(|e| format!("Hark couldn't check the download: {e}"))?
        .map_err(|e| format!("Hark couldn't check the download: {e}"))?
        == MODEL_SHA256;
    if !matches {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("The download arrived damaged. Press Download to try again.".into());
    }
    let whole = done.clone();
    tokio::task::spawn_blocking(move || hark_decks::name_when_stored(&part, &whole))
        .await
        .map_err(|e| format!("Hark couldn't save the speech model: {e}"))?
        .map_err(|e| format!("Hark couldn't save the speech model: {}", disk_reason(&e)))?;
    log::info!("[Whisper] Model downloaded to {}", done.display());
    drop(flag);
    Ok(status(&app, &jobs))
}

const CANCELLED: &str = "Download cancelled";
/// How soon Cancel takes hold while the connection is quiet.
const CANCEL_POLL: Duration = Duration::from_millis(100);

/// Runs `work` until it ends or the operator cancels. A stalled connection
/// would otherwise hold Cancel for the whole read timeout.
async fn unless_cancelled<T>(
    cancel: &AtomicBool,
    work: impl std::future::Future<Output = T>,
) -> Result<T, String> {
    let cancelled = async {
        while !cancel.load(Ordering::SeqCst) {
            tokio::time::sleep(CANCEL_POLL).await;
        }
    };
    tokio::select! {
        out = work => Ok(out),
        () = cancelled => Err(CANCELLED.into()),
    }
}

/// Streams the model into `part`, starting from whatever it already holds.
async fn fetch<R: Runtime>(
    app: &AppHandle<R>,
    jobs: &ModelJobs,
    dir: &Path,
    part: &Path,
) -> Result<(), String> {
    let have = tokio::fs::metadata(part).await.map_or(0, |m| m.len());
    // Hark closed while checking a finished download. The check runs again.
    if have >= MODEL_BYTES {
        return Ok(());
    }
    if let Some(free) = free_space(dir) {
        let needed = MODEL_BYTES.saturating_sub(have) + DISK_SPARE;
        if free < needed {
            return Err(format!(
                "There isn't enough room on this computer's disk. The speech model needs {} more free.",
                megabytes(needed - free)
            ));
        }
    }

    stream(MODEL_URL, MODEL_BYTES, have, &jobs.cancel, part, |received| {
        emit_progress(app, received, "download");
    })
    .await
}

/// Streams `url` into `part`, which already holds its first `have` bytes.
async fn stream(
    url: &str,
    total: u64,
    have: u64,
    cancel: &AtomicBool,
    part: &Path,
    tell: impl Fn(u64),
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Hark couldn't start the download: {e}"))?;
    let mut request = client.get(url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut response = unless_cancelled(cancel, request.send())
        .await?
        .map_err(|e| broken(&e))?;
    let status = response.status();
    let resumed = status == reqwest::StatusCode::PARTIAL_CONTENT;
    if !status.is_success() {
        return Err(format!(
            "The download server said no ({status}). Try again later, or use Deepgram."
        ));
    }

    let file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(part)
        .await
        .map_err(|e| format!("Hark couldn't save the download: {}", disk_reason(&e)))?;
    let mut file = tokio::io::BufWriter::with_capacity(1 << 20, file);
    let mut received = if resumed { have } else { 0 };
    let mut told = Instant::now();
    tell(received);

    while let Some(chunk) = unless_cancelled(cancel, response.chunk())
        .await?
        .map_err(|e| broken(&e))?
    {
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Hark couldn't save the download: {}", disk_reason(&e)))?;
        received += chunk.len() as u64;
        if told.elapsed() >= PROGRESS_EVERY {
            told = Instant::now();
            tell(received);
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Hark couldn't save the download: {}", disk_reason(&e)))?;
    tell(received);
    if received != total {
        return Err(
            "The download stopped early. Press Download to pick up where it left off.".into(),
        );
    }
    Ok(())
}

fn broken(e: &reqwest::Error) -> String {
    let why = if e.is_timeout() || e.is_connect() {
        "the internet connection dropped"
    } else {
        "the connection broke"
    };
    format!("The download stopped because {why}. Press Download to pick up where it left off.")
}

fn emit_progress<R: Runtime>(app: &AppHandle<R>, received: u64, stage: &'static str) {
    let _ = app.emit(
        EVENT_WHISPER_DOWNLOAD,
        DownloadProgress {
            received,
            total: MODEL_BYTES,
            stage,
        },
    );
}

/// Decimal megabytes, as the window shows the download's size.
fn megabytes(bytes: u64) -> String {
    format!("{} MB", bytes.div_ceil(1_000_000))
}

fn file_sha256(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

/// Free bytes on the disk that holds `dir`, if the computer says.
fn free_space(dir: &Path) -> Option<u64> {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| dir.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(sysinfo::Disk::available_space)
}

#[tauri::command]
pub fn cancel_whisper_download(jobs: State<'_, ModelJobs>) {
    if jobs.downloading.load(Ordering::SeqCst) {
        jobs.cancel.store(true, Ordering::SeqCst);
    }
}

/// Removes a downloaded model and any half-finished download. A model that
/// came with Hark stays.
#[tauri::command(async)]
pub fn delete_whisper_model<R: Runtime>(
    app: AppHandle<R>,
    jobs: State<'_, ModelJobs>,
    state: State<'_, Mutex<AppState>>,
) -> Result<ModelStatus, String> {
    if jobs.downloading.load(Ordering::SeqCst) {
        return Err("Cancel the download before removing the speech model.".into());
    }
    if lock_or_recover(&state).stt_active.load(Ordering::SeqCst) {
        return Err("Stop listening before removing the speech model.".into());
    }
    let dir = download_dir(&app)?;
    for path in [dir.join(MODEL_FILE), part_path(&dir)] {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Hark couldn't remove the speech model: {}", disk_reason(&e))),
        }
    }
    Ok(status(&app, &jobs))
}

/// How well speech on this computer would go.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Words arrive within a couple of seconds of each phrase.
    Good,
    /// Words arrive late, but Whisper keeps up.
    Slow,
    /// Whisper would fall further behind as the sermon goes on.
    TooSlow,
    /// The processor lacks the instructions Whisper needs.
    OldProcessor,
    /// Not enough free memory to load the model now.
    LowMemory,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpeedCheck {
    pub verdict: Verdict,
    /// Seconds from the end of a phrase to its words, when measured.
    pub phrase_seconds: Option<f64>,
}

pub fn verdict_for(phrase_seconds: f64) -> Verdict {
    if phrase_seconds <= GOOD_SECONDS {
        Verdict::Good
    } else if phrase_seconds <= KEEPS_UP_SECONDS {
        Verdict::Slow
    } else {
        Verdict::TooSlow
    }
}

/// Clears the check flag however the check ends.
struct Checking<'a>(&'a ModelJobs);

impl Drop for Checking<'_> {
    fn drop(&mut self) {
        self.0.checking.store(false, Ordering::SeqCst);
    }
}

/// Times this computer at Whisper's main work for about two seconds and says
/// how late the words would be. Needs no model.
#[tauri::command]
pub async fn check_whisper_speed(
    jobs: State<'_, ModelJobs>,
    state: State<'_, Mutex<AppState>>,
) -> Result<SpeedCheck, String> {
    if !processor_supported() {
        return Ok(SpeedCheck {
            verdict: Verdict::OldProcessor,
            phrase_seconds: None,
        });
    }
    if !cfg!(feature = "whisper") {
        return Err(
            "Speech on this computer isn't part of this copy of Hark. Use Deepgram.".into(),
        );
    }
    if lock_or_recover(&state).stt_active.load(Ordering::SeqCst) {
        return Err("Stop listening first. The speed check needs the whole computer.".into());
    }
    if jobs.checking.swap(true, Ordering::SeqCst) {
        return Err("The speed check is already running.".into());
    }
    let _flag = Checking(&jobs);

    let mut system = sysinfo::System::new();
    system.refresh_memory();
    if system.available_memory() < MEMORY_NEEDED {
        return Ok(SpeedCheck {
            verdict: Verdict::LowMemory,
            phrase_seconds: None,
        });
    }

    let seconds = measure().await?;
    Ok(SpeedCheck {
        verdict: verdict_for(seconds),
        phrase_seconds: Some(seconds),
    })
}

/// Seconds a phrase would take on this computer.
#[cfg(feature = "whisper")]
async fn measure() -> Result<f64, String> {
    let threads = whisper_threads();
    let gflops = tokio::task::spawn_blocking(move || {
        hark_stt::speed::measure_gflops(threads, Duration::from_secs(2))
    })
    .await
    .map_err(|e| format!("The speed check stopped: {e}"))?
    .map_err(|e| format!("The speed check stopped: {e}"))?;
    let seconds = hark_stt::speed::phrase_seconds(gflops);
    log::info!(
        "[Whisper] Speed check: {gflops:.1} GFLOPS on {threads} threads, {seconds:.1}s a phrase"
    );
    Ok(seconds)
}

/// Never reached: without Whisper the speed check returns before it measures.
#[cfg(not(feature = "whisper"))]
fn measure() -> std::future::Ready<Result<f64, String>> {
    std::future::ready(Err("This copy of Hark has no speech to measure.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verdicts_follow_the_seconds() {
        assert_eq!(verdict_for(0.8), Verdict::Good);
        assert_eq!(verdict_for(GOOD_SECONDS), Verdict::Good);
        assert_eq!(verdict_for(3.0), Verdict::Slow);
        assert_eq!(verdict_for(KEEPS_UP_SECONDS), Verdict::Slow);
        assert_eq!(verdict_for(5.1), Verdict::TooSlow);
        assert_eq!(verdict_for(100.0), Verdict::TooSlow);
    }

    #[test]
    fn hashes_a_file() {
        let dir = std::env::temp_dir().join(format!("hark-whisper-hash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("abc");
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(
            file_sha256(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_model_that_was_cut_short_is_not_ready() {
        let path = std::env::temp_dir().join(format!("hark-whisper-size-{}", std::process::id()));
        assert!(!is_whole(&path));
        let file = std::fs::File::create(&path).unwrap();
        assert!(!is_whole(&path));
        // Set to the size only, so it takes no room on the disk.
        file.set_len(MODEL_BYTES).unwrap();
        assert!(is_whole(&path));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_damaged_model_can_be_removed_and_leaves_its_room_to_the_next_download() {
        let dir = std::env::temp_dir().join(format!("hark-whisper-damaged-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sized = |file: PathBuf, bytes| std::fs::File::create(file).unwrap().set_len(bytes).unwrap();
        clear_damaged(&dir).unwrap();
        assert_eq!(unfinished_bytes(&dir), 0);

        sized(dir.join(MODEL_FILE), 600);
        sized(part_path(&dir), 30);
        assert_eq!(unfinished_bytes(&dir), 630, "Settings offers to remove both");
        clear_damaged(&dir).unwrap();
        assert_eq!(unfinished_bytes(&dir), 30, "what was downloaded so far stays");

        sized(dir.join(MODEL_FILE), MODEL_BYTES);
        clear_damaged(&dir).unwrap();
        assert!(is_whole(&dir.join(MODEL_FILE)));
        assert_eq!(unfinished_bytes(&dir), 30, "a whole model isn't left over");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn free_space_reads_the_disk_holding_a_folder() {
        assert!(free_space(&std::env::temp_dir()).is_some_and(|b| b > 0));
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_stops_a_stalled_wait() {
        let cancel = AtomicBool::new(false);
        let started = tokio::time::Instant::now();
        let (out, ()) = tokio::join!(
            unless_cancelled(&cancel, std::future::pending::<()>()),
            async {
                tokio::time::sleep(Duration::from_millis(50)).await;
                cancel.store(true, Ordering::SeqCst);
            }
        );
        assert_eq!(out, Err(CANCELLED.to_string()));
        assert!(started.elapsed() < CANCEL_POLL * 2, "a cancel waits one poll at most");
    }

    /// Downloads "abcdef" onto a part file holding "abc", from a server that gives `answer`.
    async fn resume(name: &str, answer: &'static str) -> (Result<(), String>, String) {
        use tokio::io::AsyncReadExt;

        let part = std::env::temp_dir().join(format!("hark-whisper-{name}-{}", std::process::id()));
        std::fs::write(&part, "abc").unwrap();
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model", server.local_addr().unwrap());
        let answering = async {
            let (mut asked, _) = server.accept().await.unwrap();
            let mut request = [0; 2048];
            let read = asked.read(&mut request).await.unwrap();
            asked.write_all(answer.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&request[..read]).to_lowercase()
        };
        let cancel = AtomicBool::new(false);
        let (done, request) = tokio::join!(stream(&url, 6, 3, &cancel, &part, |_| {}), answering);
        assert!(request.contains("range: bytes=3-"), "{request}");
        let held = std::fs::read_to_string(&part).unwrap();
        std::fs::remove_file(&part).unwrap();
        (done, held)
    }

    #[tokio::test]
    async fn a_download_goes_on_from_what_the_server_sends() {
        let rest = "HTTP/1.1 206 Partial Content\r\ncontent-length: 3\r\nconnection: close\r\n\r\ndef";
        assert_eq!(resume("rest", rest).await, (Ok(()), "abcdef".into()));
        // A server that doesn't do ranges sends the whole file, so what was there goes.
        let whole = "HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\nabcdef";
        assert_eq!(resume("whole", whole).await, (Ok(()), "abcdef".into()));
        let short = "HTTP/1.1 206 Partial Content\r\ncontent-length: 1\r\nconnection: close\r\n\r\nd";
        let (done, held) = resume("short", short).await;
        assert!(done.unwrap_err().contains("stopped early"));
        assert_eq!(held, "abcd", "kept for the next try");
    }

    #[tokio::test]
    async fn finished_work_is_not_cancelled() {
        let cancel = AtomicBool::new(false);
        assert_eq!(unless_cancelled(&cancel, async { 7 }).await, Ok(7));
    }

    #[cfg(feature = "whisper")]
    #[test]
    fn whisper_gets_at_least_one_thread() {
        assert!(whisper_threads() >= 1);
    }
}
