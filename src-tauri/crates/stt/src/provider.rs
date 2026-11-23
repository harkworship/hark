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
