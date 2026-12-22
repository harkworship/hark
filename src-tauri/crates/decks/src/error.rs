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
    use io::ErrorKind::{FileTooLarge, NotFound, PermissionDenied, QuotaExceeded, ReadOnlyFilesystem, StorageFull};
    match e.kind() {
        StorageFull | QuotaExceeded => "the disk is full. Free some space, then try again.".into(),
        FileTooLarge => "that drive can't hold a file this big. Use another drive.".into(),
        ReadOnlyFilesystem => "that drive is read-only. Use another drive.".into(),
        PermissionDenied => "this computer doesn't let Hark use that file or folder.".into(),
        NotFound => "the file or folder isn't there any more.".into(),
        _ => e.to_string(),
    }
}

pub type Result<T, E = DeckError> = std::result::Result<T, E>;

impl DeckError {
    pub(crate) fn io(what: impl Into<String>, source: io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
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
        assert_eq!(disk_reason(&e), "the file or folder isn't there any more.");
    }

    #[test]
    fn a_fault_with_no_plain_words_keeps_the_systems() {
        assert_eq!(disk_reason(&io::Error::other("the stick was pulled out")), "the stick was pulled out");
    }
}
