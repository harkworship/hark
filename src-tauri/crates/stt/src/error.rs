use thiserror::Error;

/// The operator reads these when listening ends on its own. The log gets the `Debug` text.
#[non_exhaustive]
#[derive(Error, Debug, Clone)]
pub enum SttError {
    #[error("connection failed: {0}")]
    ConnectionFailed(String),

    /// A REST call got no answer inside its limit, though the connection was made. A connect
    /// that never finished is `ConnectionFailed`.
    #[error("Deepgram did not answer in time")]
    TimedOut,

    /// A REST call connected, then the connection broke before an answer came.
    #[error("connection dropped: {0}")]
    Dropped(String),

    #[error("WebSocket error: {0}")]
    WebSocketError(String),

    /// Deepgram answered with an HTTP status, at the handshake or on a REST call.
    #[error("Deepgram answered with status {0}")]
    Http(u16),

    /// The provider will not go on. The text is for the operator as it stands.
    #[error("{0}")]
    Refused(String),

    #[error("API key is missing")]
    ApiKeyMissing,

    #[error("send error: {0}")]
    SendError(String),

    #[error("parse error: {0}")]
    ParseError(String),

    #[error("The speech model is gone from this computer. Download it in Settings > Speech to text, or use Deepgram.")]
    ModelNotFound(String),

    #[error(
        "Hark couldn't open the speech model. Close other programs and try again. If that doesn't \
         help, remove the model in Settings > Speech to text and download it again."
    )]
    ModelLoadFailed(String),

    #[error("Speech on this computer stopped unexpectedly. Start listening again.")]
    WorkerFailed(String),
}
