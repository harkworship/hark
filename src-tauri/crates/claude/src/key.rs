//! The built-in key. `build.rs` writes `PAD` and `MASKED`, and both are empty
//! when the build had no key.

mod built {
    include!(concat!(env!("OUT_DIR"), "/key.rs"));
}

/// Undo the mask. `None` when the result isn't text.
pub fn unmask(masked: &[u8], pad: &[u8]) -> Option<String> {
    let bytes: Vec<u8> = masked.iter().zip(pad).map(|(m, p)| m ^ p).collect();
    String::from_utf8(bytes).ok()
}

/// A debug build also takes the key from the environment, so a dev build
/// doesn't need a rebuild to pick one up. Release builds never read it.
#[cfg(debug_assertions)]
fn from_env() -> Option<String> {
    let v = std::env::var("HARK_CLAUDE_KEY").ok()?;
    let v = v.trim();
    (!v.is_empty()).then(|| v.to_string())
}

#[cfg(not(debug_assertions))]
fn from_env() -> Option<String> {
    None
}

/// A build with no key leaves both arrays empty. Arrays that disagree in
/// length can't be unmasked, so they count as no key too.
fn present(masked: &[u8], pad: &[u8]) -> bool {
    !masked.is_empty() && masked.len() == pad.len()
}

/// The key, held in a local `String` only while a request is built. Never log it.
pub(crate) fn key() -> Option<String> {
    from_env().or_else(|| {
        present(built::MASKED, built::PAD)
            .then(|| unmask(built::MASKED, built::PAD))
            .flatten()
    })
}

/// Whether this copy of Hark can reach the Hark Builder.
pub fn has_key() -> bool {
    from_env().is_some() || present(built::MASKED, built::PAD)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unmask_round_trips() {
        let key = "test-key-0123";
        let pad: Vec<u8> = (0..13u8)
            .map(|i| i.wrapping_mul(37).wrapping_add(11))
            .collect();
        assert_eq!(pad.len(), key.len());
        let masked: Vec<u8> = key.bytes().zip(&pad).map(|(k, p)| k ^ p).collect();
        assert_ne!(masked, key.as_bytes());
        assert_eq!(unmask(&masked, &pad).as_deref(), Some(key));
    }

    #[test]
    fn unmask_of_nothing_is_empty() {
        assert_eq!(unmask(&[], &[]).as_deref(), Some(""));
    }

    #[test]
    fn an_empty_key_is_no_key() {
        assert!(!present(&[], &[]));
        assert!(!present(&[1, 2], &[3]));
        assert!(present(&[1, 2], &[3, 4]));
    }

    #[test]
    fn the_built_arrays_agree() {
        assert_eq!(built::MASKED.len(), built::PAD.len());
    }
}
