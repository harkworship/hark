//! Deepgram's answers, read into transcript events.

use serde_json::Value;

use crate::error::SttError;
use crate::types::{TranscriptEvent, Word};

pub(super) struct Heard {
    pub(super) event: Option<TranscriptEvent>,
    /// Seconds of the stream whose words are final now.
    pub(super) finalized_to: Option<f64>,
}

pub(super) fn parse_event(text: &str) -> Result<Heard, SttError> {
    let json: Value =
        serde_json::from_str(text).map_err(|error| SttError::ParseError(error.to_string()))?;
    let event = |event| Ok(Heard { event: Some(event), finalized_to: None });
    match json["type"].as_str() {
        Some("UtteranceEnd") => event(TranscriptEvent::UtteranceEnd),
        Some("SpeechStarted") => event(TranscriptEvent::SpeechStarted),
        Some("Error") => Err(SttError::WebSocketError(
            json["description"]
                .as_str()
                .unwrap_or("Deepgram reported an error")
                .into(),
        )),
        Some("Results") => {
            let is_final = json["is_final"].as_bool().unwrap_or(false);
            let event = alternative_event(
                &json["channel"]["alternatives"][0],
                is_final,
                json["speech_final"].as_bool().unwrap_or(false),
            )?;
            // Without timestamps, assume the final covers everything sent. That can
            // lose a second at a drop, where guessing less could say it twice.
            let finalized_to = is_final.then(|| {
                match (json["start"].as_f64(), json["duration"].as_f64()) {
                    (Some(start), Some(duration)) => start + duration,
                    _ => f64::INFINITY,
                }
            });
            Ok(Heard { event, finalized_to })
        }
        _ => Ok(Heard { event: None, finalized_to: None }),
    }
}

pub(crate) fn alternative_event(
    alt: &Value,
    is_final: bool,
    speech_final: bool,
) -> Result<Option<TranscriptEvent>, SttError> {
    let transcript = alt["transcript"]
        .as_str()
        .ok_or_else(|| SttError::ParseError("Deepgram response is missing its transcript".into()))?
        .to_owned();
    if transcript.is_empty() {
        return Ok(None);
    }
    let words = alt["words"].as_array().map_or_else(Vec::new, |items| {
        items
            .iter()
            .filter_map(|word| {
                Some(Word {
                    text: word["word"].as_str()?.to_owned(),
                    start: word["start"].as_f64()?,
                    end: word["end"].as_f64()?,
                    confidence: word["confidence"].as_f64()?,
                    punctuated_word: word["punctuated_word"].as_str().map(str::to_owned),
                })
            })
            .collect()
    });
    let event = if is_final {
        TranscriptEvent::Final {
            transcript,
            words,
            confidence: alt["confidence"].as_f64().unwrap_or(0.0),
            speech_final,
        }
    } else {
        TranscriptEvent::Partial { transcript, words }
    };
    Ok(Some(event))
}
