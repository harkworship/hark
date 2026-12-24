#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! New look and the Hark Builder. The work, and the built-in key, are in the
//! `hark-claude` crate. One job runs at a time, and Cancel drops it.

use std::sync::Mutex;

use hark_claude::{DesignError, DesignEvent, DesignRequest};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tokio::task::AbortHandle;

use super::upload::{in_place, Upload};

/// The job that is running, if any.
#[derive(Default)]
pub struct DesignJobs(Mutex<Option<(String, AbortHandle)>>);

impl DesignJobs {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<(String, AbortHandle)>> {
        // A panic while holding this lock leaves nothing half-written.
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Clears the slot, and stops the job, when the command ends or is dropped,
/// for instance when the webview goes away mid-job.
struct Running<'a> {
    jobs: &'a DesignJobs,
    id: String,
    abort: AbortHandle,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.abort.abort();
        let mut slot = self.jobs.lock();
        if slot.as_ref().is_some_and(|(id, _)| *id == self.id) {
            *slot = None;
        }
    }
}

/// Where a dropped notes file is kept while the Hark Builder reads it.
const NOTES_FOLDER: &str = "notes-drop";

/// Keep the bytes of a notes file dropped on the Presentations tab, and
/// return the path. A dropped `File` has no path in the webview, and the
/// Hark Builder reads notes by path. Each drop gets its own folder and only the
/// last few are kept, so Try again on an earlier job still reads its own file
/// and nothing piles up.
#[tauri::command(async)]
pub fn stash_notes<R: Runtime>(app: AppHandle<R>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let file = Upload::of(&request)?;
    let file_name = std::path::Path::new(&file.name)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_owned)
        .ok_or_else(|| "Hark can't use this file.".to_string())?;
    let cap = hark_claude::NotesFormat::from_path(std::path::Path::new(&file_name))
        .ok_or_else(|| "Hark can't use this file.".to_string())?
        .byte_limit();
    if file.bytes.len() as u64 > cap {
        return Err(format!("{file_name} is too big to read."));
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Hark couldn't find its data folder.".to_string())?
        .join(NOTES_FOLDER);

    in_place("Hark couldn't keep a copy of this file.", || {
        prune_drops(&dir, KEEP_DROPS - 1);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros())
            .unwrap_or_default();
        let folder = dir.join(format!("{stamp:020}"));
        std::fs::create_dir_all(&folder)
            .map_err(|_| "Hark couldn't keep a copy of this file.".to_string())?;
        let path = folder.join(&file_name);
        std::fs::write(&path, file.bytes)
            .map_err(|_| "Hark couldn't keep a copy of this file.".to_string())?;
        Ok(path.to_string_lossy().into_owned())
    })
}

/// How many dropped notes files are kept.
const KEEP_DROPS: usize = 3;

/// Remove all but the newest `keep` drops. Folder names are zero-padded
/// times, so they sort oldest first. Loose files are from before drops had
/// folders and always go. Only ever this folder: a missing one is fine, and so
/// is a failed clean-up.
fn prune_drops(dir: &std::path::Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut folders = Vec::new();
    for path in entries.filter_map(Result::ok).map(|e| e.path()) {
        if path.is_dir() {
            folders.push(path);
        } else {
            std::fs::remove_file(&path).ok();
        }
    }
    folders.sort();
    let extra = folders.len().saturating_sub(keep);
    for path in folders.into_iter().take(extra) {
        std::fs::remove_dir_all(&path).ok();
    }
}

