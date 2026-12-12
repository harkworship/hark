use std::io;

/// Everything that can go wrong with a deck on disk. Each message is written
/// for the operator: what happened, and what to do.
#[derive(Debug, thiserror::Error)]
pub enum DeckError {
    #[error("Hark couldn't {what}: {source}")]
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

impl From<zip::result::ZipError> for DeckError {
    fn from(e: zip::result::ZipError) -> Self {
        Self::io("read or write the deck file", io::Error::other(e))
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
