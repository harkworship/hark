//! Hark Cloud commands: sign-in, the account, and sermon summaries. The tokens
//! stay in `hark-notes` and its store, so the window never holds one.

#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use hark_notes::{
    base_url, AccountReply, CloudClient, CloudError, Status, SummaryReply, SummaryRequest,
    TokenStore,
};
use tauri::{Runtime, State};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::state::{lock_or_recover, off_main};

/// How long the browser has to come back before sign-in gives up.
const SIGN_IN_WAIT: Duration = Duration::from_secs(5 * 60);

/// What the server sees as the name of this computer, so the person can tell
/// their devices apart.
const DEVICE_NAME_FALLBACK: &str = "Hark";
const DEVICE_NAME_MAX_CHARS: usize = 80;

pub struct CloudState {
    client: Arc<CloudClient>,
    /// The sign-in that is waiting for the browser, with its number, so one
    /// that ends does not cancel a newer one.
    signing_in: Mutex<Option<(u64, oneshot::Sender<()>)>>,
    attempts: AtomicU64,
}

impl CloudState {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            client: Arc::new(CloudClient::new(TokenStore::new(dir), base_url())),
            signing_in: Mutex::new(None),
            attempts: AtomicU64::new(0),
        }
    }

    fn waiting(&self) -> std::sync::MutexGuard<'_, Option<(u64, oneshot::Sender<()>)>> {
        self.signing_in
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Take the turn of the sign-in that is waiting, which ends. The answer is the new
    /// one's number, and what tells it to stop.
    fn take_turn(&self) -> (u64, oneshot::Receiver<()>) {
        let (tx, rx) = oneshot::channel();
        let id = self.attempts.fetch_add(1, Ordering::Relaxed);
        if let Some((_, old)) = self.waiting().replace((id, tx)) {
            let _ = old.send(());
        }
        (id, rx)
    }

    /// Sign-in `id` has ended. A newer one goes on waiting.
    fn end_turn(&self, id: u64) {
        let mut waiting = self.waiting();
        if waiting.as_ref().is_some_and(|(n, _)| *n == id) {
            *waiting = None;
        }
    }

    /// Stop the sign-in that is waiting, if any.
    fn cancel(&self) {
        if let Some((_, tx)) = self.waiting().take() {
            let _ = tx.send(());
        }
    }
}

fn device_name() -> String {
    sysinfo::System::host_name()
        .map(|n| {
            n.trim()
                .chars()
                .take(DEVICE_NAME_MAX_CHARS)
                .collect::<String>()
        })
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| DEVICE_NAME_FALLBACK.to_owned())
}

/// Whether someone is signed in, without asking the server.
#[tauri::command]
pub fn cloud_status(state: State<'_, CloudState>) -> Status {
    state.client.status()
}

/// Open the browser to sign in and wait for it to come back. A second call
/// cancels the first.
#[tauri::command]
pub async fn cloud_sign_in(state: State<'_, CloudState>) -> Result<(), CloudError> {
    let (id, stopped) = state.take_turn();
    let result = state
        .client
        .sign_in(
            &device_name(),
            |url| open::that_detached(url).map_err(|e| e.to_string()),
            stopped,
            SIGN_IN_WAIT,
        )
        .await;
    state.end_turn(id);
    result
}

#[tauri::command]
pub fn cloud_cancel_sign_in(state: State<'_, CloudState>) {
    state.cancel();
}

/// Sign out here, and tell the server if it can be reached.
#[tauri::command]
pub async fn cloud_sign_out(state: State<'_, CloudState>) -> Result<(), CloudError> {
    state.cancel();
    state.client.sign_out().await
}

#[tauri::command]
pub async fn cloud_account(state: State<'_, CloudState>) -> Result<AccountReply, CloudError> {
    state.client.account().await
}

/// Move this computer to another church the account belongs to.
#[tauri::command]
pub async fn cloud_switch_church(
    state: State<'_, CloudState>,
    church_id: Uuid,
) -> Result<AccountReply, CloudError> {
    state.client.switch_church(church_id).await
}

#[tauri::command]
pub async fn cloud_accept_invite(
    state: State<'_, CloudState>,
    id: Uuid,
) -> Result<AccountReply, CloudError> {
    state.client.accept_invite(id).await
}

