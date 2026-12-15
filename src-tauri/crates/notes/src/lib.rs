//! The Hark Cloud client: browser sign-in, the saved session, and sermon
//! summaries. Hark Cloud is our own server, so the operator needs no key of
//! their own.
//!
//! The app builds one [`CloudClient`]. It keeps the tokens to itself, so the
//! frontend only sees whether someone is signed in, and results.

mod client;
mod error;
mod pkce;
mod protocol;
mod signin;
mod store;
#[cfg(test)]
mod testing;

pub use client::{base_url, CloudClient, Status, Timeouts, DEFAULT_URL, URL_ENV};
pub use error::{CloudError, Kind};
pub use protocol::{
    AccountReply, Allowance, Church, InviteForYou, Plan, PlanKind, Role, SummaryReply,
    SummaryRequest, SwitchChurch, MAX_TRANSCRIPT_CHARS,
};
pub use store::TokenStore;
