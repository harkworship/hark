//! One Hark at a time.
//!
//! Every Hark keeps the schedule, the settings and the rest in memory and writes whole
//! files. With two open on one data folder, the last to save wiped what the other had
//! added. A second one is easy to start: a slow laptop shows nothing for a moment, so the
//! icon gets clicked again.
//!
//! The first Hark holds a lock on a file in the data folder. The system lets go of it
//! when that Hark ends, however it ends, so a crash never keeps the next one out.

use std::fs::{File, TryLockError};
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime};

const LOCK: &str = "open.lock";

/// A Hark this young may not show its window yet, so another click of the icon is the same start.
const STARTING: Duration = Duration::from_secs(10);

/// How long to wait for a Hark that is still saving its files on the way out.
const CLOSING: Duration = Duration::from_secs(3);
const LOOK_AGAIN: Duration = Duration::from_millis(100);

#[derive(Debug)]
enum Claim {
    /// No other Hark is open. It stays so for as long as the file is held.
    Ours(File),
    /// Another one is just starting.
    Starting,
    /// Another one is open.
    Open,
}

/// The lock on Hark's data folder. An error says why the folder can't be locked, such as
/// one on a network drive. Hark opens without it then. `None` when another Hark is open,
/// once the operator has heard of it.
pub fn claim(identifier: &str) -> Option<io::Result<File>> {
    let Some(folder) = dirs::data_local_dir() else {
        return Some(Err(io::Error::other("this computer names no data folder")));
    };
    match claim_in(&folder.join(identifier), std::thread::sleep) {
        Ok(Claim::Ours(lock)) => Some(Ok(lock)),
        Err(e) => Some(Err(e)),
        Ok(Claim::Starting) => None,
        Ok(Claim::Open) => {
            rfd::MessageDialog::new()
                .set_title("Hark is already open")
                .set_description("Look for its window. If it has stopped working, close it and start Hark again.")
                .show();
            None
        }
    }
}

fn claim_in(folder: &Path, mut pause: impl FnMut(Duration)) -> io::Result<Claim> {
    std::fs::create_dir_all(folder)?;
    let lock = File::options().create(true).truncate(false).write(true).open(folder.join(LOCK))?;
    let mut waited = Duration::ZERO;
    loop {
        match lock.try_lock() {
            Ok(()) => {
                lock.set_modified(SystemTime::now())?;
                return Ok(Claim::Ours(lock));
            }
            Err(TryLockError::Error(e)) => return Err(e),
            Err(TryLockError::WouldBlock) if waited < CLOSING => {
                pause(LOOK_AGAIN);
                waited += LOOK_AGAIN;
            }
            Err(TryLockError::WouldBlock) => break,
        }
    }
    // Looked at last: when the Hark that was closing let go, another start may have taken over.
    let age = lock.metadata()?.modified()?.elapsed();
    Ok(if age.is_ok_and(|age| age < STARTING + waited) { Claim::Starting } else { Claim::Open })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_app::Folder;

    fn started(lock: &File, ago: Duration) {
        lock.set_modified(SystemTime::now() - ago).unwrap();
    }

    fn claim_at_once(folder: &Path) -> io::Result<Claim> {
        claim_in(folder, |_| {})
    }

    fn ours(folder: &Path) -> File {
        match claim_at_once(folder).unwrap() {
            Claim::Ours(lock) => lock,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_second_hark_is_told_the_first_is_open() {
        let folder = Folder::new();
        let first = ours(&folder);
        started(&first, STARTING + CLOSING);
        assert!(matches!(claim_at_once(&folder), Ok(Claim::Open)));
    }

    #[test]
    fn a_double_click_on_the_icon_is_one_start() {
        let folder = Folder::new();
        let _first = ours(&folder);
        assert!(matches!(claim_at_once(&folder), Ok(Claim::Starting)));
    }

    #[test]
    fn hark_opens_again_once_the_first_has_ended() {
        let folder = Folder::new();
        // The first start of all, when there is no data folder yet.
        let folder = folder.join("new");
        let first = ours(&folder);
        started(&first, STARTING);
        drop(first);
        let again = ours(&folder);
        // It counts as starting from now, not from when the last one did.
        assert!(matches!(claim_at_once(&folder), Ok(Claim::Starting)));
        drop(again);
    }

    #[test]
    fn a_start_waits_for_the_last_hark_to_finish_closing() {
        let folder = Folder::new();
        let mut closing = Some(ours(&folder));
        let next = claim_in(&folder, |_| closing = None);
        assert!(matches!(next, Ok(Claim::Ours(_))));
    }

    #[test]
    fn a_double_click_while_the_last_hark_closes_is_one_start() {
        let folder = Folder::new();
        let lock = ours(&folder);
        started(&lock, STARTING * 100);
        // The first click got the lock while the second one waited.
        let second = claim_in(&folder, |_| started(&lock, Duration::ZERO));
        assert!(matches!(second, Ok(Claim::Starting)));
    }

    #[test]
    fn the_wait_itself_does_not_make_a_fresh_start_look_old() {
        let folder = Folder::new();
        let lock = ours(&folder);
        // Clicked again just before the first Hark is ten seconds old.
        let mut age = STARTING.checked_sub(Duration::from_secs(1)).unwrap();
        let second = claim_in(&folder, |wait| {
            age += wait;
            started(&lock, age);
        });
        assert!(age > STARTING);
        assert!(matches!(second, Ok(Claim::Starting)));
    }

    #[test]
    fn two_data_folders_are_two_harks() {
        let (one, other) = (Folder::new(), Folder::new());
        let _first = ours(&one);
        ours(&other);
    }

    #[test]
    fn a_folder_that_cannot_be_locked_says_why() {
        let folder = Folder::new();
        let file = folder.join("file");
        std::fs::write(&file, "").unwrap();
        assert!(claim_at_once(&file).is_err());
    }
}