/// Ask for a design plan. Returns the plan's JSON text. Progress and token
/// use go to `on_event`, and a failure is `{ kind, retryAfter? }`.
#[tauri::command]
pub async fn claude_design<R: Runtime>(
    app: AppHandle<R>,
    jobs: State<'_, DesignJobs>,
    job_id: String,
    request: DesignRequest,
    on_event: Channel<DesignEvent>,
) -> Result<String, DesignError> {
    if !hark_claude::has_key() {
        return Err(DesignError::NoKey);
    }
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| DesignError::Unavailable)?;

    let task = {
        let mut slot = jobs.lock();
        if slot.is_some() {
            return Err(DesignError::Busy);
        }
        let task = tauri::async_runtime::spawn(async move {
            hark_claude::design(request, &data_dir, |e| {
                // The webview may have gone. The job still finishes or is dropped.
                on_event.send(e).ok();
            })
            .await
        });
        *slot = Some((job_id.clone(), task.inner().abort_handle()));
        task
    };
    let guard = Running {
        jobs: &jobs,
        id: job_id,
        abort: task.inner().abort_handle(),
    };

    let joined = task.await;
    drop(guard);
    match joined {
        Ok(Ok(out)) => Ok(out.text),
        Ok(Err(e)) => Err(e),
        Err(tauri::Error::JoinError(e)) if e.is_cancelled() => Err(DesignError::Cancelled),
        // A panic is Hark's bug, and the operator is told the build stopped.
        Err(e) => {
            log::error!("design job stopped: {e}");
            Err(DesignError::Failed)
        }
    }
}

/// Stop the job with this id. A job that already finished, or never started,
/// is left alone.
#[tauri::command]
pub fn claude_cancel(jobs: State<'_, DesignJobs>, job_id: String) {
    if let Some((id, abort)) = jobs.lock().as_ref() {
        if *id == job_id {
            abort.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn prune_drops_keeps_the_newest() {
        let dir = std::env::temp_dir().join(format!("hark-notes-drop-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        for stamp in ["00000000000000000003", "00000000000000000001", "00000000000000000002"] {
            std::fs::create_dir_all(dir.join(stamp)).unwrap();
            std::fs::write(dir.join(stamp).join("notes.docx"), b"x").unwrap();
        }
        // An older single-file drop from before folders were used.
        std::fs::write(dir.join("old.docx"), b"x").unwrap();

        prune_drops(&dir, 2);
        let mut left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["00000000000000000002", "00000000000000000003"]);

        prune_drops(&dir.join("missing"), 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn each_dropped_notes_file_keeps_its_own_words() {
        let hark = crate::test_app::Hark::new();
        let drop = |name: &str, words: &str| hark.drop_file("stash_notes", name, words.as_bytes());
        // The same name twice, as when the notes are changed and dropped again.
        let first = drop("Sunday.txt", "one").unwrap();
        let second = drop("Sunday.txt", "two").unwrap();
        let read = |path: &serde_json::Value| std::fs::read_to_string(path.as_str().unwrap()).unwrap();
        assert_eq!((read(&first), read(&second)), ("one".into(), "two".into()));
        // A name can't lead out of the folder, and a file the Builder can't read isn't kept.
        let outside = drop("../../Sunday.txt", "one").unwrap();
        assert!(std::path::Path::new(outside.as_str().unwrap()).starts_with(hark.folder.join(NOTES_FOLDER)));
        assert_eq!(drop("Sunday.exe", "one").unwrap_err(), "Hark can't use this file.");
    }

    #[test]
    fn cancel_stops_only_the_job_it_names() {
        let hark = crate::test_app::Hark::new();
        let jobs = hark.app.state::<DesignJobs>();
        let (go_on, told) = tokio::sync::oneshot::channel::<()>();
        let task = tauri::async_runtime::spawn(told);
        *jobs.lock() = Some(("two".into(), task.inner().abort_handle()));
        hark.ask("claude_cancel", json!({ "jobId": "one" })).unwrap();
        let _ = go_on.send(());
        let ended = tauri::async_runtime::block_on(task);
        assert!(matches!(ended, Ok(Ok(()))), "a late cancel of the job before leaves this one: {ended:?}");

        let task = tauri::async_runtime::spawn(std::future::pending::<()>());
        *jobs.lock() = Some(("two".into(), task.inner().abort_handle()));
        hark.ask("claude_cancel", json!({ "jobId": "two" })).unwrap();
        let ended = tauri::async_runtime::block_on(task);
        assert!(matches!(ended, Err(tauri::Error::JoinError(e)) if e.is_cancelled()));
    }
}
