//! Sermon notes + summaries: `OpenRouter` (OpenAI-compatible) summarization client.
//!
//! Design: the network layer (`summarize`) is thin; all logic lives in pure
//! functions that are straightforward to unit-test without HTTP mocking.
//! The URL is injectable so a future integration test can point at a local stub.

use serde::{Deserialize, Serialize};

// ── Public types ─────────────────────────────────────────────────────────────

/// A generated sermon summary: the full prose plus its paragraphs.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryResult {
    pub text: String,
    pub paragraphs: Vec<String>,
}

#[derive(thiserror::Error, Debug)]
pub enum SummaryError {
    #[error("OpenRouter request failed: {0}")]
    Http(String),
    #[error("OpenRouter returned status {0}: {1}")]
    Status(u16, String),
    #[error("could not parse OpenRouter response: {0}")]
    Parse(String),
}

/// Production endpoint for `OpenRouter` chat completions.
pub const OPENROUTER_URL: &str = "https://openrouter.ai/api/v1/chat/completions";

// ── Pure functions ────────────────────────────────────────────────────────────

/// Return the system prompt that instructs the model how to summarise sermons.
///
/// Pinned as a `&'static str` so callers can compare or log it without
/// allocating; the wording encodes the non-negotiable constraints (faithfulness,
/// no invented doctrine, tolerance for ASR errors).
pub fn build_system_prompt() -> &'static str {
    "You are a careful assistant that writes faithful summaries of Christian \
sermons from live transcripts. Write flowing prose in 2 to 5 paragraphs. \
Summarize only what the transcript actually says — never invent scripture \
references, quotes, doctrine, or conclusions not present in the text. The \
transcript is auto-generated speech recognition and may contain recognition \
errors; smooth obvious mis-hearings only when the intent is unambiguous. \
Separate paragraphs with a blank line. Output only the summary prose — no \
headings, labels, or preamble."
}

/// Build the user turn of the prompt.
///
/// When `prior_summary` is `Some`, the model is asked to keep the existing
/// summary stable and extend it only where the new transcript adds content,
/// preventing the summary from drifting or silently re-writing earlier points.
pub fn build_user_prompt(transcript: &str, prior_summary: Option<&str>) -> String {
    match prior_summary {
        Some(prior) => format!(
            "Here is the summary so far. Keep it stable: extend or refine it \
only where the new transcript adds content.\n\n\
{prior}\n\n\
Transcript so far:\n{transcript}"
        ),
        None => format!("Transcript so far:\n{transcript}"),
    }
}

/// Build the JSON request body for an `OpenRouter` chat completion call.
///
/// `temperature` is fixed at 0.3 — low enough for consistency, high enough
/// that the model doesn't collapse identical-looking transcripts into identical
/// text when the sermon content differs.
pub fn build_request_body(model: &str, system: &str, user: &str) -> serde_json::Value {
    serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user   }
        ],
        "temperature": 0.3
    })
}

/// Split prose into paragraphs.
///
/// Paragraphs are delimited by one or more blank lines (lines that are empty
/// or contain only whitespace).  Each resulting block is trimmed; empty blocks
/// are discarded.  Single newlines *within* a block are preserved, matching
/// the model's natural line-break behaviour inside a paragraph.
pub fn split_paragraphs(text: &str) -> Vec<String> {
    // A "blank line" is any line whose content is entirely whitespace.
    // We accumulate non-blank lines into a current block and flush on blank.
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current: Vec<&str> = Vec::new();

    for line in text.lines() {
        if line.trim().is_empty() {
            // Blank line — flush current block if non-empty.
            if !current.is_empty() {
                let block = current.join("\n").trim().to_owned();
                if !block.is_empty() {
                    paragraphs.push(block);
                }
                current.clear();
            }
        } else {
            current.push(line);
        }
    }

    // Flush any trailing block that wasn't followed by a blank line.
    if !current.is_empty() {
        let block = current.join("\n").trim().to_owned();
        if !block.is_empty() {
            paragraphs.push(block);
        }
    }

    paragraphs
}

/// Parse an `OpenRouter` (OpenAI-compatible) chat-completion JSON response body.
///
/// Extracts `choices[0].message.content`, trims whitespace, splits into
/// paragraphs, and returns a [`SummaryResult`].  Any deviation from the
/// expected shape — missing field, empty content, malformed JSON — is a
/// [`SummaryError::Parse`] with a message that names the missing piece so the
/// caller can surface a useful error to the user.
pub fn parse_response(body: &str) -> Result<SummaryResult, SummaryError> {
    let v: serde_json::Value =
        serde_json::from_str(body).map_err(|e| SummaryError::Parse(e.to_string()))?;

    let content = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            SummaryError::Parse(
                "missing choices[0].message.content in OpenRouter response".into(),
            )
        })?;

    let text = content.trim();
    if text.is_empty() {
        return Err(SummaryError::Parse(
            "OpenRouter returned an empty content string".into(),
        ));
    }

    let paragraphs = split_paragraphs(text);
    Ok(SummaryResult {
        text: text.to_owned(),
        paragraphs,
    })
}

// ── Network layer ─────────────────────────────────────────────────────────────

