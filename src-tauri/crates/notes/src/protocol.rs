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
    /// The server always sends a number now. `null` still reads, so an older
    /// server doesn't break the summary.
    #[serde(default)]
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
    BillingUnavailable,
    NoSubscription,
    OwnerOnly,
    NoChurch,
    NotFound,
    LastOwner,
    /// A kind a newer server added. It reads as a plain failure with the
    /// server's own message, never as a parse error.
    #[serde(other)]
    Other,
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
    /// The last payment failed. Paid access carries on until `grace_until`.
    PastDue,
    /// A kind a newer server added. The account still reads.
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Plan {
    pub kind: PlanKind,
    /// When the paid period ends. `null` on the free plan.
    pub period_end: Option<String>,
    /// When paid access stops if the payment isn't put right. Only on `past_due`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grace_until: Option<String>,
    /// Whether the plan renews by itself at `period_end`.
    #[serde(default)]
    pub renews: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Owner,
    Operator,
    /// A role a newer server added. The account still reads.
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Church {
    pub id: Uuid,
    /// `null` until the owner names the church.
    pub name: Option<String>,
    pub role: Role,
}

/// Summary minutes in the current window.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Allowance {
    pub used_minutes: u32,
    pub total_minutes: u32,
    pub resets_at: String,
}

/// A live invite waiting for the signed-in email.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InviteForYou {
    pub id: Uuid,
    pub church_id: Uuid,
    pub church_name: String,
    pub role: Role,
    pub invited_by: Option<String>,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AccountReply {
    pub email: String,
    /// The church this session acts for, or `null` when the account has none.
    #[serde(default)]
    pub church: Option<Church>,
    #[serde(default)]
    pub churches: Vec<Church>,
    #[serde(default)]
    pub invites: Vec<InviteForYou>,
    pub plan: Plan,
    pub summaries: Allowance,
    /// When the server worked this out, so Settings can say when it last checked.
    pub checked_at: String,
}

/// Body of `POST /v1/session/church`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SwitchChurch {
    pub church_id: Uuid,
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

    #[test]
    fn a_kind_from_a_newer_server_reads_as_other() {
        let a: ApiError =
            serde_json::from_str(r#"{"kind":"church_frozen","message":"Paused."}"#).unwrap();
        assert_eq!(a.kind, ErrorKind::Other);
        assert_eq!(a.message, "Paused.");
        for (name, kind) in [
            ("billing_unavailable", ErrorKind::BillingUnavailable),
            ("no_subscription", ErrorKind::NoSubscription),
            ("owner_only", ErrorKind::OwnerOnly),
            ("no_church", ErrorKind::NoChurch),
            ("not_found", ErrorKind::NotFound),
            ("last_owner", ErrorKind::LastOwner),
        ] {
            let json = format!("\"{name}\"");
            assert_eq!(serde_json::from_str::<ErrorKind>(&json).unwrap(), kind);
        }
    }

    #[test]
    fn minutes_left_reads_a_number_or_null() {
        let n: SummaryReply =
            serde_json::from_str(r#"{"title":"T","points":[],"minutes_left":12}"#).unwrap();
        assert_eq!(n.minutes_left, Some(12));
        let z: SummaryReply =
            serde_json::from_str(r#"{"title":"T","points":[],"minutes_left":null}"#).unwrap();
        assert_eq!(z.minutes_left, None);
    }

    #[test]
    fn plans_read_past_due_and_older_replies() {
        let late: Plan = serde_json::from_str(
            r#"{"kind":"past_due","period_end":"2026-12-01T00:00:00Z","grace_until":"2026-12-08T00:00:00Z","renews":true}"#,
        )
        .unwrap();
        assert_eq!(late.kind, PlanKind::PastDue);
        assert_eq!(late.grace_until.as_deref(), Some("2026-12-08T00:00:00Z"));
        let old: Plan = serde_json::from_str(r#"{"kind":"active","period_end":null}"#).unwrap();
        assert!(old.grace_until.is_none() && !old.renews);
    }

    #[test]
    fn a_plan_kind_or_role_from_a_newer_server_still_reads() {
        // Otherwise one new word on the server would fail every account read.
        let plan: Plan =
            serde_json::from_str(r#"{"kind":"trial","period_end":null,"renews":false}"#).unwrap();
        assert_eq!(plan.kind, PlanKind::Other);
        let church: Church = serde_json::from_str(
            r#"{"id":"6f1c4e1e-0000-4000-8000-000000000001","name":"Grace Chapel","role":"viewer"}"#,
        )
        .unwrap();
        assert_eq!(church.role, Role::Other);
        // The app reads them back as "other".
        assert_eq!(serde_json::to_string(&church.role).unwrap(), r#""other""#);
    }

    #[test]
    fn the_account_reply_round_trips_with_the_agreed_shape() {
        // The same example the server tests, so both sides agree on it.
        let json = r#"{
            "email": "ama@example.com",
            "church": { "id": "6f1c4e1e-0000-4000-8000-000000000001", "name": null, "role": "owner" },
            "plan": { "kind": "active", "period_end": "2027-01-12T09:00:00Z", "renews": true },
            "summaries": { "used_minutes": 120, "total_minutes": 780, "resets_at": "2027-01-12T09:00:00Z" },
            "checked_at": "2026-12-12T09:00:00Z"
        }"#;
        let reply: AccountReply = serde_json::from_str(json).unwrap();
        let church = reply.church.as_ref().unwrap();
        assert_eq!(church.name, None);
        assert_eq!(church.role, Role::Owner);
        assert!(reply.churches.is_empty() && reply.invites.is_empty());
        assert_eq!(reply.summaries.total_minutes, 780);
        assert!(reply.plan.renews);
        let again: AccountReply =
            serde_json::from_str(&serde_json::to_string(&reply).unwrap()).unwrap();
        assert_eq!(again, reply);
        let text = serde_json::to_string(&reply).unwrap();
        for gone in [
            "free_minutes_used",
            "free_minutes_left",
            "paid_allowance_used",
        ] {
            assert!(!text.contains(gone), "{gone}");
        }
    }

    #[test]
    fn invites_and_church_switches_read_and_write() {
        let invite: InviteForYou = serde_json::from_str(
            r#"{"id":"6f1c4e1e-0000-4000-8000-000000000002","church_id":"6f1c4e1e-0000-4000-8000-000000000001","church_name":"Grace Chapel","role":"operator","invited_by":null,"expires_at":"2026-12-19T09:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(invite.role, Role::Operator);
        assert!(invite.invited_by.is_none());
        let switch = SwitchChurch {
            church_id: invite.church_id,
        };
        assert_eq!(
            serde_json::to_string(&switch).unwrap(),
            r#"{"church_id":"6f1c4e1e-0000-4000-8000-000000000001"}"#
        );
    }
}
