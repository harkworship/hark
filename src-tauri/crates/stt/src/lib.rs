//! Speech-to-text integration for the Hark application.
//!
//! Live transcription with two providers. Deepgram runs in the cloud and
//! streams over a WebSocket with keyword boosting. Whisper runs offline on
//! this machine through whisper.cpp.
//!
//! # Key types
//!
//! - [`SttProvider`] is the trait each backend implements.
//! - [`DeepgramClient`] is the Deepgram WebSocket and REST provider.
//! - [`TranscriptEvent`] is a streaming transcript event, such as a partial or final.
//! - [`SttConfig`] holds the API settings.
//! - [`SttError`] is the error type for STT operations.
//!
//! # Feature flags
//!
//! - `rest-fallback` adds the REST fallback client.
//! - `whisper` adds the local Whisper provider.

// whisper.cpp supports one GPU backend at a time, and macOS builds already get
// Metal through the target-gated whisper-rs dependency. Stop the build here
// instead of producing one with two backends that doesn't work.
#[cfg(all(feature = "vulkan", target_os = "macos"))]
compile_error!("the `vulkan` feature is not supported on macOS because whisper-rs uses Metal there");

pub mod deepgram;
pub mod error;
pub mod keyterms;
pub mod provider;
pub mod rest;
pub mod types;

#[cfg(feature = "whisper")]
pub mod speed;
#[cfg(feature = "whisper")]
pub mod whisper;

pub use deepgram::DeepgramClient;
pub use error::SttError;
pub use keyterms::bible_keyterms;
pub use provider::SttProvider;
pub use types::{SttConfig, TranscriptEvent, Word};

#[cfg(feature = "whisper")]
pub use whisper::WhisperProvider;
