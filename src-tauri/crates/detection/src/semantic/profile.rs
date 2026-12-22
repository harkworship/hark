//! How an embedding model turns text into one vector, read from
//! `hark-embedding.json` in the model folder.
//!
//! Verse vectors and live queries only compare well when both come from the
//! same model with the same pooling and document prompt. The precompute
//! binary writes the profile it used next to the vectors, and the app refuses
//! to pair vectors with a model whose profile differs.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::DetectionError;

/// File name of the profile in a model folder.
pub const PROFILE_FILE: &str = "hark-embedding.json";

/// How token vectors become one vector.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Pooling {
    /// The vector of the last real token. Qwen3-Embedding is trained this way.
    LastToken,
    /// The average over real tokens.
    Mean,
    /// The model's own `sentence_embedding` output, already pooled.
    Model,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmbeddingProfile {
    /// Model id, such as `qwen3-embedding-0.6b`.
    pub model: String,
    pub pooling: Pooling,
    /// Put in front of live transcript text.
    #[serde(default)]
    pub query_prefix: String,
    /// Put in front of each verse when the vectors are built.
    #[serde(default)]
    pub document_prefix: String,
    /// Longer inputs are cut to this many tokens.
    #[serde(default = "default_max_tokens")]
    pub max_tokens: usize,
    /// Keep only the first `dimensions` values and renormalise. Matryoshka
    /// models such as `Qwen3-Embedding` and `EmbeddingGemma` keep most of their
    /// accuracy this way. `None` keeps the full vector.
    #[serde(default)]
    pub dimensions: Option<usize>,
}

const fn default_max_tokens() -> usize {
    128
}

impl EmbeddingProfile {
    /// Reads `hark-embedding.json` from `model_dir`.
    pub fn load(model_dir: &Path) -> Result<Self, DetectionError> {
        let path = model_dir.join(PROFILE_FILE);
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| DetectionError::Internal(format!("read {}: {e}", path.display())))?;
        serde_json::from_str(&raw)
            .map_err(|e| DetectionError::Internal(format!("parse {}: {e}", path.display())))
    }

    /// True when vectors built with `self` can be searched with queries
    /// embedded under `other`. The query prompt and token limit may differ.
    /// Model, pooling, document prompt and size must match.
    pub fn same_space(&self, other: &Self) -> bool {
        self.model == other.model
            && self.pooling == other.pooling
            && self.document_prefix == other.document_prefix
            && self.dimensions == other.dimensions
    }
}

/// ONNX files tried in a model folder, in order. `bun run download:model`
/// fetches the 4-bit build, which runs fastest on CPUs without VNNI. INT8 and
/// FP32 are fallbacks for folders filled by hand.
pub const MODEL_FILES: [&str; 3] = ["model_q4.onnx", "model_quantized.onnx", "model.onnx"];

/// The first file from [`MODEL_FILES`] that exists in `model_dir`.
pub fn find_model_file(model_dir: &Path) -> Option<std::path::PathBuf> {
    MODEL_FILES
        .iter()
        .map(|f| model_dir.join(f))
        .find(|p| p.exists())
}

/// How each vector in `verses.bin` is stored. Manifests written before this
/// field existed omit it and load as `F32`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VectorFormat {
    #[default]
    F32,
    /// Per-vector symmetric int8: a little-endian `f32` scale
    /// (`max_abs / 127.0`) followed by `dim` signed `i8` values.
    I8,
}

/// Appends one `f32` vector in [`VectorFormat::I8`] layout: a little-endian
/// `f32` scale followed by `vec.len()` signed `i8` values.
pub fn encode_i8_vector(vec: &[f32], out: &mut Vec<u8>) {
    let max_abs = vec.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
    let scale = max_abs / 127.0;
    out.extend_from_slice(&scale.to_le_bytes());
    if max_abs > 0.0 {
        let inv = 127.0 / max_abs;
        #[expect(
            clippy::cast_possible_truncation,
            reason = "value is clamped to [-127.0, 127.0] before casting to i8"
        )]
        out.extend(vec.iter().map(|&x| {
            let q = (x * inv).round().clamp(-127.0, 127.0) as i8;
            q.to_ne_bytes()[0]
        }));
    } else {
        out.resize(out.len() + vec.len(), 0);
    }
}

