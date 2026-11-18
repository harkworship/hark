//! Sermon summary commands that call the `OpenRouter` client in `hark-notes`.

use hark_notes::{summarize, SummaryResult, OPENROUTER_URL};

/// Summarize a sermon transcript with `OpenRouter`. The frontend sends the API
/// key with each call, like the Deepgram key in `start_transcription`, so the
/// backend never stores it.
///
/// Tauri 2 maps the frontend's camelCase `priorSummary` and `apiKey` to these
/// snake_case parameters.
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
