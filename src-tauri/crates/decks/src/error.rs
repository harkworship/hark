use std::io;

use zip::result::ZipError;

/// Everything that can go wrong with a deck on disk. Each message is written
/// for the operator: what happened, and what to do.
#[derive(Debug, thiserror::Error)]
pub enum DeckError {
    #[error("Hark couldn't {what}: {}", disk_reason(.source))]
    Io {
        what: String,
        #[source]
        source: io::Error,
    },
    #[error("Hark couldn't read a saved deck: {0}")]
    Json(#[from] serde_json::Error),
    #[error("That isn't a valid deck id.")]
    BadId,
    #[error("Hark can't store this kind of picture ({0}).")]
    BadMedia(String),
    #[error("That file isn't a Hark deck, or it is damaged. Export the deck again from the computer it came from.")]
    NotADeck,
    #[error("This deck was made with a newer Hark. Update Hark to open it.")]
    TooNew,
    #[error("This deck file is damaged or too large to open ({0}). Export it again and try once more.")]
    BadFile(String),
    #[error("The old presentations file has a deck Hark can't read ({0}). It was left as it is.")]
    BadLibrary(String),
}

impl From<ZipError> for DeckError {
    fn from(e: ZipError) -> Self {
        let source = match e {
            ZipError::Io(e) => e,
            e => io::Error::other(e),
        };
        Self::io("read or write the deck file", source)
    }
}

/// Why a file couldn't be read or written, in words the operator can act on.
/// It ends a sentence such as "Hark couldn't save it: ". A fault with no plain
/// words here keeps the system's own.
pub fn disk_reason(e: &io::Error) -> String {
    use io::ErrorKind::{
        FileTooLarge, NotFound, PermissionDenied, QuotaExceeded, ReadOnlyFilesystem, ResourceBusy, StorageFull,
    };
    match e.kind() {
        StorageFull | QuotaExceeded => "the disk is full. Free some space, then try again.".into(),
        FileTooLarge => "that drive can't hold a file this big. Use another drive.".into(),
        ReadOnlyFilesystem => "that drive is read-only. Use another drive.".into(),
        PermissionDenied => "this computer doesn't let Hark use that file or folder. Check its permissions, or ask whoever looks after this computer.".into(),
        NotFound => "the file or folder isn't there any more. If it was on a stick or another drive, plug that back in.".into(),
        _ if drive_gone(e) => "that drive stopped answering. Check that it's connected, then try again.".into(),
        ResourceBusy => IN_USE.into(),
        _ if open_elsewhere(e) => IN_USE.into(),
        _ => e.to_string(),
    }
}

const IN_USE: &str = "another program is using that file. Close it there, then try again.";

/// The drive was pulled out, or it failed. For most of this Rust has no kind, only
/// the system's own number.
fn drive_gone(e: &io::Error) -> bool {
    use io::ErrorKind::{
        HostUnreachable, NetworkDown, NetworkUnreachable, NotConnected, StaleNetworkFileHandle,
        TimedOut,
    };
    // Not ready, not working, no longer there (55, 433), the network let go (59, 64),
    // changed under the open file, no disk in it, a failed read or write, and not
    // connected.
    #[cfg(windows)]
    const FAULTS: &[i32] = &[21, 31, 55, 59, 64, 433, 1006, 1112, 1117, 1167];
    // EIO, ENXIO and ENODEV, and EHOSTDOWN from a shared folder.
    #[cfg(target_os = "macos")]
    const FAULTS: &[i32] = &[5, 6, 19, 64];
    #[cfg(not(any(windows, target_os = "macos")))]
    const FAULTS: &[i32] = &[5, 6, 19, 112];
    matches!(
        e.kind(),
        // A shared folder on a computer that no longer answers.
        HostUnreachable | NetworkDown | NetworkUnreachable | NotConnected | StaleNetworkFileHandle | TimedOut
    ) || e.raw_os_error().is_some_and(|n| FAULTS.contains(&n))
}

/// Another program has the file, or a part of it, to itself. Only Windows does this,
/// and Rust has no kind for it either.
pub fn open_elsewhere(e: &io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33))
}

