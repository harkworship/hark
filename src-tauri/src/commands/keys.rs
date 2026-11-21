//! Checks for the service keys people paste into Settings, and links to the
//! pages where they get them.

use std::time::Duration;

/// What the service said about a key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyCheck {
    /// The service took the key.
    Ok,
    /// The service refused the key.
    Rejected,
    /// No answer came back at all, so the key is untested.
    Unreachable,
    /// The service answered with an error, such as a rate limit or an outage,
    /// so the key is untested.
    Error,
}

/// The account endpoint that answers 401 for a bad key, per service.
fn check_request(
    client: &reqwest::Client,
    service: &str,
    key: &str,
) -> Option<reqwest::RequestBuilder> {
    match service {
        "deepgram" => Some(
            client
                .get("https://api.deepgram.com/v1/projects")
                .header("Authorization", format!("Token {key}")),
        ),
        "openrouter" => Some(
            client
                .get("https://openrouter.ai/api/v1/key")
                .bearer_auth(key),
        ),
        _ => None,
    }
}

/// What a service's answer says about the key. 401 means the key is wrong.
/// A Deepgram key limited to transcription gets 403 from the projects list,
/// but it works, while 403 from `OpenRouter` means the key is turned off. Any
/// other answer is the service's own trouble and says nothing about the key.
fn verdict(service: &str, status: reqwest::StatusCode) -> KeyCheck {
    use reqwest::StatusCode;
    if status.is_success() {
        return KeyCheck::Ok;
    }
    match status {
        StatusCode::UNAUTHORIZED => KeyCheck::Rejected,
        StatusCode::FORBIDDEN if service == "deepgram" => KeyCheck::Ok,
        StatusCode::FORBIDDEN => KeyCheck::Rejected,
        _ => KeyCheck::Error,
    }
}

/// A request that could not even be built, for example because the pasted key
/// holds a line break, means the key is unusable. Otherwise nothing answered.
fn send_failure(error: &reqwest::Error) -> KeyCheck {
    if error.is_builder() {
        KeyCheck::Rejected
    } else {
        KeyCheck::Unreachable
    }
}

/// Ask `Deepgram` or `OpenRouter` whether a key works.
#[tauri::command]
pub async fn check_service_key(service: String, key: String) -> Result<KeyCheck, String> {
    let key = key.trim();
    if key.is_empty() {
        return Ok(KeyCheck::Rejected);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let request = check_request(&client, &service, key)
        .ok_or_else(|| format!("Unknown service {service}"))?;
    Ok(match request.send().await {
        Ok(response) => verdict(&service, response.status()),
        Err(e) => send_failure(&e),
    })
}

/// Open the page where a service hands out keys, in the default browser. Only
/// these fixed pages can be opened.
#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]
pub fn open_key_page(service: String) -> Result<(), String> {
    let url = match service.as_str() {
        "deepgram" => "https://console.deepgram.com/",
        "openrouter" => "https://openrouter.ai/settings/keys",
        _ => return Err(format!("Unknown service {service}")),
    };
    open::that_detached(url).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{check_request, send_failure, verdict, KeyCheck};
    use reqwest::StatusCode;

    #[test]
    fn deepgram_takes_2xx_and_a_transcription_only_403() {
        assert_eq!(verdict("deepgram", StatusCode::OK), KeyCheck::Ok);
        assert_eq!(verdict("deepgram", StatusCode::FORBIDDEN), KeyCheck::Ok);
        assert_eq!(
            verdict("deepgram", StatusCode::UNAUTHORIZED),
            KeyCheck::Rejected
        );
        assert_eq!(
            verdict("deepgram", StatusCode::TOO_MANY_REQUESTS),
            KeyCheck::Error
        );
        assert_eq!(
            verdict("deepgram", StatusCode::BAD_GATEWAY),
            KeyCheck::Error
        );
        assert_eq!(verdict("deepgram", StatusCode::NOT_FOUND), KeyCheck::Error);
    }

    #[test]
    fn openrouter_takes_only_2xx() {
        assert_eq!(verdict("openrouter", StatusCode::OK), KeyCheck::Ok);
        assert_eq!(
            verdict("openrouter", StatusCode::FORBIDDEN),
            KeyCheck::Rejected
        );
        assert_eq!(
            verdict("openrouter", StatusCode::UNAUTHORIZED),
            KeyCheck::Rejected
        );
        assert_eq!(
            verdict("openrouter", StatusCode::TOO_MANY_REQUESTS),
            KeyCheck::Error
        );
        assert_eq!(
            verdict("openrouter", StatusCode::SERVICE_UNAVAILABLE),
            KeyCheck::Error
        );
    }

    #[test]
    fn a_key_with_a_line_break_is_rejected() {
        let client = reqwest::Client::new();
        for service in ["deepgram", "openrouter"] {
            let error = check_request(&client, service, "abc\ndef")
                .expect("known service")
                .build()
                .expect_err("a line break cannot go in a header");
            assert_eq!(send_failure(&error), KeyCheck::Rejected, "{service}");
        }
    }

    #[test]
    fn verdicts_reach_the_window_in_lowercase() {
        assert_eq!(
            serde_json::to_string(&KeyCheck::Error).unwrap(),
            "\"error\""
        );
        assert_eq!(
            serde_json::to_string(&KeyCheck::Unreachable).unwrap(),
            "\"unreachable\""
        );
    }
}
