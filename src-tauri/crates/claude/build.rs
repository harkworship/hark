//! Masks the API key into `OUT_DIR/key.rs` so the plain key is never in the
//! source, in git or in the binary's strings. This is obfuscation. A
//! determined person can still recover the key from a shipped app, which is
//! why the key is a separate Hark key with a spend limit.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::PathBuf;

const ENV: &str = "HARK_CLAUDE_KEY";

/// `n` random bytes. `RandomState` is seeded by the operating system, so this
/// needs no extra crate.
fn random_bytes(n: usize) -> Vec<u8> {
    let state = RandomState::new();
    let mut out = Vec::with_capacity(n + 8);
    let mut counter = 0u64;
    while out.len() < n {
        let mut h = state.build_hasher();
        h.write_u64(counter);
        counter += 1;
        out.extend_from_slice(&h.finish().to_le_bytes());
    }
    out.truncate(n);
    out
}

fn array(bytes: &[u8]) -> String {
    let items: Vec<String> = bytes.iter().map(ToString::to_string).collect();
    format!("&[{}]", items.join(", "))
}

fn main() {
    println!("cargo:rerun-if-env-changed={ENV}");
    println!("cargo:rerun-if-changed=build.rs");

    let raw = std::env::var(ENV).unwrap_or_default();
    let key = raw.trim();
    // A key with spaces or non-ASCII is a paste mistake. The value is never
    // printed, only the fact that it was skipped.
    let usable = key.bytes().all(|b| b.is_ascii_graphic());
    let key = if key.is_empty() {
        ""
    } else if usable {
        key
    } else {
        println!(
            "cargo:warning={ENV} has spaces or non-ASCII characters, so this build has no key"
        );
        ""
    };

    let pad = random_bytes(key.len());
    let masked: Vec<u8> = key.bytes().zip(&pad).map(|(k, p)| k ^ p).collect();

    let code = format!(
        "pub const PAD: &[u8] = {};\npub const MASKED: &[u8] = {};\n",
        array(&pad),
        array(&masked)
    );
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("cargo sets OUT_DIR")).join("key.rs");
    std::fs::write(out, code).expect("write key.rs");
}
