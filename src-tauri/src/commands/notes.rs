//! Sermon-summary commands: bridge the `OpenRouter` client in `hark-notes`.

use hark_notes::{summarize, SummaryResult, OPENROUTER_URL};

/// Summarize a sermon transcript via `OpenRouter`. The API key travels with the
/// call (mirroring `start_transcription`'s Deepgram key) so it never persists
/// in backend state.
///
/// Tauri 2 automatically maps the frontend's camelCase arguments (`priorSummary`,
/// `apiKey`) to these snake_case parameters.
#[tauri::command]
pub async fn summarize_transcript(
    transcript: String,
    prior_summary: Option<String>,
    model: String,
    api_key: String,
) -> Result<SummaryResult, String> {
    if api_key.trim().is_empty() {
        // The frontend checks for a key first, so this only guards direct calls.
        return Err("No OpenRouter API key".into());
    }
    summarize(
        OPENROUTER_URL,
        &api_key,
        &model,
        &transcript,
        prior_summary.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}
