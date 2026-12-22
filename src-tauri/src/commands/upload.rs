//! Files the window sends as base64 text, because it can't see their path.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;

/// The bytes of a dropped file. `name` is the file's own, for the operator.
pub fn decode(name: &str, data: &str) -> Result<Vec<u8>, String> {
    STANDARD.decode(data).map_err(|e| {
        log::warn!("[FILES] {name} is not whole base64: {e}");
        format!("{name} didn't arrive whole. Drop it again.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_cut_short_is_named() {
        assert_eq!(decode("talk.pptx", "aGFyaw==").unwrap(), b"hark");
        assert_eq!(
            decode("talk.pptx", "aGF").unwrap_err(),
            "talk.pptx didn't arrive whole. Drop it again."
        );
    }
}
