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
    /// The service could not be reached, so the key is untested.
    Unreachable,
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

/// A 401 is the only answer that means the key itself is wrong. A Deepgram key
/// limited to transcription gets 403 from the projects list, but it works.
fn verdict(status: reqwest::StatusCode) -> KeyCheck {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        KeyCheck::Rejected
    } else if status.is_success() || status == reqwest::StatusCode::FORBIDDEN {
        KeyCheck::Ok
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
        Ok(response) => verdict(response.status()),
        Err(_) => KeyCheck::Unreachable,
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
    use super::{verdict, KeyCheck};
    use reqwest::StatusCode;

    #[test]
    fn only_401_rejects_a_key() {
        assert_eq!(verdict(StatusCode::OK), KeyCheck::Ok);
        assert_eq!(verdict(StatusCode::FORBIDDEN), KeyCheck::Ok);
        assert_eq!(verdict(StatusCode::UNAUTHORIZED), KeyCheck::Rejected);
        assert_eq!(
            verdict(StatusCode::TOO_MANY_REQUESTS),
            KeyCheck::Unreachable
        );
        assert_eq!(verdict(StatusCode::BAD_GATEWAY), KeyCheck::Unreachable);
    }
}