#[tauri::command]
pub async fn cloud_decline_invite(
    state: State<'_, CloudState>,
    id: Uuid,
) -> Result<(), CloudError> {
    state.client.decline_invite(id).await
}

#[tauri::command]
pub async fn cloud_summarize(
    state: State<'_, CloudState>,
    request: SummaryRequest,
) -> Result<SummaryReply, CloudError> {
    state.client.summarize(&request).await
}

/// Open Hark Cloud's web portal in the browser, where owners manage the plan.
#[tauri::command]
pub fn cloud_open_portal() -> Result<(), String> {
    open::that_detached(format!("{}/cloud", base_url())).map_err(|e| e.to_string())
}

/// Whether the folder Settings holds for saved summaries is there now. A
/// window can't tell by itself: the file plugin only reaches folders the
/// operator picked this session. A network folder that has gone away can take
/// many seconds to say so, which must not hold the windows up.
#[tauri::command]
pub async fn summary_folder_exists(path: String) -> Result<bool, String> {
    off_main("Hark couldn't check the folder.", move || {
        Ok(!path.is_empty() && std::path::Path::new(&path).is_dir())
    })
    .await
}

/// A summary file name that stays inside the folder: a `.md` name with no
/// separators, drive letters or characters Windows refuses.
fn plain_file_name(name: &str) -> bool {
    name.len() > 3
        && std::path::Path::new(name).extension().is_some_and(|e| e.eq_ignore_ascii_case("md"))
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0', ':', '<', '>', '"', '|', '?', '*'])
}

/// Write a sermon summary into the folder Settings holds, so the window needs
/// no wider file access. A name that is already taken by an earlier sermon
/// goes to `alt` instead, unless `overwrite` says this sermon owns the file.
/// Returns the path it wrote.
#[tauri::command]
pub async fn summary_write_file<R: Runtime>(
    window: tauri::Window<R>,
    folder: String,
    name: String,
    alt: String,
    text: String,
    overwrite: bool,
) -> Result<String, String> {
    // Only the main window saves summaries; the output windows never write files.
    if window.label() != "main" {
        return Err("Only the main window saves summaries.".into());
    }
    off_main("Hark couldn't save it. Try again.", move || {
        // One at a time, so two that overlap never both take a free name.
        let _one = lock_or_recover(&SUMMARIES);
        write_summary(&folder, &name, &alt, &text, overwrite)
    })
    .await
}

static SUMMARIES: Mutex<()> = Mutex::new(());

fn write_summary(folder: &str, name: &str, alt: &str, text: &str, overwrite: bool) -> Result<String, String> {
    let dir = std::path::Path::new(folder);
    if !dir.is_dir() {
        return Err("The folder is not there.".into());
    }
    if !plain_file_name(name) || !plain_file_name(alt) {
        return Err("The file name is not valid.".into());
    }
    let mut path = dir.join(name);
    if !overwrite && path.exists() {
        path = dir.join(alt);
    }
    put_summary(&path, text)
        .map_err(|e| format!("Hark couldn't save it: {}", hark_decks::disk_reason(&e)))?;
    Ok(path.to_string_lossy().into_owned())
}

/// A summary is saved again every time it's rewritten, so a full disk must not cut the
/// last good one short. Where the file can't be replaced, because a program is showing
/// it or the folder takes no new files, it's written in place.
fn put_summary(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    hark_decks::replace_file(path, text.as_bytes()).or_else(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied || hark_decks::open_elsewhere(&e) {
            std::fs::write(path, text)
        } else {
            Err(e)
        }
    })
}

/// Open a saved summary in the program the computer uses for it.
#[tauri::command]
pub async fn summary_open_file(path: String) -> Result<(), String> {
    off_main("Hark couldn't open the file. Try again.", move || open_summary(&path)).await
}

fn open_summary(path: &str) -> Result<(), String> {
    let file = std::path::Path::new(path);
    // Only summaries, so the window can't open a program through this.
    if !summary_extension(file) {
        return Err("Hark only opens summaries saved as .md or .txt.".into());
    }
    if !file.is_file() {
        return Err(
            "Hark can't find the file now. Look for it in the folder it was saved to.".into(),
        );
    }
    open::that_detached(path)
        .map_err(|_| "No program on this computer opened the file. Open it from its folder.".into())
}