/// POST a summarization request to `OpenRouter` (or any OpenAI-compatible URL).
///
/// `url` is injectable for testability; production callers pass
/// [`OPENROUTER_URL`].  The API key travels with each call and is never stored
/// in any crate-level state.
pub async fn summarize(
    url: &str,
    api_key: &str,
    model: &str,
    transcript: &str,
    prior_summary: Option<&str>,
) -> Result<SummaryResult, SummaryError> {
    let body = build_request_body(
        model,
        build_system_prompt(),
        &build_user_prompt(transcript, prior_summary),
    );
    let client = reqwest::Client::new();
    let resp = client
        .post(url)
        .bearer_auth(api_key)
        // OpenRouter attribution headers (optional but recommended by their docs).
        .header("HTTP-Referer", "https://github.com/hijacker-mills/hark")
        .header("X-Title", "Hark")
        .json(&body)
        .send()
        .await
        .map_err(|e| SummaryError::Http(e.to_string()))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| SummaryError::Http(e.to_string()))?;
    if !status.is_success() {
        // Keep the body snippet short — error bodies can be huge HTML pages.
        let snippet: String = text.chars().take(300).collect();
        return Err(SummaryError::Status(status.as_u16(), snippet));
    }
    parse_response(&text)
}

// ── Unit tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── build_user_prompt ────────────────────────────────────────────────────

    #[test]
    fn user_prompt_without_prior_contains_transcript_only() {
        let prompt = build_user_prompt("The sermon text.", None);
        assert!(prompt.contains("The sermon text."));
        assert!(!prompt.contains("summary so far"));
        assert!(!prompt.contains("stable"));
    }

    #[test]
    fn user_prompt_with_prior_includes_stability_instruction_and_both_texts() {
        let prompt = build_user_prompt("New transcript material.", Some("Existing summary text."));
        assert!(prompt.contains("Keep it stable"), "should include stability instruction");
        assert!(prompt.contains("Existing summary text."), "should include prior summary");
        assert!(prompt.contains("New transcript material."), "should include transcript");
    }

    // ── build_request_body ───────────────────────────────────────────────────

    #[test]
    fn request_body_has_correct_model_and_temperature() {
        let body = build_request_body("openai/gpt-4o", "sys", "usr");
        assert_eq!(body["model"], "openai/gpt-4o");
        assert_eq!(body["temperature"], 0.3);
    }

    #[test]
    fn request_body_has_exactly_two_messages_with_correct_roles() {
        let body = build_request_body("model", "system content", "user content");
        let messages = body["messages"].as_array().expect("messages should be array");
        assert_eq!(messages.len(), 2, "exactly 2 messages");
        assert_eq!(messages[0]["role"], "system");
        assert_eq!(messages[0]["content"], "system content");
        assert_eq!(messages[1]["role"], "user");
        assert_eq!(messages[1]["content"], "user content");
    }

    // ── split_paragraphs ─────────────────────────────────────────────────────

    #[test]
    fn split_paragraphs_single_paragraph() {
        let result = split_paragraphs("Just one paragraph.");
        assert_eq!(result, vec!["Just one paragraph."]);
    }

    #[test]
    fn split_paragraphs_three_paragraphs_with_multi_blank_line_separators() {
        let text = "First paragraph.\n\n\nSecond paragraph.\n\n\n\nThird paragraph.";
        let result = split_paragraphs(text);
        assert_eq!(result.len(), 3);
        assert_eq!(result[0], "First paragraph.");
        assert_eq!(result[1], "Second paragraph.");
        assert_eq!(result[2], "Third paragraph.");
    }

    #[test]
    fn split_paragraphs_preserves_internal_single_newlines() {
        let text = "Line one\nLine two\n\nLine three\nLine four";
        let result = split_paragraphs(text);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0], "Line one\nLine two");
        assert_eq!(result[1], "Line three\nLine four");
    }

    #[test]
    fn split_paragraphs_whitespace_only_input_returns_empty_vec() {
        assert!(split_paragraphs("   \n   \n   ").is_empty());
        assert!(split_paragraphs("").is_empty());
        assert!(split_paragraphs("\n\n\n").is_empty());
    }

    // ── parse_response ───────────────────────────────────────────────────────

    #[test]
    fn parse_response_realistic_openrouter_json_gives_text_and_paragraphs() {
        let json = r#"{"choices":[{"message":{"role":"assistant","content":"Para one.\n\nPara two."}}]}"#;
        let result = parse_response(json).expect("should parse successfully");
        assert_eq!(result.text, "Para one.\n\nPara two.");
        assert_eq!(result.paragraphs.len(), 2);
        assert_eq!(result.paragraphs[0], "Para one.");
        assert_eq!(result.paragraphs[1], "Para two.");
    }

    #[test]
    fn parse_response_malformed_json_returns_parse_error() {
        let err = parse_response("not json at all").unwrap_err();
        assert!(matches!(err, SummaryError::Parse(_)));
    }

    #[test]
    fn parse_response_missing_choices_returns_parse_error() {
        let json = r#"{"id":"abc","object":"chat.completion"}"#;
        let err = parse_response(json).unwrap_err();
        assert!(
            matches!(err, SummaryError::Parse(_)),
            "missing choices should be a Parse error"
        );
    }

    #[test]
    fn parse_response_empty_content_returns_parse_error() {
        let json = r#"{"choices":[{"message":{"role":"assistant","content":"   "}}]}"#;
        let err = parse_response(json).unwrap_err();
        assert!(
            matches!(err, SummaryError::Parse(_)),
            "empty/whitespace content should be a Parse error"
        );
    }

    // ── SummaryResult serialization ──────────────────────────────────────────

    #[test]
    fn summary_result_serializes_with_expected_camel_case_keys() {
        let result = SummaryResult {
            text: "summary text".into(),
            paragraphs: vec!["summary text".into()],
        };
        let v = serde_json::to_value(&result).expect("should serialize");
        assert!(v.get("text").is_some(), "key 'text' must exist");
        assert!(v.get("paragraphs").is_some(), "key 'paragraphs' must exist");
    }
}
