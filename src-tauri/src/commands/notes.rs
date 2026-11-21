//! Sermon summary commands that call the `OpenRouter` client in `hark-notes`.

use hark_notes::{summarize, SummaryResult, OPENROUTER_URL};

/// Summarize a sermon transcript with `OpenRouter`. The frontend sends the API
/// key with each call, like the Deepgram key in `start_transcription`, so the
/// backend never stores it.
///
/// `keep` holds the points in the operator's wording, which the model keeps
/// word for word. `leave_out` holds the points they dropped, which it leaves
/// out. Tauri 2 maps the frontend's camelCase `priorSummary`, `leaveOut` and
/// `apiKey` to these snake_case parameters.
#[tauri::command]
pub async fn summarize_transcript(
    transcript: String,
    prior_summary: Option<String>,
    keep: Option<Vec<String>>,
    leave_out: Option<Vec<String>>,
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
        keep.as_deref().unwrap_or_default(),
        leave_out.as_deref().unwrap_or_default(),
    )
    .await
    .map_err(|e| e.to_string())
}
