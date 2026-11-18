//! Text embedder built on `ort` and `HuggingFace` `tokenizers`. Only built
//! with the `onnx` feature.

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

/// Which device the embedder should run on.
#[cfg(feature = "onnx")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acceleration {
    /// Try `DirectML`, which works on any DX12 GPU. ONNX Runtime runs any
    /// node the GPU can't handle on the CPU.
    Auto,
    Cpu,
}

/// Runs an ONNX transformer model with its `HuggingFace` tokenizer and
/// mean-pools the output into one vector.
///
/// `Session::run` needs `&mut self` and `Tokenizer` isn't `Sync`, but
/// `TextEmbedder` takes `&self`. Each one sits behind its own `Mutex`.
#[cfg(feature = "onnx")]
pub struct OnnxEmbedder {
    session: Mutex<Session>,
    tokenizer: Mutex<Tokenizer>,
    dim: usize,
    prompt_prefix: String,
    has_position_ids: bool,
    device_label: String,
}

// SAFETY: Tokenizer is Send but not Sync. The tokenizer and the session
// each sit behind a Mutex, so no thread ever sees a shared mutable
// reference to either.
#[cfg(feature = "onnx")]
unsafe impl Sync for OnnxEmbedder {}

/// CPU session builder. Also used to start over when `DirectML`
/// registration fails.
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
    /// Inputs are padded or cut to this many tokens. Verses average about
    /// 20 tokens, and 128 runs 4x faster than 512 because there's less
    /// padding. It has to match `MAX_LENGTH` in
    /// data/precompute-embeddings-onnx.py.
    const MAX_TOKENS: usize = 128;

    /// Loads for CPU only. The precompute binary uses this, and the app
    /// calls [`Self::load_with_acceleration`].
    pub fn load(model_path: &Path, tokenizer_path: &Path) -> Result<Self, DetectionError> {
        Self::load_with_acceleration(model_path, tokenizer_path, Acceleration::Cpu)
    }

    /// Loads the model on the requested device.
    ///
    /// `Auto` registers `DirectML` only if the crate has the `directml`
    /// feature and the provider says it is available. Otherwise the session
    /// runs on CPU. If the GPU setup fails, it logs once and uses the CPU.
    #[expect(clippy::too_many_lines, reason = "session setup with conditional EP registration is one linear flow")]
    pub fn load_with_acceleration(
        model_path: &Path,
        tokenizer_path: &Path,
        accel: Acceleration,
    ) -> Result<Self, DetectionError> {
        // Half the CPUs for intra-op work.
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
                                "[ONNX] DirectML registration failed: {e}. Falling back to CPU"
                            );
                            // with_execution_providers consumed the builder, so
                            // start a new one. If that fails too, give up.
                            builder = cpu_session_builder(intra_threads)?;
                        }
                    }
                }
                _ => log::info!("[ONNX] DirectML not available on this machine, using CPU"),
            }
        }
        #[cfg(not(feature = "directml"))]
        let _ = accel; // a CPU-only build ignores the preference

        log::info!(
            "OnnxEmbedder: device={device_label}, {intra_threads} intra-op threads (of {num_cpus} CPUs), graph optimization ALL",
        );

        let mut tokenizer = Tokenizer::from_file(tokenizer_path)
            .map_err(|e| DetectionError::Internal(format!("tokenizer load: {e}")))?;

        // Pad and truncate every input to MAX_TOKENS.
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

        // DirectML was registered without `.error_on_failure()`. If it fails
        // to start here, ONNX Runtime quietly runs those nodes on the CPU,
        // so loading never fails when the CPU alone would work.
        let session = builder
            .commit_from_file(model_path)
            .map_err(|e| DetectionError::Internal(format!("ort load model (device={device_label}): {e}")))?;

        let has_position_ids = session.inputs().iter().any(|i| i.name() == "position_ids");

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

        // The embedding size is the last dimension of the first output,
        // which is usually [batch, seq_len, dim].
        let dim = session
            .outputs()
            .first()
            .and_then(|outlet| {
                if let ort::value::ValueType::Tensor { ref shape, .. } = *outlet.dtype() {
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
            // The Python precompute script embeds verses with no prefix, so
            // queries use none either. Matching prefixes scored best.
            prompt_prefix: String::new(),
            has_position_ids,
            device_label,
        })
    }

    /// Sets the text put in front of every input. Some models, E5 for one,
    /// want `"query: "` on queries and `"passage: "` on documents.
    pub fn set_prompt_prefix(&mut self, prefix: impl Into<String>) {
        self.prompt_prefix = prefix.into();
    }

    /// `"CPU"` or `"GPU (DirectML)"`. This names the provider that was
    /// registered. With `DirectML`, ONNX Runtime can still run some ops on
    /// the CPU.
    pub fn device_label(&self) -> &str {
        &self.device_label
    }

    /// Adds the prefix, tokenizes, runs the model, mean-pools over the
    /// attention mask and L2-normalises the result.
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

        #[expect(clippy::cast_possible_wrap, reason = "seq_len is at most MAX_TOKENS (128), fits i64")]
        let shape = vec![1i64, seq_len as i64];

        let input_ids_data: Vec<i64> = ids.iter().map(|&v| i64::from(v)).collect();
        let input_ids_tensor = Tensor::from_array((shape.clone(), input_ids_data))
            .map_err(|e| DetectionError::Internal(format!("input_ids tensor: {e}")))?;

        let attention_mask_data: Vec<i64> = mask.iter().map(|&v| i64::from(v)).collect();
        let attention_mask_tensor = Tensor::from_array((shape.clone(), attention_mask_data))
            .map_err(|e| DetectionError::Internal(format!("attention_mask tensor: {e}")))?;

        #[expect(clippy::cast_possible_wrap, reason = "seq_len is at most MAX_TOKENS (128), fits i64")]
        let position_ids_data: Vec<i64> = (0..seq_len as i64).collect();
        let position_ids_tensor = Tensor::from_array((shape, position_ids_data))
            .map_err(|e| DetectionError::Internal(format!("position_ids tensor: {e}")))?;

        // Qwen3 takes position_ids. BERT-style models don't.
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

        // `sentence_embedding` comes already pooled by sentence-transformers.
        // Otherwise pool `last_hidden_state` or the first output here.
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
            // [1, dim], already pooled.
            let dim = out_dims[1] as usize;
            data[..dim].to_vec()
        } else if out_dims.len() == 3 {
            // [1, seq_len, dim]. Mean-pool over the attention mask. The Python
            // precompute script (data/precompute-embeddings-onnx.py) mean-pools
            // too. Last-token pooling would put queries in a different space
            // from the stored verse vectors.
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

        // Normalising an already normalised vector is harmless.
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
