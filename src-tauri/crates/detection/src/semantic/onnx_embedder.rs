//! Text embedder built on `ort` and `HuggingFace` `tokenizers`. Only built
//! with the `onnx` feature.

#[cfg(feature = "onnx")]
use std::borrow::Cow;
#[cfg(feature = "onnx")]
use std::path::Path;
#[cfg(feature = "onnx")]
use std::sync::Mutex;

#[cfg(feature = "onnx")]
use ort::memory::Allocator;
use ort::session::{Session, SessionInputValue};
#[cfg(feature = "onnx")]
use ort::value::{Tensor, TensorElementType, ValueType};
#[cfg(feature = "onnx")]
use tokenizers::Tokenizer;

#[cfg(feature = "onnx")]
use super::embedder::TextEmbedder;
#[cfg(feature = "onnx")]
use super::profile::{finish_vector, EmbeddingProfile, Pooling};
#[cfg(feature = "onnx")]
use crate::error::DetectionError;

/// Which device the embedder should run on.
#[cfg(feature = "onnx")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acceleration {
    /// Try `DirectML`, which works on any DX12 GPU. ONNX Runtime runs any
    /// node the GPU can't handle on the CPU.
    Auto,
    Cpu,
}

/// An empty key/value cache input. Exports built for text generation take
/// one per layer. An embedding pass has no earlier tokens, so each gets a
/// tensor with zero cached positions.
#[cfg(feature = "onnx")]
struct PastInput {
    name: String,
    heads: i64,
    head_dim: i64,
}

/// Runs an ONNX transformer model with its `HuggingFace` tokenizer and pools
/// the output into one vector, as its [`EmbeddingProfile`] says.
///
/// `Session::run` needs `&mut self` and `Tokenizer` isn't `Sync`, but
/// `TextEmbedder` takes `&self`. Each one sits behind its own `Mutex`.
#[cfg(feature = "onnx")]
pub struct OnnxEmbedder {
    session: Mutex<Session>,
    tokenizer: Mutex<Tokenizer>,
    profile: EmbeddingProfile,
    dim: usize,
    has_position_ids: bool,
    past_inputs: Vec<PastInput>,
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
fn internal(context: &str) -> impl Fn(ort::Error) -> DetectionError + '_ {
    move |e| DetectionError::Internal(format!("{context}: {e}"))
}

#[cfg(feature = "onnx")]
impl OnnxEmbedder {
    /// Loads for CPU only. The precompute binary uses this, and the app
    /// calls [`Self::load_with_acceleration`].
    pub fn load(
        model_path: &Path,
        tokenizer_path: &Path,
        profile: EmbeddingProfile,
    ) -> Result<Self, DetectionError> {
        Self::load_with_acceleration(model_path, tokenizer_path, profile, Acceleration::Cpu)
    }