/// The metadata the precompute binary writes beside the vectors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexManifest {
    pub profile: EmbeddingProfile,
    pub dimension: usize,
    pub count: usize,
    #[serde(default)]
    pub format: VectorFormat,
}

impl IndexManifest {
    /// `kjv.bin` gets `kjv.bin.json`.
    pub fn path_for(embeddings: &Path) -> std::path::PathBuf {
        let mut p = embeddings.as_os_str().to_owned();
        p.push(".json");
        p.into()
    }

    pub fn load(embeddings: &Path) -> Result<Self, DetectionError> {
        let path = Self::path_for(embeddings);
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| DetectionError::Internal(format!("read {}: {e}", path.display())))?;
        serde_json::from_str(&raw)
            .map_err(|e| DetectionError::Internal(format!("parse {}: {e}", path.display())))
    }

    pub fn save(&self, embeddings: &Path) -> Result<(), DetectionError> {
        let path = Self::path_for(embeddings);
        let raw = serde_json::to_string_pretty(self)
            .map_err(|e| DetectionError::Internal(format!("encode manifest: {e}")))?;
        std::fs::write(&path, raw)
            .map_err(|e| DetectionError::Internal(format!("write {}: {e}", path.display())))
    }
}

/// Keeps the first `dims` values when set, then L2-normalises in place.
pub fn finish_vector(v: &mut Vec<f32>, dims: Option<usize>) {
    if let Some(d) = dims {
        v.truncate(d);
    }
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn qwen() -> EmbeddingProfile {
        serde_json::from_str(
            r#"{"model":"qwen3-embedding-0.6b","pooling":"last_token","query_prefix":"Instruct: x\nQuery:"}"#,
        )
        .unwrap()
    }

    #[test]
    fn defaults_fill_in() {
        let p = qwen();
        assert_eq!(p.max_tokens, 128);
        assert_eq!(p.document_prefix, "");
        assert_eq!(p.dimensions, None);
    }

    #[test]
    fn query_prompt_may_differ() {
        let a = qwen();
        let mut b = qwen();
        b.query_prefix = String::new();
        b.max_tokens = 64;
        assert!(a.same_space(&b));
    }

    #[test]
    fn pooling_or_size_must_match() {
        let a = qwen();
        let mut b = qwen();
        b.pooling = Pooling::Mean;
        assert!(!a.same_space(&b));
        let mut c = qwen();
        c.dimensions = Some(512);
        assert!(!a.same_space(&c));
    }

    #[test]
    fn finish_truncates_and_normalises() {
        let mut v = vec![3.0, 4.0, 12.0];
        finish_vector(&mut v, Some(2));
        assert_eq!(v.len(), 2);
        assert!((v[0] - 0.6).abs() < 1e-6 && (v[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn manifest_path_appends_json() {
        let p = IndexManifest::path_for(Path::new("embeddings/kjv.bin"));
        assert_eq!(p, Path::new("embeddings/kjv.bin.json"));
    }

    #[test]
    fn manifest_defaults_to_f32_when_format_omitted() {
        let legacy = r#"{"profile":{"model":"embeddinggemma-300m","pooling":"model"},"dimension":768,"count":31102}"#;
        let parsed: IndexManifest = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.format, VectorFormat::F32);

        let i8_json = r#"{"profile":{"model":"embeddinggemma-300m","pooling":"model"},"dimension":768,"count":31102,"format":"i8"}"#;
        let parsed_i8: IndexManifest = serde_json::from_str(i8_json).unwrap();
        assert_eq!(parsed_i8.format, VectorFormat::I8);
    }
}
