//! Opening the library as Hark starts: the Bibles and hymnals built into
//! Hark, and the file that holds the ones the operator added.
//!
//! A library that won't open never stops Hark. Slides, media and countdowns
//! work without it, and the main window tells the operator what is missing.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use hark_bible::{BibleDb, BibleError};
use tauri::{AppHandle, Manager, Runtime};

use crate::state::{lock_or_recover, AppState};

/// What went wrong with the library, for the main window to put into words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LibraryFault {
    /// The built-in library isn't where the installer put it.
    Missing,
    /// The built-in library is there but can't be read.
    Damaged,
    /// The built-in library opened. The Bibles and hymnals added to it didn't.
    AdditionsUnread,
}

/// The library as it opened, with what went wrong if anything did.
struct Opened {
    db: Option<BibleDb>,
    fault: Option<LibraryFault>,
}

/// Open the library and keep it in `AppState`, with any fault beside it.
pub fn load<R: Runtime>(app: &AppHandle<R>) {
    let bundled = bundled_path(app);
    let additions = additions_path(app);
    let opened = open(&bundled, additions.as_deref());
    if opened.fault.is_none() {
        log::info!("Library opened from {}", bundled.display());
    }

    let state = app.state::<Mutex<AppState>>();
    let mut state = lock_or_recover(&state);
    state.library_fault = opened.fault;
    if let Some(db) = opened.db {
        db.set_hymnals_off(&state.hymnals_off);
        state.bible_db = Some(Arc::new(db));
    }
}

/// `hark.db` among the installed files, or in the source tree for a dev build.
fn bundled_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .resource_dir()
        .map(|dir| dir.join("hark.db"))
        .ok()
        .filter(|path| path.exists())
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../data/hark.db"))
}

/// Where the operator's own Bibles and hymnals are kept, with its folder made.
fn additions_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .inspect_err(|e| log::warn!("No data folder for added Bibles and hymnals: {e}"))
        .ok()?
        .join("hymnals");
    std::fs::create_dir_all(&dir)
        .inspect_err(|e| log::warn!("Could not create {}: {e}", dir.display()))
        .ok()?;
    Some(dir.join("user-hymnals.db"))
}

/// Open the built-in library at `bundled` with the operator's `additions`. If
/// the two don't open together, the built-in one is tried by itself, so a
/// fault in the additions still leaves the Bible.
fn open(bundled: &Path, additions: Option<&Path>) -> Opened {
    // SQLite would make an empty file here.
    if !bundled.exists() {
        log::error!("The library is missing from {}", bundled.display());
        return Opened { db: None, fault: Some(LibraryFault::Missing) };
    }
    if let Some(additions) = additions {
        match readable(BibleDb::open_with_user_db(bundled, additions)) {
            Ok(db) => return Opened { db: Some(db), fault: None },
            Err(e) => log::error!("The library did not open with {}: {e}", additions.display()),
        }
    }
    match readable(BibleDb::open(bundled)) {
        Ok(db) => Opened { db: Some(db), fault: Some(LibraryFault::AdditionsUnread) },
        Err(e) => {
            log::error!("The library at {} can't be read: {e}", bundled.display());
            Opened { db: None, fault: Some(LibraryFault::Damaged) }
        }
    }
}

/// Keep a library only if it lists a built-in Bible. An empty file opens
/// without an error and would fail at the first lookup, mid-service.
fn readable(db: Result<BibleDb, BibleError>) -> Result<BibleDb, String> {
    let db = db.map_err(|e| e.to_string())?;
    let bibles = db.list_translations().map_err(|e| e.to_string())?;
    if bibles.iter().any(|b| b.built_in) {
        Ok(db)
    } else {
        Err("it holds no Bible".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hark_bible::testing::{bible_with, TempDb};

    /// A library file with one Bible in it, closed and ready to open.
    fn library() -> TempDb {
        let (db, file) = bible_with(&[(1, "KJV")]);
        drop(db);
        file
    }

    fn bibles(opened: &Opened) -> usize {
        opened.db.as_ref().map_or(0, |db| db.list_translations().unwrap().len())
    }

    #[test]
    fn a_whole_library_opens_and_keeps_what_is_added() {
        let (bundled, additions) = (library(), TempDb::new("additions"));

        let opened = open(bundled.path(), Some(additions.path()));

        assert_eq!(opened.fault, None);
        assert_eq!(bibles(&opened), 1);
        assert!(opened.db.unwrap().keeps_additions());
    }

    #[test]
    fn a_missing_library_is_a_fault_and_no_empty_file_takes_its_place() {
        let (bundled, additions) = (TempDb::new("gone"), TempDb::new("additions"));

        let opened = open(bundled.path(), Some(additions.path()));

        assert_eq!(opened.fault, Some(LibraryFault::Missing));
        assert!(opened.db.is_none());
        assert!(!bundled.path().exists());
    }

    #[test]
    fn a_damaged_library_is_a_fault_and_not_a_crash() {
        let whole = std::fs::read(library().path()).unwrap();
        let cut_short = whole[..whole.len() / 2].to_vec();
        for (what, bytes) in [("junk", vec![7; 8192]), ("cut short", cut_short), ("empty", vec![])] {
            let (bundled, additions) = (TempDb::new("damaged"), TempDb::new("additions"));
            std::fs::write(bundled.path(), bytes).unwrap();

            for additions in [Some(additions.path()), None] {
                let opened = open(bundled.path(), additions);

                assert_eq!(opened.fault, Some(LibraryFault::Damaged), "{what}");
                assert!(opened.db.is_none(), "{what}");
            }
        }
    }

    #[test]
    fn unreadable_additions_leave_the_built_in_bible_and_the_file_as_it_was() {
        let (bundled, additions) = (library(), TempDb::new("additions"));
        let junk = vec![7; 8192];
        std::fs::write(additions.path(), &junk).unwrap();

        let opened = open(bundled.path(), Some(additions.path()));

        assert_eq!(opened.fault, Some(LibraryFault::AdditionsUnread));
        assert_eq!(bibles(&opened), 1);
        assert!(!opened.db.unwrap().keeps_additions());
        assert_eq!(std::fs::read(additions.path()).unwrap(), junk);
    }

    #[test]
    fn with_nowhere_to_keep_additions_the_built_in_bible_still_opens() {
        let bundled = library();

        let opened = open(bundled.path(), None);

        assert_eq!(opened.fault, Some(LibraryFault::AdditionsUnread));
        assert_eq!(bibles(&opened), 1);
    }
}
