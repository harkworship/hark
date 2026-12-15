#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! New look and the Hark Builder. The work, and the built-in key, are in the
//! `hark-claude` crate. One job runs at a time, and Cancel drops it.

use std::sync::Mutex;

use hark_claude::{DesignError, DesignEvent, DesignRequest};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tokio::task::AbortHandle;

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
#[tauri::command]
pub async fn stash_notes(app: AppHandle, name: String, data: String) -> Result<String, String> {
    use base64::Engine as _;

    let file_name = std::path::Path::new(&name)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_owned)
        .ok_or_else(|| "Hark can't use this file.".to_string())?;
    let cap = hark_claude::NotesFormat::from_path(std::path::Path::new(&file_name))
        .ok_or_else(|| "Hark can't use this file.".to_string())?
        .byte_limit();
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Hark couldn't find its data folder.".to_string())?
        .join(NOTES_FOLDER);

    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data.as_bytes())
            .map_err(|_| "Hark couldn't read this file. Try adding it again.".to_string())?;
        if bytes.len() as u64 > cap {
            return Err(format!("{file_name} is too big to read."));
        }
        prune_drops(&dir, KEEP_DROPS - 1);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros())
            .unwrap_or_default();
        let folder = dir.join(format!("{stamp:020}"));
        std::fs::create_dir_all(&folder)
            .map_err(|_| "Hark couldn't keep a copy of this file.".to_string())?;
        let path = folder.join(&file_name);
        std::fs::write(&path, bytes)
            .map_err(|_| "Hark couldn't keep a copy of this file.".to_string())?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "Hark couldn't keep a copy of this file.".to_string())?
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
pub async fn claude_design(
    app: AppHandle,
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
}
