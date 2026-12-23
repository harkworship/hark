//! Files the window sends as base64 text, because it can't see their path.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Deserialize;

/// One file dropped on the window. With native drag-drop turned off the
/// webview can't see the real path, so it sends the bytes instead.
#[derive(Deserialize)]
pub struct Upload {
    pub name: String,
    /// The file's bytes as base64.
    pub data: String,
}

impl Upload {
    pub fn bytes(&self) -> Result<Vec<u8>, String> {
        decode(&self.name, &self.data)
    }
}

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
