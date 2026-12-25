//! What can go wrong between Hark and Deepgram, and the words the operator gets for it.

use crate::error::SttError;

/// What went wrong with Deepgram, as far as the operator needs to know.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Trouble {
    Key,
    Credit,
    RateLimited,
    Unwell,
    Offline,
    /// A 4xx at the handshake that is not about the key, credit or rate.
    Refused,
    /// A proxy or the network said no (403, 407) after Deepgram had worked.
    Blocked,
}

impl Trouble {
    /// `ever_up` is whether the socket has connected before. A proxy can start saying
    /// 403 or 407 mid-service, which is the network's doing and can pass. At the
    /// start a 403 is the key's.
    pub(super) fn of(error: &SttError, ever_up: bool) -> Self {
        match error {
            SttError::Http(403 | 407) if ever_up => Self::Blocked,
            SttError::Http(401 | 403) => Self::Key,
            SttError::Http(402) => Self::Credit,
            SttError::Http(429) => Self::RateLimited,
            // A request timeout can pass. Other 4xx answers won't change on a retry.
            SttError::Http(408) => Self::Unwell,
            SttError::Http(400..=499) => Self::Refused,
            SttError::Http(_) | SttError::ParseError(_) => Self::Unwell,
            _ => Self::Offline,
        }
    }

    /// Retrying cannot fix these, so the session ends and says why.
    pub(super) fn fatal(self) -> bool {
        matches!(self, Self::Key | Self::Credit | Self::Refused)
    }

    /// What the operator reads when the start never worked. Retrying is theirs to do.
    pub(super) fn start_message(self) -> &'static str {
        match self {
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Try again in a minute, \
                 or switch to Whisper in Settings."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Try again in a minute, \
                 or switch to Whisper in Settings."
            }
            Self::Offline => {
                "Can't reach Deepgram. Check the internet connection and try again, \
                 or switch to Whisper in Settings."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram. Check the network and try again, \
                 or switch to Whisper in Settings."
            }
            Self::Key | Self::Credit | Self::Refused => self.message(),
        }
    }

    /// Said once the backup has carried words, which the first notice could not promise.
    pub(super) fn message_with_backup(self) -> &'static str {
        match self {
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Offline => {
                "Deepgram's live connection is down. Words still arrive, a few \
                 seconds late, through the backup. Hark keeps trying to reconnect."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram's live connection. Words still \
                 arrive, a few seconds late, through the backup. Hark keeps trying."
            }
            Self::Key | Self::Credit | Self::Refused => self.message(),
        }
    }

    pub(super) fn message(self) -> &'static str {
        match self {
            Self::Key => "Deepgram rejected the API key. Check it in Settings.",
            Self::Credit => {
                "Deepgram has no credit left. Add credit at deepgram.com, \
                 or switch to Whisper in Settings."
            }
            Self::RateLimited => {
                "Deepgram is limiting requests right now. Hark keeps trying \
                 and carries on as soon as it lets us in."
            }
            Self::Unwell => {
                "Deepgram is having trouble on its side. Hark keeps trying \
                 and carries on when it is back."
            }
            Self::Offline => {
                "Can't reach Deepgram. Check the internet connection. Hark keeps the \
                 last 30 seconds of speech and catches up when it is back."
            }
            Self::Refused => {
                "Deepgram refused the request. Check the Deepgram settings."
            }
            Self::Blocked => {
                "A proxy or the network is blocking Deepgram. Check the network, or switch \
                 to Whisper in Settings. Hark keeps trying."
            }
        }
    }
}
