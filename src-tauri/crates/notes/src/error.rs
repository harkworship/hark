//! What the frontend hears when a Hark Cloud call fails.

use serde::Serialize;

use crate::protocol::{ApiError, ErrorKind};

/// The server's kinds, plus the ones only this side can know.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Unauthorized,
    FreeHourUsed,
    AllowanceUsed,
    Busy,
    SermonCap,
    TooLong,
    Upstream,
    BadReply,
    Refused,
    BadRequest,
    Internal,
    BillingUnavailable,
    NoSubscription,
    OwnerOnly,
    NoChurch,
    NotFound,
    LastOwner,
    /// A kind this version of Hark doesn't know. The message says what happened.
    Other,
    /// No answer: the network is down, or the server took too long.
    Offline,
    /// The operator cancelled sign-in.
    Cancelled,
    /// Nobody finished signing in in the browser in time.
    TimedOut,
}

impl From<ErrorKind> for Kind {
    fn from(k: ErrorKind) -> Self {
        match k {
            ErrorKind::Unauthorized => Self::Unauthorized,
            ErrorKind::FreeHourUsed => Self::FreeHourUsed,
            ErrorKind::AllowanceUsed => Self::AllowanceUsed,
            ErrorKind::Busy => Self::Busy,
            ErrorKind::SermonCap => Self::SermonCap,
            ErrorKind::TooLong => Self::TooLong,
            ErrorKind::Upstream => Self::Upstream,
            ErrorKind::BadReply => Self::BadReply,
            ErrorKind::Refused => Self::Refused,
            ErrorKind::BadRequest => Self::BadRequest,
            ErrorKind::Internal => Self::Internal,
            ErrorKind::BillingUnavailable => Self::BillingUnavailable,
            ErrorKind::NoSubscription => Self::NoSubscription,
            ErrorKind::OwnerOnly => Self::OwnerOnly,
            ErrorKind::NoChurch => Self::NoChurch,
            ErrorKind::NotFound => Self::NotFound,
            ErrorKind::LastOwner => Self::LastOwner,
            ErrorKind::Other => Self::Other,
        }
    }
}

/// Serialised as `{ kind, message, resets_at }` for the frontend.
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct CloudError {
    pub kind: Kind,
    pub message: String,
    pub resets_at: Option<String>,
}

impl CloudError {
    pub fn new(kind: Kind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            resets_at: None,
        }
    }

    pub fn signed_out() -> Self {
        Self::new(Kind::Unauthorized, "You are signed out of Hark Cloud.")
    }

    pub fn cancelled() -> Self {
        Self::new(Kind::Cancelled, "Sign-in was cancelled.")
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(Kind::Internal, message)
    }

    /// From a failed response. The server's own JSON wins. If the body is not
    /// that (a proxy page, say), the status says what it can.
    pub fn from_response(status: u16, body: &str) -> Self {
        if let Ok(api) = serde_json::from_str::<ApiError>(body) {
            return Self {
                kind: api.kind.into(),
                message: api.message,
                resets_at: api.resets_at,
            };
        }
        let (kind, message) = match status {
            400 => (Kind::BadRequest, "Hark Cloud did not accept the request."),
            401 => (Kind::Unauthorized, "You are signed out of Hark Cloud."),
            402 => (
                Kind::FreeHourUsed,
                "The free summaries for this month are used.",
            ),
            413 => (Kind::TooLong, "The sermon is too long to summarise."),
            429 => (Kind::Busy, "Hark Cloud is busy. Try again in a moment."),
            500 => (Kind::Internal, "Hark Cloud had a problem."),
            _ => (
                Kind::Upstream,
                "Hark Cloud had a problem answering. Try again in a minute.",
            ),
        };
        Self::new(kind, message)
    }

    pub fn from_send(e: &reqwest::Error) -> Self {
        if e.is_timeout() {
            Self::new(
                Kind::Offline,
                "Hark Cloud took too long to answer. Check the internet connection and try again.",
            )
        } else {
            Self::new(
                Kind::Offline,
                "Could not reach Hark Cloud. Check the internet connection and try again.",
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_servers_json_decides_the_kind() {
        let e = CloudError::from_response(
            402,
            r#"{"kind":"allowance_used","message":"used up","resets_at":"2026-12-01T00:00:00Z"}"#,
        );
        assert_eq!(e.kind, Kind::AllowanceUsed);
        assert_eq!(e.message, "used up");
        assert_eq!(e.resets_at.as_deref(), Some("2026-12-01T00:00:00Z"));
    }

    #[test]
    fn every_server_kind_maps_to_its_own() {
        let pairs = [
            ("unauthorized", Kind::Unauthorized),
            ("free_hour_used", Kind::FreeHourUsed),
            ("allowance_used", Kind::AllowanceUsed),
            ("busy", Kind::Busy),
            ("sermon_cap", Kind::SermonCap),
            ("too_long", Kind::TooLong),
            ("upstream", Kind::Upstream),
            ("bad_reply", Kind::BadReply),
            ("refused", Kind::Refused),
            ("bad_request", Kind::BadRequest),
            ("internal", Kind::Internal),
            ("billing_unavailable", Kind::BillingUnavailable),
            ("no_subscription", Kind::NoSubscription),
            ("owner_only", Kind::OwnerOnly),
            ("no_church", Kind::NoChurch),
            ("not_found", Kind::NotFound),
            ("last_owner", Kind::LastOwner),
            ("something_new", Kind::Other),
        ];
        for (name, kind) in pairs {
            let body = format!(r#"{{"kind":"{name}","message":"m"}}"#);
            assert_eq!(CloudError::from_response(500, &body).kind, kind, "{name}");
            // The window tells them apart by the server's own names.
            let shown = if kind == Kind::Other { "other" } else { name };
            assert_eq!(serde_json::json!(kind), shown);
        }
        for (kind, name) in [
            (Kind::Offline, "offline"),
            (Kind::Cancelled, "cancelled"),
            (Kind::TimedOut, "timed_out"),
        ] {
            assert_eq!(serde_json::json!(kind), name);
        }
    }

    #[test]
    fn a_body_that_is_not_json_falls_back_on_the_status() {
        for (status, kind) in [
            (400, Kind::BadRequest),
            (401, Kind::Unauthorized),
            (402, Kind::FreeHourUsed),
            (413, Kind::TooLong),
            (429, Kind::Busy),
            (500, Kind::Internal),
            (502, Kind::Upstream),
            (503, Kind::Upstream),
        ] {
            assert_eq!(
                CloudError::from_response(status, "<html>").kind,
                kind,
                "{status}"
            );
        }
        // Any call can get this, so it says nothing about summaries.
        assert_eq!(
            CloudError::from_response(502, "<html>").message,
            "Hark Cloud had a problem answering. Try again in a minute."
        );
    }

    #[test]
    fn it_serialises_the_way_the_frontend_reads_it() {
        let json = serde_json::to_value(CloudError::new(Kind::FreeHourUsed, "m")).unwrap();
        assert_eq!(json["kind"], "free_hour_used");
        assert_eq!(json["message"], "m");
        assert!(json["resets_at"].is_null());
    }
}
