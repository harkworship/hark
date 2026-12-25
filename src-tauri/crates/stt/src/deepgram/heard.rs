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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn results(is_final: bool, transcript: &str) -> Value {
        json!({
            "type": "Results",
            "is_final": is_final,
            "speech_final": true,
            "start": 4.0,
            "duration": 1.5,
            "channel": { "alternatives": [{
                "transcript": transcript,
                "confidence": 0.75,
                "words": [
                    { "word": "john", "punctuated_word": "John", "start": 4.1, "end": 4.4, "confidence": 0.9 },
                    { "word": "three", "start": 4.5, "end": 4.9, "confidence": 0.8 },
                    { "word": "half a word" },
                ],
            }] },
        })
    }

    fn heard(message: &Value) -> Heard {
        parse_event(&message.to_string()).unwrap()
    }

    #[test]
    fn a_final_brings_its_words_and_how_far_the_stream_is_read() {
        let read = heard(&results(true, "John three"));
        assert_eq!(read.finalized_to, Some(5.5));
        let Some(TranscriptEvent::Final { transcript, words, confidence, speech_final }) = read.event
        else {
            panic!("a final was read as something else");
        };
        assert_eq!((transcript.as_str(), speech_final), ("John three", true));
        assert!((confidence - 0.75).abs() < f64::EPSILON);
        // The word with no times is left out, not the sentence.
        let said: Vec<_> = words
            .iter()
            .map(|word| (word.text.as_str(), word.punctuated_word.as_deref()))
            .collect();
        assert_eq!(said, [("john", Some("John")), ("three", None)]);
    }

    #[test]
    fn words_still_changing_finalize_nothing() {
        let read = heard(&results(false, "John three"));
        assert_eq!(read.finalized_to, None);
        assert!(matches!(read.event, Some(TranscriptEvent::Partial { words, .. }) if words.len() == 2));
    }

    #[test]
    fn a_silent_final_says_nothing_but_still_counts_as_read() {
        let read = heard(&results(true, ""));
        assert!(read.event.is_none());
        assert_eq!(read.finalized_to, Some(5.5));
        let mut no_times = results(true, "Amen");
        no_times["start"] = Value::Null;
        assert_eq!(heard(&no_times).finalized_to, Some(f64::INFINITY));
    }

    #[test]
    fn every_other_message_is_read_as_what_it_is() {
        let event = |kind: &str| heard(&json!({ "type": kind })).event;
        assert!(matches!(event("UtteranceEnd"), Some(TranscriptEvent::UtteranceEnd)));
        assert!(matches!(event("SpeechStarted"), Some(TranscriptEvent::SpeechStarted)));
        // Deepgram adds messages over time. One Hark doesn't know is not a fault.
        assert!(event("Metadata").is_none() && event("New").is_none());

        let failed = |message: &str| parse_event(message).err().map(|error| error.to_string());
        let said = failed(r#"{"type":"Error","description":"bad frame"}"#).unwrap();
        assert!(said.contains("bad frame"), "{said}");
        assert!(failed(r#"{"type":"Error"}"#).unwrap().contains("Deepgram reported an error"));
        assert!(failed("not json").is_some());
        assert!(failed(r#"{"type":"Results","is_final":true}"#).is_some(), "no transcript");
    }
}
