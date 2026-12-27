//! Audio input capture for the Hark application.
//!
//! Lists input devices, captures live audio with `cpal`, applies gain,
//! converts to fixed frames of mono f32 PCM and runs voice activity detection to split
//! speech into segments.
//!
//! # Key types
//!
//! - [`capture::AudioCapture`] holds a live audio stream.
//! - [`DeviceInfo`], [`AudioConfig`] and [`AudioFrame`] carry settings and data.
//! - [`AudioError`] is the error type for audio operations.

pub mod types;
pub mod error;
pub mod device;
pub mod meter;
pub mod music;
pub mod capture;
pub mod vad;
mod pcm;

pub use types::*;
pub use error::*;
pub use vad::{Vad, VadConfig, VadTransition};