    /// Loads the model on the requested device.
    ///
    /// `Auto` registers `DirectML` only if the crate has the `directml`
    /// feature and the provider says it is available. Otherwise the session
    /// runs on CPU. If the GPU setup fails, it logs once and uses the CPU.
    #[expect(clippy::too_many_lines, reason = "session setup with conditional EP registration and input discovery is one linear flow")]
    pub fn load_with_acceleration(
        model_path: &Path,
        tokenizer_path: &Path,
        profile: EmbeddingProfile,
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
                Ok(true) => match builder.with_execution_providers([dml.build()]) {
                    Ok(b) => {
                        builder = b;
                        device_label = "GPU (DirectML)".to_string();
                        log::info!("[ONNX] DirectML execution provider registered");
                    }
                    Err(e) => {
                        log::warn!("[ONNX] DirectML registration failed: {e}. Falling back to CPU");
                        // with_execution_providers consumed the builder, so
                        // start a new one. If that fails too, give up.
                        builder = cpu_session_builder(intra_threads)?;
                    }
                },
                _ => log::info!("[ONNX] DirectML not available on this machine, using CPU"),
            }
        }
        #[cfg(not(feature = "directml"))]
        let _ = accel; // a CPU-only build ignores the preference

        log::info!(
            "OnnxEmbedder: device={device_label}, {intra_threads} intra-op threads (of {num_cpus} CPUs)",
        );

        // No padding here. A single query runs at its own length, and
        // batches are padded to their longest item in `run_batch`.
        let mut tokenizer = Tokenizer::from_file(tokenizer_path)
            .map_err(|e| DetectionError::Internal(format!("tokenizer load: {e}")))?;
        tokenizer.with_padding(None);
        tokenizer
            .with_truncation(Some(tokenizers::TruncationParams {
                max_length: profile.max_tokens,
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
        let mut past_inputs = Vec::new();
        for input in session.inputs() {
            if !input.name().starts_with("past_key_values") {
                continue;
            }
            // [batch, heads, past_len, head_dim]
            let dims = input.dtype().tensor_shape().map_or_else(Vec::new, |s| s.to_vec());
            if dims.len() != 4 || dims[1] <= 0 || dims[3] <= 0 {
                return Err(DetectionError::Internal(format!(
                    "cache input {} has shape {dims:?}, expected [batch, heads, past, head_dim]",
                    input.name()
                )));
            }
            if input.dtype().tensor_type() != Some(TensorElementType::Float32) {
                return Err(DetectionError::Internal(format!(
                    "cache input {} is not float32",
                    input.name()
                )));
            }
            past_inputs.push(PastInput {
                name: input.name().to_string(),
                heads: dims[1],
                head_dim: dims[3],
            });
        }

        let wanted = if profile.pooling == Pooling::Model { "sentence_embedding" } else { "last_hidden_state" };
        let outlet = session
            .outputs()
            .iter()
            .find(|o| o.name() == wanted)
            .or_else(|| session.outputs().first())
            .ok_or_else(|| DetectionError::Internal("model has no outputs".into()))?;
        if profile.pooling == Pooling::Model && outlet.name() != "sentence_embedding" {
            return Err(DetectionError::Internal(
                "profile asks for the model's pooling but it has no sentence_embedding output".into(),
            ));
        }
        let full_dim = match *outlet.dtype() {
            ValueType::Tensor { ref shape, .. } => shape.last().copied().unwrap_or(-1),
            _ => -1,
        };
        let full_dim = usize::try_from(full_dim)
            .ok()
            .filter(|&d| d > 0)
            .ok_or_else(|| DetectionError::Internal("cannot read the embedding size from the model output".into()))?;
        let dim = match profile.dimensions {
            Some(d) if d > full_dim => {
                return Err(DetectionError::Internal(format!(
                    "profile asks for {d} dimensions but the model gives {full_dim}"
                )))
            }
            Some(d) => d,
            None => full_dim,
        };

        log::info!(
            "OnnxEmbedder loaded: model={}, pooling={:?}, dim={dim}, cache inputs={}, file={}",
            profile.model,
            profile.pooling,
            past_inputs.len(),
            model_path.display()
        );

        Ok(Self {
            session: Mutex::new(session),
            tokenizer: Mutex::new(tokenizer),
            profile,
            dim,
            has_position_ids,
            past_inputs,
            device_label,
        })
    }

    pub fn profile(&self) -> &EmbeddingProfile {
        &self.profile
    }

    /// `"CPU"` or `"GPU (DirectML)"`. This names the provider that was
    /// registered. With `DirectML`, ONNX Runtime can still run some ops on
    /// the CPU.
    pub fn device_label(&self) -> &str {
        &self.device_label
    }

    /// Embeds verses or other stored passages with the document prompt.
    pub fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, DetectionError> {
        let prefixed: Vec<String> = texts
            .iter()
            .map(|t| format!("{}{t}", self.profile.document_prefix))
            .collect();
        self.run_batch(&prefixed)
    }

    /// Tokenizes, runs the model, pools each row and normalises it.
    #[expect(clippy::cast_possible_wrap, reason = "batch and token counts are small")]
    fn run_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, DetectionError> {
        if texts.is_empty() {
            return Ok(vec![]);
        }
        let started = std::time::Instant::now();

        let encodings = {
            let tokenizer = self
                .tokenizer
                .lock()
                .map_err(|e| DetectionError::Internal(format!("tokenizer lock: {e}")))?;
            tokenizer
                .encode_batch(texts.to_vec(), true)
                .map_err(|e| DetectionError::Internal(format!("tokenize: {e}")))?
        };

        // Pad on the right to the longest row. The mask hides the padding,
        // and last-token pooling reads each row at its own length.
        let batch = encodings.len();
        let lens: Vec<usize> = encodings.iter().map(|e| e.get_ids().len().max(1)).collect();
        let width = lens.iter().copied().max().unwrap_or(1);
        let mut ids = vec![0i64; batch * width];
        let mut mask = vec![0i64; batch * width];
        for (row, enc) in encodings.iter().enumerate() {
            for (col, &id) in enc.get_ids().iter().enumerate() {
                ids[row * width + col] = i64::from(id);
                mask[row * width + col] = 1;
            }
        }
        let shape = vec![batch as i64, width as i64];

        let mut inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = vec![
            ("input_ids".into(), Tensor::from_array((shape.clone(), ids)).map_err(internal("input_ids"))?.into()),
            ("attention_mask".into(), Tensor::from_array((shape.clone(), mask)).map_err(internal("attention_mask"))?.into()),
        ];
        if self.has_position_ids {
            let pos: Vec<i64> = (0..batch).flat_map(|_| 0..width as i64).collect();
            inputs.push(("position_ids".into(), Tensor::from_array((shape, pos)).map_err(internal("position_ids"))?.into()));
        }
        for past in &self.past_inputs {
            // An empty cache: zero past tokens. `from_array` rejects zero
            // dimensions, so ask ORT's CPU allocator for the tensor.
            let empty = Tensor::<f32>::new(&Allocator::default(), [batch as i64, past.heads, 0, past.head_dim])
                .map_err(internal("cache input"))?;
            inputs.push((past.name.as_str().into(), empty.into()));
        }

        let mut session = self
            .session
            .lock()
            .map_err(|e| DetectionError::Internal(format!("session lock: {e}")))?;
        let outputs = session.run(inputs).map_err(internal("ort run"))?;

        let name = if self.profile.pooling == Pooling::Model { "sentence_embedding" } else { "last_hidden_state" };
        let value = if outputs.contains_key(name) { &outputs[name] } else { &outputs[0usize] };
        let (out_shape, data) = value.try_extract_tensor::<f32>().map_err(internal("extract tensor"))?;
        let out_dims: Vec<usize> = out_shape.iter().map(|&d| usize::try_from(d).unwrap_or(0)).collect();

        let mut rows = pool_rows(self.profile.pooling, &out_dims, data, &lens, width)?;
        drop(outputs);
        drop(session);

        for v in &mut rows {
            finish_vector(v, self.profile.dimensions);
        }
        log::debug!("[ONNX] embedded {batch} text(s), {width} tokens wide, in {:?}", started.elapsed());
        Ok(rows)
    }
}

#[cfg(feature = "onnx")]
/// Turns the model output into one vector per row. `dims` is the output
/// shape, `lens` the real token count of each row and `width` the padded
/// length every row shares.
fn pool_rows(
    pooling: Pooling,
    dims: &[usize],
    data: &[f32],
    lens: &[usize],
    width: usize,
) -> Result<Vec<Vec<f32>>, DetectionError> {
    let batch = lens.len();
    match (pooling, dims) {
        (Pooling::Model, &[b, d]) if b == batch => Ok(data.chunks_exact(d).map(<[f32]>::to_vec).collect()),
        (Pooling::LastToken, &[b, t, d]) if b == batch && t == width => Ok(lens
            .iter()
            .enumerate()
            .map(|(row, &len)| {
                let at = (row * t + len - 1) * d;
                data[at..at + d].to_vec()
            })
            .collect()),
        (Pooling::Mean, &[b, t, d]) if b == batch && t == width => Ok(lens
            .iter()
            .enumerate()
            .map(|(row, &len)| {
                let mut sum = vec![0.0f32; d];
                for tok in 0..len {
                    let at = (row * t + tok) * d;
                    for (s, &x) in sum.iter_mut().zip(&data[at..at + d]) {
                        *s += x;
                    }
                }
                #[expect(clippy::cast_precision_loss, reason = "len is at most max_tokens")]
                let n = len as f32;
                for s in &mut sum {
                    *s /= n;
                }
                sum
            })
            .collect()),
        (pooling, dims) => Err(DetectionError::Internal(format!(
            "output shape {dims:?} does not fit {pooling:?} pooling for a batch of {batch} x {width}"
        ))),
    }
}

#[cfg(feature = "onnx")]
impl TextEmbedder for OnnxEmbedder {
    /// Embeds live transcript text with the query prompt.
    fn embed(&self, text: &str) -> Result<Vec<f32>, DetectionError> {
        let started = std::time::Instant::now();
        let mut out = self.run_batch(&[format!("{}{text}", self.profile.query_prefix)])?;
        log::debug!("[ONNX] embed() took {:?} for {} chars", started.elapsed(), text.len());
        out.pop().ok_or_else(|| DetectionError::Internal("model returned no rows".into()))
    }

    fn dimension(&self) -> usize {
        self.dim
    }
}

#[cfg(all(test, feature = "onnx"))]
mod pool_tests {
    use super::*;

    // Two rows padded to width 3, two values per token. Row 0 has 3 real
    // tokens, row 1 has 1, so its last two tokens are padding (99).
    const HIDDEN: [f32; 12] = [
        1.0, 2.0, 3.0, 4.0, 5.0, 6.0, //
        7.0, 8.0, 99.0, 99.0, 99.0, 99.0,
    ];

    #[test]
    fn last_token_reads_each_row_at_its_own_length() {
        let rows = pool_rows(Pooling::LastToken, &[2, 3, 2], &HIDDEN, &[3, 1], 3).unwrap();
        assert_eq!(rows, vec![vec![5.0, 6.0], vec![7.0, 8.0]]);
    }

    #[test]
    fn mean_skips_padding() {
        let rows = pool_rows(Pooling::Mean, &[2, 3, 2], &HIDDEN, &[3, 1], 3).unwrap();
        assert_eq!(rows, vec![vec![3.0, 4.0], vec![7.0, 8.0]]);
    }

    #[test]
    fn model_pooling_splits_rows() {
        let rows = pool_rows(Pooling::Model, &[2, 2], &[1.0, 2.0, 3.0, 4.0], &[5, 2], 5).unwrap();
        assert_eq!(rows, vec![vec![1.0, 2.0], vec![3.0, 4.0]]);
    }

    #[test]
    fn wrong_shape_is_an_error() {
        assert!(pool_rows(Pooling::LastToken, &[2, 2], &[0.0; 4], &[1, 1], 1).is_err());
        assert!(pool_rows(Pooling::Mean, &[2, 4, 2], &[0.0; 16], &[1, 1], 3).is_err());
    }
}
