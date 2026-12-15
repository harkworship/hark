//! The request body. Model, effort and token limit are fixed here. The
//! webview sends the prompt text and the schema, which live in TS beside the
//! builder that reads the reply.

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::images::Picture;
use crate::notes::Notes;

pub const URL: &str = "https://api.anthropic.com/v1/messages";
pub const VERSION: &str = "2026-10-21";
pub const MODEL: &str = "claude-sonnet-5-5";
pub const MAX_TOKENS: u32 = 32_000;

/// How hard the model thinks before streaming the plan. Builder uses `Low`
/// for fast structured planning; larger New look redesigns keep `Medium`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Low,
    #[default]
    Medium,
}

/// The user turn: each picture as a label and an image (or a line of text
/// when it can't be shown), then the notes file if there is one, then the
/// operator's text last. A .docx is text. A .pdf is a `document` block, which
/// the service reads page by page. No citations, since they can't be used
/// together with a JSON schema reply.
///
/// No `temperature`, `top_p`, `top_k` or `thinking`. Sonnet 5.5 rejects
/// `thinking: {type: "disabled"}`, and leaving it out gives adaptive thinking.
pub fn content_blocks(user: &str, pictures: &[Picture], notes: Option<&Notes>) -> Vec<Value> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut blocks = Vec::with_capacity(pictures.len() * 2 + 2);
    for p in pictures {
        match p {
            Picture::Image { id, jpeg } => {
                blocks.push(json!({ "type": "text", "text": format!("Picture {id}:") }));
                blocks.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/jpeg",
                        "data": b64.encode(jpeg),
                    }
                }));
            }
            Picture::Text { id, note } => {
                blocks.push(json!({ "type": "text", "text": format!("Picture {id}: {note}") }));
            }
        }
    }
    match notes {
        Some(Notes::Text(text)) => {
            blocks.push(json!({ "type": "text", "text": format!("The person's notes:\n\n{text}") }));
        }
        Some(Notes::Pdf { bytes, .. }) => blocks.push(json!({
            "type": "document",
            "source": {
                "type": "base64",
                "media_type": "application/pdf",
                "data": b64.encode(bytes),
            }
        })),
        None => {}
    }
    blocks.push(json!({ "type": "text", "text": user }));
    blocks
}

pub fn build_body(system: &str, content: &[Value], schema: &Value, effort: Effort) -> Value {
    json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "stream": true,
        "system": [{
            "type": "text",
            "text": system,
            "cache_control": { "type": "ephemeral" },
        }],
        "messages": [{ "role": "user", "content": content }],
        "output_config": {
            "effort": effort,
            "format": { "type": "json_schema", "schema": schema },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(pictures: &[Picture]) -> Value {
        body_with(pictures, None, Effort::Medium)
    }

    fn body_with(pictures: &[Picture], notes: Option<&Notes>, effort: Effort) -> Value {
        let schema = json!({ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false });
        build_body(
            "sys",
            &content_blocks("make a deck", pictures, notes),
            &schema,
            effort,
        )
    }

    #[test]
    fn the_fixed_parts_are_fixed() {
        let b = body(&[]);
        assert_eq!(URL, "https://api.anthropic.com/v1/messages");
        assert_eq!(b["model"], "claude-sonnet-5-5");
        assert_eq!(b["max_tokens"], 32000);
        assert_eq!(b["stream"], true);
        assert_eq!(
            b["system"],
            json!([{ "type": "text", "text": "sys", "cache_control": { "type": "ephemeral" } }])
        );
        assert_eq!(b["output_config"]["effort"], "medium");
        assert_eq!(b["output_config"]["format"]["type"], "json_schema");
    }

    #[test]
    fn effort_can_be_set_to_low() {
        let b = body_with(&[], None, Effort::Low);
        assert_eq!(b["output_config"]["effort"], "low");
    }

    #[test]
    fn the_webview_schema_goes_through_untouched() {
        let b = body(&[]);
        assert_eq!(
            b["output_config"]["format"]["schema"],
            json!({ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false })
        );
    }

    #[test]
    fn no_sampling_params_and_no_thinking() {
        let b = body(&[]);
        for key in ["temperature", "top_p", "top_k", "thinking"] {
            assert!(b.get(key).is_none(), "{key} must not be sent");
        }
    }

    #[test]
    fn pictures_become_labelled_base64_blocks_before_the_text() {
        let pics = [
            Picture::Image {
                id: "I3".into(),
                jpeg: vec![0xFF, 0xD8, 0xFF],
            },
            Picture::Text {
                id: "I4".into(),
                note: "not shown, 64x48".into(),
            },
        ];
        let b = body(&pics);
        let c = b["messages"][0]["content"].as_array().unwrap();
        assert_eq!(c.len(), 4);
        assert_eq!(c[0], json!({ "type": "text", "text": "Picture I3:" }));
        assert_eq!(c[1]["type"], "image");
        assert_eq!(c[1]["source"]["type"], "base64");
        assert_eq!(c[1]["source"]["media_type"], "image/jpeg");
        assert_eq!(c[1]["source"]["data"], "/9j/");
        assert_eq!(
            c[2],
            json!({ "type": "text", "text": "Picture I4: not shown, 64x48" })
        );
        assert_eq!(c[3], json!({ "type": "text", "text": "make a deck" }));
        assert_eq!(b["messages"][0]["role"], "user");
    }

    #[test]
    fn a_pdf_is_a_document_block_after_the_pictures_and_before_the_text() {
        let pics = [Picture::Text {
            id: "Y1".into(),
            note: "not shown".into(),
        }];
        let pdf = Notes::Pdf {
            name: "Sermon.pdf".into(),
            bytes: b"%PDF-1.7".to_vec(),
        };
        let b = body_with(&pics, Some(&pdf), Effort::Medium);
        let c = b["messages"][0]["content"].as_array().unwrap();
        assert_eq!(c.len(), 3);
        assert_eq!(c[0]["type"], "text");
        assert_eq!(
            c[1],
            json!({
                "type": "document",
                "source": { "type": "base64", "media_type": "application/pdf", "data": "JVBERi0xLjc=" }
            })
        );
        assert!(c[1].get("citations").is_none());
        assert_eq!(c[2], json!({ "type": "text", "text": "make a deck" }));
    }

    #[test]
    fn docx_text_is_a_text_block_before_the_operators_text() {
        let b = body_with(&[], Some(&Notes::Text("Grace\nFaith".into())), Effort::Medium);
        let c = b["messages"][0]["content"].as_array().unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!(
            c[0],
            json!({ "type": "text", "text": "The person's notes:\n\nGrace\nFaith" })
        );
        assert_eq!(c[1], json!({ "type": "text", "text": "make a deck" }));
    }

    #[test]
    fn no_notes_add_no_block() {
        let b = body(&[]);
        assert_eq!(b["messages"][0]["content"].as_array().unwrap().len(), 1);
    }
}
