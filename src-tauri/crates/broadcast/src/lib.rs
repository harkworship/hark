//! NDI video broadcasting for the Hark application.
//!
//! Loads the NDI SDK at runtime and sends video frames over the network.
//! Several sessions can run at once, each with its own resolution, frame
//! rate and alpha mode.
//!
//! # Key types
//!
//! - [`ndi::NdiRuntime`] manages NDI send sessions.
//! - [`ndi::NdiStartRequest`] holds the settings for one session.
//! - [`ndi::NdiError`] is the error type for NDI operations.

pub mod ndi;
