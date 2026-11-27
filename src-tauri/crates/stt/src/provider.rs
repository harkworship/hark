use hark_audio::AudioFrame;
use tokio::sync::mpsc;

use crate::{DeepgramClient, SttError, TranscriptEvent};

pub enum SttProvider {
    Deepgram(DeepgramClient),
    #[cfg(feature = "whisper")]
    Whisper(crate::WhisperProvider),
}

impl SttProvider {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Deepgram(_) => "deepgram",
            #[cfg(feature = "whisper")]
            Self::Whisper(_) => "whisper",
        }
    }

    /// Hands a Whisper worker the slot it must hold until its model is dropped. Deepgram
    /// has no slot.
    #[cfg(feature = "whisper")]
    #[must_use]
    pub fn in_slot(self, slot: crate::SlotGuard) -> Self {
        match self {
            Self::Whisper(provider) => Self::Whisper(provider.in_slot(slot)),
            deepgram @ Self::Deepgram(_) => deepgram,
        }
    }

    pub async fn start(
        self,
        audio: mpsc::Receiver<AudioFrame>,
        events: mpsc::Sender<TranscriptEvent>,
    ) -> Result<(), SttError> {
        match self {
            Self::Deepgram(provider) => provider.start(audio, events).await,
            #[cfg(feature = "whisper")]
            Self::Whisper(provider) => provider.start(audio, events).await,
        }
    }
}
