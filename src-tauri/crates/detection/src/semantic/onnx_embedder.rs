//! Real ONNX Runtime embedder using `ort` and `HuggingFace` `tokenizers`.
//!
//! This module is only compiled when the `onnx` feature is enabled.

#[cfg(feature = "onnx")]
use std::path::Path;
#[cfg(feature = "onnx")]
use std::sync::Mutex;

#[cfg(feature = "onnx")]
use ort::session::Session;
#[cfg(feature = "onnx")]
use ort::value::Tensor;
#[cfg(feature = "onnx")]
use tokenizers::Tokenizer;

#[cfg(feature = "onnx")]
use crate::error::DetectionError;
#[cfg(feature = "onnx")]
use super::embedder::TextEmbedder;

/// Inference-device preference for the embedder session.
#[cfg(feature = "onnx")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acceleration {
    /// Try `DirectML` (any DX12-capable GPU); ONNX Runtime falls back to CPU
    /// per-node automatically.
    Auto,
    /// CPU only.
    Cpu,
}

/// ONNX-based text embedder.
///
/// Loads a transformer model exported to ONNX format and a corresponding
/// `HuggingFace` tokenizer.  Inference produces a fixed-dimension dense
/// vector via mean pooling over the last hidden state.
///
/// The inner `Session` requires `&mut self` for `run`, and `Tokenizer` is
/// `Send` but not `Sync`, so we wrap both in separate `Mutex`es to satisfy
/// the `&self` signature of the `TextEmbedder` trait.
#[cfg(feature = "onnx")]
pub struct OnnxEmbedder {
    session: Mutex<Session>,
    tokenizer: Mutex<Tokenizer>,
    dim: usize,
    prompt_prefix: String,
    has_position_ids: bool,
    device_label: String,
}

// Safety: Tokenizer is Send but not Sync by default.  We never share
// mutable references across threads — both the tokenizer and the session
// are behind their own Mutex — so the Send + Sync bound required by
// TextEmbedder is safe.
#[cfg(feature = "onnx")]
unsafe impl Sync for OnnxEmbedder {}

/// Build a CPU-only ONNX Runtime session builder with standard thread counts.
///
/// Extracted to avoid duplicating the four-call builder chain at the primary
/// site and the DirectML-registration-failure fallback site.
#[cfg(feature = "onnx")]
fn cpu_session_builder(intra_threads: usize) -> Result<ort::session::builder::SessionBuilder, DetectionError> {
    Session::builder()
        .map_err(|e| DetectionError::Internal(format!("ort session builder: {e}")))?
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
        .map_err(|e| DetectionError::Internal(format!("ort optimization level: {e}")))?
        .with_intra_threads(intra_threads)
        .map_err(|e| DetectionError::Internal(format!("ort intra threads: {e}")))?
        .with_inter_threads(2)
        .map_err(|e| DetectionError::Internal(format!("ort inter threads: {e}")))
}

#[cfg(feature = "onnx")]
impl OnnxEmbedder {
    /// Maximum number of tokens the model will accept.
    /// Bible verses are short (~20 tokens avg). 128 is plenty and 4x faster
    /// than 512 because the model doesn't process unnecessary padding tokens.
    /// MUST match the Python precompute script (data/precompute-embeddings-onnx.py `MAX_LENGTH`).
    const MAX_TOKENS: usize = 128;

    /// Load with the default CPU configuration (used by the precompute
    /// binary; the app calls [`Self::load_with_acceleration`]).
    pub fn load(model_path: &Path, tokenizer_path: &Path) -> Result<Self, DetectionError> {
        Self::load_with_acceleration(model_path, tokenizer_path, Acceleration::Cpu)
    }

