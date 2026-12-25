//! External API integrations for the Hark application.
//!
//! Runs the OSC server and the HTTP API, which uses Axum.

pub mod coerce;
pub mod command;
mod door;
pub mod error;
pub mod http;
pub mod hub;
pub mod osc;
pub mod pairing;
pub mod relay;
pub mod search;
pub mod status;

pub use coerce::{coerce_bool, coerce_f32_normalized, coerce_string, parse_osc};
pub use command::{allowed, CommandSink, Policy, RemoteCommand, Role, Source};
pub use error::CommandError;
pub use http::{start_http_server, HttpConfig, HttpHandle, HttpStartResult};
pub use hub::{
    new_key, ClientCounts, Hub, Notice, Notify, PictureInfo, PictureState, PictureUpdate, RelayState, Reply, Via,
    MAX_PICTURE_BYTES,
};
pub use pairing::CodeInfo;
pub use search::{Found, Hit, HitKind, SearchError, SearchKind, SearchProvider, Searcher, QUERY_MAX};
pub use relay::{relay_base, relay_link, start_relay, RelayHandle};
pub use status::{new_shared_status, push_status, SharedStatus, StatusSnapshot};
pub use osc::{start_osc_listener, OscConfig, OscHandle, OscStartResult};
