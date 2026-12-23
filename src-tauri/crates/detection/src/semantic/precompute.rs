//! Embeds every Bible verse and writes the binary files that
//! `FlatVectorIndex::load` reads, plus the manifest the app checks before it
//! pairs them with a model. Needs the `onnx` feature.

#[cfg(feature = "onnx")]
use std::io::Write;
#[cfg(feature = "onnx")]
use std::path::Path;

#[cfg(feature = "onnx")]
use super::embedder::TextEmbedder;
#[cfg(feature = "onnx")]
use super::onnx_embedder::OnnxEmbedder;
#[cfg(feature = "onnx")]
use super::profile::{encode_i8_vector, IndexManifest, VectorFormat};
#[cfg(feature = "onnx")]
use crate::error::DetectionError;

/// Verses per model call. Batches are sorted by length so they pad little.
#[cfg(feature = "onnx")]
const BATCH: usize = 32;

/// Embeds `(verse_id, verse_text)` pairs with the embedder's document prompt
/// and writes three files.
///
/// `output_embeddings_path` stores per-vector symmetric int8 records
/// ([`VectorFormat::I8`]: a little-endian `f32` scale followed by `dim` signed
/// `i8` values). `output_ids_path` gets one native-endian `i64` verse id per
/// vector. `<output_embeddings_path>.json` records the profile and format so
/// the app can check compatibility before loading.
#[cfg(feature = "onnx")]
pub fn precompute_embeddings(
    embedder: &OnnxEmbedder,
    verses: &[(i64, String)],
    output_embeddings_path: &Path,
    output_ids_path: &Path,
) -> Result<(), DetectionError> {
    let total = verses.len();
    let dim = embedder.dimension();
    log::info!("Pre-computing embeddings for {total} verses ...");

    let mut order: Vec<usize> = (0..total).collect();
    order.sort_by_key(|&i| verses[i].1.len());

    let mut vectors = vec![0.0f32; total * dim];
    let started = std::time::Instant::now();
    for (n, chunk) in order.chunks(BATCH).enumerate() {
        let texts: Vec<&str> = chunk.iter().map(|&i| verses[i].1.as_str()).collect();
        let rows = embedder.embed_documents(&texts)?;
        for (&i, row) in chunk.iter().zip(rows) {
            vectors[i * dim..(i + 1) * dim].copy_from_slice(&row);
        }
        let done = ((n + 1) * BATCH).min(total);
        if (n + 1) % 50 == 0 || done == total {
            log::info!("  embedded {done}/{total} verses in {:?}", started.elapsed());
        }
    }

    let mut quantized = Vec::with_capacity(total * (4 + dim));
    for row in vectors.chunks_exact(dim) {
        encode_i8_vector(row, &mut quantized);
    }

    let create = |p: &Path| {
        std::fs::File::create(p)
            .map(std::io::BufWriter::new)
            .map_err(|e| DetectionError::Internal(format!("create {}: {e}", p.display())))
    };
    let mut emb_file = create(output_embeddings_path)?;
    emb_file
        .write_all(&quantized)
        .and_then(|()| emb_file.flush())
        .map_err(|e| DetectionError::Internal(format!("write embeddings: {e}")))?;

    let ids: Vec<i64> = verses.iter().map(|(id, _)| *id).collect();
    let mut ids_file = create(output_ids_path)?;
    ids_file
        .write_all(bytemuck::cast_slice(&ids))
        .and_then(|()| ids_file.flush())
        .map_err(|e| DetectionError::Internal(format!("write ids: {e}")))?;

    IndexManifest {
        profile: embedder.profile().clone(),
        dimension: dim,
        count: total,
        format: VectorFormat::I8,
    }
    .save(output_embeddings_path)?;

    log::info!("Pre-computation complete in {:?}. Files written.", started.elapsed());
    Ok(())
}
