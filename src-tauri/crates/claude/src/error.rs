use serde::Serialize;

/// Why a design job failed. It reaches the webview as `{ kind, retryAfter? }`
/// and the webview owns the words, so the `Display` text here is for logs and
/// says nothing an operator is meant to read.
#[derive(thiserror::Error, Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DesignError {
    /// This build has no key.
    #[error("no key in this build")]
    NoKey,
    /// No connection, DNS failure, or no reply before the stream started.
    #[error("could not reach the service")]
    Offline,
    /// The stream stalled, or the whole job ran past its limit.
    #[error("the reply stalled or ran too long")]
    TimedOut,
    /// 401 or 403.
    #[error("the key was refused")]
    Auth,
    /// 429. `retry_after` is in seconds, when the service said.
    #[error("rate limited")]
    RateLimited { retry_after: Option<u64> },
    /// 5xx, including 529 overloaded.
    #[error("the service is having problems")]
    Unavailable,
    /// `stop_reason: "refusal"`.
    #[error("the request was refused")]
    Refused,
    /// `stop_reason: "max_tokens"`, or a request too large to send.
    #[error("the reply or the request was too long")]
    TooLong,
    /// The reply wasn't JSON.
    #[error("the reply was not usable JSON")]
    BadReply,
    /// The operator pressed Cancel.
    #[error("cancelled")]
    Cancelled,
    /// The job stopped without an answer or a Cancel: a bug in Hark, or this
    /// computer couldn't start a secure connection.
    #[error("the job stopped unexpectedly")]
    Failed,
    /// Another job is running.
    #[error("another job is running")]
    Busy,
    /// The service answered 400. `design` turns it into `NotesRejected` when a
    /// PDF went with the request. Without one it reaches the webview as is: it
    /// is Hark's or the account's problem (an empty credit balance answers 400),
    /// not a passing one.
    #[error("the service didn't accept the request")]
    BadRequest,
    /// The notes file is over the size limit, or its text is.
    #[error("the notes file is too big")]
    NotesTooBig { name: String },
    /// The notes contain no text.
    #[error("the notes file has no text")]
    NotesEmpty { name: String },
    /// The format is unsupported or the file could not be read.
    #[error("the notes file can't be read")]
    NotesUnreadable { name: String },
    /// The service refused the PDF, for instance a damaged one.
    #[error("the service refused the PDF")]
    NotesRejected { name: String },
}

/// Map an HTTP status that isn't a success to an error.
///
/// A 400 means Hark sent something the service didn't accept. With a PDF in
/// the request that is most likely the PDF. Without one it is not the
/// operator's doing, and waiting won't fix it.
pub fn from_status(status: u16, retry_after: Option<u64>) -> DesignError {
    match status {
        400 => DesignError::BadRequest,
        401 | 403 => DesignError::Auth,
        429 => DesignError::RateLimited { retry_after },
        413 => DesignError::TooLong,
        _ => DesignError::Unavailable,
    }
}

/// Map the `error.type` of a stream `error` event, which can arrive after a
/// 200, for instance `overloaded_error`.
pub fn from_event_type(kind: &str) -> DesignError {
    match kind {
        "authentication_error" | "permission_error" => DesignError::Auth,
        "rate_limit_error" => DesignError::RateLimited { retry_after: None },
        "request_too_large" => DesignError::TooLong,
        "invalid_request_error" => DesignError::BadRequest,
        _ => DesignError::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_map_to_the_table() {
        assert_eq!(from_status(401, None), DesignError::Auth);
        assert_eq!(from_status(403, None), DesignError::Auth);
        assert_eq!(
            from_status(429, Some(90)),
            DesignError::RateLimited {
                retry_after: Some(90)
            }
        );
        assert_eq!(
            from_status(429, None),
            DesignError::RateLimited { retry_after: None }
        );
        assert_eq!(from_status(500, None), DesignError::Unavailable);
        assert_eq!(from_status(529, None), DesignError::Unavailable);
        assert_eq!(from_status(503, None), DesignError::Unavailable);
        assert_eq!(from_status(413, None), DesignError::TooLong);
        assert_eq!(from_status(400, None), DesignError::BadRequest);
    }

    #[test]
    fn stream_errors_map_like_statuses() {
        assert_eq!(
            from_event_type("overloaded_error"),
            DesignError::Unavailable
        );
        assert_eq!(from_event_type("api_error"), DesignError::Unavailable);
        assert_eq!(from_event_type("authentication_error"), DesignError::Auth);
        assert_eq!(
            from_event_type("rate_limit_error"),
            DesignError::RateLimited { retry_after: None }
        );
    }

    #[test]
    fn errors_cross_as_kind_and_retry_after() {
        let v = serde_json::to_value(DesignError::RateLimited {
            retry_after: Some(120),
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "kind": "rateLimited", "retryAfter": 120 })
        );
        let v = serde_json::to_value(DesignError::TimedOut).unwrap();
        assert_eq!(v, serde_json::json!({ "kind": "timedOut" }));
        let v = serde_json::to_value(DesignError::NoKey).unwrap();
        assert_eq!(v, serde_json::json!({ "kind": "noKey" }));
        let v = serde_json::to_value(DesignError::NotesEmpty {
            name: "Sermon.docx".into(),
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "kind": "notesEmpty", "name": "Sermon.docx" })
        );
    }
}
