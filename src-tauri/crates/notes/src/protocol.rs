//! The wire types of the Hark Cloud API. They match the server's, which is
//! why the JSON is `snake_case` and the names are not Rust-idiomatic in places.

use std::fmt;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The most transcript characters the server takes in one request.
pub const MAX_TRANSCRIPT_CHARS: usize = 200_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SummaryRequest {
    pub sermon_id: Uuid,
    pub transcript: String,
    pub spoken_seconds: u32,
    #[serde(default)]
    pub heard: Vec<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub points: Vec<String>,
    #[serde(default)]
    pub kept: Vec<String>,
    #[serde(default)]
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SummaryReply {
    pub title: String,
    pub points: Vec<String>,
    pub minutes_left: Option<u32>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(default)]
    pub resets_at: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "grant_type", rename_all = "snake_case")]
pub enum TokenRequest {
    AuthorizationCode {
        code: String,
        code_verifier: String,
        install_id: Uuid,
        device_name: String,
    },
    RefreshToken {
        refresh_token: String,
    },
}

// Tokens and codes stay out of logs, so Debug leaves them out.
impl fmt::Debug for TokenRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AuthorizationCode { .. } => f.write_str("TokenRequest::AuthorizationCode(..)"),
            Self::RefreshToken { .. } => f.write_str("TokenRequest::RefreshToken(..)"),
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct TokenReply {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: u64,
}

impl fmt::Debug for TokenReply {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TokenReply")
            .field("expires_in", &self.expires_in)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PlanKind {
    Free,
    Active,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Plan {
    pub kind: PlanKind,
    #[serde(default)]
    pub period_end: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AccountReply {
    pub email: String,
    pub plan: Plan,
    pub free_minutes_used: u32,
    pub free_minutes_left: u32,
    #[serde(default)]
    pub paid_allowance_used: Option<f64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_leaves_tokens_out() {
        let reply = TokenReply {
            access_token: "secret-access".into(),
            refresh_token: "secret-refresh".into(),
            expires_in: 900,
        };
        let shown = format!("{reply:?}");
        assert!(!shown.contains("secret"));
        let req = TokenRequest::RefreshToken {
            refresh_token: "secret-refresh".into(),
        };
        assert!(!format!("{req:?}").contains("secret"));
    }

    #[test]
    fn token_request_is_tagged_by_grant_type() {
        let req = TokenRequest::RefreshToken {
            refresh_token: "r".into(),
        };
        let json = serde_json::to_value(&req).unwrap();
        assert_eq!(json["grant_type"], "refresh_token");
        assert_eq!(json["refresh_token"], "r");
    }

    #[test]
    fn api_error_reads_with_and_without_reset() {
        let a: ApiError = serde_json::from_str(
            r#"{"kind":"free_hour_used","message":"used","resets_at":"2026-12-01T00:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(a.kind, ErrorKind::FreeHourUsed);
        assert_eq!(a.resets_at.as_deref(), Some("2026-12-01T00:00:00Z"));
        let b: ApiError = serde_json::from_str(r#"{"kind":"busy","message":"wait"}"#).unwrap();
        assert!(b.resets_at.is_none());
    }

    #[test]
    fn summary_request_defaults_the_optional_lists() {
        let id = Uuid::new_v4();
        let json = format!(r#"{{"sermon_id":"{id}","transcript":"t","spoken_seconds":3}}"#);
        let r: SummaryRequest = serde_json::from_str(&json).unwrap();
        assert!(r.heard.is_empty() && r.points.is_empty() && r.title.is_none());
    }
}