    /// Load the model honoring the AI-acceleration preference.
    ///
    /// `Auto` registers the `DirectML` execution provider when the crate is
    /// built with the `directml` feature AND the provider reports itself
    /// available; otherwise (and on `Cpu`) the session is CPU-only. Any
    /// GPU-path failure degrades to CPU with one log line.
    #[expect(clippy::too_many_lines, reason = "session setup with conditional EP registration is one linear flow")]
    pub fn load_with_acceleration(
        model_path: &Path,
        tokenizer_path: &Path,
        accel: Acceleration,
    ) -> Result<Self, DetectionError> {
        // Determine thread counts: use half of available CPUs for intra-op
        let num_cpus = std::thread::available_parallelism()
            .map_or(4, std::num::NonZero::get);
        let intra_threads = (num_cpus / 2).max(1);

        #[cfg_attr(not(feature = "directml"), expect(unused_mut, reason = "builder is only reassigned on the DirectML path"))]
        let mut device_label = "CPU".to_string();

        let mut builder = cpu_session_builder(intra_threads)?;

        #[cfg(feature = "directml")]
        if accel == Acceleration::Auto {
            use ort::ep::{DirectML, ExecutionProvider as _};
            let dml = DirectML::default();
            match dml.is_available() {
                Ok(true) => {
                    match builder.with_execution_providers([dml.build()]) {
                        Ok(b) => {
                            builder = b;
                            device_label = "GPU (DirectML)".to_string();
                            log::info!("[ONNX] DirectML execution provider registered");
                        }
                        Err(e) => {
                            log::warn!(
                                "[ONNX] DirectML registration failed: {e} — falling back to CPU"
                            );
                            // Rebuild the builder from scratch since with_execution_providers
                            // consumed it. Any failure here is truly fatal.
                            builder = cpu_session_builder(intra_threads)?;
                        }
                    }
                }
                _ => log::info!("[ONNX] DirectML not available on this machine — CPU"),
            }
        }
        #[cfg(not(feature = "directml"))]
        let _ = accel; // CPU-only build: preference is moot

        log::info!(
            "OnnxEmbedder: device={device_label}, {intra_threads} intra-op threads (of {num_cpus} CPUs), graph optimization ALL",
        );

        let mut tokenizer = Tokenizer::from_file(tokenizer_path)
            .map_err(|e| DetectionError::Internal(format!("tokenizer load: {e}")))?;

        // Ensure the tokenizer pads and truncates to our max length.
        let pad_id = tokenizer
            .get_vocab(true)
            .get("[PAD]")
            .copied()
            .unwrap_or(0);
        let pad_token = tokenizer
            .id_to_token(pad_id)
            .unwrap_or_else(|| "[PAD]".to_string());

        tokenizer.with_padding(Some(tokenizers::PaddingParams {
            strategy: tokenizers::PaddingStrategy::Fixed(Self::MAX_TOKENS),
            pad_id,
            pad_token,
            ..Default::default()
        }));

        tokenizer
            .with_truncation(Some(tokenizers::TruncationParams {
                max_length: Self::MAX_TOKENS,
                ..Default::default()
            }))
            .map_err(|e| DetectionError::Internal(format!("tokenizer truncation: {e}")))?;

        // The DML EP was registered best-effort above (no `.error_on_failure()`).
        // If DML initialisation fails at commit time, ONNX Runtime silently
        // falls back to CPU for any node it cannot run on the registered EP —
        // this is what guarantees "never error when CPU would work".
        let session = builder
            .commit_from_file(model_path)
            .map_err(|e| DetectionError::Internal(format!("ort load model (device={device_label}): {e}")))?;

        let has_position_ids = session.inputs().iter().any(|i| i.name() == "position_ids");

        // Log all model inputs for diagnostics
        for input in session.inputs() {
            log::info!(
                "ONNX model input: name='{}', type={:?}",
                input.name(),
                input.dtype()
            );
        }
        for output in session.outputs() {
            log::info!(
                "ONNX model output: name='{}', type={:?}",
                output.name(),
                output.dtype()
            );
        }

        // Determine embedding dimension from the model's output shape.
        // The output is typically Tensor { shape: [batch, seq_len, dim], .. }.
        let dim = session
            .outputs()
            .first()
            .and_then(|outlet| {
                if let ort::value::ValueType::Tensor { ref shape, .. } = *outlet.dtype() {
                    // Shape derefs to &[i64]; grab the last dimension.
                    shape.last().copied()
                } else {
                    None
                }
            })
            .unwrap_or(-1);

        if dim <= 0 {
            return Err(DetectionError::Internal(
                "cannot determine embedding dimension from model output shape".into(),
            ));
        }

        log::info!(
            "OnnxEmbedder loaded: dim={}, model={}",
            dim,
            model_path.display()
        );

        Ok(Self {
            session: Mutex::new(session),
            tokenizer: Mutex::new(tokenizer),
            #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "dim validated to be positive and small")]
            dim: dim as usize,
            // No prefix — matches the Python precompute script which embeds
            // documents with no prefix. Symmetric mode gives highest similarity.
            prompt_prefix: String::new(),
            has_position_ids,
            device_label,
        })
    }

    /// Override the prompt prefix prepended to every input text.
    ///
    /// Some models (e.g. E5) expect `"query: "` for queries and
    /// `"passage: "` for documents.
    pub fn set_prompt_prefix(&mut self, prefix: impl Into<String>) {
        self.prompt_prefix = prefix.into();
    }

    /// The device registered for this embedder session
    /// (`"CPU"` / `"GPU (DirectML)"`).
    ///
    /// Note: when `DirectML` is registered, ONNX Runtime may still execute
    /// individual ops on CPU (per-node fallback), so this label reflects the
    /// *registered* execution provider, not a guarantee that every operation
    /// runs on the GPU.
    pub fn device_label(&self) -> &str {
        &self.device_label
    }

