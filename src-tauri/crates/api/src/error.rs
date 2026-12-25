use thiserror::Error;

#[derive(Debug, Error)]
pub enum CommandError {
    #[error("Unknown OSC address: {0}")]
    UnknownAddress(String),

    #[error("Missing argument for address: {address}")]
    MissingArgument { address: String },

    #[error("Type coercion failed: expected {expected}, got {got}")]
    TypeCoercion { expected: String, got: String },

    /// Hark's own failure, such as a port it can't bind. Settings shows the
    /// text as it is, after "Hark couldn't open control pads:" or "remote control:".
    #[error("{0}")]
    Server(String),

    #[error("Value out of range: {value} not in [{min}, {max}]")]
    OutOfRange { value: f32, min: f32, max: f32 },
}

impl CommandError {
    /// A server that couldn't start, in words for the operator. `why` goes to the log.
    pub(crate) fn no_server(why: std::fmt::Arguments<'_>) -> Self {
        log::warn!("{why}");
        Self::Server(
            "This computer didn't let Hark use the network. Check its security software, \
             restart Hark, then try again."
                .into(),
        )
    }
}
