use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub confidence: f64,
    pub punctuated_word: Option<String>,
}

#[derive(Debug, Clone)]
pub enum TranscriptEvent {
    Partial {
        transcript: String,
        words: Vec<Word>,
    },
    Final {
        transcript: String,
        words: Vec<Word>,
        confidence: f64,
        speech_final: bool,
    },
    /// The speech has ended: Deepgram's utterance end, or Whisper's VAD closing a segment.
    UtteranceEnd,
    SpeechStarted,
    /// A chunk is on its way to inference, by Whisper or by Deepgram's REST backup. Its
    /// `Final`, if the text is not empty, comes before the matching `Transcribed`.
    Transcribing,
    /// Inference of one chunk is done, whether or not it made a `Final`.
    Transcribed,
    /// Speech went by that no one read: a chunk that came back with empty text or failed, a
    /// fragment dropped for a full queue, or the gap while a lost link was down.
    Unheard,
    Error(String),
    /// Speech was lost and will not be transcribed. Unlike `Error`, it says nothing
    /// about the connection, and it still reaches the operator after a stop.
    Missed(String),
    /// The live connection is blocked, and speech goes through a slower backup. The
    /// session works, so unlike `Error` this is not a failure of the start.
    Late(String),
    Connected,
    Disconnected,
}

#[derive(Debug, Clone)]
pub struct SttConfig {
    pub api_key: String,
    pub model: String,
    pub language: Option<String>,
}

impl Default for SttConfig {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            model: "nova-3".to_string(),
            language: None,
        }
    }
}
