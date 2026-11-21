//! Sermon notes and summaries, through an `OpenRouter` client. `OpenRouter`
//! speaks the OpenAI-compatible API.
//!
//! `summarize` only does the HTTP call. Everything else is in pure functions
//! so the tests don't need to mock HTTP. The URL is a parameter so a test can
//! point it at a local stub.

use serde::{Deserialize, Serialize};

// ── Public types ─────────────────────────────────────────────────────────────

/// A generated sermon summary, as full prose and as paragraphs.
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

/// Return the system prompt that tells the model how to summarise sermons.
///
/// It is a `&'static str` so callers can compare or log it without
/// allocating. The wording holds the rules the model must follow. Stay
/// faithful to the sermon, don't invent doctrine and allow for ASR errors.
pub fn build_system_prompt() -> &'static str {
    "You are a careful assistant that writes faithful summaries of Christian \
sermons from live transcripts. Write flowing prose in 2 to 5 paragraphs. \
Summarize only what the transcript actually says. Never invent scripture \
references, quotes, doctrine, or conclusions that are not in the text. The \
transcript comes from live speech recognition and may contain errors. Fix \
obvious mis-hearings only when the intent is clear. Use plain words and do \
not use em dashes. Separate paragraphs with a blank line. Output only the \
summary prose, with no headings, labels, or preamble."
}

/// Build the user turn of the prompt.
///
/// When `prior_summary` is `Some`, the prompt asks the model to keep the
/// existing summary as it is and only extend it where the new transcript adds
/// something. Otherwise the summary drifts and earlier points get rewritten.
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
/// `temperature` is fixed at 0.3. That is low enough to keep output
/// consistent, but high enough that two similar-looking transcripts of
/// different sermons don't come back as the same text.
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
/// One or more blank lines separate paragraphs. A blank line is empty or
/// holds only whitespace. Each block is trimmed and empty blocks are dropped.
/// Single newlines inside a block stay, since the model uses them for line
/// breaks within a paragraph.
pub fn split_paragraphs(text: &str) -> Vec<String> {
    // Collect non-blank lines into the current block and flush it at each
    // blank line.
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current: Vec<&str> = Vec::new();

    for line in text.lines() {
        if line.trim().is_empty() {
            // Blank line. Flush the current block if it has anything.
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

    // Flush the last block if no blank line followed it.
    if !current.is_empty() {
        let block = current.join("\n").trim().to_owned();
        if !block.is_empty() {
            paragraphs.push(block);
        }
    }

    paragraphs
}

/// Parse the JSON body of an `OpenRouter` chat completion response.
///
/// Takes `choices[0].message.content`, trims it, splits it into paragraphs
/// and returns a [`SummaryResult`]. A missing field, empty content or bad
/// JSON gives a [`SummaryError::Parse`] whose message names the missing
/// piece, so the caller can show the user a useful error.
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

/// POST a summarization request to `OpenRouter` or any other OpenAI-compatible URL.
///
/// Tests can pass their own `url`. The app passes [`OPENROUTER_URL`]. The API
/// key comes with each call and the crate never stores it.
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
        // OpenRouter attribution headers. Optional, but their docs recommend them.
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
        // Keep the body snippet short. Error bodies can be huge HTML pages.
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