    /// Embed a single text string.
    ///
    /// Steps:
    /// 1. Prepend the prompt prefix.
    /// 2. Tokenize (pad / truncate to `MAX_TOKENS`).
    /// 3. Build `input_ids` and `attention_mask` tensors.
    /// 4. Run ONNX inference.
    /// 5. Mean-pool the last hidden state over the attention mask.
    /// 6. L2-normalise the resulting vector.
    fn embed_impl(&self, text: &str) -> Result<Vec<f32>, DetectionError> {
        let embed_start = std::time::Instant::now();
        let prefixed = format!("{}{}", self.prompt_prefix, text);

        let tokenizer = self
            .tokenizer
            .lock()
            .map_err(|e| DetectionError::Internal(format!("tokenizer lock: {e}")))?;
        let encoding = tokenizer
            .encode(prefixed, true)
            .map_err(|e| DetectionError::Internal(format!("tokenize: {e}")))?;
        drop(tokenizer);

        let ids = encoding.get_ids();
        let mask = encoding.get_attention_mask();
        let seq_len = ids.len();

        // Build owned tensors with shape [1, seq_len].
        #[expect(clippy::cast_possible_wrap, reason = "seq_len is at most MAX_TOKENS (128), fits i64")]
        let shape = vec![1i64, seq_len as i64];

        let input_ids_data: Vec<i64> = ids.iter().map(|&v| i64::from(v)).collect();
        let input_ids_tensor = Tensor::from_array((shape.clone(), input_ids_data))
            .map_err(|e| DetectionError::Internal(format!("input_ids tensor: {e}")))?;

        let attention_mask_data: Vec<i64> = mask.iter().map(|&v| i64::from(v)).collect();
        let attention_mask_tensor = Tensor::from_array((shape.clone(), attention_mask_data))
            .map_err(|e| DetectionError::Internal(format!("attention_mask tensor: {e}")))?;

        // Qwen3 needs position_ids. For models that don't have this input, it's ignored.
        #[expect(clippy::cast_possible_wrap, reason = "seq_len is at most MAX_TOKENS (128), fits i64")]
        let position_ids_data: Vec<i64> = (0..seq_len as i64).collect();
        let position_ids_tensor = Tensor::from_array((shape, position_ids_data))
            .map_err(|e| DetectionError::Internal(format!("position_ids tensor: {e}")))?;

        // Qwen3 needs position_ids; BERT-style models don't
        let inputs = if self.has_position_ids {
            ort::inputs![
                "input_ids" => input_ids_tensor,
                "attention_mask" => attention_mask_tensor,
                "position_ids" => position_ids_tensor,
            ]
        } else {
            ort::inputs![
                "input_ids" => input_ids_tensor,
                "attention_mask" => attention_mask_tensor,
            ]
        };

        let mut session = self
            .session
            .lock()
            .map_err(|e| DetectionError::Internal(format!("session lock: {e}")))?;

        let outputs = session
            .run(inputs)
            .map_err(|e| DetectionError::Internal(format!("ort run: {e}")))?;

        // Prefer `sentence_embedding` (pre-pooled by sentence-transformers, shape [1, dim]).
        // Fall back to `token_embeddings`/`last_hidden_state` with manual pooling.
        let output_value = if outputs.contains_key("sentence_embedding") {
            &outputs["sentence_embedding"]
        } else if outputs.contains_key("last_hidden_state") {
            &outputs["last_hidden_state"]
        } else {
            &outputs[0usize]
        };

        let (out_shape, data) = output_value
            .try_extract_tensor::<f32>()
            .map_err(|e| DetectionError::Internal(format!("extract tensor: {e}")))?;

        let out_dims: &[i64] = out_shape;

        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "ONNX tensor dimensions are small positive values")]
        let pooled = if out_dims.len() == 2 {
            // sentence_embedding: shape [1, dim] — already pooled by sentence-transformers
            let dim = out_dims[1] as usize;
            data[..dim].to_vec()
        } else if out_dims.len() == 3 {
            // token_embeddings: shape [1, seq_len, dim] — mean pooling over attention mask
            // MUST match the Python precompute script (data/precompute-embeddings-onnx.py)
            // which uses mean pooling. Using last-token pooling here would put queries
            // in a different vector space than the pre-computed verse embeddings.
            let seq_len = out_dims[1] as usize;
            let dim = out_dims[2] as usize;
            let mut pooled = vec![0.0f32; dim];
            let mut mask_sum = 0.0f32;
            for (tok, &mask_val) in mask.iter().enumerate().take(seq_len) {
                if mask_val > 0 {
                    let offset = tok * dim;
                    for d in 0..dim {
                        pooled[d] += data[offset + d];
                    }
                    mask_sum += 1.0;
                }
            }
            if mask_sum > 0.0 {
                for item in &mut pooled {
                    *item /= mask_sum;
                }
            }
            pooled
        } else {
            return Err(DetectionError::Internal(format!(
                "unexpected tensor rank: {out_dims:?}",
            )));
        };

        // L2 normalise (safe to re-normalize even if already normalized)
        let mut result = pooled;
        let norm: f32 = result.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm > 0.0 {
            for v in &mut result {
                *v /= norm;
            }
        }

        let elapsed = embed_start.elapsed();
        log::info!(
            "[ONNX] embed() took {:?} for {} chars",
            elapsed,
            text.len()
        );

        Ok(result)
    }
}

#[cfg(feature = "onnx")]
impl TextEmbedder for OnnxEmbedder {
    fn embed(&self, text: &str) -> Result<Vec<f32>, DetectionError> {
        self.embed_impl(text)
    }

    fn dimension(&self) -> usize {
        self.dim
    }
}
