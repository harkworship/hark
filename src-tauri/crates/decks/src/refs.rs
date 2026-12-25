//! Finding the deck pictures a piece of JSON names, textually.

use std::collections::HashSet;

use crate::media::MEDIA_FOLDER;

fn is_hex(b: u8) -> bool {
    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
}

/// Every `deck-media/<16 hex>.<ext>` in `text`.
pub fn named_refs(text: &str) -> HashSet<String> {
    let prefix = format!("{MEDIA_FOLDER}/");
    let bytes = text.as_bytes();
    let mut out = HashSet::new();
    for (at, _) in text.match_indices(&prefix) {
        let hash_start = at + prefix.len();
        let hash_end = hash_start + 16;
        if bytes.len() < hash_end + 2
            || !bytes[hash_start..hash_end].iter().all(|&b| is_hex(b))
            || bytes[hash_end] != b'.'
        {
            continue;
        }
        let ext_len = bytes[hash_end + 1..]
            .iter()
            .take_while(|b| b.is_ascii_alphanumeric())
            .count();
        if ext_len > 0 {
            out.insert(text[at..hash_end + 1 + ext_len].to_owned());
        }
    }
    out
}

/// True for `deck-media/<16 hex>.<1 to 5 lowercase letters or digits>`.
pub fn is_media_ref(name: &str) -> bool {
    name.strip_prefix(MEDIA_FOLDER)
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|rest| {
            let b = rest.as_bytes();
            b.len() > 17
                && b.len() <= 17 + 5
                && b[..16].iter().all(|&c| is_hex(c))
                && b[16] == b'.'
                && b[17..].iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_refs_in_json() {
        let json = r#"{"src":"deck-media/0123456789abcdef.png","again":"deck-media/0123456789abcdef.png","next":"deck-media/fedcba9876543210.jpg","bad":"deck-media/xyz.png","short":"deck-media/0123.png","lib":"media/0123456789abcdef.png","kit":"kit:linocut/wheat.webp"}"#;
        let refs = named_refs(json);
        assert_eq!(
            refs,
            HashSet::from(["deck-media/0123456789abcdef.png", "deck-media/fedcba9876543210.jpg"].map(String::from))
        );
    }

    #[test]
    fn videos_are_refs_too() {
        for ext in ["mp4", "webm", "mov", "m4v", "mkv", "ogv", "mp3", "m4a"] {
            let name = format!("deck-media/0123456789abcdef.{ext}");
            assert!(is_media_ref(&name), "{name}");
            assert!(named_refs(&format!(r#"{{"path":"{name}"}}"#)).contains(&name));
        }
    }

    #[test]
    fn ref_names_are_strict() {
        assert!(is_media_ref("deck-media/0123456789abcdef.webp"));
        assert!(!is_media_ref("deck-media/0123456789ABCDEF.webp"));
        assert!(!is_media_ref("deck-media/0123456789abcdef"));
        assert!(!is_media_ref("deck-media/0123456789abcdef.toolong"));
        assert!(!is_media_ref("deck-media/../0123456789abcdef.png"));
        assert!(!is_media_ref("media/0123456789abcdef.png"));
    }
}