/// A summary is saved as Markdown or plain text, in any letter case.
fn summary_extension(file: &std::path::Path) -> bool {
    file.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("txt"))
}

#[cfg(test)]
mod sign_in_tests {
    use serde_json::json;
    use tauri::Manager;

    use super::*;
    use crate::test_app::Hark;

    #[test]
    fn cancel_stops_the_newest_sign_in_even_after_an_older_one_ends() {
        let hark = Hark::new();
        let state = hark.app.state::<CloudState>();
        let (first, mut first_stopped) = state.take_turn();
        let (second, mut second_stopped) = state.take_turn();
        assert_eq!(first_stopped.try_recv(), Ok(()), "a second press ends the first");
        state.end_turn(first);
        assert!(second_stopped.try_recv().is_err());
        hark.ask("cloud_cancel_sign_in", json!({})).unwrap();
        assert_eq!(second_stopped.try_recv(), Ok(()));
        state.end_turn(second);

        let (third, mut third_stopped) = state.take_turn();
        state.end_turn(third);
        assert!(state.waiting().is_none(), "one that is over is not kept");
        assert!(third_stopped.try_recv().is_err());
    }
}

#[cfg(test)]
mod summary_file_tests {
    use super::*;

    #[test]
    fn opens_markdown_and_plain_text_only() {
        use std::path::Path;
        assert!(summary_extension(Path::new("C:/notes/Sermon.md")));
        assert!(summary_extension(Path::new("/home/a/notes.TXT")));
        assert!(summary_extension(Path::new("/home/a/notes.Md")));
        assert!(!summary_extension(Path::new("/home/a/notes")));
        assert!(!summary_extension(Path::new("/home/a/run.exe")));
        assert!(!summary_extension(Path::new("/home/a/notes.md.bat")));
    }

    #[test]
    fn names_stay_in_the_folder() {
        assert!(plain_file_name("Sermon summary 2026-12-15.md"));
        assert!(!plain_file_name("../x.md"));
        assert!(!plain_file_name("a\\b.md"));
        assert!(!plain_file_name(".."));
        assert!(!plain_file_name(""));
        assert!(!plain_file_name(".bashrc"));
        assert!(!plain_file_name("start.bat"));
        assert!(!plain_file_name("C:evil.md"));
        assert!(!plain_file_name(".md"));
    }

    /// A new, empty folder for one test. The test removes it.
    fn folder(test: &str) -> (std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("hark-summary-{test}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let folder = dir.to_string_lossy().into_owned();
        (dir, folder)
    }

    #[test]
    fn a_taken_name_goes_to_the_alternative() {
        let (dir, folder) = folder("names");
        let first = write_summary(&folder, "a.md", "b.md", "one", false).unwrap();
        let second = write_summary(&folder, "a.md", "b.md", "two", false).unwrap();
        let again = write_summary(&folder, "a.md", "b.md", "three", true).unwrap();
        assert!(first.ends_with("a.md") && second.ends_with("b.md") && again.ends_with("a.md"));
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "three");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // Windows calls a folder in the way a refusal, which `put_summary` takes for a file
    // that can't be replaced.
    #[cfg(unix)]
    #[test]
    fn a_save_that_fails_leaves_the_last_summary_whole() {
        let (dir, folder) = folder("whole");
        let path = write_summary(&folder, "a.md", "b.md", "one", false).unwrap();
        // Nothing can be written beside it, as on a full disk.
        std::fs::create_dir(dir.join("a.md.tmp")).unwrap();
        let e = write_summary(&folder, "a.md", "b.md", "two", true).unwrap_err();
        assert!(e.starts_with("Hark couldn't save it: "), "{e}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "one");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A program that shows the summary can keep Windows from replacing the file while it
    /// still lets Hark write in it. A folder that takes no new files does the same here.
    #[cfg(unix)]
    #[test]
    fn a_summary_that_cannot_be_replaced_is_written_in_place() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, folder) = folder("in-place");
        let path = write_summary(&folder, "a.md", "b.md", "one", false).unwrap();
        let allow = |mode| {
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        allow(0o555);
        let saved = write_summary(&folder, "a.md", "b.md", "two", true);
        allow(0o755);
        assert_eq!(saved.as_ref(), Ok(&path));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