pub type Result<T, E = DeckError> = std::result::Result<T, E>;

impl DeckError {
    pub(crate) fn io(what: impl Into<String>, source: io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
        }
    }

    /// A deck file that stopped being read. The system numbers its own faults, such as a
    /// stick that was pulled out. One with no number is zip saying the bytes are wrong.
    pub(crate) fn read(source: io::Error) -> Self {
        if source.raw_os_error().is_some() {
            Self::io("read this deck file", source)
        } else {
            Self::BadFile(source.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    #[test]
    fn a_full_disk_is_said_in_plain_words() {
        for kind in [ErrorKind::StorageFull, ErrorKind::QuotaExceeded] {
            let e = DeckError::io("write a picture", kind.into());
            assert_eq!(
                e.to_string(),
                "Hark couldn't write a picture: the disk is full. Free some space, then try again."
            );
        }
    }

    #[test]
    fn a_full_disk_inside_a_deck_file_is_still_a_full_disk() {
        let e = DeckError::from(ZipError::Io(ErrorKind::StorageFull.into()));
        assert!(e.to_string().contains("the disk is full"), "{e}");
    }

    #[test]
    fn a_file_that_has_gone_is_said_in_plain_words() {
        let e = std::fs::read("no such folder/talk.harkpres").unwrap_err();
        assert_eq!(
            disk_reason(&e),
            "the file or folder isn't there any more. If it was on a stick or another drive, plug that back in."
        );
    }

    #[test]
    fn a_file_hark_may_not_use_says_what_to_do() {
        assert_eq!(
            disk_reason(&ErrorKind::PermissionDenied.into()),
            "this computer doesn't let Hark use that file or folder. Check its permissions, or ask whoever looks after this computer."
        );
    }

    #[test]
    fn a_drive_that_was_pulled_out_is_said_in_plain_words() {
        // Pulled out while reading or writing, then gone when the next file was asked for.
        #[cfg(windows)]
        let codes = [21, 31, 55, 59, 64, 433, 1006, 1112, 1117, 1167];
        #[cfg(target_os = "macos")]
        let codes = [5, 6, 19, 64];
        #[cfg(not(any(windows, target_os = "macos")))]
        let codes = [5, 6, 19, 112];
        for code in codes {
            assert_eq!(
                disk_reason(&io::Error::from_raw_os_error(code)),
                "that drive stopped answering. Check that it's connected, then try again.",
                "fault {code}"
            );
        }
    }

    #[test]
    fn a_shared_folder_that_went_away_is_said_like_a_drive_that_did() {
        for kind in [
            ErrorKind::HostUnreachable,
            ErrorKind::NetworkDown,
            ErrorKind::NetworkUnreachable,
            ErrorKind::NotConnected,
            ErrorKind::StaleNetworkFileHandle,
            ErrorKind::TimedOut,
        ] {
            assert_eq!(
                disk_reason(&kind.into()),
                "that drive stopped answering. Check that it's connected, then try again.",
                "{kind}"
            );
        }
    }

    #[test]
    fn a_file_another_program_has_open_is_said_in_plain_words() {
        #[cfg(windows)]
        let busy = [32, 33].map(io::Error::from_raw_os_error);
        #[cfg(not(windows))]
        let busy = [io::Error::from(ErrorKind::ResourceBusy)];
        for e in busy {
            assert_eq!(
                disk_reason(&e),
                "another program is using that file. Close it there, then try again.",
                "{e}"
            );
        }
    }

    #[test]
    fn a_drive_that_cannot_take_the_file_sends_the_operator_to_another() {
        for (kind, reason) in [
            (ErrorKind::FileTooLarge, "that drive can't hold a file this big. Use another drive."),
            (ErrorKind::ReadOnlyFilesystem, "that drive is read-only. Use another drive."),
        ] {
            assert_eq!(disk_reason(&kind.into()), reason);
        }
    }

    #[test]
    fn a_fault_with_no_plain_words_keeps_the_systems() {
        assert_eq!(disk_reason(&io::Error::other("the archive is odd")), "the archive is odd");
    }
}
